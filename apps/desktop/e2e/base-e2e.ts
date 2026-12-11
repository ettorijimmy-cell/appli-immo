import postgres from "postgres";
import { verifierCibleE2e } from "./cible-e2e.mjs";
import { expect } from "./fixtures";

// Écriture DIRECTE dans la base jetable des tests (décision 3 de Jimmy du
// 2026-12-02) : SEULEMENT pour produire un état que ni l'écran ni l'API ne
// permettent d'atteindre (préavis incohérent, valeur de l'IRL). Une seule
// ligne à chaque fois, jamais de DELETE ; la cible est revérifiée à chaque
// appel (localhost:5434, base *_e2e, même garde-fou que le lanceur et
// playwright.config.ts).

async function avecBaseE2e<T>(travail: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const url = process.env["DATABASE_URL"];
  verifierCibleE2e(url);
  const sql = postgres(url as string, { max: 1 });
  try {
    return await travail(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

// Date de fin d'un bail réécrite sans passer par l'API : un bail en préavis
// refuse toute modification de sa date de fin hors du préavis (PATCH
// /baux/:id, 409) ; c'est la seule façon d'obtenir la forme
// « date_fin_divergente » d'un préavis incohérent.
export async function forcerDateFinBailEnBase(bailId: string, dateFin: string): Promise<void> {
  const lignes = await avecBaseE2e(
    (sql) => sql`UPDATE baux SET date_fin = ${dateFin} WHERE id = ${bailId} RETURNING id`
  );
  expect(lignes.map((ligne) => ligne["id"] as string), "une seule ligne modifiée, le bail visé").toEqual([bailId]);
}

// Dépôt de garantie au-delà du plafond légal, saisi avant le contrôle du
// lot A (2026-12-11) : l'API le refuse désormais à la création et le
// verrouille hors brouillon, c'est la seule façon d'obtenir l'ancien bail
// que la fiche doit signaler sans le bloquer.
export async function forcerDepotBailEnBase(bailId: string, depotGarantie: string): Promise<void> {
  const lignes = await avecBaseE2e(
    (sql) => sql`UPDATE baux SET depot_garantie = ${depotGarantie} WHERE id = ${bailId} RETURNING id`
  );
  expect(lignes.map((ligne) => ligne["id"] as string), "une seule ligne modifiée, le bail visé").toEqual([bailId]);
}

// Valeur de l'IRL : la table n'est alimentée que par le job quotidien, qui
// l'interroge sur l'API de l'INSEE — injoignable depuis les tests (seuls le
// renderer et le backend de test sont joignables). Sans valeur récente, la
// génération du bail est refusée. Valeur fictive, récupérée « maintenant »
// (date_recuperation par défaut) ; un trimestre déjà présent n'est pas
// réécrit (même règle que le job, ON CONFLICT DO NOTHING).
export async function fournirIrlEnBase(annee: number, trimestre: number, valeur: string): Promise<void> {
  await avecBaseE2e(
    (sql) => sql`INSERT INTO indices_irl (id, annee, trimestre, valeur)
      VALUES (gen_random_uuid(), ${annee}, ${trimestre}, ${valeur})
      ON CONFLICT (annee, trimestre) DO NOTHING`
  );
}
