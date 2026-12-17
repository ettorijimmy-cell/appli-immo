import { describe, expect, it } from "vitest";
import { construireMailRemiseEtatDesLieux, type DonneesMailRemise } from "./mail-remise-etat-des-lieux";

const SORTIE: DonneesMailRemise = {
  phase: "sortie",
  adresseLogement: "12 rue Turgot",
  codePostalLogement: "75009",
  villeLogement: "Paris",
  dateSignature: "2026-11-03",
  lieuSignature: "Paris",
  nomBailleur: "SCI Turgot"
};

describe("construireMailRemiseEtatDesLieux", () => {
  it("sortie : objet et corps exacts", () => {
    expect(construireMailRemiseEtatDesLieux(SORTIE)).toEqual({
      objet: "État des lieux de sortie — 12 rue Turgot, 75009 Paris",
      corps:
        "Bonjour,\n\n" +
        "Vous trouverez ci-joint l'état des lieux de sortie du logement situé 12 rue Turgot, 75009 Paris, signé le 03/11/2026 à Paris.\n\n" +
        "Cordialement,\nSCI Turgot"
    });
  });

  it("sortie après une entrée papier : annonce la copie numérisée de l'entrée jointe", () => {
    expect(construireMailRemiseEtatDesLieux({ ...SORTIE, scanEntreePapierJoint: true }).corps).toBe(
      "Bonjour,\n\n" +
        "Vous trouverez ci-joint l'état des lieux de sortie du logement situé 12 rue Turgot, 75009 Paris, signé le 03/11/2026 à Paris.\n\n" +
        "Vous trouverez également ci-joint la copie numérisée de l'état des lieux d'entrée, établi et signé sur papier.\n\n" +
        "Cordialement,\nSCI Turgot"
    );
  });

  it("entrée : libellé d'entrée dans l'objet et le corps", () => {
    const mail = construireMailRemiseEtatDesLieux({ ...SORTIE, phase: "entree" });

    expect(mail.objet).toBe("État des lieux d'entrée — 12 rue Turgot, 75009 Paris");
    expect(mail.corps).toContain("l'état des lieux d'entrée du logement");
    expect(mail.corps).not.toContain("sortie");
  });

  it("reprend le lieu de signature, qui peut différer de la ville du logement", () => {
    const mail = construireMailRemiseEtatDesLieux({ ...SORTIE, lieuSignature: "Lyon" });

    expect(mail.corps).toContain("signé le 03/11/2026 à Lyon.");
  });

  // Décision 36 du 2026-12-17 : même format que les documents.
  it.each([
    ["2026-08-01", "01/08/2026"],
    ["2026-02-02", "02/02/2026"],
    ["2026-12-31", "31/12/2026"]
  ])("date en JJ/MM/AAAA : %s → %s", (dateSignature, attendu) => {
    expect(construireMailRemiseEtatDesLieux({ ...SORTIE, dateSignature }).corps).toContain(`signé le ${attendu} à Paris.`);
  });

  it.each(["", "2026-13-01", "2026-02-30", "03/11/2026", "2026-11"])("refuse une date inexploitable : %s", (dateSignature) => {
    expect(() => construireMailRemiseEtatDesLieux({ ...SORTIE, dateSignature })).toThrow("Date de signature invalide");
  });

  it("ne contient aucune affirmation juridique", () => {
    const { objet, corps } = construireMailRemiseEtatDesLieux(SORTIE);

    expect(`${objet} ${corps}`).not.toMatch(/décret|article|loi\b|valeur|obligation|délai|réserve|contest/i);
  });
});
