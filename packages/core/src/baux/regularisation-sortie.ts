import {
  dateFinBornanteRegularisation,
  debutPeriodeRegularisationApres,
  type StatutBailRegularisation
} from "../charges/periode-regularisation";
import { formaterDateCourteFr } from "../dates/calendrier";
import { montantEnCentimes } from "../paiements/montant";
import { dateLimiteSolde, LIBELLE_DATE_APPROBATION_A_SAISIR, type TypeHabitat } from "./restitution-depot";

// Régularisation des charges de sortie (petites suites, commit 8,
// décisions de Jimmy du 2026-12-01). Signalement CALCULÉ, jamais stocké :
// pas de tâche, pas de nouveau type ; il disparaît dès qu'un bilan de
// régularisation couvre la période jusqu'à baux.date_fin (Q4). Textes :
// loi n° 89-462, art. 23 (« Les charges locatives peuvent donner lieu au
// versement de provisions et doivent, en ce cas, faire l'objet d'une
// régularisation annuelle ») et art. 22, al. 3 et 5.

export interface EcheancePourProvisions {
  type: "loyer" | "charges" | "depot_garantie";
  montant: string;
  charges: string | null;
  archivedAt: Date | string | null;
}

/**
 * Le bail a-t-il eu des provisions pour charges (plan B.5) ? Provisions
 * actuelles du bail positives, ou une échéance de loyer non archivée dont la
 * part de charges FIGÉE est positive (baux.provisions_charges n'est pas
 * historisé : il a pu être remis à 0 après avoir été versé), ou une
 * échéance « charges » saisie à part, non archivée, de montant positif —
 * mêmes échéances que le calcul du bilan (RegularisationChargesService ;
 * relecture du commit 8, I-1). Une échéance de loyer ancienne sans
 * décomposition (charges NULL) ne compte pas, comme dans le bilan.
 */
export function bailAEuDesProvisions(provisionsCharges: string | null, echeances: readonly EcheancePourProvisions[]): boolean {
  if (provisionsCharges !== null && montantEnCentimes(provisionsCharges) > 0) {
    return true;
  }
  return echeances.some((echeance) => {
    if (echeance.archivedAt !== null) {
      return false;
    }
    if (echeance.type === "charges") {
      return montantEnCentimes(echeance.montant) > 0;
    }
    return echeance.type === "loyer" && echeance.charges !== null && montantEnCentimes(echeance.charges) > 0;
  });
}

export interface EntreeRegularisationSortie {
  sortieActive: boolean;
  // Choix (a) du 2026-12-02 : la date de fin d'un bail actif ne borne pas
  // la régularisation (dateFinBornanteRegularisation).
  statutBail: StatutBailRegularisation;
  dateDebutBail: string;
  dateFinBail: string | null;
  aEuDesProvisions: boolean;
  finDernierBilan: string | null;
  dateLimiteRestitution: string;
  typeHabitat: TypeHabitat | null;
  provisionConserveeCentimes: number | null;
  soldeImmediatConvenu: boolean;
  dateApprobationComptesImmeuble: string | null;
  soldeRegleLe: string | null;
}

export type RegularisationSortie =
  | { etat: "sans_provisions" }
  | {
      etat: "a_faire";
      nature: "unique" | "provisoire";
      periodeDebut: string;
      periodeFin: string;
      dateLimiteRestitution: string;
    }
  | { etat: "definitive_a_faire"; dateLimite: string | null; libelleDateManquante: string | null }
  | { etat: "faite" };

/**
 * Signalement de la régularisation des charges de sortie (plan B.3, B.5 ;
 * décisions Q4, Q5, Q7) :
 * - null : pas de sortie active (Q7 : bail résilié sans remise des clés
 *   saisie → rien) ou pas de date de fin bornante (bail actif : choix a du
 *   2026-12-02, dateFinBornanteRegularisation) ;
 * - « sans_provisions » : rien à régulariser (art. 23, « en ce cas ») ;
 * - « a_faire » tant que le dernier bilan est absent ou antérieur à
 *   baux.date_fin : période du lendemain du dernier bilan (ou du début du
 *   bail) à la date de fin, avec la date limite de restitution du dépôt
 *   (Q2 : seulement cette date, sans conseil). « provisoire » en immeuble
 *   collectif avec une provision conservée (arrêté des comptes provisoire,
 *   art. 22, al. 5), « unique » sinon (solde immédiat convenu compris) ;
 * - « definitive_a_faire » (immeuble collectif avec provision, bilan
 *   provisoire fait) tant que le solde du dépôt n'est pas réglé : la
 *   régularisation définitive est saisie comme solde du dépôt (Q5, piste
 *   a), dans le mois qui suit l'approbation des comptes ;
 * - « faite » sinon.
 */
