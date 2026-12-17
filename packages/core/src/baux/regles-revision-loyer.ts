import { ajouterJours, formaterDateCourteFr } from "../dates/calendrier";
import { dateLimiteRevision, derniereDateAnniversairePassee } from "./anniversaire-revision";

// Application d'une révision de loyer et alertes de la limite d'un an
// (lot B3, décisions de Jimmy du 2026-12-11 10 h 47,
// tmp/decisions-textes-legaux.md). Loi n° 89-462
// (tmp/textes-legaux-art22-23.md) :
// - art. 17-1 I, al. 3 : « A défaut de manifester sa volonté d'appliquer la
//   révision du loyer dans un délai d'un an suivant sa date de prise
//   d'effet, le bailleur est réputé avoir renoncé au bénéfice de cette
//   clause pour l'année écoulée. »
// - art. 17-1 I, al. 4 : « Si le bailleur manifeste sa volonté de réviser
//   le loyer dans le délai d'un an, cette révision de loyer prend effet à
//   compter de sa demande. »
// - art. 7-1, al. 2 : « l'action en révision du loyer par le bailleur est
//   prescrite un an après la date convenue par les parties dans le contrat
//   de bail pour réviser ledit loyer. »
// Date convenue supposée = anniversaire de la date de début (question
// ADIL 32).

/**
 * Décision 2 : pas d'effet rétroactif. La révision prend effet à la plus
 * tardive de la date convenue et de la date de la demande au locataire.
 */
export function dateEffetRevision(dateConvenue: string, dateDemande: string): string {
  return dateDemande > dateConvenue ? dateDemande : dateConvenue;
}

/**
 * Décision 3, modifiée par les décisions 19 et 22 du 2026-12-17 : refus si
 * la demande est POSTÉRIEURE au dernier jour accepté (`dateLimiteRevision`,
 * veille de l'anniversaire suivant du bail) ; le jour de cet anniversaire
 * est donc refusé. Renvoie le message de refus, ou null.
 */
export function messageRefusRevisionTardive(
  dateDebutBail: string,
  dateConvenue: string,
  dateDemande: string
): string | null {
  const dernierJour = dateLimiteRevision(dateDebutBail, dateConvenue);
  if (dateDemande <= dernierJour) {
    return null;
  }
  return `Révision impossible : la demande au locataire du ${formaterDateCourteFr(dateDemande)} est postérieure au ${formaterDateCourteFr(dernierJour)}, dernier jour du délai d'un an suivant la date de révision du ${formaterDateCourteFr(dateConvenue)}. Faute d'avoir manifesté sa volonté d'appliquer la révision dans ce délai, le bailleur est réputé y avoir renoncé pour l'année écoulée (loi n° 89-462, art. 17-1, I, et art. 7-1, al. 2).`;
}

/**
 * Décision 2 de 11 h 42 : borne basse de la date de la demande, la date de
 * début du bail (une faute de frappe sur l'année ne passe plus). Le jour du
 * début est accepté. Renvoie le message de refus, ou null.
 */
export function messageRefusDemandeAvantDebutBail(dateDebutBail: string, dateDemande: string): string | null {
  if (dateDemande >= dateDebutBail) {
    return null;
  }
  return `La date de la demande au locataire ne peut pas être antérieure à la date de début du bail (${formaterDateCourteFr(dateDebutBail)}).`;
}

/** La demande au locataire est un fait passé : jamais datée dans le futur. */
export const MESSAGE_DEMANDE_REVISION_FUTURE =
  "La date de la demande au locataire ne peut pas être postérieure à aujourd'hui.";

/** Décision 5 : une révision plus récente est déjà appliquée sur le bail. */
export function messageRefusRevisionPlusRecente(dateEffetPlusRecente: string): string {
  return `Révision impossible : une révision plus récente, avec effet au ${formaterDateCourteFr(dateEffetPlusRecente)}, est déjà appliquée sur ce bail.`;
}

/** Décision 6 : classe DPE inconnue → avertissement, sans blocage. */
export const MESSAGE_DPE_INCONNU =
  "Classe énergie (DPE) du logement non renseignée : renseignez le DPE avant de réviser. Aucune révision n'est possible pour un logement classé F ou G (loi n° 89-462, art. 17-1, III).";

