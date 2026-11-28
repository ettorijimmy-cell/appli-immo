import { describe, expect, it } from "vitest";
import {
  debutPeriodeRegularisationApres,
  periodeRegularisationAnnuelle,
  refusPeriodeRegularisationManuelle
} from "./periode-regularisation";

// Commit 7 des petites suites : jour frontière de la régularisation des
// charges. Bornes incluses des deux côtés (calculerBilanPourBail filtre en
// gte/lte) ; une période commence toujours le LENDEMAIN de la fin de la
// précédente, jamais le même jour.

describe("debutPeriodeRegularisationApres", () => {
  it("aucun bilan : début du bail", () => {
    expect(debutPeriodeRegularisationApres(null, "2026-03-15")).toBe("2026-03-15");
  });

  it("un bilan existe : le lendemain de sa fin, jamais le même jour", () => {
    expect(debutPeriodeRegularisationApres("2026-01-01", "2025-01-01")).toBe("2026-01-02");
    expect(debutPeriodeRegularisationApres("2026-12-31", "2025-01-01")).toBe("2027-01-01");
    expect(debutPeriodeRegularisationApres("2028-02-28", "2025-01-01")).toBe("2028-02-29");
  });
});

describe("periodeRegularisationAnnuelle (déclenchement automatique le jour anniversaire)", () => {
  it("de l'anniversaire précédent (inclus) à la veille de l'anniversaire (incluse)", () => {
    expect(periodeRegularisationAnnuelle("2027-10-01", null)).toEqual({
      periodeDebut: "2026-10-01",
      periodeFin: "2027-09-30"
    });
  });

  it("deux années consécutives : la seconde commence le lendemain de la fin de la première", () => {
    const premiere = periodeRegularisationAnnuelle("2027-10-01", null)!;
    const seconde = periodeRegularisationAnnuelle("2028-10-01", premiere.periodeFin)!;
    expect(seconde).toEqual({ periodeDebut: "2027-10-01", periodeFin: "2028-09-30" });
  });

  it("dernier bilan postérieur à l'anniversaire précédent (bilan manuel, ou ancien bilan finissant le jour anniversaire) : reprise au lendemain", () => {
    expect(periodeRegularisationAnnuelle("2028-10-01", "2027-10-01")).toEqual({
      periodeDebut: "2027-10-02",
      periodeFin: "2028-09-30"
    });
    expect(periodeRegularisationAnnuelle("2028-10-01", "2028-03-31")).toEqual({
      periodeDebut: "2028-04-01",
      periodeFin: "2028-09-30"
    });
  });

  it("dernier bilan antérieur à l'anniversaire précédent : l'année seulement, jamais au-delà", () => {
    expect(periodeRegularisationAnnuelle("2028-10-01", "2026-12-31")).toEqual({
      periodeDebut: "2027-10-01",
      periodeFin: "2028-09-30"
    });
  });

  it("dernier bilan couvrant déjà jusqu'à la veille (ou au-delà) : rien à calculer", () => {
    expect(periodeRegularisationAnnuelle("2028-10-01", "2028-09-30")).toBeNull();
    expect(periodeRegularisationAnnuelle("2028-10-01", "2028-10-01")).toBeNull();
  });

  it("anniversaire le 29 février : début replié sur le 28 février de l'année précédente, fin la veille", () => {
    expect(periodeRegularisationAnnuelle("2028-02-29", null)).toEqual({
      periodeDebut: "2027-02-28",
      periodeFin: "2028-02-28"
    });
  });

  it("date invalide : erreur explicite", () => {
    expect(() => periodeRegularisationAnnuelle("01/10/2027", null)).toThrow(
      'Date anniversaire invalide : "01/10/2027" (attendu AAAA-MM-JJ).'
    );
  });
});

// Déclenchement manuel (compléments du 2026-11-28, commit 7) : refus d'une
// période qui chevauche un bilan existant du même bail, ou qui finit après
// aujourd'hui (Paris).
describe("refusPeriodeRegularisationManuelle", () => {
  const AUJOURDHUI = "2026-11-28";
  const bilans = [
    { periodeDebut: "2026-01-01", periodeFin: "2026-03-31" },
    { periodeDebut: "2026-04-01", periodeFin: "2026-06-30" }
  ];

  it("période libre, après le dernier bilan, finissant hier : acceptée", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-11-27" }, bilans, AUJOURDHUI)).toBeNull();
  });

  it("aucun bilan : acceptée", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-01-01", periodeFin: "2026-11-27" }, [], AUJOURDHUI)).toBeNull();
  });

  it("fin avant le début : refus (message existant)", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-08-01", periodeFin: "2026-07-31" }, [], AUJOURDHUI)).toBe(
      "La fin de période ne peut pas précéder le début de période."
    );
  });

  // Fin au plus tard la VEILLE (décision du 2026-11-28) : les versements et
  // dépenses du jour peuvent encore être saisis.
  it("fin aujourd'hui ou après : refus", () => {
    const message =
      "La fin de période doit être au plus tard hier (27/11/2026) : les versements et dépenses du jour peuvent encore être saisis.";
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-11-28" }, bilans, AUJOURDHUI)).toBe(message);
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-11-29" }, bilans, AUJOURDHUI)).toBe(message);
  });

  it("début le jour de fin du dernier bilan (jour frontière) : refus, avec la période du bilan et la première date possible", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-06-30", periodeFin: "2026-11-27" }, bilans, AUJOURDHUI)).toBe(
      "Cette période chevauche le bilan déjà calculé du 01/04/2026 au 30/06/2026. Un nouveau bilan peut commencer le 01/07/2026, lendemain du dernier bilan calculé."
    );
  });

  it("période englobant un bilan ancien : refus sur le premier bilan chevauché, première date après le dernier bilan", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2025-12-01", periodeFin: "2026-02-15" }, bilans, AUJOURDHUI)).toBe(
      "Cette période chevauche le bilan déjà calculé du 01/01/2026 au 31/03/2026. Un nouveau bilan peut commencer le 01/07/2026, lendemain du dernier bilan calculé."
    );
  });

  it("période entièrement avant le premier bilan (trou ancien) : acceptée", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2025-10-01", periodeFin: "2025-12-31" }, bilans, AUJOURDHUI)).toBeNull();
  });

  it("date avec heure ou date impossible : erreur explicite, jamais une comparaison de chaînes faussée", () => {
    expect(() =>
      refusPeriodeRegularisationManuelle({ periodeDebut: "2026-06-30T00:00:00Z", periodeFin: "2026-11-28" }, bilans, AUJOURDHUI)
    ).toThrow('Date de début de période invalide : "2026-06-30T00:00:00Z" (attendu AAAA-MM-JJ).');
    expect(() =>
      refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-02-30" }, bilans, AUJOURDHUI)
    ).toThrow('Date de fin de période invalide : "2026-02-30" (attendu AAAA-MM-JJ).');
  });

  it("la fin trop tardive est refusée avant le chevauchement", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-06-30", periodeFin: "2026-12-31" }, bilans, AUJOURDHUI)).toMatch(
      /^La fin de période doit être au plus tard hier/
    );
  });
});
