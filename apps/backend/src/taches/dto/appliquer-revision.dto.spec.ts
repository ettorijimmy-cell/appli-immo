import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { AppliquerRevisionDto } from "./appliquer-revision.dto";

// Lot B3 (décision 2 du 2026-12-11 10 h 47) : date de la demande au
// locataire, facultative (aujourd'hui par défaut côté service).
async function erreursDateDemande(dateDemande: unknown): Promise<string[]> {
  const dto = plainToInstance(AppliquerRevisionDto, { nouveauLoyerValide: "810.00", dateDemande });
  const erreurs = await validate(dto);
  return erreurs.filter((e) => e.property === "dateDemande").flatMap((e) => Object.values(e.constraints ?? {}));
}

describe("AppliquerRevisionDto.dateDemande", () => {
  it("absente : acceptée", async () => {
    expect(await erreursDateDemande(undefined)).toEqual([]);
  });

  it("null (JSON) : accepté comme absente, aujourd'hui côté contrôleur (décision 3 de 11 h 42)", async () => {
    expect(await erreursDateDemande(null)).toEqual([]);
  });

  it("AAAA-MM-JJ valide : acceptée", async () => {
    expect(await erreursDateDemande("2026-12-11")).toEqual([]);
  });

  it.each(["2026-02-30", "11/12/2026", "2026-12-11T10:00:00Z", "demain"])("%s : refusée", async (valeur) => {
    expect(await erreursDateDemande(valeur)).toContain("La date de la demande doit être une date valide (AAAA-MM-JJ).");
  });
});
