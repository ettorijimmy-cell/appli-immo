import { randomBytes, randomUUID } from "crypto";
import path from "path";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  bailPreavis,
  baux,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  organisations,
  paiements,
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
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CommonModule } from "../common/common.module";
import { RequestContextService } from "../common/request-context";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { PaiementsModule } from "../paiements/paiements.module";
import { ScisModule } from "../scis/scis.module";
import { UsersModule } from "../users/users.module";
import { BauxModule } from "./baux.module";
import { BauxService } from "./baux.service";
import type { DeclarerPreavisDto } from "./dto/declarer-preavis.dto";
import type { ReparerPreavisDto } from "./dto/reparer-preavis.dto";
import { PreavisService } from "./preavis.service";

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 });

// Réparation des préavis incohérents (commit 9 des petites suites), en VRAI
// parallèle : la réparation prend le verrou du bail (SELECT … FOR UPDATE,
// le même que la résiliation, le préavis et le job) et reclasse le bail
// sous ce verrou. Une action qui tient le verrou et change la situation
// fait donc attendre la réparation, qui voit ensuite la nouvelle situation
// (409 « La situation du préavis a changé »). Base dédiée sur le serveur
// jetable, comme regularisation-concurrence.integration.spec.ts (ignorée
// contre la base de dev).
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";
const NOM_BASE = `appli_immo_reparation_preavis_${randomBytes(6).toString("hex")}`;
const DOSSIER_MIGRATIONS = path.resolve(__dirname, "../../../../packages/db/migrations");

type Issue = { ok: true; valeur: unknown } | { ok: false; erreur: unknown };

