import { describe, expect, it } from "vitest";
import { adresseProprietaireManquante, formaterAdresseUneLigne, nomCompletProprietaire } from "./proprietaire";

describe("nomCompletProprietaire", () => {
  it("prénom puis nom", () => {
    expect(nomCompletProprietaire({ prenom: "Jean", nom: "Exemple" })).toBe("Jean Exemple");
  });

  it("fiche reprise : nom complet dans « nom », prénom absent ou blanc", () => {
    expect(nomCompletProprietaire({ prenom: null, nom: "Jean Exemple" })).toBe("Jean Exemple");
    expect(nomCompletProprietaire({ prenom: " ", nom: " Jean Exemple " })).toBe("Jean Exemple");
  });
});

describe("adresseProprietaireManquante", () => {
  it("adresse complète : rien ne manque", () => {
    expect(adresseProprietaireManquante({ adresse: "3 place du Bailleur", codePostal: "19100", ville: "Brive" })).toEqual([]);
  });

  it("liste tout ce qui manque ; une valeur blanche est absente", () => {
    expect(adresseProprietaireManquante({ adresse: null, codePostal: null, ville: null })).toEqual([
      "Adresse du propriétaire",
      "Code postal du propriétaire",
      "Ville du propriétaire"
    ]);
    expect(adresseProprietaireManquante({ adresse: "3 place du Bailleur", codePostal: " ", ville: "Brive" })).toEqual([
      "Code postal du propriétaire"
    ]);
  });
});

describe("formaterAdresseUneLigne", () => {
  it("adresse complète, partielle ou absente", () => {
    expect(formaterAdresseUneLigne({ adresse: "3 place du Bailleur", codePostal: "19100", ville: "Brive" })).toBe(
      "3 place du Bailleur, 19100 Brive"
    );
    expect(formaterAdresseUneLigne({ adresse: null, codePostal: "19100", ville: "Brive" })).toBe("19100 Brive");
    expect(formaterAdresseUneLigne({ adresse: " ", codePostal: null, ville: null })).toBeNull();
  });
});
