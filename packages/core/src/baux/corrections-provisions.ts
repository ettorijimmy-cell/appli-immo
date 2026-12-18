import { estDateIsoValide, formaterDateCourteFr } from "../dates/calendrier";
import { centimesVersMontant, montantEnCentimes } from "../paiements/montant";
import { formaterMontantChiffres } from "../texte/formater-montant";

/**
 * « Corriger les provisions » (lot 5, défaut D2 de l'audit du 2026-12-14,
 * décision 13 ; réponses de Jimmy du 2026-12-18) : hors brouillon, les
 * provisions pour charges ne se modifient plus dans « Modifier » mais par
 * une correction tracée (date d'effet, motif, ancienne et nouvelle
 * valeur), sur le modèle de « Corriger le loyer ».
 * - Date d'effet saisie : pas avant le début du bail, pas avant la date
 *   d'effet de la dernière correction des provisions, pas après
 *   aujourd'hui.
 * - Échéances de loyer datées à partir de la date d'effet : celles sans
 *   aucun versement, au mois plein des anciennes provisions, sont
 *   recalculées (charges = nouvelles provisions, montant = loyer hors
 *   charges + nouvelles provisions) ; les autres sont listées à revoir
 *   (versement reçu, détail loyer / charges absent, mois d'entrée au
 *   prorata, mois de fin d'un bail en préavis ou résilié, charges ou
 *   montant différents du mois plein attendu).
 */

export const MESSAGE_PROVISIONS_IDENTIQUES = "Les nouvelles provisions sont identiques aux provisions actuelles.";

export const MESSAGE_PROVISIONS_BAIL_BROUILLON =
  "Ce bail est en brouillon : modifiez les provisions pour charges depuis « Modifier ».";

/** Hors brouillon, les provisions ne changent que par « Corriger les provisions ». */
export function messageVerrouProvisions(statut: string): string {
  return `Les provisions pour charges ne se modifient plus ici : utilisez « Corriger les provisions » (date d'effet et motif obligatoires) (statut actuel du bail : ${statut}).`;
}

/**
 * Date d'effet refusée, ou null. `derniereDateEffet` : date d'effet de la
 * dernière correction des provisions non archivée (null s'il n'y en a pas).
 */
export function messageRefusDateEffetProvisions(
  dateDebutBail: string,
  dateEffet: string,
  aujourdhui: string,
  derniereDateEffet: string | null
): string | null {
  if (!estDateIsoValide(dateEffet)) {
    return "La date d'effet doit être une date valide (AAAA-MM-JJ).";
  }
  if (dateEffet < dateDebutBail) {
    return `La date d'effet ne peut pas être antérieure à la date de début du bail (${formaterDateCourteFr(dateDebutBail)}).`;
  }
  if (dateEffet > aujourdhui) {
    return "La date d'effet ne peut pas être postérieure à aujourd'hui.";
  }
  if (derniereDateEffet !== null && dateEffet < derniereDateEffet) {
    return `La date d'effet ne peut pas être antérieure à celle de la dernière correction des provisions (${formaterDateCourteFr(derniereDateEffet)}).`;
  }
  return null;
}

export interface CorrectionProvisionsHistorique {
  dateEffet: string;
  /** null : le bail n'avait pas de provisions. */
  provisionsAvant: string | null;
  archivee: boolean;
  /**
   * Identifiant UUID v7, généré par le backend au moment de l'insertion,
   * donc après le verrou du bail : croissant dans l'ordre réel des
   * corrections, il départage deux corrections à la même date d'effet.
   * (created_at = début de la transaction en Postgres, pas fiable ici.)
   */
  id: string;
}

/**
 * Provisions en vigueur à `date` : la valeur d'avant de la première
 * correction (non archivée) dont la date d'effet est postérieure à `date`
 * (à date d'effet égale, la première enregistrée, par son id) ; à défaut, les
 * provisions actuelles du bail.
 */
export function provisionsEnVigueur(
  date: string,
  provisionsActuelles: string | null,
  corrections: readonly CorrectionProvisionsHistorique[]
): string | null {
  const cle = (c: CorrectionProvisionsHistorique) => `${c.dateEffet}|${c.id}`;
  const suivante = corrections
    .filter((correction) => !correction.archivee && correction.dateEffet > date)
    .sort((a, b) => (cle(a) < cle(b) ? -1 : cle(a) > cle(b) ? 1 : 0))[0];
  return suivante ? suivante.provisionsAvant : provisionsActuelles;
}

export interface EcheanceProvisionsACorriger {
  id: string;
  type: string;
  dateEcheance: string;
  archivee: boolean;
  montant: string;
  loyerHorsCharges: string | null;
  charges: string | null;
  /** Somme des versements actifs. */
  montantRecu: string;
}

export type MotifEcheanceProvisionsARevoir =
  | "versement"
  | "sans_detail"
  | "mois_d_entree"
  | "mois_de_fin"
  | "montant_different";

