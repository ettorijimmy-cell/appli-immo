import { formaterDateCourteFr } from "../dates/calendrier";
import type { StatutBail } from "./cloture-financiere-resiliation";
import type { FormeIncoherencePreavis, PreavisARegulariser } from "./preavis-a-regulariser";

// Réparation des préavis incohérents (commit 9 des petites suites,
// décisions de Jimmy du 2026-11-29). Une seule action manuelle, « Réparer le
// préavis », sur la fiche du bail ; le backend reclasse le bail sous son
// verrou (classerPreavisARegulariser) et refuse si la forme a changé.
//
// Choix possibles, selon la forme :
// - sans_preavis_actif : enregistrer le préavis manquant (option 1a,
//   formulaire prérempli avec baux.date_fin) — pas de retour à « actif » ;
// - date_fin_divergente : la date du préavis est la bonne (2a, recopiée dans
//   baux.date_fin, échéances réalignées), ou la date du bail est la bonne
//   (2b, nouvelle ligne de préavis à cette date ; impossible si elle est
//   vide). Pas de troisième date : réparer, puis « Corriger » normalement ;
// - preavis_actif_hors_preavis : clore la ligne restée ouverte, avec un
//   motif existant (motifClotureReparationPreavis) ; le bail ne change pas.

export type ChoixReparationPreavis =
  | "enregistrer_preavis_manquant"
  | "date_du_preavis"
  | "date_du_bail"
  | "clore_preavis";

export const CHOIX_REPARATION_PREAVIS: readonly ChoixReparationPreavis[] = [
  "enregistrer_preavis_manquant",
  "date_du_preavis",
  "date_du_bail",
  "clore_preavis"
];

/** Choix offerts pour ce classement ; vide si le préavis n'est pas incohérent. */
export function choixReparationPreavis(classement: PreavisARegulariser | null): ChoixReparationPreavis[] {
  if (classement === null || classement.motif !== "preavis_incoherent") {
    return [];
  }
  switch (classement.forme) {
    case "sans_preavis_actif":
      return ["enregistrer_preavis_manquant"];
    case "date_fin_divergente":
      return classement.dateFinBail === null ? ["date_du_preavis"] : ["date_du_preavis", "date_du_bail"];
    case "preavis_actif_hors_preavis":
      return ["clore_preavis"];
  }
}

/** Forme à laquelle appartient un choix (contrôle 400 de la saisie). */
export function formeDuChoixReparation(choix: ChoixReparationPreavis): FormeIncoherencePreavis {
  switch (choix) {
    case "enregistrer_preavis_manquant":
      return "sans_preavis_actif";
    case "date_du_preavis":
    case "date_du_bail":
      return "date_fin_divergente";
    case "clore_preavis":
      return "preavis_actif_hors_preavis";
  }
}

/**
 * Motif de clôture d'un préavis resté ouvert sur un bail qui n'est pas en
 * préavis (forme 3) : « annule » si le bail continue ou n'a pas commencé
 * (actif, brouillon), « resilie » s'il est fini (résilié) ; bail archivé :
 * « resilie » s'il a été résilié (date_resiliation), sinon « annule ».
 */
export function motifClotureReparationPreavis(
  statut: StatutBail,
  dateResiliation: Date | string | null
): "annule" | "resilie" {
  switch (statut) {
    case "actif":
    case "brouillon":
      return "annule";
    case "resilie":
      return "resilie";
    case "archive":
      return dateResiliation !== null ? "resilie" : "annule";
    case "preavis":
      throw new Error("Un bail en préavis n'a pas de préavis « resté ouvert » à clore.");
  }
}

const VERS_REPARATION = "réparez le préavis depuis la fiche du bail (« Réparer le préavis »)";

/** Refus de la résiliation d'un bail dont le préavis est incohérent (formes 1 et 2). */
export const MESSAGE_RESILIATION_PREAVIS_INCOHERENT = `Le préavis de ce bail est incohérent (date de fin du bail différente de celle du préavis, ou préavis introuvable) : ${VERS_REPARATION} avant de résilier.`;

/** Refus de la réparation quand la forme vue à l'écran n'est plus la forme réelle. */
export const MESSAGE_SITUATION_PREAVIS_CHANGEE = "La situation du préavis a changé : rechargez la fiche.";

/**
 * Refus d'une action normale (déclarer, corriger, annuler) sur un préavis
 * incohérent : chaque message renvoie vers la réparation (textes du § 1.4
 * du plan, acceptés par Jimmy le 2026-11-29).
 */
export function messageRefusPreavisIncoherent(classement: Extract<PreavisARegulariser, { motif: "preavis_incoherent" }>): string {
  const date = (valeur: string | null) => (valeur === null ? "non renseignée" : formaterDateCourteFr(valeur));
  switch (classement.forme) {
    case "sans_preavis_actif":
      return `Le bail est en préavis, mais aucun préavis n'est enregistré : ${VERS_REPARATION}.`;
    case "date_fin_divergente":
      return `La date de fin du bail (${date(classement.dateFinBail)}) ne correspond pas à celle du préavis (${date(classement.dateFinPreavis)}) : ${VERS_REPARATION}.`;
    case "preavis_actif_hors_preavis":
      return "Un préavis est resté ouvert sur ce bail alors qu'il n'est pas en préavis : réparez-le depuis la fiche du bail avant d'en déclarer un nouveau.";
  }
}