/** Décision 2 du lot B (10 h 31) : alerte 60 jours avant la limite. */
export const JOURS_ALERTE_AVANT_LIMITE_REVISION = 60;

export function messageAlerteLimiteRevision(dateConvenue: string, dateLimite: string): string {
  return `Révision du loyer prévue le ${formaterDateCourteFr(dateConvenue)} non appliquée : la demande au locataire doit être faite au plus tard le ${formaterDateCourteFr(dateLimite)} (loi n° 89-462, art. 7-1, al. 2, et art. 17-1, I).`;
}

/** `dateLimite` : dernier jour accepté (décision 19). */
export function messageAlerteRevisionPrescrite(dateConvenue: string, dateLimite: string): string {
  return `Révision prescrite : la révision du loyer prévue le ${formaterDateCourteFr(dateConvenue)} n'a pas été demandée au plus tard le ${formaterDateCourteFr(dateLimite)}, dernier jour du délai d'un an (loi n° 89-462, art. 7-1, al. 2).`;
}

export interface RevisionConcernee {
  dateConvenue: string;
  dateLimite: string;
}

/**
 * État des deux alertes de révision d'un bail au `dateReference`
 * (décision 4). `anniversairesTraites` : dates convenues déjà traitées —
 * révision appliquée (tâche en cours ou faite, ou révision enregistrée à
 * cette date) ou tâche annulée (renonciation du bailleur). Ne dépend jamais
 * des indices IRL : l'alerte doit sonner même si la tâche n'a pas pu être
 * créée (indices en attente, bail activé tard).
 *
 * - « limite proche » : la dernière date convenue non traitée dont le
 *   dernier jour accepté (`dateLimiteRevision`, veille de l'anniversaire
 *   suivant du bail, décisions 19 et 22 du 2026-12-17) tombe dans les
 *   60 jours, ce
 *   dernier jour inclus. Le jour d'un nouvel anniversaire, la période
 *   précédente n'est plus révisable : seule la nouvelle est concernée.
 * - « prescrite » : la date convenue précédant le dernier anniversaire,
 *   non traitée ; son dernier jour (veille de ce dernier anniversaire) est
 *   passé. Signalée à partir du lendemain de l'anniversaire, pas le jour
 *   même : ce jour, où les deux alertes sont fausses, sépare deux
 *   occurrences successives pour le moteur d'alertes. Décision 1 de
 *   11 h 42 : seulement pour une date convenue postérieure ou égale à
 *   `dateSaisieBail` (jour de la saisie du bail dans Briky, Paris) — une
 *   date convenue antérieure a pu être révisée hors de Briky. « Limite
 *   proche » n'a pas cette restriction.
 */
export function etatAlertesRevisionLoyer(params: {
  dateDebut: string;
  dateSaisieBail: string;
  dateReference: string;
  anniversairesTraites: string[];
}): { limiteProche: RevisionConcernee | null; prescrite: RevisionConcernee | null } {
  const { dateDebut, dateSaisieBail, dateReference, anniversairesTraites } = params;
  const traites = new Set(anniversairesTraites);
  const dernier = derniereDateAnniversairePassee(dateDebut, dateReference);
  if (dernier === null) {
    return { limiteProche: null, prescrite: null };
  }
  const precedent = derniereDateAnniversairePassee(dateDebut, ajouterJours(dernier, -1));

  let limiteProche: RevisionConcernee | null = null;
  // Décision 19 : le jour d'un anniversaire, le dernier jour de la période
  // précédente (la veille) est passé ; seule la période qui s'ouvre compte.
  const candidatLimite = dernier;
  const limite = dateLimiteRevision(dateDebut, candidatLimite);
  if (
    !traites.has(candidatLimite) &&
    dateReference >= ajouterJours(limite, -JOURS_ALERTE_AVANT_LIMITE_REVISION) &&
    dateReference <= limite
  ) {
    limiteProche = { dateConvenue: candidatLimite, dateLimite: limite };
  }

  let prescrite: RevisionConcernee | null = null;
  if (precedent !== null && dateReference > dernier && precedent >= dateSaisieBail && !traites.has(precedent)) {
    prescrite = { dateConvenue: precedent, dateLimite: dateLimiteRevision(dateDebut, precedent) };
  }
  return { limiteProche, prescrite };
}
