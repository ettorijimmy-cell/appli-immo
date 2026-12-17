import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateBailDto } from "../baux/dto/create-bail.dto";
import { UpdateBailDto } from "../baux/dto/update-bail.dto";
import { CreateBienDto } from "../bien/dto/create-bien.dto";
import { UpdateBienDto } from "../bien/dto/update-bien.dto";
import { CreateDepenseDto } from "../depenses/dto/create-depense.dto";
import { CreateDocumentDto } from "../documents/dto/create-document.dto";
import { RemplacerDocumentDto } from "../documents/dto/remplacer-document.dto";
import { UpdateDocumentDto } from "../documents/dto/update-document.dto";
import { CreateEquipementDto } from "../equipements/dto/create-equipement.dto";
import { UpdateEquipementDto } from "../equipements/dto/update-equipement.dto";
import { UpdateEtatDesLieuxDto } from "../etats-des-lieux/dto/update-etat-des-lieux.dto";
import { CreateEvenementCalendrierDto } from "../evenements-calendrier/dto/create-evenement-calendrier.dto";
import { UpdateEvenementCalendrierDto } from "../evenements-calendrier/dto/update-evenement-calendrier.dto";
import { CreateGarantDto } from "../garants/dto/create-garant.dto";
import { UpdateGarantDto } from "../garants/dto/update-garant.dto";
import { CreateLocataireDto } from "../locataires/dto/create-locataire.dto";
import { UpdateLocataireDto } from "../locataires/dto/update-locataire.dto";
import { CreatePaiementDto } from "../paiements/dto/create-paiement.dto";
import { UpdatePaiementDto } from "../paiements/dto/update-paiement.dto";
import { CreateRemboursementDto } from "../remboursements/dto/create-remboursement.dto";
import { CreateSinistreDto } from "../sinistres/dto/create-sinistre.dto";
import { UpdateSinistreDto } from "../sinistres/dto/update-sinistre.dto";
import { PeriodeQueryDto } from "../tableau-de-bord/dto/periode-query.dto";
import { DeclencherRegularisationChargesDto } from "../taches/dto/declencher-regularisation-charges.dto";
import { CreateVersementDto } from "../versements/dto/create-versement.dto";
import { messageDateInvalide } from "./date-valide.decorator";

// Défaut T8 de l'audit, décision 4 du 2026-12-14 : une date qui n'existe
// pas est refusée par la validation (400), au lieu d'atteindre Postgres
// (500). Un cas par champ de date des DTO passés à DateValide.
type Classe = new () => object;

async function erreursDe(classe: Classe, propriete: string, valeur: unknown): Promise<string[]> {
  const resultat = await validate(plainToInstance(classe, { [propriete]: valeur }));
  return Object.values(resultat.find((e) => e.property === propriete)?.constraints ?? {});
}

const CHAMPS_JOUR: [string, Classe, string, string][] = [
  ["CreateBailDto", CreateBailDto, "dateDebut", "date de début du bail"],
  ["CreateBailDto", CreateBailDto, "dateFin", "date de fin du bail"],
  ["CreateBailDto", CreateBailDto, "dateSignature", "date de signature du bail"],
  ["UpdateBailDto", UpdateBailDto, "dateDebut", "date de début du bail"],
  ["UpdateBailDto", UpdateBailDto, "dateFin", "date de fin du bail"],
  ["UpdateBailDto", UpdateBailDto, "dateSignature", "date de signature du bail"],
  ["CreateBienDto", CreateBienDto, "dateAcquisition", "date d'acquisition"],
  ["UpdateBienDto", UpdateBienDto, "dateAcquisition", "date d'acquisition"],
  ["CreateDepenseDto", CreateDepenseDto, "dateDepense", "date de la dépense"],
  ["CreateDocumentDto", CreateDocumentDto, "dateExpiration", "date d'expiration"],
  ["RemplacerDocumentDto", RemplacerDocumentDto, "dateExpiration", "date d'expiration"],
  ["UpdateDocumentDto", UpdateDocumentDto, "dateExpiration", "date d'expiration"],
  ["CreateEquipementDto", CreateEquipementDto, "dateDernierEntretien", "date du dernier entretien"],
  ["UpdateEquipementDto", UpdateEquipementDto, "dateDernierEntretien", "date du dernier entretien"],
  ["UpdateEtatDesLieuxDto", UpdateEtatDesLieuxDto, "dateEntree", "date d'entrée"],
  ["UpdateEtatDesLieuxDto", UpdateEtatDesLieuxDto, "dateSortie", "date de sortie"],
  ["CreateGarantDto", CreateGarantDto, "dateNaissance", "date de naissance"],
  ["UpdateGarantDto", UpdateGarantDto, "dateNaissance", "date de naissance"],
  ["CreateLocataireDto", CreateLocataireDto, "dateNaissance", "date de naissance"],
  ["UpdateLocataireDto", UpdateLocataireDto, "dateNaissance", "date de naissance"],
  ["CreatePaiementDto", CreatePaiementDto, "dateEcheance", "date d'échéance"],
  ["UpdatePaiementDto", UpdatePaiementDto, "dateEcheance", "date d'échéance"],
  ["CreateRemboursementDto", CreateRemboursementDto, "dateRemboursement", "date du remboursement"],
  ["CreateSinistreDto", CreateSinistreDto, "dateDeclaration", "date de déclaration"],
  ["UpdateSinistreDto", UpdateSinistreDto, "dateDeclaration", "date de déclaration"],
  ["PeriodeQueryDto", PeriodeQueryDto, "debut", "début de la période"],
  ["PeriodeQueryDto", PeriodeQueryDto, "fin", "fin de la période"],
  ["DeclencherRegularisationChargesDto", DeclencherRegularisationChargesDto, "periodeDebut", "début de la période"],
  ["DeclencherRegularisationChargesDto", DeclencherRegularisationChargesDto, "periodeFin", "fin de la période"],
  ["CreateVersementDto", CreateVersementDto, "dateVersement", "date du versement"]
];

