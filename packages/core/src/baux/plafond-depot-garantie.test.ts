import { describe, expect, it } from "vitest";
import { plafondDepotGarantie, verifierPlafondDepotGarantie } from "./plafond-depot-garantie";

// Loi n° 89-462 (texte intégral dans tmp/textes-legaux-art22-23.md) :
// art. 22, al. 1 : « il ne peut être supérieur à un mois de loyer en
// principal » ; art. 25-6 : « Par dérogation à l'article 22, le montant du
// dépôt de garantie exigible par le bailleur est limité à deux mois de loyer
// en principal. » Décisions de Jimmy du 2026-12-11 (lot A) : loyer en
// principal = baux.loyer_mensuel (hors provisions), égalité acceptée,
// calcul en centimes.

describe("plafondDepotGarantie", () => {
  it("bail vide : un mois de loyer en principal (art. 22)", () => {
    expect(plafondDepotGarantie("vide", "800.00")).toEqual({
      plafondCentimes: 80000,
      libelleMois: "un mois",
      article: "art. 22"
    });
  });

  it("bail meublé : deux mois de loyer en principal (art. 25-6)", () => {
    expect(plafondDepotGarantie("meuble", "750.50")).toEqual({
      plafondCentimes: 150100,
      libelleMois: "deux mois",
      article: "art. 25-6"
    });
  });

  it("loyer saisi avec une virgule décimale", () => {
    expect(plafondDepotGarantie("vide", "950,00")?.plafondCentimes).toBe(95000);
  });

  it("loyer null ou vide : plafond inconnu (null)", () => {
    expect(plafondDepotGarantie("vide", null)).toBeNull();
    expect(plafondDepotGarantie("meuble", "")).toBeNull();
    expect(plafondDepotGarantie("meuble", "   ")).toBeNull();
  });

  it("loyer nul ou négatif : plafond inconnu (null), le loyer est refusé par ailleurs", () => {
    expect(plafondDepotGarantie("vide", "0.00")).toBeNull();
    expect(plafondDepotGarantie("meuble", "-10.00")).toBeNull();
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "0", depotGarantie: "650.50" })).toBeNull();
  });
});

describe("verifierPlafondDepotGarantie", () => {
  it("bail vide : dépôt égal à un mois → accepté", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "800.00" })).toBeNull();
  });

  it("bail vide : un centime au-delà → refus avec le plafond calculé et l'article 22", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "800.01" })).toBe(
      "Le dépôt de garantie (800,01 €) dépasse le plafond légal pour un bail vide : un mois de loyer en principal, soit 800,00 € au plus (loi n° 89-462, art. 22)."
    );
  });

  it("bail meublé : dépôt égal à deux mois → accepté", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "meuble", loyerMensuel: "750.00", depotGarantie: "1500.00" })).toBeNull();
  });

  it("bail meublé : un centime au-delà → refus avec le plafond calculé et l'article 25-6", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "meuble", loyerMensuel: "750.00", depotGarantie: "1500.01" })).toBe(
      "Le dépôt de garantie (1 500,01 €) dépasse le plafond légal pour un bail meublé : deux mois de loyer en principal, soit 1 500,00 € au plus (loi n° 89-462, art. 25-6)."
    );
  });

  it("bail meublé : deux mois acceptés là où un bail vide serait refusé", () => {
    const entree = { loyerMensuel: "600.00", depotGarantie: "1200.00" };
    expect(verifierPlafondDepotGarantie({ ...entree, typeBail: "meuble" })).toBeNull();
    expect(verifierPlafondDepotGarantie({ ...entree, typeBail: "vide" })).not.toBeNull();
  });

  it("base = loyer en principal seul : les provisions pour charges n'entrent pas dans le plafond", () => {
    // 800 de loyer + 50 de provisions : 850 de dépôt dépasse le plafond (800).
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "850.00" })).not.toBeNull();
  });

  it("loyer null : rien à vérifier (le loyer est exigé à l'activation)", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: null, depotGarantie: "5000.00" })).toBeNull();
  });

  it("dépôt null, vide ou à 0 : jamais au-delà du plafond", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: null })).toBeNull();
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "" })).toBeNull();
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "0.00" })).toBeNull();
  });

  it("montants avec virgule et espaces de milliers (même lecture que la saisie)", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "950,00", depotGarantie: "1 900,00" })).toBe(
      "Le dépôt de garantie (1 900,00 €) dépasse le plafond légal pour un bail vide : un mois de loyer en principal, soit 950,00 € au plus (loi n° 89-462, art. 22)."
    );
  });

  it("montant illisible : erreur, jamais un accord silencieux", () => {
    expect(() => verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "abc", depotGarantie: "100.00" })).toThrow();
  });
});
