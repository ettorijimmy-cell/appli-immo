import { describe, expect, it } from "vitest";
import { moisParDefaut } from "./RevenusLocatifsView";

// Défaut T9 : bornes de la période par défaut du tableau de bord et de la
// comptabilité. Elles étaient formées par toISOString() à partir d'un
// minuit local : sur un poste à Paris, le premier du mois devenait le
// dernier jour du mois précédent. Les dates sont construites en heure
// locale, donc la valeur attendue ne dépend pas du fuseau du poste.
describe("moisParDefaut", () => {
  it("six mois, du premier jour au dernier jour, en heure locale (hiver)", () => {
    expect(moisParDefaut(new Date(2026, 0, 15, 23, 30))).toEqual({ debut: "2025-08-01", fin: "2026-01-31" });
  });

  it("été, et mois de février en fin de période", () => {
    expect(moisParDefaut(new Date(2026, 6, 15, 23, 30))).toEqual({ debut: "2026-02-01", fin: "2026-07-31" });
    expect(moisParDefaut(new Date(2028, 1, 29, 0, 30))).toEqual({ debut: "2027-09-01", fin: "2028-02-29" });
  });
});
