import { formaterDateCourteFr } from "../dates/calendrier";
import { formaterMontantChiffres } from "../texte/formater-montant";
import { montantEnCentimes } from "./montant";

/**
 * Remboursement actif d'un bail, tel que lu en base (montant en chaîne
 * décimale, date AAAA-MM-JJ). `id` sert seulement à départager deux
 * remboursements du même jour (UUID v7 : ordre de création).
 */
export interface RemboursementActifBail {
  id: string;
  type: "trop_percu" | "depot_garantie";
  montantRembourse: string;
  dateRemboursement: string;
}

/**
 * Décision 16 de Jimmy (2026-12-17) : sur un bail, le total remboursé
 * (remboursements actifs, avec ou sans échéance liée) ne dépasse jamais le
 * total reçu (versements actifs de toutes ses échéances). Contrôle fait
 * APRÈS l'opération (annulation d'un versement, archivage d'une échéance) :
 * `centimesRecus` est le total reçu une fois l'opération faite.
 *
 * null si la règle est respectée. Sinon, le message nomme les remboursements
 * à archiver d'abord : les plus récents (date, puis ordre de création),
 * jusqu'à couvrir le dépassement — les archiver suffit à rendre l'opération
 * possible.
 */
export function refusRembourseAuDelaDuRecuBail(
  action: string,
  centimesRecus: number,
  remboursementsActifs: readonly RemboursementActifBail[]
): string | null {
  const centimesRembourses = remboursementsActifs.reduce((total, r) => total + montantEnCentimes(r.montantRembourse), 0);
  if (centimesRembourses <= centimesRecus) {
    return null;
  }

  const plusRecents = [...remboursementsActifs].sort((a, b) =>
    a.dateRemboursement === b.dateRemboursement
      ? b.id.localeCompare(a.id)
      : b.dateRemboursement.localeCompare(a.dateRemboursement)
  );
  const aArchiver: RemboursementActifBail[] = [];
  let restant = centimesRembourses;
  for (const remboursement of plusRecents) {
    if (restant <= centimesRecus) {
      break;
    }
    const centimes = montantEnCentimes(remboursement.montantRembourse);
    // Une retenue totale (0 € remboursé) ne réduit pas le dépassement :
    // jamais nommée.
    if (centimes === 0) {
      continue;
    }
    aArchiver.push(remboursement);
    restant -= centimes;
  }

  const noms = aArchiver.map(nommerRemboursement);
  const consigne =
    noms.length === 1
      ? `Archivez d'abord le remboursement ${noms[0]}.`
      : `Archivez d'abord les remboursements ${noms.slice(0, -1).join(", ")} et ${noms[noms.length - 1]}.`;
  return `${action} : ${formaterMontantChiffres(centimesRembourses)} € ont été remboursés sur ce bail, il n'en resterait que ${formaterMontantChiffres(Math.max(centimesRecus, 0))} € reçus. ${consigne}`;
}

function nommerRemboursement(remboursement: RemboursementActifBail): string {
  const nature = remboursement.type === "depot_garantie" ? "de dépôt de garantie" : "de trop-perçu";
  return `${nature} du ${formaterDateCourteFr(remboursement.dateRemboursement)} (${formaterMontantChiffres(montantEnCentimes(remboursement.montantRembourse))} €)`;
}
