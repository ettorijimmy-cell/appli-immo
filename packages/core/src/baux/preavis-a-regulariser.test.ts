import { describe, expect, it } from "vitest";
import { classerPreavisARegulariser } from "./preavis-a-regulariser";

// Carte « Préavis à régulariser » du tableau de bord (commit 6 des petites
// suites, décision 1 et compléments du 2026-11-28).

const AUJOURDHUI = "2027-04-16";

describe("classerPreavisARegulariser", () => {
  describe("préavis échu (bail en préavis cohérent)", () => {
    it("jour de fin du préavis : pas encore échu", () => {
      expect(
        classerPreavisARegulariser({ statut: "preavis", dateFin: "2027-04-16" }, { dateFin: "2027-04-16" }, AUJOURDHUI)
      ).toBeNull();
    });

    it("lendemain du jour de fin : échu, avec la date de fin", () => {
      expect(
        classerPreavisARegulariser({ statut: "preavis", dateFin: "2027-04-15" }, { dateFin: "2027-04-15" }, AUJOURDHUI)
      ).toEqual({ motif: "preavis_echu", dateFin: "2027-04-15" });
    });

    it("fin du préavis dans le futur : rien", () => {
      expect(
        classerPreavisARegulariser({ statut: "preavis", dateFin: "2027-07-31" }, { dateFin: "2027-07-31" }, AUJOURDHUI)
      ).toBeNull();
    });
  });

  describe("préavis incohérent (trois formes)", () => {
    it("bail en préavis sans préavis actif", () => {
      expect(classerPreavisARegulariser({ statut: "preavis", dateFin: "2027-04-15" }, null, AUJOURDHUI)).toEqual({
        motif: "preavis_incoherent",
        forme: "sans_preavis_actif",
        statut: "preavis",
        dateFinBail: "2027-04-15",
        dateFinPreavis: null
      });
    });

    it("bail en préavis sans date de fin ni préavis actif : sans préavis actif", () => {
      expect(classerPreavisARegulariser({ statut: "preavis", dateFin: null }, null, AUJOURDHUI)).toEqual({
        motif: "preavis_incoherent",
        forme: "sans_preavis_actif",
        statut: "preavis",
        dateFinBail: null,
        dateFinPreavis: null
      });
    });

    it("bail en préavis dont la date de fin diffère de celle du préavis", () => {
      expect(
        classerPreavisARegulariser({ statut: "preavis", dateFin: "2027-05-31" }, { dateFin: "2027-04-30" }, AUJOURDHUI)
      ).toEqual({
        motif: "preavis_incoherent",
        forme: "date_fin_divergente",
        statut: "preavis",
        dateFinBail: "2027-05-31",
        dateFinPreavis: "2027-04-30"
      });
    });

    it("bail en préavis sans date de fin, préavis actif : date de fin divergente", () => {
      expect(classerPreavisARegulariser({ statut: "preavis", dateFin: null }, { dateFin: "2027-04-30" }, AUJOURDHUI)).toEqual(
        {
          motif: "preavis_incoherent",
          forme: "date_fin_divergente",
          statut: "preavis",
          dateFinBail: null,
          dateFinPreavis: "2027-04-30"
        }
      );
    });

    it("préavis actif sur un bail qui n'est pas en préavis (actif, résilié, archivé, brouillon)", () => {
      for (const statut of ["actif", "resilie", "archive", "brouillon"] as const) {
        expect(
          classerPreavisARegulariser({ statut, dateFin: "2027-04-30" }, { dateFin: "2027-04-30" }, AUJOURDHUI)
        ).toEqual({
          motif: "preavis_incoherent",
          forme: "preavis_actif_hors_preavis",
          statut,
          dateFinBail: "2027-04-30",
          dateFinPreavis: "2027-04-30"
        });
      }
    });

    it("l'incohérence l'emporte sur l'échéance : date passée mais divergente → incohérent", () => {
      expect(
        classerPreavisARegulariser({ statut: "preavis", dateFin: "2027-03-31" }, { dateFin: "2027-02-28" }, AUJOURDHUI)
      ).toMatchObject({ motif: "preavis_incoherent", forme: "date_fin_divergente" });
    });
  });

  describe("baux hors de la carte", () => {
    it("bail actif sans préavis : rien, même avec une date de fin passée", () => {
      expect(classerPreavisARegulariser({ statut: "actif", dateFin: "2027-01-31" }, null, AUJOURDHUI)).toBeNull();
    });

    it("bail résilié (préavis fermé par la résiliation) : rien", () => {
      expect(classerPreavisARegulariser({ statut: "resilie", dateFin: "2027-03-31" }, null, AUJOURDHUI)).toBeNull();
    });
  });

  it("date du jour invalide : erreur explicite", () => {
    expect(() =>
      classerPreavisARegulariser({ statut: "preavis", dateFin: "2027-04-15" }, { dateFin: "2027-04-15" }, "16/04/2027")
    ).toThrow('Date du jour invalide : "16/04/2027" (attendu AAAA-MM-JJ).');
  });
});
