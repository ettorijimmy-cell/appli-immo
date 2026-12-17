// Mention d'information RGPD du bail (« PROTECTION DES DONNEES
// PERSONNELLES », décisions de Jimmy du 2026-12-12, tmp/decisions-rgpd.md).
// Le texte de la clause est figé dans le modèle Word ; seuls l'identité et
// l'adresse du bailleur viennent d'ici.
import { formaterAdresseUneLigne, type AdressePostale } from "../biens/proprietaire";

// Décision 2 : « SCI » ajouté devant le nom de la SCI seulement s'il n'y
// figure pas déjà, insensible à la casse, en mot entier en tête du nom
// (« GME » → « SCI GME » ; « SCI GME », « sci gme » inchangés ;
// « SCIENCES IMMO » → « SCI SCIENCES IMMO »). Le modèle écrit ensuite
// « La {libellé}, … ». L'en-tête du bail garde le nom tel que saisi.
export function libelleSciMentionRgpd(nomSci: string): string {
  const nom = nomSci.trim();
  // Mot entier : « SCI » suivi d'un caractère qui n'est ni une lettre ni
  // un chiffre (espace, tiret, point…), ou de la fin du nom.
  if (/^sci(?![\p{L}\p{N}])/iu.test(nom)) {
    return nom;
  }
  return `SCI ${nom}`;
}

export const ADRESSE_BAILLEUR_MANQUANTE = "[À COMPLÉTER : adresse du bailleur]";

// Adresse sur une ligne, comme dans le texte validé : « 252 rue du
// Planchou, 19600 Saint-Pantaléon-de-Larche ». Parties vides ignorées ;
// rien du tout → marque « [À COMPLÉTER] » (jamais un blanc silencieux,
// même principe que le gérant manquant).
export function adresseBailleurMentionRgpd(adresse: AdressePostale): string {
  return formaterAdresseUneLigne(adresse) ?? ADRESSE_BAILLEUR_MANQUANTE;
}
