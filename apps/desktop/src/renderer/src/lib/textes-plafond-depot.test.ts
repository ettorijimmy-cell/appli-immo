import { describe, expect, it } from "vitest";
import { alertePlafondDepot, indicationPlafondDepot, texteVerrouDepot } from "./textes-plafond-depot";

// Indication et avertissement du plafond légal du dépôt (lot A du
// 2026-12-11). Le serveur reste l'arbitre : ces textes n'empêchent rien.

describe("indicationPlafondDepot", () => {
  it("bail vide avec loyer : plafond calculé et article 22", () => {
    expect(indicationPlafondDepot("vide", "800.00")).toBe(
      "Plafond légal : 800,00 € (un mois de loyer en principal, loi n° 89-462, art. 22)."
    );
  });

  it("bail meublé, loyer saisi avec une virgule : deux mois et article 25-6", () => {
    expect(indicationPlafondDepot("meuble", "750,50")).toBe(
      "Plafond légal : 1 501,00 € (deux mois de loyer en principal, loi n° 89-462, art. 25-6)."
    );
  });

  it("loyer vide ou illisible : règle sans montant, jamais d'erreur", () => {
    const attendu = "Plafond légal : un mois de loyer en principal (loi n° 89-462, art. 22). Renseignez le loyer pour le calculer.";
    expect(indicationPlafondDepot("vide", "")).toBe(attendu);
    expect(indicationPlafondDepot("vide", "abc")).toBe(attendu);
  });
});

describe("alertePlafondDepot", () => {
  it("au-delà du plafond : message du serveur (packages/core)", () => {
    expect(alertePlafondDepot("vide", "800.00", "1000.00")).toBe(
      "Le dépôt de garantie (1 000,00 €) dépasse le plafond légal pour un bail vide : un mois de loyer en principal, soit 800,00 € au plus (loi n° 89-462, art. 22)."
    );
  });

  it("dans le plafond, égalité comprise : rien", () => {
    expect(alertePlafondDepot("vide", "800.00", "800.00")).toBeNull();
    expect(alertePlafondDepot("meuble", "800.00", "1600.00")).toBeNull();
  });

  it("loyer ou dépôt absent, ou saisie illisible : rien (le serveur tranchera)", () => {
    expect(alertePlafondDepot("vide", null, "1000.00")).toBeNull();
    expect(alertePlafondDepot("vide", "800.00", null)).toBeNull();
    expect(alertePlafondDepot("vide", "800.00", "1o00")).toBeNull();
  });
});

describe("texteVerrouDepot", () => {
  it("cite l'art. 22, al. 6", () => {
    expect(texteVerrouDepot()).toBe(
      "Dépôt et type non modifiables hors brouillon : le dépôt « ne doit faire l'objet d'aucune révision durant l'exécution du contrat de location » (loi n° 89-462, art. 22)."
    );
  });
});