export interface PlanCorrectionProvisions {
  recalculs: { paiementId: string; dateEcheance: string; montant: string; loyerHorsCharges: string; charges: string }[];
  aRevoir: { paiementId: string; dateEcheance: string; charges: string | null; motif: MotifEcheanceProvisionsARevoir }[];
}

export function planCorrectionProvisions(params: {
  echeances: readonly EcheanceProvisionsACorriger[];
  dateEffet: string;
  anciennesProvisions: string | null;
  nouvellesProvisions: string;
  /** Début du bail : son mois est au prorata s'il ne commence pas le 1er. */
  dateDebutBail: string;
  /** Mois (AAAA-MM) de fin d'un bail en préavis ou résilié, sinon null. */
  moisDeFin: string | null;
}): PlanCorrectionProvisions {
  // Mois d'entrée au prorata : toujours à revoir. Sans ce contrôle, un bail
  // sans provisions (charges du mois d'entrée à 0,00, égales aux
  // « anciennes ») verrait son loyer au prorata complété des provisions
  // pleines (relecture financial-logic-reviewer du 2026-12-18).
  const moisEntreeProrata = params.dateDebutBail.endsWith("-01") ? null : params.dateDebutBail.slice(0, 7);
  const anciennes = montantEnCentimes(params.anciennesProvisions ?? "0");
  const nouvelles = montantEnCentimes(params.nouvellesProvisions);
  const plan: PlanCorrectionProvisions = { recalculs: [], aRevoir: [] };
  const concernees = params.echeances
    .filter((e) => e.type === "loyer" && !e.archivee && e.dateEcheance >= params.dateEffet)
    .sort((a, b) => (a.dateEcheance < b.dateEcheance ? -1 : a.dateEcheance > b.dateEcheance ? 1 : 0));
  for (const echeance of concernees) {
    const aRevoir = (motif: MotifEcheanceProvisionsARevoir) =>
      plan.aRevoir.push({ paiementId: echeance.id, dateEcheance: echeance.dateEcheance, charges: echeance.charges, motif });
    if (montantEnCentimes(echeance.montantRecu) > 0) {
      aRevoir("versement");
    } else if (echeance.loyerHorsCharges === null || echeance.charges === null) {
      aRevoir("sans_detail");
    } else if (moisEntreeProrata !== null && echeance.dateEcheance.slice(0, 7) === moisEntreeProrata) {
      aRevoir("mois_d_entree");
    } else if (params.moisDeFin !== null && echeance.dateEcheance.slice(0, 7) === params.moisDeFin) {
      aRevoir("mois_de_fin");
    } else if (
      montantEnCentimes(echeance.charges) !== anciennes ||
      montantEnCentimes(echeance.montant) !== montantEnCentimes(echeance.loyerHorsCharges) + montantEnCentimes(echeance.charges)
    ) {
      aRevoir("montant_different");
    } else {
      const loyer = montantEnCentimes(echeance.loyerHorsCharges);
      plan.recalculs.push({
        paiementId: echeance.id,
        dateEcheance: echeance.dateEcheance,
        montant: centimesVersMontant(loyer + nouvelles),
        loyerHorsCharges: centimesVersMontant(loyer),
        charges: centimesVersMontant(nouvelles)
      });
    }
  }
  return plan;
}

const LIBELLES_MOTIF: Record<MotifEcheanceProvisionsARevoir, string> = {
  versement: "versement déjà reçu",
  sans_detail: "sans détail loyer / charges",
  mois_d_entree: "mois d'entrée au prorata",
  mois_de_fin: "mois de fin du bail",
  montant_different: "charges différentes des provisions (prorata ou saisie)"
};

/** Message affiché après la correction : échéances recalculées et à revoir. */
export function messageCorrectionProvisions(plan: PlanCorrectionProvisions, nouvellesProvisions: string): string {
  const euros = (montant: string) => `${formaterMontantChiffres(montantEnCentimes(montant))} €`;
  const phrases: string[] = [];
  if (plan.recalculs.length === 0) {
    phrases.push("Aucune échéance impayée n'a été recalculée.");
  } else {
    const liste = plan.recalculs.map((r) => `${formaterDateCourteFr(r.dateEcheance)} (${euros(r.montant)})`).join(", ");
    phrases.push(
      `${plan.recalculs.length === 1 ? "Échéance impayée recalculée" : "Échéances impayées recalculées"} avec les nouvelles provisions (${euros(nouvellesProvisions)}) : ${liste}.`
    );
  }
  if (plan.aRevoir.length > 0) {
    const liste = plan.aRevoir
      .map(
        (e) =>
          `${formaterDateCourteFr(e.dateEcheance)} (charges ${e.charges === null ? "non détaillées" : euros(e.charges)}, ${LIBELLES_MOTIF[e.motif]})`
      )
      .join(", ");
    phrases.push(`À revoir à la main, non modifiées : ${liste}.`);
  }
  phrases.push("Les prochaines échéances seront générées avec les nouvelles provisions.");
  return phrases.join(" ");
}
