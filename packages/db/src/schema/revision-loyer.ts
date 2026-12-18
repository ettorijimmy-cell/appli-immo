import { sql } from "drizzle-orm";
import { check, date, decimal, integer, pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { montantBorne } from "./contraintes-montants";
import { auditColumns } from "./columns.helpers";
import { baux } from "./baux";
import { organisations } from "./organisations";
import { tache } from "./tache";

// Lot B4 (décisions de Jimmy du 2026-12-11 16 h 04) : « indexation » =
// révision IRL (tâche Briky ou faite hors Briky) ; « correction » =
// réparation d'une erreur de saisie du loyer (« Corriger le loyer »). La
// sortie, le préavis, la règle « révision plus récente » et les dates
// traitées ne lisent que les indexations.
export const revisionLoyerNatureEnum = pgEnum("revision_loyer_nature", ["indexation", "correction"]);

// Historique des révisions de loyer réellement appliquées (Module Tâches,
// Étape 5, docs/backlog.md) — comble le trou documenté dans
// docs/data-dictionary.md ("Tables prévues mais non modélisées : la seule
// valeur courante baux.loyerMensuel est stockée, sans trace des révisions
// passées"). Une ligne par révision appliquée via
// TachesService.appliquerRevision, par « Révision faite hors Briky » ou par
// « Corriger le loyer » (BauxService, lot B4), jamais réécrite ensuite (pas
// de update() prévu — une révision appliquée est un fait historique).
export const revisionLoyer = pgTable(
  "revision_loyer",
  {
    ...auditColumns,
    bailId: uuid("bail_id")
      .notNull()
      .references(() => baux.id),
    // Nullable : une révision doit pouvoir être tracée même si la tâche qui
    // l'a proposée a depuis été archivée/supprimée — l'historique financier
    // ne doit jamais dépendre du cycle de vie d'une tâche. Vide aussi pour
    // une révision hors Briky ou une correction (lot B4).
    tacheId: uuid("tache_id").references(() => tache.id),
    nature: revisionLoyerNatureEnum("nature").notNull().default("indexation"),
    // Obligatoire (non vide) quand la ligne n'a pas de tâche : révision
    // hors Briky ou correction (CHECK ci-dessous).
    motif: text("motif"),
    dateEffet: date("date_effet").notNull(),
    loyerAvant: decimal("loyer_avant", { precision: 10, scale: 2 }).notNull(),
    loyerApres: decimal("loyer_apres", { precision: 10, scale: 2 }).notNull(),
    // Indices : obligatoires pour une révision issue d'une tâche (CHECK),
    // absents pour une révision hors Briky ou une correction (lot B4).
    trimestreReference: integer("trimestre_reference"),
    // Année courante utilisée pour le calcul (indice_reference_valeur porte
    // sur cette année, indice_precedent_valeur sur année_reference - 1, même
    // trimestre).
    anneeReference: integer("annee_reference"),
    indiceReferenceValeur: decimal("indice_reference_valeur", { precision: 6, scale: 2 }),
    indicePrecedentValeur: decimal("indice_precedent_valeur", { precision: 6, scale: 2 }),
    organisationId: uuid("organisation_id")
      .notNull()
      .references(() => organisations.id)
  },
  (table) => [
    check(
      "revision_loyer_indices_si_tache",
      sql`${table.tacheId} IS NULL OR (${table.trimestreReference} IS NOT NULL AND ${table.anneeReference} IS NOT NULL AND ${table.indiceReferenceValeur} IS NOT NULL AND ${table.indicePrecedentValeur} IS NOT NULL)`
    ),
    check(
      "revision_loyer_motif_si_sans_tache",
      sql`${table.tacheId} IS NOT NULL OR (${table.motif} IS NOT NULL AND btrim(${table.motif}) <> '')`
    ),
    check("revision_loyer_correction_sans_tache", sql`${table.nature} <> 'correction' OR ${table.tacheId} IS NULL`),
    // Décision 44 (filet sous MontantSaisi, lignes actives seulement).
    montantBorne("revision_loyer_loyer_apres_positif", table.archivedAt, sql`${table.loyerApres} > 0`)
  ]
);
