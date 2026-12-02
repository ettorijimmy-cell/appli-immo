import { randomBytes, randomUUID } from "crypto";
import path from "path";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  baux,
  bilanRegularisationCharges,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  organisations,
  utilisateurs,
  type Database
} from "db";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BauxModule } from "../baux/baux.module";
import { BauxService } from "../baux/baux.service";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CommonModule } from "../common/common.module";
import { RequestContextService } from "../common/request-context";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { ModelesCourrierModule } from "../modeles-courrier/modeles-courrier.module";
import { PaiementsModule } from "../paiements/paiements.module";
import { ScisModule } from "../scis/scis.module";
import { TachesJobService } from "../taches/taches-job.service";
import { TachesModule } from "../taches/taches.module";
import { UsersModule } from "../users/users.module";

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 });

// Commit 7 des petites suites (compléments du 2026-11-28), en VRAI
// parallèle : le déclenchement manuel d'un bilan contrôle le chevauchement
// et enregistre le bilan sous le verrou du bail (SELECT … FOR UPDATE, le
// même que la résiliation, le préavis et les écritures financières) ; le
// déclenchement automatique prend le même verrou. Deux déclenchements sur
// le même bail ne peuvent donc jamais produire deux bilans qui se
// chevauchent. Base dédiée sur le serveur jetable, comme
// echeances-verrou-bail-concurrence.integration.spec.ts (ignorée contre la
// base de dev).
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";
const NOM_BASE = `appli_immo_regularisation_${randomBytes(6).toString("hex")}`;
const DOSSIER_MIGRATIONS = path.resolve(__dirname, "../../../../packages/db/migrations");

type Issue = { ok: true; valeur: unknown } | { ok: false; erreur: unknown };

