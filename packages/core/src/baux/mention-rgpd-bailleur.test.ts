import { describe, expect, it } from "vitest";
import { ADRESSE_BAILLEUR_MANQUANTE, adresseBailleurMentionRgpd, libelleSciMentionRgpd } from "./mention-rgpd-bailleur";

describe("libelleSciMentionRgpd (décision 2 du 2026-12-12)", () => {
  it("ajoute « SCI » devant un nom qui ne le contient pas", () => {
    expect(libelleSciMentionRgpd("GME")).toBe("SCI GME");
  });

  it("laisse inchangé un nom qui commence déjà par « SCI », quelle que soit la casse", () => {
    expect(libelleSciMentionRgpd("SCI GME")).toBe("SCI GME");
    expect(libelleSciMentionRgpd("sci gme")).toBe("sci gme");
    expect(libelleSciMentionRgpd("Sci Gme")).toBe("Sci Gme");
  });

  it("mot entier seulement : « SCIENCES IMMO » reçoit « SCI »", () => {
    expect(libelleSciMentionRgpd("SCIENCES IMMO")).toBe("SCI SCIENCES IMMO");
    expect(libelleSciMentionRgpd("SCI2M")).toBe("SCI SCI2M");
  });

  it("« SCI » en tête suivi d'un séparateur ou seul : inchangé", () => {
    expect(libelleSciMentionRgpd("SCI-GME")).toBe("SCI-GME");
    expect(libelleSciMentionRgpd("SCI")).toBe("SCI");
  });

  it("« SCI » ailleurs qu'en tête : ajouté devant", () => {
    expect(libelleSciMentionRgpd("GME SCI")).toBe("SCI GME SCI");
  });

  it("ignore les espaces autour du nom", () => {
    expect(libelleSciMentionRgpd("  GME  ")).toBe("SCI GME");
    expect(libelleSciMentionRgpd("  SCI GME ")).toBe("SCI GME");
  });
});

describe("adresseBailleurMentionRgpd", () => {
  it("adresse complète sur une ligne : « rue, CP ville »", () => {
    expect(
      adresseBailleurMentionRgpd({ adresse: "252 rue du Planchou", codePostal: "19600", ville: "Saint-Pantaléon-de-Larche" })
    ).toBe("252 rue du Planchou, 19600 Saint-Pantaléon-de-Larche");
  });

  it("parties manquantes ignorées, sans virgule ni espace orphelins", () => {
    expect(adresseBailleurMentionRgpd({ adresse: "252 rue du Planchou", codePostal: null, ville: "Brive" })).toBe(
      "252 rue du Planchou, Brive"
    );
    expect(adresseBailleurMentionRgpd({ adresse: null, codePostal: "19100", ville: "Brive" })).toBe("19100 Brive");
    expect(adresseBailleurMentionRgpd({ adresse: "  ", codePostal: "19100", ville: null })).toBe("19100");
  });

  it("aucune partie : marque « [À COMPLÉTER] », jamais un blanc", () => {
    expect(adresseBailleurMentionRgpd({ adresse: null, codePostal: null, ville: null })).toBe(ADRESSE_BAILLEUR_MANQUANTE);
    expect(adresseBailleurMentionRgpd({ adresse: "", codePostal: " ", ville: "" })).toBe(ADRESSE_BAILLEUR_MANQUANTE);
  });
});
