import { describe, expect, it } from "vitest";
import { formaterValeurIrl } from "./formater-valeur-irl";

// Décision 9 (défaut C5) : IRL imprimé avec une virgule (146,23).
describe("formaterValeurIrl", () => {
  it("remplace le point décimal par une virgule", () => {
    expect(formaterValeurIrl("146.23")).toBe("146,23");
    expect(formaterValeurIrl("148.37")).toBe("148,37");
  });

  it("valeur sans décimale : inchangée, jamais complétée", () => {
    expect(formaterValeurIrl("146")).toBe("146");
  });
});
