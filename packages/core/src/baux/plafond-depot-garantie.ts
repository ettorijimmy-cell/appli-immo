import { montantEnCentimes } from "../paiements/montant";
import { formaterMontantChiffres } from "../texte/formater-montant";
import { calculerLibelleDepotGarantie } from "./calculer-libelle-depot-garantie";

// Plafond légal du dépôt de garantie (loi n° 89-462, texte intégral dans
// tmp/textes-legaux-art22-23.md) :
// - bail vide, art. 22, al. 1 : « il ne peut être supérieur à un mois de
//   loyer en principal » ;
// - bail meublé, art. 25-6 : « Par dérogation à l'article 22, le montant du
//   dépôt de garantie exigible par le bailleur est limité à deux mois de
//   loyer en principal. »
// Décisions de Jimmy du 2026-12-11 (lot A, tmp/decisions-textes-legaux.md) :
// loyer en principal = baux.loyer_mensuel, hors provisions pour charges ;
// égalité acceptée ; calcul en centimes entiers, jamais en flottant.
//
// La base est le loyer passé en argument (le loyer du bail tel qu'il est
// saisi ou imprimé). Le loyer à retenir après une révision reste une
// question posée à l'ADIL (docs/questions-adil-sortie-et-preavis.md,
// section E) : les appelants ne contrôlent qu'un brouillon, l'activation et
// le document de bail, où loyer et dépôt sont ceux du contrat.

export type TypeBailPlafondDepot = "vide" | "meuble";

export interface PlafondDepotGarantie {
  plafondCentimes: number;
  // « un mois » / « deux mois » : même libellé que le modèle de bail.
  libelleMois: string;
  article: "art. 22" | "art. 25-6";
}

function estVide(montant: string | null | undefined): montant is null | undefined {
  return montant === null || montant === undefined || montant.trim() === "";
}

// null quand le loyer n'est pas renseigné, ou nul ou négatif : plafond
// inconnu. Un tel loyer est refusé par ailleurs (DTO « strictement
// positif », activation) ; un plafond de 0 € produirait sinon un second
// refus, trompeur, sur le dépôt.
export function plafondDepotGarantie(
  typeBail: TypeBailPlafondDepot,
  loyerMensuel: string | null | undefined
): PlafondDepotGarantie | null {
  if (estVide(loyerMensuel)) {
    return null;
  }
  const loyerCentimes = montantEnCentimes(loyerMensuel);
  if (loyerCentimes <= 0) {
    return null;
  }
  const nombreMois = typeBail === "vide" ? 1 : 2;
  return {
    plafondCentimes: loyerCentimes * nombreMois,
    libelleMois: calculerLibelleDepotGarantie(typeBail),
    article: typeBail === "vide" ? "art. 22" : "art. 25-6"
  };
}

// Message de refus, ou null si le dépôt respecte le plafond (ou si le loyer
// ou le dépôt n'est pas renseigné). Un montant illisible lève une erreur
// (montantEnCentimes) : jamais un accord silencieux.
export function verifierPlafondDepotGarantie(entree: {
  typeBail: TypeBailPlafondDepot;
  loyerMensuel: string | null | undefined;
  depotGarantie: string | null | undefined;
}): string | null {
  if (estVide(entree.depotGarantie)) {
    return null;
  }
  const depotCentimes = montantEnCentimes(entree.depotGarantie);
  const plafond = plafondDepotGarantie(entree.typeBail, entree.loyerMensuel);
  if (plafond === null || depotCentimes <= plafond.plafondCentimes) {
    return null;
  }
  const libelleType = entree.typeBail === "vide" ? "vide" : "meublé";
  return `Le dépôt de garantie (${formaterMontantChiffres(depotCentimes)} €) dépasse le plafond légal pour un bail ${libelleType} : ${plafond.libelleMois} de loyer en principal, soit ${formaterMontantChiffres(plafond.plafondCentimes)} € au plus (loi n° 89-462, ${plafond.article}).`;
}
