import { describe, expect, it } from "vitest";
import { ajouterJours, ajouterMois } from "../dates/calendrier";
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

// Décision 19 du 2026-12-17, précisée par la décision 22 : dernier jour
// accepté = veille de l'anniversaire suivant DU BAIL (calculé depuis la date
// de début, pas depuis la date convenue).
describe("dateLimiteRevision (dernier jour accepté, décisions 19 et 22)", () => {
  it("veille de l'anniversaire suivant du bail", () => {
    expect(dateLimiteRevision("2024-11-06", "2026-11-06")).toBe("2027-11-05");
  });

  it("le dernier jour précède toujours l'anniversaire suivant du bail", () => {
    const dateDebut = "2020-06-15";
    const convenue = "2025-06-15";
    const limite = dateLimiteRevision(dateDebut, convenue);
    expect(limite).toBe("2026-06-14");
    expect(derniereDateAnniversairePassee(dateDebut, limite)).toBe(convenue);
    expect(derniereDateAnniversairePassee(dateDebut, "2026-06-15")).toBe("2026-06-15");
  });

  it("bail commencé un 29/02 : convenu le 28/02/2027, anniversaire suivant le 29/02/2028 → dernier jour le 28/02/2028 (décision 22)", () => {
    expect(dateLimiteRevision("2024-02-29", "2027-02-28")).toBe("2028-02-28");
  });

  it("bail commencé un 29/02 : convenu le 29/02/2028, anniversaire suivant le 28/02/2029 → dernier jour le 27/02/2029", () => {
    expect(dateLimiteRevision("2024-02-29", "2028-02-29")).toBe("2029-02-27");
    expect(dateLimiteRevision("2024-02-29", "2025-02-28")).toBe("2026-02-27");
  });

  it("bail commencé un 28/02 : convenu le 28/02/2027, dernier jour le 27/02/2028 (le 29/02 n'est pas un anniversaire)", () => {
    expect(dateLimiteRevision("2026-02-28", "2027-02-28")).toBe("2028-02-27");
  });

  it("bail commencé un 01/03 : dernier jour le 28/02 ou le 29/02 suivant", () => {
    expect(dateLimiteRevision("2026-03-01", "2028-03-01")).toBe("2029-02-28");
    expect(dateLimiteRevision("2026-03-01", "2027-03-01")).toBe("2028-02-29");
  });

  it("bail commencé un 31 ou un 01/01 : dernier jour le 30 du même mois l'an suivant ; au 01/01, le 31/12", () => {
    expect(dateLimiteRevision("2025-01-31", "2026-01-31")).toBe("2027-01-30");
    expect(dateLimiteRevision("2025-12-31", "2026-12-31")).toBe("2027-12-30");
    expect(dateLimiteRevision("2025-01-01", "2026-01-01")).toBe("2026-12-31");
  });

  it("dates invalides : erreur, jamais une date devinée", () => {
    expect(() => dateLimiteRevision("2026-02-30", "2027-03-01")).toThrow();
    expect(() => dateLimiteRevision("2026-03-15", "15/03/2027")).toThrow();
  });

  // Décision 22 : aucun jour sans période révisable. Pour chaque jour à
  // partir du premier anniversaire, sur plus de 8 ans (deux cycles
  // bissextiles complets), exactement une période est révisable ce jour-là :
  // celle de la dernière date convenue passée, dont le dernier jour n'est
  // pas encore passé, la période précédente étant close la veille.
  for (const dateDebut of ["2024-02-29", "2028-02-29", "2026-02-28", "2027-03-01", "2020-06-15"]) {
    it(`bail commencé le ${dateDebut} : chaque jour sur 9 ans appartient à une seule période révisable`, () => {
      const premier = derniereDateAnniversairePassee(dateDebut, ajouterMois(dateDebut, 12)) as string;
      const fin = ajouterMois(dateDebut, 12 * 10);
      const trous: string[] = [];
      for (let jour = premier; jour <= fin; jour = ajouterJours(jour, 1)) {
        const convenue = derniereDateAnniversairePassee(dateDebut, jour) as string;
        const limite = dateLimiteRevision(dateDebut, convenue);
        // La période de `convenue` est ouverte ce jour…
        if (!(convenue <= jour && jour <= limite)) {
          trous.push(jour);
        }
        // …et la précédente est close : son dernier jour est la veille
        // de `convenue`.
        const precedente = derniereDateAnniversairePassee(dateDebut, ajouterJours(convenue, -1));
        if (precedente !== null && dateLimiteRevision(dateDebut, precedente) !== ajouterJours(convenue, -1)) {
          trous.push(`${jour} (période du ${precedente})`);
        }
      }
      expect(trous).toEqual([]);
    });
  }
});
