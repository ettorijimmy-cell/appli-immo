import { sql, type SQL } from "drizzle-orm";
import { check, type AnyPgColumn } from "drizzle-orm/pg-core";

// Lot 1b, décisions 44 et 45 du 2026-12-18 : filet en base sous les
// contrôles de saisie de l'application (MontantSaisi, mêmes bornes : > 0 ou
// >= 0 selon le champ ; `depense.montant` >= 0, car la répartition entre lots
// remet la dépense source à 0,00 €). Les lignes ACTIVES seulement : une
// ligne archivée n'est jamais touchée, quelle que soit sa valeur. Une valeur
// NULL passe (champ facultatif). Le message affiché à l'écran reste celui de
// l'application : la contrainte ne se déclenche que si un contrôle manque.
export function montantBorne(nom: string, archivedAt: AnyPgColumn, regle: SQL) {
  return check(nom, sql`${archivedAt} IS NOT NULL OR (${regle})`);
}
