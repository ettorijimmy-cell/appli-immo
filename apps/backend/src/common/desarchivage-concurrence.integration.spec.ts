import { randomBytes, randomUUID } from "crypto";
import path from "path";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import { appartements, bien, createDbClient, DEFAULT_DEV_DATABASE_URL, organisations, scis, utilisateurs, type Database } from "db";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { UsersModule } from "../users/users.module";
import { CommonModule } from "./common.module";
import { RequestContextService } from "./request-context";

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 });

// Commit 10 des petites suites (désarchivage), en VRAI parallèle :
// - deux désarchivages de la même fiche : l'UPDATE conditionnel
//   (`archived_at IS NOT NULL`) n'en laisse passer qu'un, l'autre reçoit
//   409 « Cette fiche n'est pas archivée. » ;
// - désarchivage d'un enfant pendant l'archivage de son parent : le parent
//   est relu en FOR KEY SHARE par le désarchivage, verrouillé en FOR UPDATE par
//   l'archivage (qui compte les enfants non archivés). Jamais les deux :
//   soit l'enfant est désarchivé et l'archivage du parent est refusé, soit
//   le parent est archivé et le désarchivage refusé.
// Base dédiée sur le serveur jetable (ignorée contre la base de dev).
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";
const NOM_BASE = `appli_immo_desarchivage_${randomBytes(6).toString("hex")}`;
const DOSSIER_MIGRATIONS = path.resolve(__dirname, "../../../../packages/db/migrations");
const NON_ARCHIVEE = "Cette fiche n'est pas archivée.";

describe.skipIf(!SERVEUR_JETABLE)("Désarchivage en vrai parallèle (base dédiée)", () => {
  const admin = createDbClient(URL_SERVEUR.toString()).$client;
  let db: Database;
  let moduleRef: TestingModule;
  let requestContext: RequestContextService;
  let contexte: { utilisateurId: string; organisationId: string };

  const avecContexte = <T>(fn: () => Promise<T>): Promise<T> => requestContext.executerAvecContexte(contexte, fn);
  const motif = (r: PromiseSettledResult<unknown>) => (r.status === "rejected" ? String((r.reason as Error).message) : "ok");

  async function bienAvecAppartementArchive(sciId?: string) {
    return avecContexte(async () => {
      const b = await moduleRef.get(BienService).create(contexte.utilisateurId, {
        type: "maison",
        ...(sciId
          ? { proprietaireType: "sci" as const, sciId }
          : { proprietaireType: "personne_physique" as const, nomProprietaire: "Propriétaire Concurrence" }),
        nom: "Maison du Verrou",
        adresse: "1 rue du Verrou",
        codePostal: "69001",
        ville: "Lyon"
      });
      const a = await moduleRef.get(AppartementsService).create({
        bienId: b.id,
        numero: `D-${randomUUID().slice(0, 6)}`,
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      await moduleRef.get(AppartementsService).archive(a.id);
      return { bienId: b.id, appartementId: a.id };
    });
  }

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${NOM_BASE}"`);
    const urlBase = new URL(URL_SERVEUR.toString());
    urlBase.pathname = `/${NOM_BASE}`;
    db = createDbClient(urlBase.toString());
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
        AppartementsModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();
    requestContext = moduleRef.get(RequestContextService);
    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Désarchivage concurrence" }).returning();
    const [utilisateur] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `desarchivage-concurrence-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Concurrence",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    contexte = { utilisateurId: utilisateur!.id, organisationId: organisation!.id };
  });

  afterAll(async () => {
    await moduleRef?.close();
    await db?.$client.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE IF EXISTS "${NOM_BASE}" WITH (FORCE)`);
    await admin.end();
  });

  it("deux désarchivages simultanés de la même fiche : un seul passe, l'autre 409, à chaque essai", async () => {
    for (let essai = 0; essai < 5; essai++) {
      const { appartementId } = await bienAvecAppartementArchive();
      const resultats = await Promise.allSettled([
        avecContexte(() => moduleRef.get(AppartementsService).desarchiver(appartementId)),
        avecContexte(() => moduleRef.get(AppartementsService).desarchiver(appartementId))
      ]);
      expect(resultats.filter((r) => r.status === "fulfilled"), JSON.stringify(resultats.map(motif))).toHaveLength(1);
      expect(resultats.map(motif).filter((m) => m !== "ok")).toEqual([NON_ARCHIVEE]);
      const [ligne] = await db.select().from(appartements).where(eq(appartements.id, appartementId));
      expect(ligne).toMatchObject({ archivedAt: null, statut: "vacant" });
    }
  });

  it("désarchivage d'un appartement pendant l'archivage de son bien : jamais les deux, à chaque essai", async () => {
    for (let essai = 0; essai < 8; essai++) {
      const { bienId, appartementId } = await bienAvecAppartementArchive();
      const [desarchivage, archivage] = await Promise.allSettled([
        avecContexte(() => moduleRef.get(AppartementsService).desarchiver(appartementId)),
        avecContexte(() => moduleRef.get(BienService).archive(bienId))
      ]);
      const [b] = await db.select().from(bien).where(eq(bien.id, bienId));
      const [a] = await db.select().from(appartements).where(eq(appartements.id, appartementId));
      const issues = JSON.stringify([motif(desarchivage!), motif(archivage!)]);
      if (desarchivage!.status === "fulfilled") {
        expect(archivage!.status, issues).toBe("rejected");
        expect(motif(archivage!)).toBe("Archivez d'abord l'appartement de ce bien.");
        expect(b!.archivedAt).toBeNull();
        expect(a!.archivedAt).toBeNull();
      } else {
        expect(archivage!.status, issues).toBe("fulfilled");
        expect(motif(desarchivage!)).toBe("Le bien « Maison du Verrou » est archivé : désarchivez-le d'abord.");
        expect(b!.archivedAt).not.toBeNull();
        expect(a!.archivedAt).not.toBeNull();
      }
    }
  });

  it("désarchivage d'un bien pendant l'archivage de sa SCI : jamais les deux, à chaque essai", async () => {
    for (let essai = 0; essai < 8; essai++) {
      const sciId = await avecContexte(
        async () =>
          (
            await moduleRef.get(ScisService).create(contexte.utilisateurId, {
              nom: "SCI du Verrou",
              regimeFiscal: "IR",
              adresse: "1 rue du Verrou",
              codePostal: "69001",
              ville: "Lyon"
            })
          ).id
      );
      const { bienId } = await bienAvecAppartementArchive(sciId);
      await avecContexte(() => moduleRef.get(BienService).archive(bienId));
      const [desarchivage, archivage] = await Promise.allSettled([
        avecContexte(() => moduleRef.get(BienService).desarchiver(bienId)),
        avecContexte(() => moduleRef.get(ScisService).archive(sciId))
      ]);
      const [s] = await db.select().from(scis).where(eq(scis.id, sciId));
      const [b] = await db.select().from(bien).where(eq(bien.id, bienId));
      const issues = JSON.stringify([motif(desarchivage!), motif(archivage!)]);
      if (desarchivage!.status === "fulfilled") {
        expect(archivage!.status, issues).toBe("rejected");
        expect(motif(archivage!)).toBe("Archivez d'abord le bien de cette SCI.");
        expect(s!.archivedAt).toBeNull();
        expect(b!.archivedAt).toBeNull();
      } else {
        expect(archivage!.status, issues).toBe("fulfilled");
        expect(motif(desarchivage!)).toBe("La SCI « SCI du Verrou » est archivée : désarchivez-la d'abord.");
        expect(s!.archivedAt).not.toBeNull();
      }
    }
  });
});
