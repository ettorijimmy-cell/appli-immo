import { ajouterJours, decomposerDate, estDateIsoValide, formaterDateCourteFr } from "../dates/calendrier";

// Périodes de la régularisation des charges (commit 7 des petites suites).
//
// Convention : bornes incluses des deux côtés (RegularisationChargesService.
// calculerBilanPourBail filtre versements et dépenses en gte/lte), et une
// période commence toujours le LENDEMAIN de la fin de la précédente — même
// logique que la fin de bail « dernier jour inclus » (baux.date_fin) et
// qu'une année de bail, qui court de la date anniversaire à la veille de
// l'anniversaire suivant. Avant ce commit, la période suivante reprenait le
// jour même de la fin de la précédente : un versement ou une dépense datés
// de ce jour entraient dans les deux bilans.
//
// La date retenue pour rattacher un versement (date du versement) ou une
// dépense (date de la dépense) à une période n'est pas changée ici.

export interface PeriodeRegularisation {
  periodeDebut: string;
  periodeFin: string;
}

// Date de fin qui borne la régularisation (décision du 2026-12-02, choix a) :
// celle d'un bail en préavis, résilié ou archivé, la fin réelle du bail.
// Sur un bail actif (ou brouillon), baux.date_fin est la fin du contrat,
// reconduit tacitement : elle ne borne rien (même règle que le job des
// échéances, décision 8 du 2026-11-15). Un seul bail actif ou en préavis par
// logement : aucun « bail suivant » ne partage ses dépenses.
export type StatutBailRegularisation = "brouillon" | "actif" | "preavis" | "resilie" | "archive";
const STATUTS_DATE_FIN_BORNANTE: ReadonlyArray<StatutBailRegularisation> = ["preavis", "resilie", "archive"];

export function dateFinBornanteRegularisation(statut: StatutBailRegularisation, dateFin: string | null): string | null {
  return STATUTS_DATE_FIN_BORNANTE.includes(statut) ? dateFin : null;
}

// Début d'une nouvelle période : le lendemain de la fin du dernier bilan
// enregistré pour ce bail, ou le début du bail s'il n'y en a aucun.
export function debutPeriodeRegularisationApres(finDernierBilan: string | null, dateDebutBail: string): string {
  return finDernierBilan === null ? dateDebutBail : ajouterJours(finDernierBilan, 1);
}

// Période du déclenchement automatique, le jour anniversaire du bail :
// jusqu'à la veille de l'anniversaire (incluse). Début : le lendemain du
// dernier bilan enregistré quand il en existe un (règle « pas de trou »,
// décision du 2026-12-02 : même s'il finit plus d'un an avant, la période
// dépasse alors un an ; avant, elle commençait à l'anniversaire précédent et
// laissait un trou jamais régularisé), sinon l'anniversaire précédent
// (inclus). Rien à calculer (null) si ce bilan couvre déjà jusqu'à la veille.
//
// 29 février : l'année précédente n'est jamais bissextile, le début se
// replie sur le 28 février (règle existante du job, inchangée).
//
// Jamais avant le début du bail (relecture du 2026-12-02) : le job compare
// le mois et le jour, pas l'année ; le jour même du début du bail, la
// période serait entièrement antérieure au bail. Rien à calculer alors ;
// sans bilan, le début ne précède jamais le début du bail (même règle que
// le premier bilan manuel, refusTrouRegularisation).
//
// Jamais après la date de fin du bail quand elle est renseignée (décision
// du 2026-12-02, 21 h 20 : les dépenses sont rattachées au logement, une
// période au-delà de la fin du bail compterait celles du bail suivant) : la
// période s'arrête à cette date, et rien à calculer une fois qu'elle est
// couverte.
export function periodeRegularisationAnnuelle(
  anniversaire: string,
  finDernierBilan: string | null,
  dateDebutBail: string,
  dateFinBail: string | null
): PeriodeRegularisation | null {
  if (!estDateIsoValide(anniversaire)) {
    throw new Error(`Date anniversaire invalide : "${anniversaire}" (attendu AAAA-MM-JJ).`);
  }
  if (!estDateIsoValide(dateDebutBail)) {
    throw new Error(`Date de début du bail invalide : "${dateDebutBail}" (attendu AAAA-MM-JJ).`);
  }
  verifierDateFinBail(dateFinBail);
  const { annee, mois, jour } = decomposerDate(anniversaire);
  const jourDebut = mois === 2 && jour === 29 ? 28 : jour;
  const debutAnnee = `${annee - 1}-${String(mois).padStart(2, "0")}-${String(jourDebut).padStart(2, "0")}`;
  const veille = ajouterJours(anniversaire, -1);
  const periodeFin = dateFinBail !== null && dateFinBail < veille ? dateFinBail : veille;

  // Avec un bilan : toujours le lendemain (contiguïté d'abord). Sans bilan :
  // l'anniversaire précédent, jamais avant le début du bail.
  const periodeDebut =
    finDernierBilan !== null ? ajouterJours(finDernierBilan, 1) : debutAnnee < dateDebutBail ? dateDebutBail : debutAnnee;
  return periodeDebut <= periodeFin ? { periodeDebut, periodeFin } : null;
}

