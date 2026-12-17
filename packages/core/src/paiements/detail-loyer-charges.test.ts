import { describe, expect, it } from "vitest";
import {
  avertissementLoyerPartiel,
  detaillerLoyerCharges,
  echeanceLoyerPrevue,
  RefusDetailLoyer,
  type BailEcheancePrevue
} from "./detail-loyer-charges";

const BAIL: BailEcheancePrevue = {
  statut: "actif",
  loyerMensuel: "650.00",
  provisionsCharges: "30.00",
  dateDebut: "2026-01-01",
  dateFin: null
};

describe("detaillerLoyerCharges", () => {
  it("loyer = total − charges, au centime", () => {
    expect(detaillerLoyerCharges("500.00", "30.00")).toEqual({ loyerHorsCharges: "470.00", charges: "30.00" });
    expect(detaillerLoyerCharges("1 234,56", "100,07")).toEqual({ loyerHorsCharges: "1134.49", charges: "100.07" });
  });

  it("accepte des charges nulles et des charges égales au total", () => {
    expect(detaillerLoyerCharges("500.00", "0")).toEqual({ loyerHorsCharges: "500.00", charges: "0.00" });
    expect(detaillerLoyerCharges("500.00", "500")).toEqual({ loyerHorsCharges: "0.00", charges: "500.00" });
  });

  it("refuse des charges négatives ou supérieures au total, même d'un centime", () => {
    expect(() => detaillerLoyerCharges("500.00", "-0.01")).toThrow(RefusDetailLoyer);
    expect(() => detaillerLoyerCharges("500.00", "500.01")).toThrow(
      "Les charges (500,01 €) ne peuvent pas dépasser le montant de l'échéance (500,00 €)."
    );
  });
});

describe("avertissementLoyerPartiel", () => {
  it("avertit dès un centime de moins, montant prévu au format français", () => {
    const message =
      "Montant inférieur au loyer du bail pour ce mois (680,00 €) : pour un paiement partiel, la loi prévoit un reçu et non une quittance.";
    expect(avertissementLoyerPartiel("500", "680.00")).toBe(message);
    expect(avertissementLoyerPartiel("679,99", "680.00")).toBe(message);
  });

  it("rien si le montant est égal ou supérieur, ou si le bail ne prévoit rien", () => {
    expect(avertissementLoyerPartiel("680,00", "680.00")).toBeNull();
    expect(avertissementLoyerPartiel("700", "680.00")).toBeNull();
    expect(avertissementLoyerPartiel("500", null)).toBeNull();
  });

  it("rien tant que la saisie n'est pas un montant strictement positif", () => {
    for (const saisie of ["", "abc", "0", "-5"]) {
      expect(avertissementLoyerPartiel(saisie, "680.00"), saisie).toBeNull();
    }
  });
});

describe("echeanceLoyerPrevue", () => {
  it("mois plein : loyer et provisions du bail", () => {
    expect(echeanceLoyerPrevue(BAIL, "2026-12-05", [])).toEqual({
      montant: "680.00",
      loyerHorsCharges: "650.00",
      charges: "30.00"
    });
  });

  it("sans provisions : charges à zéro", () => {
    expect(echeanceLoyerPrevue({ ...BAIL, provisionsCharges: null }, "2026-12-05", [])).toMatchObject({
      montant: "650.00",
      charges: "0.00"
    });
  });

  it("mois d'entrée au prorata, comme l'échéance créée à l'activation", () => {
    // 17 jours sur 31 : 680 × 17 / 31 = 372,90 ; 30 × 17 / 31 = 16,45.
    expect(echeanceLoyerPrevue({ ...BAIL, dateDebut: "2026-01-15" }, "2026-01-15", [])).toEqual({
      montant: "372.90",
      loyerHorsCharges: "356.45",
      charges: "16.45"
    });
  });

  it("mois de fin au prorata pour un préavis ou un bail résilié, plein pour un bail actif", () => {
    // 10 jours sur 30 : 226,66 et 10,00.
    const prorata = { montant: "226.66", loyerHorsCharges: "216.66", charges: "10.00" };
    expect(echeanceLoyerPrevue({ ...BAIL, statut: "preavis", dateFin: "2026-11-10" }, "2026-11-05", [])).toEqual(prorata);
    expect(echeanceLoyerPrevue({ ...BAIL, statut: "resilie", dateFin: "2026-11-10" }, "2026-11-05", [])).toEqual(prorata);
    expect(echeanceLoyerPrevue({ ...BAIL, dateFin: "2026-11-10" }, "2026-11-05", [])).toMatchObject({ montant: "680.00" });
  });

  it("rien de prévu : avant le début, après la fin d'un préavis, loyer non renseigné", () => {
    expect(echeanceLoyerPrevue(BAIL, "2025-12-31", [])).toBeNull();
    expect(echeanceLoyerPrevue({ ...BAIL, statut: "preavis", dateFin: "2026-11-10" }, "2026-12-05", [])).toBeNull();
    expect(echeanceLoyerPrevue({ ...BAIL, loyerMensuel: null }, "2026-12-05", [])).toBeNull();
  });

  it("loyer en vigueur à la date de l'échéance, avant et après une révision", () => {
    const revisions = [{ dateEffet: "2026-07-01", loyerAvant: "640.00", archivedAt: null }];
    expect(echeanceLoyerPrevue(BAIL, "2026-06-05", revisions)).toMatchObject({ montant: "670.00", loyerHorsCharges: "640.00" });
    expect(echeanceLoyerPrevue(BAIL, "2026-07-05", revisions)).toMatchObject({ montant: "680.00", loyerHorsCharges: "650.00" });
  });

  it("date invalide : erreur", () => {
    expect(() => echeanceLoyerPrevue(BAIL, "2026-02-30", [])).toThrow("Date d'échéance invalide");
  });
});
