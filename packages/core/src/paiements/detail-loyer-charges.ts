import {
  calculerDecompositionEcheanceEntree,
  calculerDecompositionEcheanceFin,
  calculerMontantEcheanceLoyer,
  type DecompositionEcheanceEntree
} from "../baux/echeances";
import { loyerHorsChargesEnVigueurAuCentimes, type RevisionPourLoyerEnVigueur } from "../baux/restitution-depot-entrees";
import { dateFinBornanteRegularisation, type StatutBailRegularisation } from "../charges/periode-regularisation";
import { estDateIsoValide } from "../dates/calendrier";
import { formaterMontantChiffres } from "../texte/formater-montant";
import { centimesVersMontant, montantEnCentimes } from "./montant";
import { verifierMontantSaisi } from "./verifier-montant-saisi";

// Détail loyer / charges d'une échéance de loyer saisie à la main (décision
// 41 de Jimmy du 2026-12-17) : le total et les charges sont saisis, le loyer
// hors charges est toujours la différence. La quittance imprime les deux
// (loi n° 89-462, art. 21).

/** Refus métier d'une saisie (le backend le traduit en 400). */
export class RefusDetailLoyer extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusDetailLoyer";
  }
}

export interface DetailLoyerCharges {
  loyerHorsCharges: string;
  charges: string;
}

/**
 * Loyer hors charges = total − charges, en centimes entiers : la somme des
 * deux vaut toujours exactement le total. Refus si les charges sont
 * négatives ou dépassent le total ; zéro et le total entier sont acceptés.
 */
export function detaillerLoyerCharges(montant: string, charges: string): DetailLoyerCharges {
  const centimesTotal = montantEnCentimes(montant);
  const centimesCharges = montantEnCentimes(charges);
  if (centimesCharges < 0) {
    throw new RefusDetailLoyer("Les charges ne peuvent pas être négatives.");
  }
  if (centimesCharges > centimesTotal) {
    throw new RefusDetailLoyer(
      `Les charges (${formaterMontantChiffres(centimesCharges)} €) ne peuvent pas dépasser le montant de l'échéance (${formaterMontantChiffres(Math.max(centimesTotal, 0))} €).`
    );
  }
  return {
    loyerHorsCharges: centimesVersMontant(centimesTotal - centimesCharges),
    charges: centimesVersMontant(centimesCharges)
  };
}

/**
 * Avertissement non bloquant (décision 42 de Jimmy du 2026-12-17) : montant
 * saisi inférieur à ce que le bail prévoit pour le mois (loyer + provisions,
 * prorata compris). Pour un paiement partiel, le bailleur délivre un reçu,
 * pas une quittance (loi n° 89-462, art. 21). null si le montant suffit, si
 * le bail ne prévoit rien, ou tant que la saisie n'est pas un montant
 * strictement positif (refusée à l'enregistrement).
 */
export function avertissementLoyerPartiel(montant: string, montantPrevu: string | null): string | null {
  if (montantPrevu === null || verifierMontantSaisi(montant, { zeroAutorise: false }) !== null) {
    return null;
  }
  const centimesPrevus = montantEnCentimes(montantPrevu);
  if (montantEnCentimes(montant) >= centimesPrevus) {
    return null;
  }
  return `Montant inférieur au loyer du bail pour ce mois (${formaterMontantChiffres(centimesPrevus)} €) : pour un paiement partiel, la loi prévoit un reçu et non une quittance.`;
}

export interface BailEcheancePrevue {
  statut: StatutBailRegularisation;
  loyerMensuel: string | null;
  provisionsCharges: string | null;
  dateDebut: string;
  dateFin: string | null;
}

/**
 * Échéance de loyer que le bail prévoit pour le mois de `dateEcheance` :
 * sert à préremplir « dont charges » et à signaler un montant inférieur.
 * Mêmes règles que les échéances créées par Briky : mois plein, sauf le mois
 * d'entrée et le mois de fin (préavis, bail résilié ou archivé), au prorata.
 * null quand le bail ne prévoit rien : loyer non renseigné, mois avant le
 * début ou après la fin.
 *
 * Loyer : celui en vigueur à la date de l'échéance (`revisions` =
 * indexations du bail, loyerHorsChargesEnVigueurAuCentimes). Provisions :
 * `bail.provisionsCharges`, que l'appelant remplace par celles en vigueur à
 * la date (provisionsEnVigueur, historique de « Corriger les provisions »,
 * lot 5, D2).
 */
export function echeanceLoyerPrevue(
  bail: BailEcheancePrevue,
  dateEcheance: string,
  revisions: readonly RevisionPourLoyerEnVigueur[]
): DecompositionEcheanceEntree | null {
  if (!estDateIsoValide(dateEcheance)) {
    throw new Error(`Date d'échéance invalide : "${dateEcheance}" (attendu AAAA-MM-JJ).`);
  }
  if (bail.loyerMensuel === null) {
    return null;
  }
  const mois = dateEcheance.slice(0, 7);
  const dateFin = dateFinBornanteRegularisation(bail.statut, bail.dateFin);
  if (mois < bail.dateDebut.slice(0, 7) || (dateFin !== null && mois > dateFin.slice(0, 7))) {
    return null;
  }
  const loyer = centimesVersMontant(loyerHorsChargesEnVigueurAuCentimes(dateEcheance, bail.loyerMensuel, revisions));
  if (dateFin !== null && mois === dateFin.slice(0, 7)) {
    return calculerDecompositionEcheanceFin(loyer, bail.provisionsCharges, bail.dateDebut, dateFin);
  }
  if (mois === bail.dateDebut.slice(0, 7)) {
    return calculerDecompositionEcheanceEntree(loyer, bail.provisionsCharges, bail.dateDebut);
  }
  return {
    montant: calculerMontantEcheanceLoyer(loyer, bail.provisionsCharges),
    loyerHorsCharges: loyer,
    charges: bail.provisionsCharges ?? "0.00"
  };
}
