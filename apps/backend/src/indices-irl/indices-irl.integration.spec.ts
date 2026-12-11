import { createDbClient, DEFAULT_DEV_DATABASE_URL, indicesIrl, type Database } from "db";
import { and, eq, gte } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { IndicesIrlService, URL_INSEE_IRL } from "./indices-irl.service";

// Historique des indices IRL (lot B1 du 2026-12-11). L'INSEE est un
// service externe : `fetch` est remplacé par une réponse de fixture, aucun
// appel réseau. Années 9990-9991, hors de toute valeur réelle déjà en base
// de dev (contrainte d'unicité (annee, trimestre) partagée).
function reponseInsee(observations: { periode: string; valeur: string; dateJo?: string }[]): string {
  const obs = observations
    .map((o) => `<Obs TIME_PERIOD="${o.periode}" OBS_VALUE="${o.valeur}" OBS_STATUS="A"${o.dateJo ? ` DATE_JO="${o.dateJo}"` : ""}/>`)
    .join("");
  return `<?xml version='1.0' encoding='UTF-8'?><message:StructureSpecificData><message:DataSet><Series IDBANK="001515333">${obs}</Series></message:DataSet></message:StructureSpecificData>`;
}

describe("IndicesIrlService.synchroniser — historique (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);
  let db: Database;
  let service: IndicesIrlService;
  const urlsAppelees: string[] = [];

  function simulerInsee(xml: string) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urlsAppelees.push(url);
        return new Response(xml, { status: 200 });
      })
    );
  }

  async function indicesDeTest() {
    return db
      .select({ annee: indicesIrl.annee, trimestre: indicesIrl.trimestre, valeur: indicesIrl.valeur })
      .from(indicesIrl)
      .where(and(gte(indicesIrl.annee, 9990)))
      .orderBy(indicesIrl.annee, indicesIrl.trimestre);
  }

  beforeEach(async () => {
    db = await begin();
    service = new IndicesIrlService(db);
    urlsAppelees.length = 0;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  it("insère tous les trimestres reçus, puis seulement les nouveaux ; une valeur connue n'est jamais réécrite", async () => {
    simulerInsee(
      reponseInsee([
        { periode: "9991-Q1", valeur: "150.10" },
        { periode: "9990-Q4", valeur: "149.80" },
        { periode: "9990-Q1", valeur: "145.00" }
      ])
    );
    expect(await service.synchroniser()).toBe(3);
    expect(urlsAppelees).toEqual([URL_INSEE_IRL]);
    expect(await indicesDeTest()).toEqual([
      { annee: 9990, trimestre: 1, valeur: "145.00" },
      { annee: 9990, trimestre: 4, valeur: "149.80" },
      { annee: 9991, trimestre: 1, valeur: "150.10" }
    ]);

    // Passage suivant : un nouveau trimestre, et une valeur différente pour
    // un trimestre connu (jamais réécrite).
    simulerInsee(
      reponseInsee([
        { periode: "9991-Q2", valeur: "151.00" },
        { periode: "9991-Q1", valeur: "999.99" }
      ])
    );
    expect(await service.synchroniser()).toBe(1);
    const apres = await indicesDeTest();
    expect(apres).toHaveLength(4);
    expect(apres.find((l) => l.annee === 9991 && l.trimestre === 1)?.valeur).toBe("150.10");
  });

  it("date de publication : complétée sur une ligne existante sans date, jamais réécrite ; valeur jamais réécrite ; vérification datée", async () => {
    // Ligne antérieure à la migration 0081 : ni date de publication ni
    // vérification.
    await db.insert(indicesIrl).values({ annee: 9990, trimestre: 2, valeur: "146.00" });
    const avant = new Date();

    simulerInsee(
      reponseInsee([
        { periode: "9990-Q3", valeur: "147.00", dateJo: "9990-10-15" },
        { periode: "9990-Q2", valeur: "999.99", dateJo: "9990-07-12" }
      ])
    );
    expect(await service.synchroniser()).toBe(1);

    const lignes = await db
      .select()
      .from(indicesIrl)
      .where(gte(indicesIrl.annee, 9990))
      .orderBy(indicesIrl.trimestre);
    expect(lignes.map((l) => [l.trimestre, l.valeur, l.datePublication])).toEqual([
      [2, "146.00", "9990-07-12"],
      [3, "147.00", "9990-10-15"]
    ]);
    for (const ligne of lignes) {
      expect(ligne.dateDerniereVerification).not.toBeNull();
      expect(ligne.dateDerniereVerification!.getTime()).toBeGreaterThanOrEqual(avant.getTime() - 1000);
    }

    // Une date déjà connue n'est jamais réécrite.
    simulerInsee(reponseInsee([{ periode: "9990-Q2", valeur: "146.00", dateJo: "9990-08-01" }]));
    await service.synchroniser();
    const [q2] = await db
      .select()
      .from(indicesIrl)
      .where(and(eq(indicesIrl.annee, 9990), eq(indicesIrl.trimestre, 2)));
    expect(q2?.datePublication).toBe("9990-07-12");
  });

  it("dateDerniereVerificationInsee : date de Paris de la dernière synchronisation réussie, null sans aucune", async () => {
    const avantToute = await service.dateDerniereVerificationInsee();
    simulerInsee(reponseInsee([{ periode: "9991-Q3", valeur: "152.00", dateJo: "9991-10-15" }]));
    await service.synchroniser();
    const apres = await service.dateDerniereVerificationInsee();
    expect(apres).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    if (avantToute !== null) {
      expect(apres! >= avantToute).toBe(true);
    }
  });

  it("réponse en erreur ou inexploitable : rien n'est inséré", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("indisponible", { status: 503 })));
    await expect(service.synchroniser()).rejects.toThrow("L'API INSEE a répondu avec le statut 503");

    simulerInsee(`<Obs TIME_PERIOD="9991-Q3" OBS_VALUE="152.00"/><Obs TIME_PERIOD="9991-Q4"/>`);
    await expect(service.synchroniser()).rejects.toThrow(/période ou valeur/);
    expect(await db.select().from(indicesIrl).where(eq(indicesIrl.annee, 9991))).toHaveLength(0);
  });
});
