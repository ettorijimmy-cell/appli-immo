import { ajouterMois, decomposerDate, estDateIsoValide } from "../dates/calendrier";

// Date convenue de révision du loyer et limite d'un an (lot B du
// 2026-12-11, tmp/decisions-textes-legaux.md).
//
// Loi n° 89-462, art. 7-1, al. 2 (tmp/textes-legaux-art22-23.md) :
// « Toutefois, l'action en révision du loyer par le bailleur est prescrite
// un an après la date convenue par les parties dans le contrat de bail pour
// réviser ledit loyer. »
//
// Briky ne stocke pas de date convenue : elle est SUPPOSÉE être
// l'anniversaire de la date de début du bail (décision 3 de Jimmy ;
// question ADIL 32, docs/questions-adil-sortie-et-preavis.md).
//
// Convention du 29 février : chaque anniversaire est calculé depuis la date
// de début (début + 12 × n mois, `ajouterMois`), jamais d'anniversaire en
// anniversaire. Un bail commencé le 29/02 a donc son anniversaire le 28/02
// les années non bissextiles et de nouveau le 29/02 les années
// bissextiles. Même règle pour la limite : 29/02 + un an = 28/02.

function exigerDate(date: string, nom: string): void {
  if (!estDateIsoValide(date)) {
    throw new Error(`${nom} invalide : "${date}" (format AAAA-MM-JJ attendu)`);
  }
}

/**
 * Dernière date anniversaire de `dateDebut` passée à `dateReference`
 * (incluse), ou null si le premier anniversaire n'est pas encore arrivé.
 * Sert au rattrapage des révisions : la tâche n'est plus créée seulement
 * le jour exact de l'anniversaire.
 */
export function derniereDateAnniversairePassee(dateDebut: string, dateReference: string): string | null {
  exigerDate(dateDebut, "Date de début");
  exigerDate(dateReference, "Date de référence");
  const debut = decomposerDate(dateDebut);
  const reference = decomposerDate(dateReference);
  // Candidat : l'anniversaire de l'année de référence, sinon celui de
  // l'année précédente.
  let annees = reference.annee - debut.annee;
  let candidat = ajouterMois(dateDebut, 12 * annees);
  if (candidat > dateReference) {
    annees -= 1;
    candidat = ajouterMois(dateDebut, 12 * annees);
  }
  return annees >= 1 ? candidat : null;
}

/**
 * Limite d'un an de la révision convenue le `dateConvenue` (art. 7-1, al. 2 ;
 * art. 17-1 I, al. 3 : « dans un délai d'un an suivant sa date de prise
 * d'effet »). Décision 3 de Jimmy (2026-12-11 10 h 47) : une demande au
 * locataire POSTÉRIEURE à cette date est refusée ; une demande faite ce
 * jour-là est acceptée.
 */
export function dateLimiteRevision(dateConvenue: string): string {
  exigerDate(dateConvenue, "Date convenue");
  return ajouterMois(dateConvenue, 12);
}