describe.skipIf(!SERVEUR_JETABLE)("Régularisation des charges : déclenchements simultanés (base dédiée)", () => {
  const admin = createDbClient(URL_SERVEUR.toString()).$client;
  let db: Database;
  let autre: Database;
  let moduleRef: TestingModule;
  let requestContext: RequestContextService;
  let contexte: { utilisateurId: string; organisationId: string };
  let bienId: string;

  const avecContexte = <T>(fn: () => Promise<T>): Promise<T> => requestContext.executerAvecContexte(contexte, fn);

  async function bailActif(dateDebut: string): Promise<string> {
    return avecContexte(async () => {
      const appartement = await moduleRef.get(AppartementsService).create({
        bienId,
        numero: `R-${randomUUID().slice(0, 6)}`,
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      const bail = await moduleRef
        .get(BauxService)
        .create({ appartementId: appartement.id, typeBail: "vide", dateDebut, loyerMensuel: "700.00", jourEcheance: 1 });
      await moduleRef.get(BauxService).activer(bail.id);
      return bail.id;
    });
  }

  const manuel = (bailId: string, debut: string, fin: string) =>
    avecContexte(() => moduleRef.get(TachesJobService).declencherRegularisationManuelle(bailId, debut, fin));

  const periodesDe = async (bailId: string) =>
    (await db.select().from(bilanRegularisationCharges).where(eq(bilanRegularisationCharges.bailId, bailId)))
      .map((b) => [b.periodeDebut, b.periodeFin])
      .sort();

  async function attendreUnBlocage(): Promise<boolean> {
    for (let i = 0; i < 60; i++) {
      const lignes = await admin.unsafe(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = '${NOM_BASE}' AND wait_event_type = 'Lock'`
      );
      if ((lignes[0] as { n: number } | undefined)?.n) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  function messageDe(issue: Issue): string {
    if (issue.ok) {
      return "(aucune erreur : l'appel a abouti)";
    }
    return issue.erreur instanceof Error ? issue.erreur.message : String(issue.erreur);
  }

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${NOM_BASE}"`);
    const urlBase = new URL(URL_SERVEUR.toString());
    urlBase.pathname = `/${NOM_BASE}`;
    db = createDbClient(urlBase.toString());
    autre = createDbClient(urlBase.toString());
    await migrate(db, { migrationsFolder: DOSSIER_MIGRATIONS });

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        DatabaseModule,
        EncryptionModule,
        AuditModule,
        UsersModule,
        AuthModule,
        ScisModule,
        BienModule,
        AppartementsModule,
        BauxModule,
        PaiementsModule,
        ModelesCourrierModule,
        TachesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();
    requestContext = moduleRef.get(RequestContextService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Régularisation concurrence" }).returning();
    const [utilisateur] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `regularisation-concurrence-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Concurrence",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    contexte = { utilisateurId: utilisateur!.id, organisationId: organisation!.id };
    const bien = await avecContexte(() =>
      moduleRef.get(BienService).create(contexte.utilisateurId, {
        type: "maison",
        proprietaireType: "personne_physique",
        nomProprietaire: "Propriétaire Concurrence",
        adresse: "1 rue du Verrou",
        codePostal: "69001",
        ville: "Lyon"
      })
    );
    bienId = bien.id;
  });

  afterAll(async () => {
    await moduleRef?.close();
    await db?.$client.end({ timeout: 5 });
    await autre?.$client.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE IF EXISTS "${NOM_BASE}" WITH (FORCE)`);
    await admin.end();
  });

  it("deux déclenchements manuels simultanés qui se chevauchent : un seul bilan, l'autre 409, à chaque essai", async () => {
    for (let essai = 0; essai < 5; essai++) {
      const bailId = await bailActif("2025-01-01");
      const resultats = await Promise.allSettled([
        manuel(bailId, "2025-01-01", "2025-06-30"),
        manuel(bailId, "2025-06-01", "2025-12-31")
      ]);
      expect(resultats.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const refus = resultats.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(refus).toHaveLength(1);
      expect((refus[0]!.reason as Error).message).toMatch(/^Cette période chevauche le bilan déjà calculé du /);
      expect(await periodesDe(bailId)).toHaveLength(1);
    }
  });

  it("déclenchement manuel pendant qu'un autre enregistre un bilan sous le verrou du bail : attend, puis 409", async () => {
    const bailId = await bailActif("2025-01-01");
    let relacher!: () => void;
    const relache = new Promise<void>((resolve) => {
      relacher = resolve;
    });
    let signalerVerrouPris!: () => void;
    const verrouPris = new Promise<void>((resolve) => {
      signalerVerrouPris = resolve;
    });
    const transaction = autre.transaction(async (tx) => {
      await tx.select({ id: baux.id }).from(baux).where(eq(baux.id, bailId)).for("update");
      signalerVerrouPris();
      await relache;
      await tx.insert(bilanRegularisationCharges).values({
        bailId,
        periodeDebut: "2025-01-01",
        periodeFin: "2025-06-30",
        provisionsRecues: "0.00",
        chargesReelles: "0.00",
        solde: "0.00",
        sens: "equilibre",
        organisationId: contexte.organisationId
      });
    });
    await verrouPris;

    let termine = false;
    const issue: Promise<Issue> = manuel(bailId, "2025-06-01", "2025-12-31").then(
      (valeur) => {
        termine = true;
        return { ok: true, valeur };
      },
      (erreur: unknown) => {
        termine = true;
        return { ok: false, erreur };
      }
    );
    const bloque = await Promise.race([attendreUnBlocage(), issue.then(() => false)]);
    const aAttendu = bloque && !termine;
    relacher();
    await transaction;

    expect(aAttendu).toBe(true);
    expect(messageDe(await issue)).toBe(
      "Cette période chevauche le bilan déjà calculé du 01/01/2025 au 30/06/2025. Un nouveau bilan peut commencer le 01/07/2025, lendemain du dernier bilan calculé."
    );
    expect(await periodesDe(bailId)).toEqual([["2025-01-01", "2025-06-30"]]);
  });

  // Règle « pas de trou » (décision du 2026-12-02), contrôlée sous le même
  // verrou : le bilan enregistré par l'autre transaction est vu après
  // l'attente, et la période qui laisserait un trou après lui est refusée.
  it("déclenchement manuel pendant qu'un autre enregistre un bilan sous le verrou du bail : attend, puis 409 si la période laisse un trou", async () => {
    const bailId = await bailActif("2025-01-01");
    let relacher!: () => void;
    const relache = new Promise<void>((resolve) => {
      relacher = resolve;
    });
    let signalerVerrouPris!: () => void;
    const verrouPris = new Promise<void>((resolve) => {
      signalerVerrouPris = resolve;
    });
    const transaction = autre.transaction(async (tx) => {
      await tx.select({ id: baux.id }).from(baux).where(eq(baux.id, bailId)).for("update");
      signalerVerrouPris();
      await relache;
      await tx.insert(bilanRegularisationCharges).values({
        bailId,
        periodeDebut: "2025-01-01",
        periodeFin: "2025-06-30",
        provisionsRecues: "0.00",
        chargesReelles: "0.00",
        solde: "0.00",
        sens: "equilibre",
        organisationId: contexte.organisationId
      });
    });
    await verrouPris;

    let termine = false;
    const issue: Promise<Issue> = manuel(bailId, "2025-08-01", "2025-12-31").then(
      (valeur) => {
        termine = true;
        return { ok: true, valeur };
      },
      (erreur: unknown) => {
        termine = true;
        return { ok: false, erreur };
      }
    );
    const bloque = await Promise.race([attendreUnBlocage(), issue.then(() => false)]);
    const aAttendu = bloque && !termine;
    relacher();
    await transaction;

    expect(aAttendu).toBe(true);
    expect(messageDe(await issue)).toBe(
      "Cette période laisse un trou après le dernier bilan calculé (du 01/01/2025 au 30/06/2025) : un nouveau bilan doit commencer le 01/07/2025, lendemain du dernier bilan calculé."
    );
    expect(await periodesDe(bailId)).toEqual([["2025-01-01", "2025-06-30"]]);
  });

  it("déclenchement automatique et manuel simultanés sur le même bail : jamais de chevauchement", async () => {
    for (let essai = 0; essai < 5; essai++) {
      const bailId = await bailActif("2025-01-01");
      await Promise.allSettled([
        moduleRef.get(TachesJobService).genererTachesRegularisationCharges("2026-01-01"),
        manuel(bailId, "2025-06-01", "2025-12-31")
      ]);
      const periodes = await periodesDe(bailId);
      // Exactement un bilan : le job (2025-01-01 → 2025-12-31) ou le manuel
      // (2025-06-01 → 2025-12-31), selon celui qui prend le verrou en premier ;
      // l'autre ne calcule rien (job : année déjà couverte) ou reçoit 409.
      expect(periodes, JSON.stringify(periodes)).toHaveLength(1);
      for (let i = 1; i < periodes.length; i++) {
        expect(periodes[i]![0]! > periodes[i - 1]![1]!, JSON.stringify(periodes)).toBe(true);
      }
    }
  });
});
