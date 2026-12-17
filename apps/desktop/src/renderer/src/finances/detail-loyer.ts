import { detaillerLoyerCharges, formaterMontantChiffres, montantEnCentimes } from "core";
import type { Paiement } from "./api";

// Échéance de loyer sans détail loyer / charges : « Compléter loyer /
// charges » proposé (mêmes conditions que le backend).
export function detailACompleter(
  paiement: Pick<Paiement, "type" | "archivedAt" | "loyerHorsCharges" | "charges">
): boolean {
  return (
    paiement.type === "loyer" &&
    paiement.archivedAt === null &&
    (paiement.loyerHorsCharges === null || paiement.charges === null)
  );
}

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
