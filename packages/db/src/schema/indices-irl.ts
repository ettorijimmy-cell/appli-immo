import { date, decimal, integer, pgTable, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

/**
 * Indice de référence des loyers (IRL), série INSEE BDM 001515333 — voir
 * docs/backlog.md, section "Édition d'un bail". Table de référence,
 * alimentée exclusivement par la tâche planifiée
 * (IndicesIrlJobService) : pas de colonnes d'audit standard
 * (created_at/updated_by/version/archived_at), même principe que
 * journal_audit — une valeur IRL publiée n'est jamais modifiée après coup,
 * seule une nouvelle ligne (nouveau trimestre) peut être ajoutée.
 *
 * `date_recuperation` sert de signal de fraîcheur : la génération du bail
 * bloque si la dernière ligne connue date de plus de 4 mois (l'IRL étant
 * trimestriel, un tel écart signale un problème de rafraîchissement du
 * job, pas une absence légitime de nouvelle publication).
 */
export const indicesIrl = pgTable(
  "indices_irl",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    annee: integer("annee").notNull(),
    trimestre: integer("trimestre").notNull(),
    valeur: decimal("valeur", { precision: 6, scale: 2 }).notNull(),
    dateRecuperation: timestamp("date_recuperation", { withTimezone: true }).notNull().defaultNow(),
    // Lot B1 du 2026-12-11 (décision 1 de 10 h 47) : date de publication
    // au Journal officiel (`DATE_JO` de la réponse INSEE). Sert à choisir
    // le dernier indice publié à la date d'une révision (art. 17-1 I).
    // Nullable : lignes antérieures, complétées par la synchronisation
    // suivante (la valeur de l'indice n'est jamais réécrite).
    datePublication: date("date_publication"),
    // Dernière synchronisation INSEE réussie qui a renvoyé ce trimestre.
    // Prouve que la base reflète l'INSEE à cette date : sans elle, un
    // indice paru mais absent de la base ferait retenir celui d'une année
    // plus ancienne. Distincte de `date_recuperation` (signal de fraîcheur
    // de `irlEstPerime`, inchangé).
    dateDerniereVerification: timestamp("date_derniere_verification", { withTimezone: true })
  },
  (table) => [uniqueIndex("indices_irl_annee_trimestre_unique").on(table.annee, table.trimestre)]
);
