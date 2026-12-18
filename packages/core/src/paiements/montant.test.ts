import { describe, expect, it } from "vitest";
import {
  centimesVersMontant,
  estMontantBienForme,
  estMontantNegatif,
  montantEnCentimes,
  normaliserMontant,
  repartirCentimesEgalement,
  valeurAbsolueMontant
} from "./montant";

describe("normaliserMontant", () => {
  it("laisse un montant à point décimal inchangé", () => {
    expect(normaliserMontant("850.00")).toBe("850.00");
  });

  it("convertit la virgule décimale en point", () => {
    expect(normaliserMontant("850,00")).toBe("850.00");
  });

  it("retire les espaces (séparateurs de milliers)", () => {
    expect(normaliserMontant("1 850,00")).toBe("1850.00");
  });

  it("retire les espaces en début/fin", () => {
    expect(normaliserMontant("  850.00  ")).toBe("850.00");
  });

  // Formats des relevés bancaires de Jimmy (décision du 2026-12-04, 08 h 40) :
  // virgule décimale, milliers séparés par une espace, normale ou insécable
  // (U+00A0, U+202F selon la banque et le tableur), jamais par un point.
  // « 1.234,56 » (point des milliers) est mal lu : backlog, non prioritaire.
  it.each([
    ["1234,56", "sans séparateur de milliers"],
    ["1 234,56", "espace"],
    ["1 234,56", "espace insécable U+00A0"],
    ["1 234,56", "espace fine insécable U+202F"]
  ])("« %s » (%s) → 1234.56, soit 123456 centimes", (montant) => {
    expect(normaliserMontant(montant)).toBe("1234.56");
    expect(montantEnCentimes(montant)).toBe(123456);
  });
});

describe("montantEnCentimes", () => {
  it("convertit un montant avec point décimal", () => {
    expect(montantEnCentimes("850.00")).toBe(85000);
  });

  it("convertit un montant avec virgule décimale (relevé bancaire français)", () => {
    expect(montantEnCentimes("850,00")).toBe(85000);
  });

  it("convertit un montant sans décimale", () => {
    expect(montantEnCentimes("850")).toBe(85000);
  });

  it("convertit un montant avec un seul chiffre décimal", () => {
    expect(montantEnCentimes("850.5")).toBe(85050);
  });

  it("ignore les espaces (séparateurs de milliers)", () => {
    expect(montantEnCentimes("1 850.00")).toBe(185000);
  });

  it("gère les montants négatifs", () => {
    expect(montantEnCentimes("-850.00")).toBe(-85000);
  });

  it("tronque au-delà de deux décimales sans arrondir de travers", () => {
    expect(montantEnCentimes("850.999")).toBe(85099);
  });

  it("rejette un montant non numérique", () => {
    expect(() => montantEnCentimes("abc")).toThrow(/invalide/i);
  });

  // Défaut T2 : « 1.234.56 » était lu 1,23 € sans erreur.
  it("rejette plus d'un séparateur décimal", () => {
    expect(() => montantEnCentimes("1.234.56")).toThrow('Montant invalide : "1.234.56"');
    expect(() => montantEnCentimes("1,234,56")).toThrow(/invalide/i);
  });

  it("ne produit jamais d'imprécision flottante sur des cas connus pour piéger parseFloat", () => {
    // 0.1 + 0.2 !== 0.3 en float — vérifie que la conversion textuelle
    // n'est pas affectée par ce type d'imprécision.
    expect(montantEnCentimes("0.10")).toBe(10);
    expect(montantEnCentimes("0.20")).toBe(20);
    expect(montantEnCentimes("1000000.29")).toBe(100000029);
  });
});

describe("estMontantNegatif", () => {
  it("détecte un montant négatif", () => {
    expect(estMontantNegatif("-450.00")).toBe(true);
  });

  it("détecte un montant positif comme non négatif", () => {
    expect(estMontantNegatif("850.00")).toBe(false);
  });

  it("détecte un montant négatif à virgule décimale", () => {
    expect(estMontantNegatif("-120,00")).toBe(true);
  });

  it("ne confond pas un montant positif avec espaces et un montant négatif", () => {
    expect(estMontantNegatif(" 1 850.00 ")).toBe(false);
  });
});

describe("valeurAbsolueMontant", () => {
  it("retire le signe négatif d'un montant", () => {
    expect(valeurAbsolueMontant("-450.00")).toBe("450.00");
  });

  it("laisse un montant positif inchangé", () => {
    expect(valeurAbsolueMontant("450.00")).toBe("450.00");
  });

  it("normalise la virgule décimale avant de retirer le signe", () => {
    expect(valeurAbsolueMontant("-120,00")).toBe("120.00");
  });
});

describe("centimesVersMontant", () => {
  it("formate des centimes en montant à deux décimales", () => {
    expect(centimesVersMontant(85000)).toBe("850.00");
  });

  it("complète par un zéro les centimes à un seul chiffre", () => {
    expect(centimesVersMontant(85005)).toBe("850.05");
  });

  it("gère les montants négatifs", () => {
    expect(centimesVersMontant(-85000)).toBe("-850.00");
  });

  it("est l'inverse exact de montantEnCentimes sur des cas connus", () => {
    expect(centimesVersMontant(montantEnCentimes("1234.56"))).toBe("1234.56");
  });
});

describe("repartirCentimesEgalement", () => {
  it("répartit un montant divisible exactement à parts égales", () => {
    expect(repartirCentimesEgalement(300, 3)).toEqual([100, 100, 100]);
  });

  it("distribue le reste 1 centime à la fois aux premières parts, sans en perdre", () => {
    const parts = repartirCentimesEgalement(100, 3);
    expect(parts).toEqual([34, 33, 33]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("retourne un tableau vide si nombreParts est 0 ou négatif", () => {
    expect(repartirCentimesEgalement(100, 0)).toEqual([]);
    expect(repartirCentimesEgalement(100, -2)).toEqual([]);
  });

  it("gère un total de 0", () => {
    expect(repartirCentimesEgalement(0, 4)).toEqual([0, 0, 0, 0]);
  });
});

// Défaut T2 de l'audit du 2026-12-14 : le point des milliers est accepté
// dans la seule forme « 1.234,56 » ; jamais un montant lu de travers sans
// erreur.
describe("point des milliers (défaut T2)", () => {
  it("« 1.234,56 » → 1234.56, soit 123456 centimes", () => {
    expect(normaliserMontant("1.234,56")).toBe("1234.56");
    expect(montantEnCentimes("1.234,56")).toBe(123456);
  });

  it("plusieurs groupes, une décimale, signe moins", () => {
    expect(normaliserMontant("1.234.567,8")).toBe("1234567.8");
    expect(montantEnCentimes("-12.345,60")).toBe(-1234560);
  });
});

describe("estMontantBienForme", () => {
  it.each(["850", "850.5", "850,50", "-12,50", "1 234,56", "1.234,56", "0.00"])("« %s » : bien formé", (montant) => {
    expect(estMontantBienForme(montant)).toBe(true);
  });

  it.each([
    ["1.234.56", "deux points"],
    ["12,345", "trois décimales"],
    ["1.234", "point suivi de trois chiffres, sans virgule"],
    ["1,234.56", "virgule des milliers, point décimal"],
    ["1234.567,89", "plus de trois chiffres avant le point"],
    ["1.23,45", "groupe de deux chiffres après le point"],
    ["+400", "signe plus"],
    ["abc", "texte"],
    ["", "vide"]
  ])("« %s » (%s) : refusé", (montant) => {
    expect(estMontantBienForme(montant)).toBe(false);
  });
});
