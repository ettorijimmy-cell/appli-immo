import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { CorrigerLoyerDto, RevisionHorsBrikyDto } from "./changement-loyer.dto";

// Lot B4 (décisions de Jimmy du 2026-12-11 16 h 04).
async function erreurs<T extends object>(classe: new () => T, corps: Record<string, unknown>): Promise<Record<string, string[]>> {
  const resultat = await validate(plainToInstance(classe, corps));
  return Object.fromEntries(resultat.map((e) => [e.property, Object.values(e.constraints ?? {})]));
}

describe("CorrigerLoyerDto", () => {
  it("loyer saisi à la française et motif : accepté, montant normalisé", async () => {
    const dto = plainToInstance(CorrigerLoyerDto, { nouveauLoyer: "850,00", motif: "Erreur de saisie" });
    expect(await validate(dto)).toEqual([]);
    expect(dto.nouveauLoyer).toBe("850.00");
  });

  it("motif absent ou non textuel : refusé ; loyer nul refusé", async () => {
    const resultat = await erreurs(CorrigerLoyerDto, { nouveauLoyer: "0", motif: 12 });
    expect(resultat["motif"]).toContain("Indiquez le motif (obligatoire).");
    expect(resultat["nouveauLoyer"]).toContain("Montant invalide pour « loyer corrigé » : il doit être supérieur à 0 €.");
  });

  it("motif de plus de 500 caractères : refusé", async () => {
    const resultat = await erreurs(CorrigerLoyerDto, { nouveauLoyer: "850.00", motif: "x".repeat(501) });
    expect(resultat["motif"]).toContain("Le motif ne peut pas dépasser 500 caractères.");
  });
});

describe("RevisionHorsBrikyDto", () => {
  it("date AAAA-MM-JJ, loyer et motif : acceptés", async () => {
    expect(await erreurs(RevisionHorsBrikyDto, { dateEffet: "2026-06-15", nouveauLoyer: "812.40", motif: "Hors Briky" })).toEqual({});
  });

  it.each(["2026-02-30", "15/06/2026", "2026-06-15T10:00:00Z", undefined])("date d'effet %s : refusée", async (dateEffet) => {
    const resultat = await erreurs(RevisionHorsBrikyDto, { dateEffet, nouveauLoyer: "812.40", motif: "Hors Briky" });
    expect(resultat["dateEffet"]).toContain("La date d'effet doit être une date valide (AAAA-MM-JJ).");
  });
});
