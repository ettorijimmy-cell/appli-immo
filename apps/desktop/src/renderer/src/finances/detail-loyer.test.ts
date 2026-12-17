import { describe, expect, it } from "vitest";
import { detailACompleter, texteLoyerHorsCharges } from "./detail-loyer";

describe("detailACompleter", () => {
  const sansDetail = { type: "loyer", archivedAt: null, loyerHorsCharges: null, charges: null } as const;

  it("vrai pour un loyer actif dont l'un des deux montants manque", () => {
    expect(detailACompleter(sansDetail)).toBe(true);
    expect(detailACompleter({ ...sansDetail, charges: "30.00" })).toBe(true);
  });

  it("faux si le détail est complet, l'échéance archivée, ou d'un autre type", () => {
    expect(detailACompleter({ ...sansDetail, loyerHorsCharges: "470.00", charges: "0.00" })).toBe(false);
    expect(detailACompleter({ ...sansDetail, archivedAt: "2026-12-01T10:00:00Z" })).toBe(false);
    expect(detailACompleter({ ...sansDetail, type: "depot_garantie" })).toBe(false);
  });
});

describe("texteLoyerHorsCharges", () => {
  it("affiche la différence au format français", () => {
    expect(texteLoyerHorsCharges("500", "30,00")).toBe("Loyer hors charges : 470,00 €.");
  });

  it("n'affiche rien tant que la saisie n'est pas calculable", () => {
    expect(texteLoyerHorsCharges("", "30.00")).toBe("");
    expect(texteLoyerHorsCharges("500", "")).toBe("");
    expect(texteLoyerHorsCharges("abc", "30")).toBe("");
    expect(texteLoyerHorsCharges("20", "30")).toBe("");
  });
});
