import { pgEnum, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { auditColumns } from "./columns.helpers";
import { organisations } from "./organisations";

// Fiche propriétaire (défaut C6 de l'audit du 2026-12-14, décisions 10 et
// 26 à 29 de Jimmy) : la personne physique qui détient un bien en nom
// propre. Une seule personne par bien (décision 27, jamais d'indivision) :
// bien.proprietaire_id. Son adresse est imprimée dans le bail (bailleur et
// mention RGPD), l'acte de cautionnement et la quittance.
export const proprietaireStatutEnum = pgEnum("proprietaire_statut", ["actif", "archive"]);

export const proprietaire = pgTable("proprietaire", {
  ...auditColumns,
  // Scoping multi-organisation : colonne directe, comme bien et contact.
  organisationId: uuid("organisation_id")
    .notNull()
    .references(() => organisations.id),
  // Nullable : les fiches reprises par la migration 0085 portent le nom
  // complet dans `nom` (décision 28), corrigées ensuite à la main.
  prenom: text("prenom"),
  nom: text("nom").notNull(),
  // Nullable en base (fiches reprises sans adresse) ; la génération du bail
  // et de l'acte est refusée tant que l'un des trois manque.
  adresse: text("adresse"),
  codePostal: text("code_postal"),
  ville: text("ville"),
  email: text("email"),
  telephone: text("telephone"),
  statut: proprietaireStatutEnum("statut").notNull().default("actif")
});