describe.skipIf(!SERVEUR_JETABLE)("Préavis : réparation pendant une autre action sur le bail (base dédiée)", () => {
  const admin = createDbClient(URL_SERVEUR.toString()).$client;
  let db: Database;
  let autre: Database;
  let moduleRef: TestingModule;
  let requestContext: RequestContextService;
  let contexte: { utilisateurId: string; organisationId: string };
  let bienId: string;

  const avecContexte = <T>(fn: () => Promise<T>): Promise<T> => requestContext.executerAvecContexte(contexte, fn);

  // Congé reçu le 15/01/2025, fin le 15/04/2025 : dates passées, quel que
  // soit le jour où le test tourne (aucune date simulée ici).
  const conge: DeclarerPreavisDto = {
    auteur: "locataire",
    dateReception: "2025-01-15",
    modeRemise: "lrar",
    dureeMois: 3,
    motifReduit: null,
    dateFin: "2025-04-15"
  };

  async function bailEnPreavis(): Promise<string> {
    return avecContexte(async () => {
      const appartement = await moduleRef.get(AppartementsService).create({
        bienId,
        numero: `P-${randomUUID().slice(0, 6)}`,
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      const bail = await moduleRef.get(BauxService).create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut: "2025-01-01",
        loyerMensuel: "700.00",
        jourEcheance: 1
      });
      await moduleRef.get(BauxService).activer(bail.id);
      await moduleRef.get(PreavisService).declarer(bail.id, conge);
      return bail.id;
    });
  }

  function moisDeMai2025AuMoisPrecedent(): string[] {
    const maintenant = new Date();
    const courant = maintenant.getFullYear() * 12 + maintenant.getMonth();
    const dates: string[] = [];
    for (let m = 2025 * 12 + 4; m < courant; m++) {
      dates.push(`${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}-01`);
    }
    return dates;
  }

  const reparer = (bailId: string, dto: ReparerPreavisDto) => avecContexte(() => moduleRef.get(PreavisService).reparer(bailId, dto));
  const lignesDe = (bailId: string) => db.select().from(bailPreavis).where(eq(bailPreavis.bailId, bailId));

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
        PaiementsModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();
    requestContext = moduleRef.get(RequestContextService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Réparation concurrence" }).returning();
    const [utilisateur] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `reparation-concurrence-${randomUUID()}@example.com`,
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

  it("réparation pendant qu'une autre transaction tient le verrou du bail et réaligne les dates : attend, puis 409, rien n'est écrit", async () => {
    const bailId = await bailEnPreavis();
    await db.update(baux).set({ dateFin: "2025-04-30" }).where(eq(baux.id, bailId));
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
      await tx.update(baux).set({ dateFin: "2025-04-15" }).where(eq(baux.id, bailId));
    });
    await verrouPris;

    let termine = false;
    const issue: Promise<Issue> = reparer(bailId, {
      forme: "date_fin_divergente",
      choix: "date_du_bail",
      dateFinBailVue: "2025-04-30",
      dateFinPreavisVue: "2025-04-15",
      echeancesACreerVues: []
    }).then(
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
    expect(messageDe(await issue)).toBe("La situation du préavis a changé : rechargez la fiche.");
    const lignes = await lignesDe(bailId);
    expect(lignes).toHaveLength(1);
    expect(lignes[0]).toMatchObject({ archivedAt: null, dateFin: "2025-04-15" });
  });

  // Réparation d'abord : ligne close « annule », puis résiliation. Résiliation
  // d'abord : la date de fin du bail n'est plus celle vue à l'écran (vide),
  // la réparation répond 409 et la ligne reste ouverte (à réparer de nouveau,
  // motif « resilie »). Jamais deux clôtures, jamais d'écriture à moitié.
  it("réparation (clore un préavis resté ouvert) et résiliation simultanées : résiliation toujours faite, réparation faite ou 409, à chaque essai", async () => {
    for (let essai = 0; essai < 5; essai++) {
      const bailId = await bailEnPreavis();
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      // Ce test tourne à la vraie date du jour : sans les mois de mai 2025
      // au mois précédent, le recul de la clôture en créerait plus de 12 et
      // serait refusé par le plafond (décision Q4). Avec eux, il ne reste
      // que le mois courant à créer, quelle que soit la date.
      await db.insert(paiements).values(moisDeMai2025AuMoisPrecedent().map((dateEcheance) => ({
        bailId,
        type: "loyer" as const,
        montant: "700.00",
        loyerHorsCharges: "700.00",
        charges: "0.00",
        dateEcheance
      })));
      // Échéances listées par la confirmation (bail actif : réalignement
      // comme une annulation, décision Q1).
      const { echeancesACreer } = await avecContexte(() =>
        moduleRef.get(PreavisService).apercuReparation(bailId, { choix: "clore_preavis" })
      );

      const resultats = await Promise.allSettled([
        reparer(bailId, {
          forme: "preavis_actif_hors_preavis",
          choix: "clore_preavis",
          dateFinBailVue: null,
          dateFinPreavisVue: "2025-04-15",
          echeancesACreerVues: echeancesACreer.map(({ dateEcheance, montant }) => ({ dateEcheance, montant }))
        }),
        avecContexte(() => moduleRef.get(BauxService).resilier(bailId, { dateFin: "2025-03-31" }))
      ]);

      const [reparation, resiliation] = resultats;
      expect(resiliation!.status, String((resiliation as PromiseRejectedResult).reason)).toBe("fulfilled");
      const lignes = await lignesDe(bailId);
      expect(lignes).toHaveLength(1);
      if (reparation!.status === "fulfilled") {
        expect(lignes[0]).toMatchObject({ motifFin: "annule" });
        expect(lignes[0]!.archivedAt).not.toBeNull();
      } else {
        expect(String(reparation!.reason)).toContain("La situation du préavis a changé : rechargez la fiche.");
        expect(lignes[0]).toMatchObject({ archivedAt: null, motifFin: null });
      }
      const [bail] = await db.select().from(baux).where(eq(baux.id, bailId));
      expect(bail).toMatchObject({ statut: "resilie", dateFin: "2025-03-31" });
    }
  });
});
