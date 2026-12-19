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
// La base est le loyer passé en argument : le loyer hors charges À LA
// SIGNATURE (point 39, décision 2 de Jimmy du 2026-12-19 : « loyer initial,
// avant toute révision ou correction » ; décision 13 : une correction faite
// avant toute indexation le remplace), voir loyerALaSignature ci-dessous.
// Un brouillon n'a jamais de révision : son loyer actuel est celui de la
// signature.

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

export interface RevisionPourLoyerSignature {
  id: string;
  createdAt: Date | string;
  // revision_loyer.nature : « correction » = « Corriger le loyer » (erreur
  // de saisie), « indexation » = révision (tâche ou hors Briky).
  nature: "indexation" | "correction";
  loyerAvant: string;
  loyerApres: string;
  archivedAt: Date | string | null;
}

// Loyer hors charges à la signature (point 39, décision 2 du 2026-12-19) :
// hors brouillon, baux.loyer_mensuel ne change que par une révision ou
// « Corriger le loyer », toujours tracées dans revision_loyer (décision 4
// du lot B), avec le loyer d'avant (loyer_avant). Sous réserve de la
// décision 13 (corrections en tête d'historique, plus bas), le loyer initial est
// donc le « loyer avant » de la PREMIÈRE ligne enregistrée, indexation ou
// correction ; sans aucune ligne, le loyer actuel. Ordre d'enregistrement,
// pas date d'effet : une révision hors Briky saisie après coup peut avoir
// une date d'effet antérieure, mais son « loyer avant » est le loyer
// d'alors. Tri par id d'abord (UUID v7 généré à l'insertion, après le
// verrou du bail ; created_at est l'heure du début de la transaction),
// puis created_at. Une ligne archivée compte aussi (relecture financière
// du 2026-12-19) : son « loyer avant » a été lu dans le bail à l'insertion,
// la toute première ligne porte donc toujours le loyer initial. Aucun code
// n'archive de ligne aujourd'hui.
//
// Décision 13 du 2026-12-19 : une CORRECTION (erreur de saisie) enregistrée
// avant toute indexation remplace le loyer à la signature : c'est le « loyer
// après » de la dernière des corrections qui ouvrent l'historique. Dès la
// première indexation, plus aucune correction ultérieure ne le change.
export function loyerALaSignature(
  loyerActuel: string | null,
  revisions: readonly RevisionPourLoyerSignature[]
): string | null {
  const instant = (valeur: Date | string): number => new Date(valeur).getTime();
  const ordonnees = revisions
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id) || instant(a.createdAt) - instant(b.createdAt));
  const premiere = ordonnees[0];
  if (!premiere) {
    return loyerActuel;
  }
  let loyer = premiere.loyerAvant;
  for (const revision of ordonnees) {
    if (revision.nature !== "correction") {
      break;
    }
    loyer = revision.loyerApres;
  }
  return loyer;
}
