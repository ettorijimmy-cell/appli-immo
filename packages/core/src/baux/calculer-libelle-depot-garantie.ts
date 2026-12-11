/**
 * Libellé légal du dépôt de garantie (loi n° 89-462) : un mois de loyer en
 * principal pour un bail vide (art. 22, al. 1), deux mois de loyer en
 * principal pour un bail meublé (art. 25-6) — texte affiché dans le modèle
 * de bail, distinct du montant lui-même (`baux.depot_garantie`, saisi
 * séparément). Le montant est contrôlé par `verifierPlafondDepotGarantie`
 * (plafond-depot-garantie.ts), pas ici.
 */
export function calculerLibelleDepotGarantie(typeBail: "vide" | "meuble"): string {
  return typeBail === "vide" ? "un mois" : "deux mois";
}
