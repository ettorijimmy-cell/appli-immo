import { sql } from "drizzle-orm";
import { check, date, decimal, index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { auditColumns } from "./columns.helpers";
import { baux } from "./baux";
import { montantBorne } from "./contraintes-montants";
import { organisations } from "./organisations";

// « Corriger les provisions » (lot 5, défaut D2 de l'audit du 2026-12-14,
// décision 13 ; réponses de Jimmy du 2026-12-18) : historique des
// changements des provisions pour charges d'un bail hors brouillon, sur le
// modèle de « Corriger le loyer » (revision_loyer, nature « correction »).
// Une ligne par correction, jamais réécrite ensuite : date d'effet saisie
// (début du bail ≤ date ≤ aujourd'hui, pas avant la dernière correction),
// valeurs avant et après, motif obligatoire. Sert aussi à retrouver les
// provisions en vigueur à une date (provisionsEnVigueur, packages/core).
export const correctionProvisions = pgTable(
  "correction_provisions",
  {
    ...auditColumns,
    bailId: uuid("bail_id")
      .notNull()
      .references(() => baux.id),
    dateEffet: date("date_effet").notNull(),
    // NULL : le bail n'avait pas de provisions.
    provisionsAvant: decimal("provisions_avant", { precision: 10, scale: 2 }),
    provisionsApres: decimal("provisions_apres", { precision: 10, scale: 2 }).notNull(),
    motif: text("motif").notNull(),
    organisationId: uuid("organisation_id")
      .notNull()
      .references(() => organisations.id)
  },
  (table) => [
    index("correction_provisions_bail_id_idx").on(table.bailId),
    check("correction_provisions_motif_non_vide", sql`btrim(${table.motif}) <> ''`),
    // Décision 44 (filet sous MontantSaisi, lignes actives seulement).
    montantBorne("correction_provisions_apres_non_negatif", table.archivedAt, sql`${table.provisionsApres} >= 0`)
  ]
);
