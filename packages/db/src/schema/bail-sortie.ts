import { sql } from "drizzle-orm";
import { boolean, check, date, decimal, index, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { baux } from "./baux";
import { auditColumns } from "./columns.helpers";
import { organisations } from "./organisations";

// Mode de remise des clés (loi n° 89-462, art. 22, al. 3 : « remise en main
// propre, ou par lettre recommandée avec demande d'avis de réception »).
export const bailSortieModeRemiseClesEnum = pgEnum("bail_sortie_mode_remise_cles", ["main_propre", "lrar"]);

// État des lieux de sortie DÉCLARÉ par Jimmy, jamais calculé (art. 22, al. 4 :
// délai d'un mois « lorsque l'état des lieux de sortie est conforme à l'état
// des lieux d'entrée »). « non_renseigne » prend le délai de deux mois
// (décision 11.6 du 2026-11-30).
export const bailSortieEtatDesLieuxEnum = pgEnum("bail_sortie_etat_des_lieux", ["conforme", "non_conforme", "non_renseigne"]);

// Sortie du locataire : remise des clés et restitution du dépôt de garantie
// (petites suites, commit 11, décision 8 et décisions de Jimmy du
// 2026-11-30). Une ligne active par bail (index unique partiel) ; corrigée
// en place (contrôle de version), archivée sans désarchivage. Jamais de
// suppression (trigger posé à la main dans la migration).
//
// Hors publication et hors PowerSync (la publication `powersync` liste ses
// tables une à une) : lue et écrite en REST uniquement. Les délais, le
// plafond de la provision et la majoration indicative sont calculés par
// packages/core (baux/restitution-depot.ts), jamais stockés.
export const bailSortie = pgTable(
  "bail_sortie",
  {
    ...auditColumns,
    bailId: uuid("bail_id")
      .notNull()
      .references(() => baux.id),
    // Dénormalisé (scoping sans jointure), comme bail_preavis.
    organisationId: uuid("organisation_id")
      .notNull()
      .references(() => organisations.id),
    // Point de départ du délai de restitution (art. 22, al. 3 et 4). Pour une
    // LRAR : date de réception saisie librement (décision 11.1).
    dateRemiseCles: date("date_remise_cles").notNull(),
    modeRemiseCles: bailSortieModeRemiseClesEnum("mode_remise_cles").notNull(),
    // Art. 22, al. 3 : « le locataire indique… lors de la remise des clés,
    // l'adresse de son nouveau domicile ». Préremplie à l'écran depuis
    // etats_des_lieux.nouvelle_adresse_locataire, modifiable.
    nouvelleAdresseLocataire: text("nouvelle_adresse_locataire"),
    // Date de transmission de l'adresse (décision 11.2) : sert seulement à
    // SIGNALER que la majoration peut ne pas être due (art. 22, al. 7).
    adresseTransmiseLe: date("adresse_transmise_le"),
    etatDesLieuxSortie: bailSortieEtatDesLieuxEnum("etat_des_lieux_sortie").notNull().default("non_renseigne"),
    // Immeuble collectif seulement (art. 22, al. 5) : au plus 20 % du dépôt
    // RÉELLEMENT REÇU (décision 11.8) — plafond contrôlé par le service, une
    // CHECK ne lit pas les versements.
    provisionConservee: decimal("provision_conservee", { precision: 10, scale: 2 }),
    // Point de départ du délai du solde (« dans le mois qui suit
    // l'approbation définitive des comptes de l'immeuble »).
    dateApprobationComptesImmeuble: date("date_approbation_comptes_immeuble"),
    // Art. 22, al. 5 : « les parties peuvent amiablement convenir de solder
    // immédiatement l'ensemble des comptes ».
    soldeImmediatConvenu: boolean("solde_immediat_convenu").notNull().default(false)
  },
  (table) => [
    uniqueIndex("bail_sortie_active_unique").on(table.bailId).where(sql`${table.archivedAt} IS NULL`),
    index("bail_sortie_historique_idx").on(table.bailId),
    check("bail_sortie_provision_positive", sql`${table.provisionConservee} IS NULL OR ${table.provisionConservee} >= 0`),
    // Solde immédiat convenu : aucune provision conservée.
    check(
      "bail_sortie_solde_immediat_sans_provision",
      sql`NOT ${table.soldeImmediatConvenu} OR ${table.provisionConservee} IS NULL OR ${table.provisionConservee} = 0`
    ),
    // Une date de transmission sans adresse n'a pas de sens.
    check(
      "bail_sortie_adresse_transmise_avec_adresse",
      sql`${table.adresseTransmiseLe} IS NULL OR ${table.nouvelleAdresseLocataire} IS NOT NULL`
    )
  ]
);
