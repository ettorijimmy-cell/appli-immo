import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { CreateRemboursementDto } from "../../remboursements/dto/create-remboursement.dto";
import { EnregistrerSortieDto, ModifierSortieDto } from "./sortie-locataire.dto";

// Formats de la sortie du locataire et du nouveau motif de retenue (petites
// suites, commit 11, étape 3). La cohérence est contrôlée par le service.

async function messages(dto: new () => object, corps: Record<string, unknown>): Promise<Record<string, string[]>> {
  const erreurs = await validate(plainToInstance(dto, corps));
  return Object.fromEntries(erreurs.map((erreur) => [erreur.property, Object.values(erreur.constraints ?? {})]));
}

const saisie = { dateRemiseCles: "2026-01-31", modeRemiseCles: "lrar" };

describe("sortie du locataire : formats", () => {
  it("saisie minimale acceptée ; champs vides ramenés à null", async () => {
    expect(await messages(EnregistrerSortieDto, saisie)).toEqual({});
    const instance = plainToInstance(EnregistrerSortieDto, {
      ...saisie,
      nouvelleAdresseLocataire: "  ",
      adresseTransmiseLe: "",
      provisionConservee: "",
      dateApprobationComptesImmeuble: ""
    });
    expect(instance).toMatchObject({
      nouvelleAdresseLocataire: null,
      adresseTransmiseLe: null,
      provisionConservee: null,
      dateApprobationComptesImmeuble: null
    });
    expect(await validate(instance)).toEqual([]);
  });

  it("messages en français pour la date, le mode, l'état des lieux et la version", async () => {
    expect(
      await messages(ModifierSortieDto, {
        dateRemiseCles: "31/01/2026",
        modeRemiseCles: "huissier",
        etatDesLieuxSortie: "bon"
      })
    ).toEqual({
      dateRemiseCles: ["La date de remise des clés doit être au format AAAA-MM-JJ."],
      modeRemiseCles: ["Mode de remise des clés invalide (en main propre ou LRAR)."],
      etatDesLieuxSortie: ["État des lieux de sortie invalide (conforme, non conforme ou non renseigné)."],
      version: ["La version de la sortie doit être un nombre entier.", "La version de la sortie doit être un nombre entier."]
    });
  });
});

describe("remboursement : motif « provision immeuble collectif »", () => {
  it("accepté par le DTO (le justificatif est exigé par le service, comme toute retenue)", async () => {
    const corps = {
      bailId: "0190c0a0-0000-7000-8000-000000000001",
      type: "depot_garantie",
      montantOrigine: "1000.00",
      montantRembourse: "800.00",
      dateRemboursement: "2026-03-20",
      mode: "virement",
      motifRetenue: "provision_immeuble_collectif"
    };
    expect(await messages(CreateRemboursementDto, corps)).toEqual({});
    expect(await messages(CreateRemboursementDto, { ...corps, motifRetenue: "provision" })).toHaveProperty("motifRetenue");
  });
});
