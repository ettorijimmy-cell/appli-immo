import { describe, expect, it } from "vitest";
import { dateLimiteRevision, derniereDateAnniversairePassee } from "./anniversaire-revision";

// Date convenue de révision du loyer : supposée être l'anniversaire de la
// date de début du bail (décision 3 de Jimmy du 2026-12-11 ; question ADIL
// 32). Loi n° 89-462, art. 7-1, al. 2 (tmp/textes-legaux-art22-23.md) :
// « l'action en révision du loyer par le bailleur est prescrite un an après
// la date convenue par les parties dans le contrat de bail pour réviser
// ledit loyer. »

describe("derniereDateAnniversairePassee", () => {
  it("aucun anniversaire avant le premier anniversaire du bail", () => {
    expect(derniereDateAnniversairePassee("2026-03-15", "2026-03-15")).toBeNull();
    expect(derniereDateAnniversairePassee("2026-03-15", "2027-03-14")).toBeNull();
  });

  it("le jour même de l'anniversaire", () => {
    expect(derniereDateAnniversairePassee("2026-03-15", "2027-03-15")).toBe("2027-03-15");
  });

  it("anniversaire passé de quelques jours (rattrapage, pas seulement le jour exact)", () => {
    expect(derniereDateAnniversairePassee("2024-11-06", "2026-12-11")).toBe("2026-11-06");
  });

  it("la veille de l'anniversaire suivant : toujours l'anniversaire précédent", () => {
    expect(derniereDateAnniversairePassee("2024-11-06", "2026-11-05")).toBe("2025-11-06");
  });

  it("29/02 : 28/02 les années non bissextiles, 29/02 de nouveau les années bissextiles", () => {
    expect(derniereDateAnniversairePassee("2024-02-29", "2025-02-28")).toBe("2025-02-28");
    expect(derniereDateAnniversairePassee("2024-02-29", "2025-02-27")).toBeNull();
    expect(derniereDateAnniversairePassee("2024-02-29", "2027-03-01")).toBe("2027-02-28");
    expect(derniereDateAnniversairePassee("2024-02-29", "2028-02-28")).toBe("2027-02-28");
    expect(derniereDateAnniversairePassee("2024-02-29", "2028-02-29")).toBe("2028-02-29");
  });

  it("date de référence antérieure au début : aucun anniversaire", () => {
    expect(derniereDateAnniversairePassee("2026-03-15", "2025-01-01")).toBeNull();
  });

  it("dates invalides : erreur, jamais une date devinée", () => {
    expect(() => derniereDateAnniversairePassee("2026-02-30", "2027-03-01")).toThrow();
    expect(() => derniereDateAnniversairePassee("2026-03-15", "15/03/2027")).toThrow();
  });
});

// Décision 19 du 2026-12-17 : dernier jour accepté = veille de la date
// convenue + 1 an.
describe("dateLimiteRevision (dernier jour accepté, décision 19)", () => {
  it("veille de la date convenue + un an", () => {
    expect(dateLimiteRevision("2026-11-06")).toBe("2027-11-05");
  });

  it("le dernier jour précède toujours l'anniversaire suivant du bail", () => {
    const dateDebut = "2020-06-15";
    const convenue = "2025-06-15";
    const limite = dateLimiteRevision(convenue);
    expect(limite).toBe("2026-06-14");
    expect(derniereDateAnniversairePassee(dateDebut, limite)).toBe(convenue);
    expect(derniereDateAnniversairePassee(dateDebut, "2026-06-15")).toBe("2026-06-15");
  });

  it("anniversaire au 29/02 : convenu le 29/02/2028, l'an suivant n'a que le 28/02 → dernier jour le 27/02/2029", () => {
    expect(dateLimiteRevision("2028-02-29")).toBe("2029-02-27");
  });

  it("anniversaire au 28/02 précédant une année bissextile : dernier jour le 27/02 (un an après le 28/02)", () => {
    expect(dateLimiteRevision("2027-02-28")).toBe("2028-02-27");
  });

  it("anniversaire au 01/03 d'une année bissextile : dernier jour le 28/02 suivant", () => {
    expect(dateLimiteRevision("2028-03-01")).toBe("2029-02-28");
    expect(dateLimiteRevision("2027-03-01")).toBe("2028-02-29");
  });

  it("anniversaire au 31 : dernier jour le 30 du même mois l'an suivant ; au 01/01, le 31/12", () => {
    expect(dateLimiteRevision("2026-01-31")).toBe("2027-01-30");
    expect(dateLimiteRevision("2026-12-31")).toBe("2027-12-30");
    expect(dateLimiteRevision("2026-01-01")).toBe("2026-12-31");
  });
});
