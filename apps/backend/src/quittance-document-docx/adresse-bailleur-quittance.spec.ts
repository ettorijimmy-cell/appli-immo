import { describe, expect, it } from "vitest";
import { placerAdresseBailleur } from "./adresse-bailleur-quittance";

// Mêmes paragraphes que le vrai modèle de quittance (hors dépôt) : le nom du
// bailleur y figure deux fois.
const LIGNE_BAILLEUR =
  '<w:p w14:paraId="04F25A8A"><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Bailleur : </w:t></w:r><w:r><w:t>{Nom du bailleur}</w:t></w:r></w:p>';
const ATTESTATION =
  "<w:p><w:r><w:t>Je soussigné(e) {Nom du bailleur}, propriétaire du logement désigné ci-dessus</w:t></w:r></w:p>";

describe("placerAdresseBailleur", () => {
  it("ajoute la balise après le nom, sur la ligne « Bailleur : » seulement", () => {
    expect(placerAdresseBailleur(`<w:body><w:p/>${ATTESTATION}${LIGNE_BAILLEUR}${ATTESTATION}</w:body>`)).toBe(
      `<w:body><w:p/>${ATTESTATION}${LIGNE_BAILLEUR.replace(
        "{Nom du bailleur}",
        "{Nom du bailleur}{Ligne adresse du bailleur}"
      )}${ATTESTATION}</w:body>`
    );
  });

  it("modèle qui porte déjà sa balise d'adresse : inchangé", () => {
    const modele = `${LIGNE_BAILLEUR}<w:p><w:r><w:t>{Adresse du bailleur}</w:t></w:r></w:p>`;
    expect(placerAdresseBailleur(modele)).toBe(modele);
  });

  it("aucune ligne « Bailleur : » : null", () => {
    expect(placerAdresseBailleur(ATTESTATION)).toBeNull();
  });
});
