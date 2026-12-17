import { describe, expect, it } from "vitest";
import { texteLoyerHorsCharges } from "./detail-loyer";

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
