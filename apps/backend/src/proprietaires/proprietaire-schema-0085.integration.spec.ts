import { readdirSync, readFileSync } from "fs";
import path from "path";
import { bien, createDbClient, DEFAULT_DEV_DATABASE_URL, organisations, proprietaire, type Database } from "db";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";

// Migration 0085 (fiche propriétaire, C6) : reprise des biens en nom propre
// et contrainte de cohérence, vérifiées sans passer par les services.

const DOSSIER_MIGRATIONS = path.join(__dirname, "..", "..", "..", "..", "packages", "db", "migrations");

// Instructions de reprise lues dans le vrai fichier de migration : de
// l'INSERT jusqu'à la fin (contrainte comprise).
function instructionsDeReprise(): string[] {
  const fichier = readdirSync(DOSSIER_MIGRATIONS).find((nom) => nom.startsWith("0085_") && nom.endsWith(".sql"));
  if (!fichier) throw new Error("Migration 0085 introuvable");
  const instructions = readFileSync(path.join(DOSSIER_MIGRATIONS, fichier), "utf8").split("--> statement-breakpoint");
  const debut = instructions.findIndex((instruction) => instruction.includes('INSERT INTO "proprietaire"'));
  expect(debut).toBeGreaterThan(0);
  return instructions.slice(debut);
}

describe("Migration 0085 — proprietaire (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);
  let db: Database;
  let orgA: string;
  let orgB: string;

  async function creerOrganisation(nom: string): Promise<string> {
    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom }).returning();
    return organisation!.id;
  }

  beforeEach(async () => {
    db = await begin();
    orgA = await creerOrganisation("Organisation migration 0085 A");
    orgB = await creerOrganisation("Organisation migration 0085 B");
  });

  afterEach(async () => {
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  it("reprise : une fiche par organisation et nom exact, biens archivés compris, SCI ignorées", async () => {
    // Tables temporaires de même nom, trouvées avant celles du schéma
    // public : l'état d'avant la migration est rejoué sans verrouiller les
    // vraies tables (d'autres fichiers de test tournent en même temps).
    await db.execute(sql`CREATE TEMP TABLE "proprietaire" (LIKE public.proprietaire INCLUDING DEFAULTS) ON COMMIT DROP`);
    await db.execute(sql`CREATE TEMP TABLE "bien" (LIKE public.bien INCLUDING DEFAULTS) ON COMMIT DROP`);
    const inserer = (organisationId: string, adresse: string, nom: string | null, archive = false) =>
      db.execute(sql`
        INSERT INTO "bien" (id, organisation_id, type, proprietaire_type, sci_id, nom_proprietaire, adresse, code_postal, ville, archived_at)
        VALUES (gen_random_uuid(), ${organisationId}, 'maison', ${nom === null ? "sci" : "personne_physique"},
          ${nom === null ? sql`gen_random_uuid()` : sql`NULL`}, ${nom}, ${adresse}, '75001', 'Paris',
          ${archive ? sql`now()` : sql`NULL`})`);
    await inserer(orgA, "A1", "Jean Exemple");
    await inserer(orgA, "A2", "Jean Exemple", true);
    await inserer(orgA, "A3", "Léa Autre");
    await inserer(orgA, "A4", null);
    await inserer(orgB, "B1", "Jean Exemple");

    for (const instruction of instructionsDeReprise()) {
      await db.execute(sql.raw(instruction));
    }

    const biens = await db.execute<{ adresse: string; nom: string | null; fiche: string | null; meme_organisation: boolean | null }>(sql`
      SELECT b.adresse, p.nom, b.proprietaire_id AS fiche, p.organisation_id = b.organisation_id AS meme_organisation
      FROM "bien" b LEFT JOIN "proprietaire" p ON p.id = b.proprietaire_id ORDER BY b.adresse`);
    const parAdresse = new Map(biens.map((ligne) => [ligne.adresse, ligne]));
    expect(parAdresse.get("A1")).toMatchObject({ nom: "Jean Exemple", meme_organisation: true });
    expect(parAdresse.get("A2")!.fiche).toBe(parAdresse.get("A1")!.fiche);
    expect(parAdresse.get("A3")).toMatchObject({ nom: "Léa Autre", meme_organisation: true });
    expect(parAdresse.get("A4")!.fiche).toBeNull();
    expect(parAdresse.get("B1")).toMatchObject({ nom: "Jean Exemple", meme_organisation: true });
    expect(parAdresse.get("B1")!.fiche).not.toBe(parAdresse.get("A1")!.fiche);

    const fiches = await db.execute<Record<string, unknown>>(sql`
      SELECT id::text, prenom, adresse, code_postal, ville, email, telephone, statut::text, archived_at, version,
        ((('x' || substr(replace(id::text, '-', ''), 1, 12))::bit(48)::bigint) / 1000.0
          BETWEEN extract(epoch FROM now()) - 5 AND extract(epoch FROM clock_timestamp()) + 5) AS date_dans_id
      FROM "proprietaire"`);
    expect(fiches).toHaveLength(3);
    for (const fiche of fiches) {
      // UUID v7 : version 7, variante 10, date du jour dans les 48 premiers bits.
      expect(fiche["id"]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(fiche).toMatchObject({
        prenom: null,
        adresse: null,
        code_postal: null,
        ville: null,
        email: null,
        telephone: null,
        statut: "actif",
        archived_at: null,
        version: 1,
        date_dans_id: true
      });
    }
  });

  it("aucun bien en nom propre : aucune fiche, la contrainte se pose", async () => {
    await db.execute(sql`CREATE TEMP TABLE "proprietaire" (LIKE public.proprietaire INCLUDING DEFAULTS) ON COMMIT DROP`);
    await db.execute(sql`CREATE TEMP TABLE "bien" (LIKE public.bien INCLUDING DEFAULTS) ON COMMIT DROP`);
    for (const instruction of instructionsDeReprise()) {
      await db.execute(sql.raw(instruction));
    }
    expect(await db.execute(sql`SELECT 1 FROM "proprietaire"`)).toHaveLength(0);
  });

  it("bien_proprietaire_coherent : fiche exigée en nom propre", async () => {
    const valeurs = {
      organisationId: orgA,
      type: "maison" as const,
      proprietaireType: "personne_physique" as const,
      nomProprietaire: "Jean Exemple",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    };
    await expect(db.transaction((tx) => tx.insert(bien).values(valeurs))).rejects.toThrow(/bien_proprietaire_coherent/);

    const [fiche] = await db.insert(proprietaire).values({ organisationId: orgA, nom: "Jean Exemple" }).returning();
    const [cree] = await db.insert(bien).values({ ...valeurs, proprietaireId: fiche!.id }).returning();
    const [relu] = await db.select().from(bien).where(eq(bien.id, cree!.id));
    expect(relu!.proprietaireId).toBe(fiche!.id);
  });
});
