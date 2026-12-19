import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { AnnulerPreavisDto, MESSAGE_ACCORD_ANNULATION_OBLIGATOIRE } from "./annuler-preavis.dto";

// Point 32 (décision 2 du 2026-12-19) : case « accord de l'autre partie
// obtenu » cochée et date de l'accord, toutes deux obligatoires.
async function messages(corps: object): Promise<string[]> {
  const erreurs = await validate(plainToInstance(AnnulerPreavisDto, corps));
  return erreurs.flatMap((erreur) => Object.values(erreur.constraints ?? {}));
}

describe("AnnulerPreavisDto", () => {
  it("accord coché et date au bon format : accepté", async () => {
    expect(await messages({ accordAutrePartie: true, dateAccord: "2027-02-03" })).toEqual([]);
  });

  it("corps vide (ancien desktop) : refusé, accord et date exigés", async () => {
    expect(await messages({})).toEqual([
      MESSAGE_ACCORD_ANNULATION_OBLIGATOIRE,
      "La date de l'accord de l'autre partie doit être au format AAAA-MM-JJ."
    ]);
  });

  it("case non cochée, ou « true » en texte : refusé", async () => {
    expect(await messages({ accordAutrePartie: false, dateAccord: "2027-02-03" })).toEqual([MESSAGE_ACCORD_ANNULATION_OBLIGATOIRE]);
    expect(await messages({ accordAutrePartie: "true", dateAccord: "2027-02-03" })).toEqual([MESSAGE_ACCORD_ANNULATION_OBLIGATOIRE]);
  });
});
