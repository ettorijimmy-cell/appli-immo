import { sql } from "drizzle-orm";
import { date, decimal, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { auditColumns } from "./columns.helpers";
import { montantBorne } from "./contraintes-montants";
import { paiementModeEnum, paiements } from "./paiements";

// Un `paiement` reste "ce qui est dû à une échéance" ; un `versement`
// devient "un encaissement réel", plusieurs par paiement — y compris
// plusieurs le même jour (docs/data-dictionary.md, section "versements &
// remboursements"). Pas de `statut` propre : une fois enregistré, c'est un
// fait ; s'il est faux, on l'archive et on en recrée un correct, jamais une
// distinction paye/impaye qui n'a pas de sens à ce niveau.
export const versements = pgTable(
  "versements",
  {
    ...auditColumns,
    paiementId: uuid("paiement_id")
      .notNull()
      .references(() => paiements.id),
    montant: decimal("montant", { precision: 10, scale: 2 }).notNull(),
    dateVersement: date("date_versement").notNull(),
    mode: paiementModeEnum("mode").notNull(),
    // Renseigné uniquement lors d'une confirmation de rapprochement CSV — le
    // libellé de la ligne de relevé retenue POUR CE versement précis (chaque
    // versement peut provenir d'un import différent).
    referenceRapprochement: text("reference_rapprochement"),
    // Lot 1b (2026-12-18), même modèle que documents.identifiant_client
    // (0084) : identifiant créé par le desktop à l'ouverture du formulaire
    // (ou par ligne de relevé au rapprochement CSV). Une requête rejouée
    // (double clic, coupure réseau, délai dépassé) avec le même identifiant
    // rend le versement déjà créé, jamais un second. Null pour les
    // versements enregistrés sans (lignes antérieures, autres clients).
    identifiantClient: uuid("identifiant_client")
  },
  (table) => [
    // Un identifiant client au plus une fois, toutes organisations
    // confondues : versements n'a pas de colonne organisation_id, et
    // l'unicité globale contient l'unicité par organisation. C'est cet index
    // qui tranche deux requêtes simultanées du même identifiant (insert ...
    // on conflict do nothing), jamais un SELECT préalable seul.
    uniqueIndex("versements_identifiant_client_unique")
      .on(table.identifiantClient)
      .where(sql`${table.identifiantClient} IS NOT NULL`),
    // Décision 44 (filet sous MontantSaisi, lignes actives seulement).
    montantBorne("versements_montant_positif", table.archivedAt, sql`${table.montant} > 0`)
  ]
);
