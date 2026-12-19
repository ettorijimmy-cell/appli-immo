import { describe, expect, it } from "vitest";
import { loyerALaSignature, plafondDepotGarantie, verifierPlafondDepotGarantie } from "./plafond-depot-garantie";

// Loi n° 89-462 (texte intégral dans tmp/textes-legaux-art22-23.md) :
// art. 22, al. 1 : « il ne peut être supérieur à un mois de loyer en
// principal » ; art. 25-6 : « Par dérogation à l'article 22, le montant du
// dépôt de garantie exigible par le bailleur est limité à deux mois de loyer
// en principal. » Décisions de Jimmy du 2026-12-11 (lot A) : loyer en
// principal = baux.loyer_mensuel (hors provisions), égalité acceptée,
// calcul en centimes.

describe("plafondDepotGarantie", () => {
  it("bail vide : un mois de loyer en principal (art. 22)", () => {
    expect(plafondDepotGarantie("vide", "800.00")).toEqual({
      plafondCentimes: 80000,
      libelleMois: "un mois",
      article: "art. 22"
    });
  });

  it("bail meublé : deux mois de loyer en principal (art. 25-6)", () => {
    expect(plafondDepotGarantie("meuble", "750.50")).toEqual({
      plafondCentimes: 150100,
      libelleMois: "deux mois",
      article: "art. 25-6"
    });
  });

  it("loyer saisi avec une virgule décimale", () => {
    expect(plafondDepotGarantie("vide", "950,00")?.plafondCentimes).toBe(95000);
  });

  it("loyer null ou vide : plafond inconnu (null)", () => {
    expect(plafondDepotGarantie("vide", null)).toBeNull();
    expect(plafondDepotGarantie("meuble", "")).toBeNull();
    expect(plafondDepotGarantie("meuble", "   ")).toBeNull();
  });

  it("loyer nul ou négatif : plafond inconnu (null), le loyer est refusé par ailleurs", () => {
    expect(plafondDepotGarantie("vide", "0.00")).toBeNull();
    expect(plafondDepotGarantie("meuble", "-10.00")).toBeNull();
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "0", depotGarantie: "650.50" })).toBeNull();
  });
});

describe("verifierPlafondDepotGarantie", () => {
  it("bail vide : dépôt égal à un mois → accepté", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "800.00" })).toBeNull();
  });

  it("bail vide : un centime au-delà → refus avec le plafond calculé et l'article 22", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "800.01" })).toBe(
      "Le dépôt de garantie (800,01 €) dépasse le plafond légal pour un bail vide : un mois de loyer en principal, soit 800,00 € au plus (loi n° 89-462, art. 22)."
    );
  });

  it("bail meublé : dépôt égal à deux mois → accepté", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "meuble", loyerMensuel: "750.00", depotGarantie: "1500.00" })).toBeNull();
  });

  it("bail meublé : un centime au-delà → refus avec le plafond calculé et l'article 25-6", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "meuble", loyerMensuel: "750.00", depotGarantie: "1500.01" })).toBe(
      "Le dépôt de garantie (1 500,01 €) dépasse le plafond légal pour un bail meublé : deux mois de loyer en principal, soit 1 500,00 € au plus (loi n° 89-462, art. 25-6)."
    );
  });

  it("bail meublé : deux mois acceptés là où un bail vide serait refusé", () => {
    const entree = { loyerMensuel: "600.00", depotGarantie: "1200.00" };
    expect(verifierPlafondDepotGarantie({ ...entree, typeBail: "meuble" })).toBeNull();
    expect(verifierPlafondDepotGarantie({ ...entree, typeBail: "vide" })).not.toBeNull();
  });

  it("base = loyer en principal seul : les provisions pour charges n'entrent pas dans le plafond", () => {
    // 800 de loyer + 50 de provisions : 850 de dépôt dépasse le plafond (800).
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "850.00" })).not.toBeNull();
  });

  it("loyer null : rien à vérifier (le loyer est exigé à l'activation)", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: null, depotGarantie: "5000.00" })).toBeNull();
  });

  it("dépôt null, vide ou à 0 : jamais au-delà du plafond", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: null })).toBeNull();
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "" })).toBeNull();
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "0.00" })).toBeNull();
  });

  it("montants avec virgule et espaces de milliers (même lecture que la saisie)", () => {
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "950,00", depotGarantie: "1 900,00" })).toBe(
      "Le dépôt de garantie (1 900,00 €) dépasse le plafond légal pour un bail vide : un mois de loyer en principal, soit 950,00 € au plus (loi n° 89-462, art. 22)."
    );
  });

  it("montant illisible : erreur, jamais un accord silencieux", () => {
    expect(() => verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "abc", depotGarantie: "100.00" })).toThrow();
  });
});

