import { randomBytes, randomUUID } from "crypto";
import path from "path";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  candidat,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  documents,
  locataires,
  organisations,
  utilisateurs,
  type Database
} from "db";
import { and, count, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { CommonModule } from "../common/common.module";
import { RequestContextService } from "../common/request-context";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { UsersModule } from "../users/users.module";
import { CandidatsModule } from "./candidats.module";
import { CandidatsService } from "./candidats.service";

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 });

// Défaut X2 de l'audit du 2026-12-14 (lot 1a) : la conversion d'un candidat
// en locataire tient en une transaction, candidat verrouillé (FOR UPDATE)
// et relu, UPDATE final conditionnel. En VRAI parallèle :
// - deux conversions simultanées : un seul locataire créé, l'autre appel
//   reçoit 409 « déjà converti » sans rien écrire ;
// - le candidat archivé par une autre connexion pendant que la conversion
//   attend son verrou : 409 « archivé », aucun locataire, documents
//   inchangés.
// Base dédiée sur le serveur jetable (ignorée contre la base de dev).
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";
const NOM_BASE = `appli_immo_conversion_${randomBytes(6).toString("hex")}`;
const DOSSIER_MIGRATIONS = path.resolve(__dirname, "../../../../packages/db/migrations");
const DEJA_CONVERTI = "Ce candidat a déjà été converti en locataire.";
const ARCHIVE = "Ce candidat est archivé : il ne peut plus être converti en locataire.";

describe.skipIf(!SERVEUR_JETABLE)("Conversion d'un candidat en locataire en vrai parallèle (base dédiée)", () => {
  const admin = createDbClient(URL_SERVEUR.toString()).$client;
  let db: Database;
  let autre: Database;
  let moduleRef: TestingModule;
  let requestContext: RequestContextService;
  let contexte: { utilisateurId: string; organisationId: string };

  const avecContexte = <T>(fn: () => Promise<T>): Promise<T> => requestContext.executerAvecContexte(contexte, fn);
  const motif = (r: PromiseSettledResult<unknown>) => (r.status === "rejected" ? String((r.reason as Error).message) : "ok");

  // Candidat au nom unique, avec un document du candidat lui-même.
  async function candidatAvecDocument() {
    const nom = `Conv-${randomUUID().slice(0, 8)}`;
    const cree = await avecContexte(() => moduleRef.get(CandidatsService).create(contexte.utilisateurId, { nom, prenom: "Alix" }));
    const [document] = await db
      .insert(documents)
      .values({
        entiteType: "candidat",
        entiteId: cree.id,
        candidatRole: "candidat",
        categorie: "piece_identite",
        nomFichier: "piece.pdf",
        cheminStockage: `test/${randomUUID()}.pdf`,
        mimeType: "application/pdf",
        tailleOctets: 7
      })
      .returning();
    return { candidatId: cree.id, nom, documentId: document!.id };
  }

  async function locatairesNommes(nom: string): Promise<number> {
    const [ligne] = await db
      .select({ n: count() })
      .from(locataires)
      .where(and(eq(locataires.nom, nom), eq(locataires.organisationId, contexte.organisationId)));
    return ligne?.n ?? 0;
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
        CandidatsModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();
    requestContext = moduleRef.get(RequestContextService);
    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Conversion concurrence" }).returning();
    const [utilisateur] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `conversion-concurrence-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Conversion",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    contexte = { utilisateurId: utilisateur!.id, organisationId: organisation!.id };
  });

  afterAll(async () => {
    await moduleRef?.close();
    await autre?.$client.end({ timeout: 5 });
    await db?.$client.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE IF EXISTS "${NOM_BASE}" WITH (FORCE)`);
    await admin.end();
  });

  it("deux conversions simultanées : un seul locataire, l'autre appel 409 « déjà converti », à chaque essai", async () => {
    for (let essai = 0; essai < 5; essai++) {
      const { candidatId, nom, documentId } = await candidatAvecDocument();
      const resultats = await Promise.allSettled([
        avecContexte(() => moduleRef.get(CandidatsService).convertirEnLocataire(contexte.utilisateurId, candidatId)),
        avecContexte(() => moduleRef.get(CandidatsService).convertirEnLocataire(contexte.utilisateurId, candidatId))
      ]);
      const issues = JSON.stringify(resultats.map(motif));
      expect(resultats.filter((r) => r.status === "fulfilled"), issues).toHaveLength(1);
      expect(resultats.map(motif).filter((m) => m !== "ok")).toEqual([DEJA_CONVERTI]);
      expect(await locatairesNommes(nom)).toBe(1);

      const reussite = resultats.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<{
        locataire: { id: string };
        candidat: { statut: string; version: number };
      }>;
      expect(reussite.value.candidat.statut).toBe("converti");
      const [doc] = await db.select().from(documents).where(eq(documents.id, documentId));
      expect(doc).toMatchObject({ entiteType: "locataire", entiteId: reussite.value.locataire.id, candidatRole: null, version: 2 });
    }
  });

  it("candidat archivé par une autre connexion pendant que la conversion attend : 409 « archivé », rien d'écrit", async () => {
    const { candidatId, nom, documentId } = await candidatAvecDocument();

    let relacher!: () => void;
    const relache = new Promise<void>((resolve) => {
      relacher = resolve;
    });
    let signalerVerrouPris!: () => void;
    const verrouPris = new Promise<void>((resolve) => {
      signalerVerrouPris = resolve;
    });
    const transaction = autre.transaction(async (tx) => {
      await tx.select({ id: candidat.id }).from(candidat).where(eq(candidat.id, candidatId)).for("update");
      signalerVerrouPris();
      await relache;
      await tx.update(candidat).set({ archivedAt: new Date() }).where(eq(candidat.id, candidatId));
    });
    await verrouPris;

    const conversion = avecContexte(() => moduleRef.get(CandidatsService).convertirEnLocataire(contexte.utilisateurId, candidatId)).then(
      () => "ok",
      (erreur: unknown) => String((erreur as Error).message)
    );
    const aAttendu = await Promise.race([attendreUnBlocage(), conversion.then(() => false)]);
    relacher();
    await transaction;

    expect(aAttendu).toBe(true);
    expect(await conversion).toBe(ARCHIVE);
    expect(await locatairesNommes(nom)).toBe(0);
    const [ligne] = await db.select().from(candidat).where(eq(candidat.id, candidatId));
    expect(ligne!.statut).not.toBe("converti");
    const [doc] = await db.select().from(documents).where(eq(documents.id, documentId));
    expect(doc).toMatchObject({ entiteType: "candidat", entiteId: candidatId, candidatRole: "candidat", version: 1 });
  });
});
