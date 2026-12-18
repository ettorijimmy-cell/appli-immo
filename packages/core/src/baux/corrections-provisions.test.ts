import { describe, expect, it } from "vitest";
import {
  messageCorrectionProvisions,
  messageRefusDateEffetProvisions,
  planCorrectionProvisions,
  provisionsEnVigueur,
  type EcheanceProvisionsACorriger
} from "./corrections-provisions";

// Lot 5, D2 (décision 13, réponses de Jimmy du 2026-12-18).
describe("« Corriger les provisions »", () => {
  it("date d'effet : début du bail, dernière correction, aujourd'hui", () => {
    expect(messageRefusDateEffetProvisions("2026-03-01", "2026-02-28", "2026-12-18", null)).toBe(
      "La date d'effet ne peut pas être antérieure à la date de début du bail (01/03/2026)."
    );
    expect(messageRefusDateEffetProvisions("2026-03-01", "2026-12-19", "2026-12-18", null)).toBe(
      "La date d'effet ne peut pas être postérieure à aujourd'hui."
    );
    expect(messageRefusDateEffetProvisions("2026-03-01", "2026-06-30", "2026-12-18", "2026-07-01")).toBe(
      "La date d'effet ne peut pas être antérieure à celle de la dernière correction des provisions (01/07/2026)."
    );
    expect(messageRefusDateEffetProvisions("2026-03-01", "2026-07-01", "2026-12-18", "2026-07-01")).toBeNull();
    expect(messageRefusDateEffetProvisions("2026-03-01", "2026-03-01", "2026-12-18", null)).toBeNull();
    expect(messageRefusDateEffetProvisions("2026-03-01", "2026-12-18", "2026-12-18", null)).toBeNull();
    expect(messageRefusDateEffetProvisions("2026-03-01", "2026-02-30", "2026-12-18", null)).toBe(
      "La date d'effet doit être une date valide (AAAA-MM-JJ)."
    );
  });

  // `id` : UUID v7 (ordre d'enregistrement) ; une chaîne croissante suffit ici.
  const correction = (dateEffet: string, provisionsAvant: string | null, id: string, archivee = false) => ({
    dateEffet,
    provisionsAvant,
    archivee,
    id
  });

  it("provisions en vigueur à une date : valeur d'avant de la première correction postérieure, sinon actuelles", () => {
    const corrections = [
      correction("2026-09-01", "60.00", "2026-09-02T08:00:00.000Z"),
      correction("2026-05-01", null, "2026-05-02T08:00:00.000Z"),
      correction("2026-07-01", "99.00", "2026-07-02T08:00:00.000Z", true)
    ];
    expect(provisionsEnVigueur("2026-04-05", "80.00", corrections)).toBeNull();
    expect(provisionsEnVigueur("2026-05-01", "80.00", corrections)).toBe("60.00");
    expect(provisionsEnVigueur("2026-08-31", "80.00", corrections)).toBe("60.00");
    expect(provisionsEnVigueur("2026-09-01", "80.00", corrections)).toBe("80.00");
    expect(provisionsEnVigueur("2026-04-05", "80.00", [])).toBe("80.00");
  });

  it("deux corrections à la même date d'effet : la première enregistrée donne la valeur d'avant, quel que soit l'ordre reçu", () => {
    const premiere = correction("2026-09-01", "50.00", "2026-09-02T08:00:00.000Z");
    const seconde = correction("2026-09-01", "60.00", "2026-09-02T09:00:00.000Z");
    expect(provisionsEnVigueur("2026-08-05", "70.00", [premiere, seconde])).toBe("50.00");
    expect(provisionsEnVigueur("2026-08-05", "70.00", [seconde, premiere])).toBe("50.00");
    expect(provisionsEnVigueur("2026-09-05", "70.00", [seconde, premiere])).toBe("70.00");
    const a = correction("2026-09-01", "50.00", "0193a000-0000-7000-8000-000000000001");
    const b = correction("2026-09-01", "60.00", "0193a000-0000-7000-8000-000000000002");
    expect(provisionsEnVigueur("2026-08-05", "70.00", [b, a])).toBe("50.00");
  });

  const echeance = (id: string, dateEcheance: string, surcharges: Partial<EcheanceProvisionsACorriger> = {}): EcheanceProvisionsACorriger => ({
    id,
    type: "loyer",
    dateEcheance,
    archivee: false,
    montant: "750.00",
    loyerHorsCharges: "700.00",
    charges: "50.00",
    montantRecu: "0.00",
    ...surcharges
  });

  it("recalcule les impayées au mois plein datées à partir de la date d'effet ; liste les autres à revoir", () => {
    const plan = planCorrectionProvisions({
      echeances: [
        echeance("avant", "2026-09-05"),
        echeance("payee", "2026-10-05", { montantRecu: "750.00" }),
        echeance("partielle", "2026-11-05", { montantRecu: "0.01" }),
        echeance("impayee", "2026-12-05"),
        echeance("sans-detail", "2027-01-05", { loyerHorsCharges: null, charges: null }),
        echeance("prorata", "2027-02-05", { montant: "375.00", loyerHorsCharges: "350.00", charges: "25.00" }),
        echeance("fin", "2027-03-05"),
        echeance("archivee", "2026-12-05", { archivee: true }),
        echeance("autre-type", "2026-12-05", { type: "charges" })
      ],
      dateEffet: "2026-10-01",
      anciennesProvisions: "50.00",
      nouvellesProvisions: "65.50",
      dateDebutBail: "2026-01-01",
      moisDeFin: "2027-03"
    });
    expect(plan.recalculs).toEqual([
      { paiementId: "impayee", dateEcheance: "2026-12-05", montant: "765.50", loyerHorsCharges: "700.00", charges: "65.50" }
    ]);
    expect(plan.aRevoir.map((e) => [e.paiementId, e.motif])).toEqual([
      ["payee", "versement"],
      ["partielle", "versement"],
      ["sans-detail", "sans_detail"],
      ["prorata", "montant_different"],
      ["fin", "mois_de_fin"]
    ]);
    expect(messageCorrectionProvisions(plan, "65.50")).toBe(
      "Échéance impayée recalculée avec les nouvelles provisions (65,50 €) : 05/12/2026 (765,50 €). À revoir à la main, non modifiées : 05/10/2026 (charges 50,00 €, versement déjà reçu), 05/11/2026 (charges 50,00 €, versement déjà reçu), 05/01/2027 (charges non détaillées, sans détail loyer / charges), 05/02/2027 (charges 25,00 €, charges différentes des provisions (prorata ou saisie)), 05/03/2027 (charges 50,00 €, mois de fin du bail). Les prochaines échéances seront générées avec les nouvelles provisions."
    );
  });

  it("montant qui n'est pas loyer hors charges + charges : à revoir, jamais écrasé", () => {
    const plan = planCorrectionProvisions({
      echeances: [echeance("ecart", "2026-12-05", { montant: "760.00" })],
      dateEffet: "2026-12-01",
      anciennesProvisions: "50.00",
      nouvellesProvisions: "60.00",
      dateDebutBail: "2026-01-01",
      moisDeFin: null
    });
    expect(plan.recalculs).toEqual([]);
    expect(plan.aRevoir.map((e) => e.motif)).toEqual(["montant_different"]);
  });

  it("bail sans provisions entré le 15 : le mois d'entrée au prorata (charges 0,00) est à revoir, pas complété des provisions pleines", () => {
    const plan = planCorrectionProvisions({
      echeances: [
        echeance("entree", "2026-11-15", { montant: "373.33", loyerHorsCharges: "373.33", charges: "0.00" }),
        echeance("decembre", "2026-12-05", { montant: "700.00", charges: "0.00" })
      ],
      dateEffet: "2026-11-15",
      anciennesProvisions: null,
      nouvellesProvisions: "40.00",
      dateDebutBail: "2026-11-15",
      moisDeFin: null
    });
    expect(plan.recalculs).toEqual([
      { paiementId: "decembre", dateEcheance: "2026-12-05", montant: "740.00", loyerHorsCharges: "700.00", charges: "40.00" }
    ]);
    expect(plan.aRevoir.map((e) => [e.paiementId, e.motif])).toEqual([["entree", "mois_d_entree"]]);
    expect(messageCorrectionProvisions(plan, "40.00")).toContain("15/11/2026 (charges 0,00 €, mois d'entrée au prorata)");
  });

  it("bail sans provisions (null) passé à 30,00 € ; provisions remises à 0 ; rien à recalculer", () => {
    const depuisRien = planCorrectionProvisions({
      echeances: [echeance("a", "2026-12-05", { montant: "700.00", loyerHorsCharges: "700.00", charges: "0.00" })],
      dateEffet: "2026-12-01",
      anciennesProvisions: null,
      nouvellesProvisions: "30.00",
      dateDebutBail: "2026-01-01",
      moisDeFin: null
    });
    expect(depuisRien.recalculs).toEqual([
      { paiementId: "a", dateEcheance: "2026-12-05", montant: "730.00", loyerHorsCharges: "700.00", charges: "30.00" }
    ]);
    const versZero = planCorrectionProvisions({
      echeances: [echeance("b", "2026-12-05")],
      dateEffet: "2026-12-01",
      anciennesProvisions: "50.00",
      nouvellesProvisions: "0.00",
      dateDebutBail: "2026-01-01",
      moisDeFin: null
    });
    expect(versZero.recalculs[0]).toMatchObject({ montant: "700.00", charges: "0.00" });
    const vide = planCorrectionProvisions({
      echeances: [],
      dateEffet: "2026-12-01",
      anciennesProvisions: "50.00",
      nouvellesProvisions: "60.00",
      dateDebutBail: "2026-01-01",
      moisDeFin: null
    });
    expect(messageCorrectionProvisions(vide, "60.00")).toBe(
      "Aucune échéance impayée n'a été recalculée. Les prochaines échéances seront générées avec les nouvelles provisions."
    );
  });
});
