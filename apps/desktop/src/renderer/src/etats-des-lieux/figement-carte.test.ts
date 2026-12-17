import { describe, expect, it } from "vitest";
import { classeChamp, dateAfficheePhase, figementCarte } from "./figement-carte";

// Défaut C1 de l'audit du 2026-12-14 : la date affichée est `date_entree` /
// `date_sortie` (heure de Paris, celle du document), jamais l'instant de
// la signature converti à l'heure du poste.
const dates = { dateEntree: "2026-01-15", dateSortie: "2026-10-31" };

describe("dateAfficheePhase", () => {
  it("donne date_entree pour l'entrée, date_sortie pour la sortie", () => {
    expect(dateAfficheePhase(dates, "entree")).toBe("15/01/2026");
    expect(dateAfficheePhase(dates, "sortie")).toBe("31/10/2026");
  });

  it("renvoie null tant que la date de la phase n'est pas posée", () => {
    expect(dateAfficheePhase({ dateEntree: null, dateSortie: null }, "entree")).toBeNull();
    expect(dateAfficheePhase({ dateEntree: "2026-01-15", dateSortie: null }, "sortie")).toBeNull();
  });

  it("signature posée le 31/10 à 23 h 30 à Paris (22 h 30 UTC) : la date reste celle du document, quel que soit le fuseau du poste", () => {
    // date_sortie a été posée par le serveur en heure de Paris : 2026-10-31.
    // L'ancien calcul lisait signeLe (« 2026-10-31T22:30:00Z ») à l'heure
    // du poste ; un poste en UTC+2 ou plus affichait alors le 01/11.
    expect(dateAfficheePhase({ dateEntree: "2026-01-15", dateSortie: "2026-10-31" }, "sortie")).toBe("31/10/2026");
  });
});

describe("figementCarte", () => {
  it("aucun badge avant toute signature", () => {
    expect(figementCarte(false, false, { dateEntree: null, dateSortie: null })).toBeNull();
  });

  it("entrée signée : limite le badge aux champs d'entrée", () => {
    expect(figementCarte(true, false, { dateEntree: "2026-01-15", dateSortie: null })).toEqual({
      phase: "entree",
      texte: "Figé par la signature d'entrée du 15/01/2026 (champs d'entrée)"
    });
  });

  it("sortie signée : la signature de sortie l'emporte", () => {
    expect(figementCarte(true, true, dates)).toEqual({
      phase: "sortie",
      texte: "Figé par la signature de sortie du 31/10/2026"
    });
  });

  it("entrée papier : figé par la déclaration papier, à la date portée sur le papier", () => {
    expect(figementCarte(true, false, { dateEntree: "2026-08-01", dateSortie: null }, { dateSignature: "2026-08-01" })).toEqual({
      phase: "entree",
      texte: "Figé par la déclaration papier du 01/08/2026 (champs d'entrée)"
    });
  });

  it("entrée papier puis sortie signée : la signature de sortie l'emporte", () => {
    expect(figementCarte(true, true, dates, { dateSignature: "2026-08-01" })?.texte).toBe(
      "Figé par la signature de sortie du 31/10/2026"
    );
  });

  it("omet la date tant qu'elle n'est pas posée", () => {
    expect(figementCarte(true, true, { dateEntree: null, dateSortie: null })?.texte).toBe("Figé par la signature de sortie");
    expect(figementCarte(true, false, { dateEntree: null, dateSortie: null })?.texte).toBe(
      "Figé par la signature d'entrée (champs d'entrée)"
    );
  });
});

describe("classeChamp", () => {
  it("retire la bordure de saisie d'un champ figé", () => {
    expect(classeChamp(true)).toContain("border-slate-300");
    expect(classeChamp(false)).toContain("border-transparent");
  });
});