// Déclenchement manuel d'un bilan (compléments du 2026-11-28, commit 7) :
// message du refus, ou null si la période est acceptée. Ordre : fin avant le
// début (message existant), fin au plus tard à la date de fin du bail quand
// elle est renseignée (décision du 2026-12-02, 21 h 20 ; avant « hier » :
// c'est la borne la plus précise quand le bail est fini), fin au plus tard la VEILLE (Paris, comme le
// déclenchement automatique — décision du 2026-11-28 : les versements et
// dépenses du jour peuvent encore être saisis ; un bilan finissant aujourd'hui
// ou plus tard laisserait des jours tenus pour régularisés sans leurs
// écritures), puis la continuité (refusContinuiteRegularisation :
// chevauchement, trou, début avant le début du bail).
// Dates strictement AAAA-MM-JJ (erreur explicite sinon) : une date avec
// heure (« 2026-06-30T00:00:00Z ») fausserait la comparaison de chaînes et
// laisserait passer un chevauchement (relecture du commit 7).
export function messageDatePeriodeInvalide(periode: PeriodeRegularisation): string | null {
  if (!estDateIsoValide(periode.periodeDebut)) {
    return `Date de début de période invalide : "${periode.periodeDebut}" (attendu AAAA-MM-JJ).`;
  }
  if (!estDateIsoValide(periode.periodeFin)) {
    return `Date de fin de période invalide : "${periode.periodeFin}" (attendu AAAA-MM-JJ).`;
  }
  return null;
}

export function refusPeriodeRegularisationManuelle(
  periode: PeriodeRegularisation,
  bilansExistants: readonly PeriodeRegularisation[],
  aujourdHui: string,
  dateDebutBail: string,
  dateFinBail: string | null
): string | null {
  const bornes = refusBornesPeriode(periode, dateFinBail);
  if (bornes) {
    return bornes;
  }
  const hier = ajouterJours(aujourdHui, -1);
  if (periode.periodeFin > hier) {
    return `La fin de période doit être au plus tard hier (${formaterDateCourteFr(hier)}) : les versements et dépenses du jour peuvent encore être saisis.`;
  }
  return refusContinuiteRegularisation(periode, bilansExistants, dateDebutBail, dateFinBail);
}

// Dates valides (erreur explicite sinon), fin avant le début, fin après la
// date de fin du bail quand elle est renseignée.
function refusBornesPeriode(periode: PeriodeRegularisation, dateFinBail: string | null): string | null {
  const dateInvalide = messageDatePeriodeInvalide(periode);
  if (dateInvalide) {
    throw new Error(dateInvalide);
  }
  verifierDateFinBail(dateFinBail);
  if (periode.periodeFin < periode.periodeDebut) {
    return "La fin de période ne peut pas précéder le début de période.";
  }
  if (dateFinBail !== null && periode.periodeFin > dateFinBail) {
    return `La fin de période ne peut pas dépasser la fin du bail (${formaterDateCourteFr(dateFinBail)}) : les charges du logement après cette date ne concernent plus ce bail.`;
  }
  return null;
}

function verifierDateFinBail(dateFinBail: string | null): void {
  if (dateFinBail !== null && !estDateIsoValide(dateFinBail)) {
    throw new Error(`Date de fin du bail invalide : "${dateFinBail}" (attendu AAAA-MM-JJ).`);
  }
}

