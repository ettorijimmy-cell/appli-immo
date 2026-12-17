import { formaterDateCourteFr } from "../dates/calendrier";

/**
 * Décision 4 de Jimmy du 2026-12-14 (défaut T8 de l'audit) : un versement
 * daté après la date du jour est refusé. `aujourdHui` est la date du jour
 * à Paris (AAAA-MM-JJ), fournie par l'appelant (dateDuJourParis côté
 * backend). Comparaison de chaînes AAAA-MM-JJ, déjà validées par le DTO.
 * null si la date est acceptée (le jour même compris).
 */
export function refusDateVersementFuture(dateVersement: string, aujourdHui: string): string | null {
  return refusDateFuture("date du versement", dateVersement, aujourdHui);
}

/**
 * Même règle, même message, pour les autres dates qui ne peuvent pas être
 * dans le futur (décision 18 de Jimmy du 2026-12-17) : date de naissance
 * (locataire, garant), date de déclaration d'un sinistre, date du dernier
 * entretien d'un équipement, date d'un remboursement. `libelle` commence
 * par « date » (« date de naissance ») ; le message dit « La date de
 * naissance (…) ne peut pas être après aujourd'hui (…). ».
 */
export function refusDateFuture(libelle: string, date: string, aujourdHui: string): string | null {
  if (date > aujourdHui) {
    return `La ${libelle} (${formaterDateCourteFr(date)}) ne peut pas être après aujourd'hui (${formaterDateCourteFr(aujourdHui)}).`;
  }
  return null;
}
