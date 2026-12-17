import { detaillerLoyerCharges, formaterMontantChiffres, montantEnCentimes } from "core";

// « Loyer hors charges : 470,00 € » sous « dont charges ». Vide tant que la
// saisie n'est pas calculable (champ vide, montant mal écrit, charges au-delà
// du total) : le refus, lui, vient du backend.
export function texteLoyerHorsCharges(montant: string, charges: string): string {
  if (montant.trim() === "" || charges.trim() === "") {
    return "";
  }
  try {
    const { loyerHorsCharges } = detaillerLoyerCharges(montant, charges);
    return `Loyer hors charges : ${formaterMontantChiffres(montantEnCentimes(loyerHorsCharges))} €.`;
  } catch {
    return "";
  }
}
