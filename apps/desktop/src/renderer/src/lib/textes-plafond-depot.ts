import { calculerLibelleDepotGarantie, formaterMontantChiffres, plafondDepotGarantie, verifierPlafondDepotGarantie } from "core";

// Plafond légal du dépôt de garantie à l'écran (lot A du 2026-12-11 ; loi
// n° 89-462, art. 22, al. 1 et art. 25-6). Règle et message viennent de
// packages/core ; le serveur reste l'arbitre : ces textes n'empêchent rien.
// Une saisie illisible ne lève jamais d'erreur ici (l'utilisateur est en
// train de taper) : le serveur la refusera à l'envoi.

type TypeBail = "vide" | "meuble";

function articleDe(typeBail: TypeBail): string {
  return typeBail === "vide" ? "art. 22" : "art. 25-6";
}

export function indicationPlafondDepot(typeBail: TypeBail, loyerSaisi: string | null): string {
  try {
    const plafond = plafondDepotGarantie(typeBail, loyerSaisi);
    if (plafond !== null) {
      return `Plafond légal : ${formaterMontantChiffres(plafond.plafondCentimes)} € (${plafond.libelleMois} de loyer en principal, loi n° 89-462, ${plafond.article}).`;
    }
  } catch {
    // Loyer illisible : règle sans montant, ci-dessous.
  }
  return `Plafond légal : ${calculerLibelleDepotGarantie(typeBail)} de loyer en principal (loi n° 89-462, ${articleDe(typeBail)}). Renseignez le loyer pour le calculer.`;
}

export function alertePlafondDepot(typeBail: TypeBail, loyer: string | null, depot: string | null): string | null {
  try {
    return verifierPlafondDepotGarantie({ typeBail, loyerMensuel: loyer, depotGarantie: depot });
  } catch {
    return null;
  }
}

export function texteVerrouDepot(): string {
  return "Dépôt et type non modifiables hors brouillon : le dépôt « ne doit faire l'objet d'aucune révision durant l'exécution du contrat de location » (loi n° 89-462, art. 22).";
}
