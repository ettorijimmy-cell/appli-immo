import { ajouterJours, ajouterMois, decomposerDate, estDateIsoValide } from "../dates/calendrier";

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
 * DERNIER JOUR ACCEPTÉ pour la révision convenue le `dateConvenue` (art.
 * 7-1, al. 2 ; art. 17-1 I, al. 3 : « dans un délai d'un an suivant sa date
 * de prise d'effet »). Règle unique, utilisée partout (refus, carte de
 * révision, alertes « limite proche » et « prescrite »).
 *
 * Décision 19 de Jimmy du 2026-12-17 (remplace la décision 7, modifie la
 * décision 3 du 2026-12-11), précisée par la décision 22 du même jour : la
 * veille de l'anniversaire SUIVANT DU BAIL, incluse, calculé depuis
 * `dateDebutBail` (premier anniversaire du bail strictement postérieur à
 * `dateConvenue`), et non depuis la date convenue. Ce jour-là s'ouvre la
 * période suivante (jamais deux indexations le même jour ; en cas de doute,
 * le délai le plus court). Une demande POSTÉRIEURE à ce dernier jour est
 * refusée.
 *
 * Seule différence avec « date convenue + 1 an − 1 jour » : un bail commencé
 * un 29/02. Ses anniversaires tombent le 28/02 les années non bissextiles et
 * le 29/02 les années bissextiles ; pour la date convenue du 28/02/2027,
 * l'anniversaire suivant est le 29/02/2028, le dernier jour est donc le
 * 28/02/2028 (et non le 27/02) : aucun jour ne reste sans période
 * révisable.
 */
export function dateLimiteRevision(dateDebutBail: string, dateConvenue: string): string {
  exigerDate(dateDebutBail, "Date de début");
  exigerDate(dateConvenue, "Date convenue");
  const debut = decomposerDate(dateDebutBail);
  const convenue = decomposerDate(dateConvenue);
  let annees = Math.max(1, convenue.annee - debut.annee);
  let suivant = ajouterMois(dateDebutBail, 12 * annees);
  while (suivant <= dateConvenue) {
    annees += 1;
    suivant = ajouterMois(dateDebutBail, 12 * annees);
  }
  return ajouterJours(suivant, -1);
}