// Continuité des bilans d'un bail, contrôlée au point d'enregistrement du
// bilan (déclenchement manuel ET automatique, sous le verrou du bail) :
// message du refus, ou null. Ordre : fin avant le début, fin après la date
// de fin du bail, chevauchement d'un
// bilan existant (chaque euro dans un seul bilan ; bornes incluses, deux
// périodes se chevauchent dès qu'elles partagent un jour), puis le trou
// (refusTrouRegularisation). Pas de contrôle de la date du jour ici : il
// est propre au déclenchement manuel (refusPeriodeRegularisationManuelle).
export function refusContinuiteRegularisation(
  periode: PeriodeRegularisation,
  bilansExistants: readonly PeriodeRegularisation[],
  dateDebutBail: string,
  dateFinBail: string | null
): string | null {
  const bornes = refusBornesPeriode(periode, dateFinBail);
  if (bornes) {
    return bornes;
  }
  const tries = [...bilansExistants].sort((a, b) => a.periodeDebut.localeCompare(b.periodeDebut));
  const chevauche = tries.find((bilan) => bilan.periodeDebut <= periode.periodeFin && bilan.periodeFin >= periode.periodeDebut);
  if (chevauche) {
    const dernier = dernierBilan(tries)!;
    return `Cette période chevauche le bilan déjà calculé du ${formaterDateCourteFr(chevauche.periodeDebut)} au ${formaterDateCourteFr(chevauche.periodeFin)}. Un nouveau bilan peut commencer le ${formaterDateCourteFr(ajouterJours(dernier.periodeFin, 1))}, lendemain du dernier bilan calculé.`;
  }
  return refusTrouRegularisation(periode, bilansExistants, dateDebutBail);
}

// Règle « pas de trou » (décision du 2026-12-02 ; cohérence de
// l'application, pas une interprétation de l'art. 23 de la loi
// n° 89-462) : le premier bilan d'un bail commence à n'importe quelle date à
// partir du début du bail ; chaque bilan suivant commence EXACTEMENT le
// lendemain du dernier bilan (celui qui finit le plus tard). Un bilan placé
// avant le dernier (avant le premier, ou dans un trou ancien) est refusé :
// la régularisation antérieure se fait sur papier. Les bilans déjà
// enregistrés ne sont jamais modifiés. Appelée après le contrôle du
// chevauchement (refusContinuiteRegularisation).
export function refusTrouRegularisation(
  periode: PeriodeRegularisation,
  bilansExistants: readonly PeriodeRegularisation[],
  dateDebutBail: string
): string | null {
  if (!estDateIsoValide(dateDebutBail)) {
    throw new Error(`Date de début du bail invalide : "${dateDebutBail}" (attendu AAAA-MM-JJ).`);
  }
  const dernier = dernierBilan(bilansExistants);
  if (!dernier) {
    return periode.periodeDebut < dateDebutBail
      ? `Le premier bilan ne peut pas commencer avant le début du bail (${formaterDateCourteFr(dateDebutBail)}).`
      : null;
  }
  const debutAttendu = ajouterJours(dernier.periodeFin, 1);
  if (periode.periodeDebut === debutAttendu) {
    return null;
  }
  const situation = periode.periodeDebut > debutAttendu ? "laisse un trou après" : "précède";
  return `Cette période ${situation} le dernier bilan calculé (du ${formaterDateCourteFr(dernier.periodeDebut)} au ${formaterDateCourteFr(dernier.periodeFin)}) : un nouveau bilan doit commencer le ${formaterDateCourteFr(debutAttendu)}, lendemain du dernier bilan calculé.`;
}

// Bilan qui finit le plus tard (à fin égale, celui qui commence le plus
// tard), ou null s'il n'y en a aucun.
function dernierBilan(bilans: readonly PeriodeRegularisation[]): PeriodeRegularisation | null {
  return bilans.reduce<PeriodeRegularisation | null>((dernier, bilan) => {
    if (dernier === null || bilan.periodeFin > dernier.periodeFin) {
      return bilan;
    }
    return bilan.periodeFin === dernier.periodeFin && bilan.periodeDebut > dernier.periodeDebut ? bilan : dernier;
  }, null);
}
