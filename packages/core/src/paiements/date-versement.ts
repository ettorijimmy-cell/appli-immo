import { formaterDateCourteFr } from "../dates/calendrier";

/**
 * Décision 4 de Jimmy du 2026-12-14 (défaut T8 de l'audit) : un versement
 * daté après la date du jour est refusé. `aujourdHui` est la date du jour
 * à Paris (AAAA-MM-JJ), fournie par l'appelant (dateDuJourParis côté
 * backend). Comparaison de chaînes AAAA-MM-JJ, déjà validées par le DTO.
 * null si la date est acceptée (le jour même compris).
 */
export function refusDateVersementFuture(dateVersement: string, aujourdHui: string): string | null {
  if (dateVersement > aujourdHui) {
    return `La date du versement (${formaterDateCourteFr(dateVersement)}) ne peut pas être après aujourd'hui (${formaterDateCourteFr(aujourdHui)}).`;
  }
  return null;
}
