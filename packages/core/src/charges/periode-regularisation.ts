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

// Début d'une nouvelle période : le lendemain de la fin du dernier bilan
// enregistré pour ce bail, ou le début du bail s'il n'y en a aucun.
export function debutPeriodeRegularisationApres(finDernierBilan: string | null, dateDebutBail: string): string {
  return finDernierBilan === null ? dateDebutBail : ajouterJours(finDernierBilan, 1);
}

// Période du déclenchement automatique, le jour anniversaire du bail : de
// l'anniversaire précédent (inclus) à la veille de l'anniversaire (incluse).
// Si un bilan déjà enregistré couvre une partie de cette année (bilan
// manuel, ou bilan calculé avant ce commit et finissant le jour
// anniversaire), la période reprend au lendemain de sa fin. Rien à calculer
// (null) si ce bilan couvre déjà jusqu'à la veille.
//
// 29 février : l'année précédente n'est jamais bissextile, le début se
// replie sur le 28 février (règle existante du job, inchangée).
export function periodeRegularisationAnnuelle(
  anniversaire: string,
  finDernierBilan: string | null
): PeriodeRegularisation | null {
  if (!estDateIsoValide(anniversaire)) {
    throw new Error(`Date anniversaire invalide : "${anniversaire}" (attendu AAAA-MM-JJ).`);
  }
  const { annee, mois, jour } = decomposerDate(anniversaire);
  const jourDebut = mois === 2 && jour === 29 ? 28 : jour;
  const debutAnnee = `${annee - 1}-${String(mois).padStart(2, "0")}-${String(jourDebut).padStart(2, "0")}`;
  const periodeFin = ajouterJours(anniversaire, -1);

  const repriseApresBilan = finDernierBilan === null ? null : ajouterJours(finDernierBilan, 1);
  const periodeDebut = repriseApresBilan !== null && repriseApresBilan > debutAnnee ? repriseApresBilan : debutAnnee;
  return periodeDebut <= periodeFin ? { periodeDebut, periodeFin } : null;
}

// Déclenchement manuel d'un bilan (compléments du 2026-11-28, commit 7) :
// message du refus, ou null si la période est acceptée. Ordre : fin avant le
// début (message existant), fin au plus tard la VEILLE (Paris, comme le
// déclenchement automatique — décision du 2026-11-28 : les versements et
// dépenses du jour peuvent encore être saisis ; un bilan finissant aujourd'hui
// ou plus tard laisserait des jours tenus pour régularisés sans leurs
// écritures), puis chevauchement d'un
// bilan existant du même bail (chaque euro dans un seul bilan). Bornes
// incluses : deux périodes se chevauchent dès qu'elles partagent un jour.
// La « première date possible » est le lendemain du dernier bilan ; une
// période placée dans un trou ancien, avant le premier bilan, reste permise.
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
  aujourdHui: string
): string | null {
  const dateInvalide = messageDatePeriodeInvalide(periode);
  if (dateInvalide) {
    throw new Error(dateInvalide);
  }
  if (periode.periodeFin < periode.periodeDebut) {
    return "La fin de période ne peut pas précéder le début de période.";
  }
  const hier = ajouterJours(aujourdHui, -1);
  if (periode.periodeFin > hier) {
    return `La fin de période doit être au plus tard hier (${formaterDateCourteFr(hier)}) : les versements et dépenses du jour peuvent encore être saisis.`;
  }
  const tries = [...bilansExistants].sort((a, b) => a.periodeDebut.localeCompare(b.periodeDebut));
  const chevauche = tries.find((bilan) => bilan.periodeDebut <= periode.periodeFin && bilan.periodeFin >= periode.periodeDebut);
  if (!chevauche) {
    return null;
  }
  const finDernierBilan = tries.reduce((max, bilan) => (bilan.periodeFin > max ? bilan.periodeFin : max), chevauche.periodeFin);
  return `Cette période chevauche le bilan déjà calculé du ${formaterDateCourteFr(chevauche.periodeDebut)} au ${formaterDateCourteFr(chevauche.periodeFin)}. Un nouveau bilan peut commencer le ${formaterDateCourteFr(ajouterJours(finDernierBilan, 1))}, lendemain du dernier bilan calculé.`;
}