// Point 39 (décision 2 du 2026-12-19) : plafond sur le loyer hors charges à
// la signature, avant toute révision ; décision 13 : une correction faite
// avant toute indexation remplace ce loyer.
describe("loyerALaSignature", () => {
  // Indexation par défaut : les cas ci-dessous portent sur l'ordre.
  const ligne = (id: string, createdAt: string, loyerAvant: string, archivedAt: string | null = null) => ({
    id,
    createdAt,
    nature: "indexation" as const,
    loyerAvant,
    loyerApres: "0.01",
    archivedAt
  });
  const correction = (id: string, loyerAvant: string, loyerApres: string) => ({
    id,
    createdAt: "2026-01-10T10:00:00Z",
    nature: "correction" as const,
    loyerAvant,
    loyerApres,
    archivedAt: null
  });
  const indexation = (id: string, loyerAvant: string, loyerApres: string) => ({
    ...correction(id, loyerAvant, loyerApres),
    nature: "indexation" as const
  });

  it("aucune révision : le loyer actuel (brouillon, bail jamais révisé)", () => {
    expect(loyerALaSignature("800.00", [])).toBe("800.00");
    expect(loyerALaSignature(null, [])).toBeNull();
  });

  it("le « loyer avant » de la première ligne enregistrée (indexation), quel que soit l'ordre reçu", () => {
    const revisions = [
      ligne("0193-c", "2026-03-01T10:00:00Z", "850.00"),
      ligne("0193-a", "2025-06-01T10:00:00Z", "1000.00"),
      ligne("0193-b", "2025-09-01T10:00:00Z", "800.00")
    ];
    expect(loyerALaSignature("870.00", revisions)).toBe("1000.00");
  });

  it("ordre de l'id (UUID v7, généré à l'insertion) avant created_at (début de transaction) ; une ligne archivée compte", () => {
    // Deux changements simultanés : la transaction partie en premier
    // (created_at plus ancien) a attendu le verrou et inséré en second.
    expect(
      loyerALaSignature("700.00", [ligne("b", "2025-06-01T10:00:00Z", "750.00"), ligne("a", "2025-06-01T10:00:01Z", "900.00")])
    ).toBe("900.00");
    expect(
      loyerALaSignature("1000.00", [
        ligne("a", "2025-01-01T10:00:00Z", "1000.00", "2025-02-01T10:00:00Z"),
        ligne("b", "2025-06-01T10:00:00Z", "1050.00")
      ])
    ).toBe("1000.00");
  });

  // Décision 13 du 2026-12-19.
  it("correction seule (erreur de saisie 1 000 → 800) : le loyer corrigé devient le loyer à la signature", () => {
    expect(loyerALaSignature("800.00", [correction("a", "1000.00", "800.00")])).toBe("800.00");
  });

  it("correction puis indexation : la valeur corrigée reste le loyer à la signature", () => {
    expect(
      loyerALaSignature("820.00", [indexation("b", "800.00", "820.00"), correction("a", "1000.00", "800.00")])
    ).toBe("800.00");
  });

  it("indexation puis correction : la correction ne change plus le loyer à la signature", () => {
    expect(
      loyerALaSignature("1010.00", [indexation("a", "1000.00", "1020.00"), correction("b", "1020.00", "1010.00")])
    ).toBe("1000.00");
  });

  it("deux corrections avant toute indexation : la dernière ; une correction après l'indexation ne compte pas", () => {
    expect(
      loyerALaSignature("850.00", [correction("a", "1000.00", "800.00"), correction("b", "800.00", "850.00")])
    ).toBe("850.00");
    expect(
      loyerALaSignature("900.00", [
        correction("a", "1000.00", "800.00"),
        correction("b", "800.00", "850.00"),
        indexation("c", "850.00", "870.00"),
        correction("d", "870.00", "900.00")
      ])
    ).toBe("850.00");
  });

  it("loyer baissé après la signature par une indexation (1 000 → 800) : dépôt de 1 000 € d'un bail vide toujours sous le plafond", () => {
    const loyerSignature = loyerALaSignature("800.00", [ligne("a", "2026-01-10T10:00:00Z", "1000.00")]);
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: loyerSignature, depotGarantie: "1000.00" })).toBeNull();
    expect(verifierPlafondDepotGarantie({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "1000.00" })).not.toBeNull();
  });
});
