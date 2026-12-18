import { describe, expect, it } from "vitest";
import {
  avertissementSaisiePeriodeRegularisee,
  periodeRegulariseeContenant,
  versementEntreDansRegularisation
} from "./saisie-periode-regularisee";

// Décision 12 du 2026-12-14 (défaut D8) : saisie dans une période de charges
// déjà régularisée, avertissement à l'enregistrement.
describe("periodeRegulariseeContenant", () => {
  const bilan2025 = { periodeDebut: "2025-01-01", periodeFin: "2025-12-31" };
  const bilan2024 = { periodeDebut: "2024-01-01", periodeFin: "2024-12-31" };

  it("aucun bilan : null", () => {
    expect(periodeRegulariseeContenant("2025-06-15", [])).toBeNull();
  });

  it("bornes incluses des deux côtés, comme le calcul du bilan", () => {
    expect(periodeRegulariseeContenant("2025-01-01", [bilan2025])).toEqual(bilan2025);
    expect(periodeRegulariseeContenant("2025-12-31", [bilan2025])).toEqual(bilan2025);
  });

  it("veille du début et lendemain de la fin : hors période", () => {
    expect(periodeRegulariseeContenant("2024-12-31", [bilan2025])).toBeNull();
    expect(periodeRegulariseeContenant("2026-01-01", [bilan2025])).toBeNull();
  });

  it("plusieurs bilans : celui qui contient la date", () => {
    expect(periodeRegulariseeContenant("2024-03-10", [bilan2025, bilan2024])).toEqual(bilan2024);
  });

  it("deux bilans contenant la date (baux successifs du même logement) : le plus récent", () => {
    const ancienBail = { periodeDebut: "2025-01-01", periodeFin: "2025-03-31" };
    const nouveauBail = { periodeDebut: "2025-03-01", periodeFin: "2025-08-31" };
    expect(periodeRegulariseeContenant("2025-03-15", [ancienBail, nouveauBail])).toEqual(nouveauBail);
  });

  it("date invalide : erreur explicite", () => {
    expect(() => periodeRegulariseeContenant("2025-02-30", [bilan2025])).toThrow("Date invalide");
  });
});

describe("versementEntreDansRegularisation", () => {
  it("échéance de charges : oui", () => {
    expect(versementEntreDansRegularisation("charges", null)).toBe(true);
  });

  it("échéance de loyer avec décomposition figée : oui ; sans : non (exclue du bilan)", () => {
    expect(versementEntreDansRegularisation("loyer", "600.00")).toBe(true);
    expect(versementEntreDansRegularisation("loyer", null)).toBe(false);
  });

  it("autres échéances (dépôt de garantie…) : non", () => {
    expect(versementEntreDansRegularisation("depot_garantie", "600.00")).toBe(false);
  });
});

describe("avertissementSaisiePeriodeRegularisee", () => {
  const periode = { periodeDebut: "2025-01-01", periodeFin: "2025-12-31" };

  it("versement", () => {
    expect(avertissementSaisiePeriodeRegularisee("versement", periode)).toBe(
      "Ce versement est daté dans une période de charges déjà régularisée (du 01/01/2025 au 31/12/2025) : le bilan de cette période, déjà calculé, n'en tient pas compte. À reprendre à la main si besoin."
    );
  });

  it("dépense récupérable", () => {
    expect(avertissementSaisiePeriodeRegularisee("depense", periode)).toBe(
      "Cette dépense récupérable est datée dans une période de charges déjà régularisée (du 01/01/2025 au 31/12/2025) : le bilan de cette période, déjà calculé, n'en tient pas compte. À reprendre à la main si besoin."
    );
  });
});
