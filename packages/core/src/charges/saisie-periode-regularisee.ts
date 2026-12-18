import { estDateIsoValide, formaterDateCourteFr } from "../dates/calendrier";
import type { PeriodeRegularisation } from "./periode-regularisation";

// Décision 12 du 2026-12-14 (défaut D8 de l'audit) : un versement ou une
// dépense récupérable daté dans une période de charges déjà régularisée
// n'entre pas dans le bilan déjà calculé (un bilan enregistré n'est jamais
// recalculé ni chevauché : refusContinuiteRegularisation). Avertissement à
// l'enregistrement, jamais un refus.

/**
 * Bilan enregistré dont la période (bornes incluses, comme
 * calculerBilanPourBail) contient la date, ou null. Les bilans d'un même
 * bail ne se chevauchent jamais ; s'il y en a plusieurs (plusieurs baux du
 * même logement), le plus récent.
 */
export function periodeRegulariseeContenant(
  date: string,
  bilans: readonly PeriodeRegularisation[]
): PeriodeRegularisation | null {
  if (!estDateIsoValide(date)) {
    throw new Error(`Date invalide : "${date}" (attendu AAAA-MM-JJ).`);
  }
  let retenue: PeriodeRegularisation | null = null;
  for (const bilan of bilans) {
    if (bilan.periodeDebut <= date && date <= bilan.periodeFin && (retenue === null || bilan.periodeFin > retenue.periodeFin)) {
      retenue = bilan;
    }
  }
  return retenue;
}

/**
 * Un versement n'entre dans un bilan que sur une échéance de loyer ou de
 * charges ; sur une échéance de loyer, seulement quand sa décomposition
 * loyer/charges est figée (même règle que calculerBilanPourBail, qui exclut
 * les autres).
 */
export function versementEntreDansRegularisation(typePaiement: string, loyerHorsCharges: string | null): boolean {
  return typePaiement === "charges" || (typePaiement === "loyer" && loyerHorsCharges !== null);
}

export type NatureSaisieRegularisee = "versement" | "depense";

export function avertissementSaisiePeriodeRegularisee(
  nature: NatureSaisieRegularisee,
  periode: PeriodeRegularisation
): string {
  const quoi = nature === "versement" ? "Ce versement est daté" : "Cette dépense récupérable est datée";
  return `${quoi} dans une période de charges déjà régularisée (du ${formaterDateCourteFr(periode.periodeDebut)} au ${formaterDateCourteFr(periode.periodeFin)}) : le bilan de cette période, déjà calculé, n'en tient pas compte. À reprendre à la main si besoin.`;
}