const CHAMPS_HORODATAGE: [string, Classe, string, string][] = [
  ["CreateEvenementCalendrierDto", CreateEvenementCalendrierDto, "dateDebut", "début de l'événement"],
  ["CreateEvenementCalendrierDto", CreateEvenementCalendrierDto, "dateFin", "fin de l'événement"],
  ["UpdateEvenementCalendrierDto", UpdateEvenementCalendrierDto, "dateDebut", "début de l'événement"],
  ["UpdateEvenementCalendrierDto", UpdateEvenementCalendrierDto, "dateFin", "fin de l'événement"]
];

describe.each(CHAMPS_JOUR)("%s.%s : date AAAA-MM-JJ qui existe", (_nom, classe, propriete, libelle) => {
  it.each(["2026-02-30", "2026-04-31", "2027-02-29", "2026-13-01", "15/03/2026", "2026-03-15T10:00:00Z"])(
    "%s : refusée, message en français qui nomme le champ",
    async (valeur) => {
      expect(await erreursDe(classe, propriete, valeur)).toContain(messageDateInvalide(libelle));
    }
  );

  it.each(["2026-02-28", "2028-02-29", "2026-12-31"])("%s : acceptée", async (valeur) => {
    expect(await erreursDe(classe, propriete, valeur)).not.toContain(messageDateInvalide(libelle));
  });
});

describe.each(CHAMPS_HORODATAGE)("%s.%s : horodatage dont la date existe", (_nom, classe, propriete, libelle) => {
  it.each(["2026-02-30T10:00:00Z", "2026-04-31", "pas une date"])("%s : refusé", async (valeur) => {
    expect(await erreursDe(classe, propriete, valeur)).toContain(messageDateInvalide(libelle));
  });

  it.each(["2026-03-01T10:00:00.000Z", "2028-02-29T23:30:00+01:00", "2026-03-01"])("%s : accepté", async (valeur) => {
    expect(await erreursDe(classe, propriete, valeur)).toEqual([]);
  });
});

it("le message nomme le champ et le format", () => {
  expect(messageDateInvalide("date du versement")).toBe(
    "Date invalide pour « date du versement » : saisissez une date qui existe, au format AAAA-MM-JJ."
  );
});

// Décision 18 du 2026-12-17 : ces dates ne peuvent pas être après
// aujourd'hui (date de Paris). Horloge à 23 h 30 UTC le 15/03/2026 : déjà
// le 16/03 à Paris.
const CHAMPS_PAS_FUTURS: [string, Classe, string, string][] = [
  ["CreateEquipementDto", CreateEquipementDto, "dateDernierEntretien", "date du dernier entretien"],
  ["UpdateEquipementDto", UpdateEquipementDto, "dateDernierEntretien", "date du dernier entretien"],
  ["CreateGarantDto", CreateGarantDto, "dateNaissance", "date de naissance"],
  ["UpdateGarantDto", UpdateGarantDto, "dateNaissance", "date de naissance"],
  ["CreateLocataireDto", CreateLocataireDto, "dateNaissance", "date de naissance"],
  ["UpdateLocataireDto", UpdateLocataireDto, "dateNaissance", "date de naissance"],
  ["CreateRemboursementDto", CreateRemboursementDto, "dateRemboursement", "date du remboursement"],
  ["CreateSinistreDto", CreateSinistreDto, "dateDeclaration", "date de déclaration"],
  ["UpdateSinistreDto", UpdateSinistreDto, "dateDeclaration", "date de déclaration"]
];

// Laissées libres (décision 18) : une date future y reste acceptée.
const CHAMPS_FUTUR_PERMIS: [string, Classe, string][] = [
  ["CreateDepenseDto", CreateDepenseDto, "dateDepense"],
  ["CreateBienDto", CreateBienDto, "dateAcquisition"],
  ["UpdateBienDto", UpdateBienDto, "dateAcquisition"],
  ["CreateBailDto", CreateBailDto, "dateSignature"],
  ["UpdateBailDto", UpdateBailDto, "dateSignature"]
];

describe("dates qui ne peuvent pas être après aujourd'hui (décision 18)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-15T23:30:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe.each(CHAMPS_PAS_FUTURS)("%s.%s", (_nom, classe, propriete, libelle) => {
    it("le lendemain de la date de Paris : refusé, avec les deux dates", async () => {
      expect(await erreursDe(classe, propriete, "2026-03-17")).toEqual([
        `La ${libelle} (17/03/2026) ne peut pas être après aujourd'hui (16/03/2026).`
      ]);
    });

    it("la date de Paris (déjà le lendemain en UTC) et la veille : acceptées", async () => {
      expect(await erreursDe(classe, propriete, "2026-03-16")).toEqual([]);
      expect(await erreursDe(classe, propriete, "2026-03-15")).toEqual([]);
    });

    it("une date qui n'existe pas : seul le message « date invalide »", async () => {
      expect(await erreursDe(classe, propriete, "2027-02-30")).toEqual([messageDateInvalide(libelle)]);
    });
  });

  it.each(CHAMPS_FUTUR_PERMIS)("%s.%s : date future toujours acceptée", async (_nom, classe, propriete) => {
    expect(await erreursDe(classe, propriete, "2027-06-01")).toEqual([]);
  });
});