export function regularisationSortieAFaire(entree: EntreeRegularisationSortie): RegularisationSortie | null {
  const dateFinBail = dateFinBornanteRegularisation(entree.statutBail, entree.dateFinBail);
  if (!entree.sortieActive || dateFinBail === null) {
    return null;
  }
  if (!entree.aEuDesProvisions) {
    return { etat: "sans_provisions" };
  }
  const avecSolde = depotAvecSolde(entree);
  if (entree.finDernierBilan === null || entree.finDernierBilan < dateFinBail) {
    return {
      etat: "a_faire",
      nature: avecSolde ? "provisoire" : "unique",
      periodeDebut: debutPeriodeRegularisationApres(entree.finDernierBilan, entree.dateDebutBail),
      periodeFin: dateFinBail,
      dateLimiteRestitution: entree.dateLimiteRestitution
    };
  }
  if (avecSolde && entree.soldeRegleLe === null) {
    const approbation = entree.dateApprobationComptesImmeuble;
    return {
      etat: "definitive_a_faire",
      dateLimite: approbation === null ? null : dateLimiteSolde(approbation),
      libelleDateManquante: approbation === null ? LIBELLE_DATE_APPROBATION_A_SAISIR : null
    };
  }
  return { etat: "faite" };
}

/** Une régularisation de sortie reste-t-elle à faire (provisoire, unique ou définitive) ? */
export function regularisationSortieEnAttente(regularisation: RegularisationSortie | null): boolean {
  return regularisation?.etat === "a_faire" || regularisation?.etat === "definitive_a_faire";
}

/**
 * Signalement Q2 (décision de Jimmy du 2026-12-04, 08 h 40), jamais
 * bloquant : en immeuble collectif avec une provision conservée (le dépôt
 * a un solde, art. 22, al. 5), le solde réglé alors qu'AUCUNE date
 * d'approbation des comptes de l'immeuble n'est saisie. La régularisation
 * passe quand même à « faite » (regularisationSortieAFaire) ; ce message
 * invite à saisir la date pour vérifier la régularisation définitive, qui
 * suit l'approbation des comptes. null sinon (sans sortie active, sans
 * solde, solde non réglé, ou date d'approbation saisie). Un règlement daté
 * AVANT une date d'approbation saisie n'est pas signalé (non décidé).
 */
export function signalementSoldeAvantApprobation(entree: EntreeRegularisationSortie): string | null {
  if (!depotAvecSolde(entree) || entree.soldeRegleLe === null || entree.dateApprobationComptesImmeuble !== null) {
    return null;
  }
  // Seulement avec une régularisation « faite » (relecture du 2026-12-04) :
  // ni sans provisions, ni bilan provisoire à faire, ni bail sans date de
  // fin bornante, ni sans sortie active.
  if (regularisationSortieAFaire(entree)?.etat !== "faite") {
    return null;
  }
  return `Solde du dépôt réglé le ${formaterDateCourteFr(entree.soldeRegleLe)} avant la saisie de la date d'approbation des comptes de l'immeuble : saisissez cette date pour vérifier la régularisation définitive.`;
}

// Immeuble collectif avec une provision conservée, sans solde immédiat
// convenu : le dépôt a un solde, restitué après l'approbation des comptes
// (art. 22, al. 5). Même condition pour regularisationSortieAFaire et le
// signalement Q2.
function depotAvecSolde(entree: EntreeRegularisationSortie): boolean {
  return (
    entree.typeHabitat === "collectif" &&
    !entree.soldeImmediatConvenu &&
    entree.provisionConserveeCentimes !== null &&
    entree.provisionConserveeCentimes > 0
  );
}
