import { randomBytes, randomUUID } from "crypto";
import path from "path";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import { bailSortie, baux, createDbClient, DEFAULT_DEV_DATABASE_URL, organisations, paiements, utilisateurs, versements, type Database } from "db";
import { and, eq } from "drizzle-orm";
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
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";
import { BauxModule } from "./baux.module";
import { BauxService } from "./baux.service";
import type { EnregistrerSortieDto } from "./dto/sortie-locataire.dto";
import { SortieLocataireService } from "./sortie-locataire.service";

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 });

// Sortie du locataire (petites suites, commit 11), en VRAI parallèle :
// l'enregistrement prend le verrou du bail (SELECT … FOR UPDATE, le même
// que la résiliation, le préavis et les remboursements), puis lit sous ce
// verrou la ligne active et le dépôt réellement reçu. Base dédiée sur le
// serveur jetable (ignorée contre la base de dev), comme
// preavis-reparation-concurrence.integration.spec.ts.
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";
const NOM_BASE = `appli_immo_sortie_${randomBytes(6).toString("hex")}`;
const DOSSIER_MIGRATIONS = path.resolve(__dirname, "../../../../packages/db/migrations");

type Issue = { ok: true; valeur: unknown } | { ok: false; erreur: unknown };

describe.skipIf(!SERVEUR_JETABLE)("Sortie du locataire : saisies simultanées (base dédiée)", () => {
  const admin = createDbClient(URL_SERVEUR.toString()).$client;
  let db: Database;
  let autre: Database;
  let moduleRef: TestingModule;
  let requestContext: RequestContextService;
  let contexte: { utilisateurId: string; organisationId: string };
  let bienId: string;

  const avecContexte = <T>(fn: () => Promise<T>): Promise<T> => requestContext.executerAvecContexte(contexte, fn);
  const remise: EnregistrerSortieDto = { dateRemiseCles: "2025-02-28", modeRemiseCles: "main_propre" };
  const enregistrer = (bailId: string, dto: EnregistrerSortieDto) =>
    avecContexte(() => moduleRef.get(SortieLocataireService).enregistrer(bailId, dto));

  // Bail résilié au 31/01/2025, dépôt de 1 000 € encaissé : dates passées,
  // quel que soit le jour où le test tourne (aucune date simulée ici).
  async function bailResilie(): Promise<{ bailId: string; depotId: string }> {
    return avecContexte(async () => {
      const appartement = await moduleRef.get(AppartementsService).create({
        bienId,
        numero: `S-${randomUUID().slice(0, 6)}`,
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      const bail = await moduleRef.get(BauxService).create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut: "2024-01-01",
        // Loyer porté à 1000.00 (700.00 avant) : dépôt de 1000.00 dans le
        // plafond légal d'un bail vide (art. 22, lot A du 2026-12-11).
        loyerMensuel: "1000.00",
        depotGarantie: "1000.00",
        jourEcheance: 1
      });
      await moduleRef.get(BauxService).activer(bail.id);
      const [depot] = await db
        .select()
        .from(paiements)
        .where(and(eq(paiements.bailId, bail.id), eq(paiements.type, "depot_garantie")));
      await moduleRef.get(VersementsService).ajouter({ paiementId: depot!.id, montant: "1000.00", mode: "virement", dateVersement: "2024-01-01" });
      await moduleRef.get(BauxService).resilier(bail.id, { dateFin: "2025-01-31" });
      return { bailId: bail.id, depotId: depot!.id };
    });
  }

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
        VersementsModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();
    requestContext = moduleRef.get(RequestContextService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Sortie concurrence" }).returning();
    const [utilisateur] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `sortie-concurrence-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Concurrence",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    contexte = { utilisateurId: utilisateur!.id, organisationId: organisation!.id };
    const bien = await avecContexte(() =>
      moduleRef.get(BienService).create(contexte.utilisateurId, {
        type: "immeuble",
        proprietaireType: "personne_physique",
        nomProprietaire: "Propriétaire Concurrence",
        nom: "Immeuble Concurrence",
        adresse: "1 rue du Verrou",
        codePostal: "69001",
        ville: "Lyon",
        typeHabitat: "collectif",
        regimeJuridique: "copropriete"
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

  it("deux enregistrements simultanés sur le même bail : un seul aboutit, l'autre 409, une seule ligne active (à chaque essai)", async () => {
    for (let essai = 0; essai < 5; essai++) {
      const { bailId } = await bailResilie();
      const resultats = await Promise.allSettled([enregistrer(bailId, remise), enregistrer(bailId, { ...remise, modeRemiseCles: "lrar" })]);
      const reussis = resultats.filter((resultat) => resultat.status === "fulfilled");
      const refuses = resultats.filter((resultat): resultat is PromiseRejectedResult => resultat.status === "rejected");
      expect(reussis).toHaveLength(1);
      expect(refuses).toHaveLength(1);
      expect(String(refuses[0]!.reason)).toMatch(
        /Une sortie du locataire est déjà enregistrée pour ce bail : modifiez-la\.|Une autre sortie du locataire vient d'être enregistrée pour ce bail : rechargez la fiche\./
      );
      const lignes = await db.select().from(bailSortie).where(eq(bailSortie.bailId, bailId));
      expect(lignes).toHaveLength(1);
      expect(lignes[0]!.archivedAt).toBeNull();
    }
  });

  it("provision contrôlée sur le dépôt reçu lu SOUS le verrou du bail : versement annulé pendant l'attente → 400, rien n'est écrit", async () => {
    const { bailId, depotId } = await bailResilie();
    let relacher!: () => void;
    const relache = new Promise<void>((resolve) => {
      relacher = resolve;
    });
    let signalerVerrouPris!: () => void;
    const verrouPris = new Promise<void>((resolve) => {
      signalerVerrouPris = resolve;
    });
    // Une autre transaction tient le verrou du bail et annule le versement
    // du dépôt (le reçu tombe à 0 €) avant de relâcher.
    const transaction = autre.transaction(async (tx) => {
      await tx.select({ id: baux.id }).from(baux).where(eq(baux.id, bailId)).for("update");
      signalerVerrouPris();
      await relache;
      await tx.update(versements).set({ archivedAt: new Date() }).where(eq(versements.paiementId, depotId));
    });
    await verrouPris;

    let termine = false;
    const issue: Promise<Issue> = enregistrer(bailId, { ...remise, provisionConservee: "200.00" }).then(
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
      "La provision conservée (200,00 €) dépasse 20 % du dépôt réellement reçu : 0,00 € au plus (loi n° 89-462, art. 22)."
    );
    expect(await db.select().from(bailSortie).where(eq(bailSortie.bailId, bailId))).toHaveLength(0);
  });
});
