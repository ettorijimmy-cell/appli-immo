// Propriétaire en nom propre (fiche `proprietaire`, défaut C6 de l'audit du
// 2026-12-14) : nom imprimé sur les documents, contrôle et mise en forme de
// l'adresse du bailleur.

export interface AdressePostale {
  adresse: string | null;
  codePostal: string | null;
  ville: string | null;
}

function propre(valeur: string | null): string {
  return (valeur ?? "").trim();
}

// « Prénom Nom » ; le prénom est absent des fiches reprises (décision 28 :
// nom complet dans `nom`).
export function nomCompletProprietaire(proprietaire: { prenom: string | null; nom: string }): string {
  return [propre(proprietaire.prenom), propre(proprietaire.nom)].filter((p) => p !== "").join(" ");
}

// Ce qui manque à l'adresse du propriétaire pour générer le bail ou l'acte
// de cautionnement. Une valeur faite d'espaces est absente.
export function adresseProprietaireManquante(adresse: AdressePostale): string[] {
  const champs: [string | null, string][] = [
    [adresse.adresse, "Adresse du propriétaire"],
    [adresse.codePostal, "Code postal du propriétaire"],
    [adresse.ville, "Ville du propriétaire"]
  ];
  return champs.filter(([valeur]) => propre(valeur) === "").map(([, libelle]) => libelle);
}

// Adresse sur une ligne : « 252 rue du Planchou, 19600
// Saint-Pantaléon-de-Larche ». Parties vides ignorées ; null si rien n'est
// renseigné.
export function formaterAdresseUneLigne(adresse: AdressePostale): string | null {
  const localite = [propre(adresse.codePostal), propre(adresse.ville)].filter((p) => p !== "").join(" ");
  const ligne = [propre(adresse.adresse), localite].filter((p) => p !== "").join(", ");
  return ligne === "" ? null : ligne;
}
