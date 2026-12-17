// Adresse du bailleur sur la quittance (C6, décision 29). Le modèle Word n'a
// pas de balise pour elle : « {Nom du bailleur} » y figure deux fois, sur la
// ligne « Bailleur : … » et dans la phrase « Je soussigné(e) …, propriétaire
// du logement ». L'adresse ne va que sur la première : une balise est ajoutée
// en mémoire juste après le nom, dans ce seul paragraphe. Le fichier modèle
// n'est jamais modifié.

const BALISE_NOM = "{Nom du bailleur}";

// Balise que le modèle peut porter lui-même, là où l'on veut l'adresse :
// rien n'est alors ajouté.
export const BALISE_ADRESSE = "Adresse du bailleur";

// Balise ajoutée ici : adresse précédée d'un retour à la ligne (rendu par
// l'option `linebreaks` de docxtemplater), ou vide.
export const BALISE_LIGNE_ADRESSE = "Ligne adresse du bailleur";

function texte(xml: string): string {
  return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
}

// Renvoie null si l'adresse n'a pas sa place dans ce modèle (aucun paragraphe
// « Bailleur : {Nom du bailleur} ») : à l'appelant de le signaler.
export function placerAdresseBailleur(documentXml: string): string | null {
  if (texte(documentXml).includes(`{${BALISE_ADRESSE}}`)) {
    return documentXml;
  }
  let place = false;
  const resultat = documentXml.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (paragraphe) => {
    if (place || !/^\s*Bailleur\s*:/.test(texte(paragraphe)) || !paragraphe.includes(BALISE_NOM)) {
      return paragraphe;
    }
    place = true;
    return paragraphe.replace(BALISE_NOM, `${BALISE_NOM}{${BALISE_LIGNE_ADRESSE}}`);
  });
  return place ? resultat : null;
}
