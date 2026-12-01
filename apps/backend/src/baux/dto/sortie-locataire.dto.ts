import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from "class-validator";
import { MontantSaisi } from "../../common/montant-saisi.decorator";

const FORMAT_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MODES_REMISE_CLES = ["main_propre", "lrar"] as const;
export const ETATS_DES_LIEUX_SORTIE = ["conforme", "non_conforme", "non_renseigne"] as const;

// Texte vide ou blanc → null (adresse effacée à l'écran).
const videVersNull = ({ value }: { value: unknown }) => (typeof value === "string" && value.trim() === "" ? null : value);

// Sortie du locataire : remise des clés et restitution du dépôt (petites
// suites, commit 11, décisions de Jimmy du 2026-11-30). Format seulement
// ici (400 du ValidationPipe) ; la cohérence (dates, provision contre le
// dépôt réellement reçu) est contrôlée par verifierSaisieSortie
// (packages/core) dans SortieLocataireService, APRÈS les 404 et 409.
// Une modification renvoie la saisie complète et la version lue.
export class EnregistrerSortieDto {
  // Point de départ du délai. Pour une LRAR : date de réception, saisie
  // librement (décision 11.1).
  @Matches(FORMAT_DATE, { message: "La date de remise des clés doit être au format AAAA-MM-JJ." })
  dateRemiseCles!: string;

  @IsIn(MODES_REMISE_CLES, { message: "Mode de remise des clés invalide (en main propre ou LRAR)." })
  modeRemiseCles!: (typeof MODES_REMISE_CLES)[number];

  @IsOptional()
  @Transform(videVersNull)
  @IsString({ message: "La nouvelle adresse du locataire doit être un texte." })
  @MaxLength(500, { message: "La nouvelle adresse du locataire ne peut pas dépasser 500 caractères." })
  nouvelleAdresseLocataire?: string | null;

  @IsOptional()
  @Transform(videVersNull)
  @Matches(FORMAT_DATE, { message: "La date de transmission de l'adresse doit être au format AAAA-MM-JJ." })
  adresseTransmiseLe?: string | null;

  @IsOptional()
  @IsIn(ETATS_DES_LIEUX_SORTIE, { message: "État des lieux de sortie invalide (conforme, non conforme ou non renseigné)." })
  etatDesLieuxSortie?: (typeof ETATS_DES_LIEUX_SORTIE)[number];

  @IsOptional()
  @Transform(videVersNull)
  @MontantSaisi("provision conservée", "positif_ou_nul")
  provisionConservee?: string | null;

  @IsOptional()
  @Transform(videVersNull)
  @Matches(FORMAT_DATE, { message: "La date d'approbation des comptes doit être au format AAAA-MM-JJ." })
  dateApprobationComptesImmeuble?: string | null;

  @IsOptional()
  @IsBoolean({ message: "« Solde immédiat convenu » doit valoir vrai ou faux." })
  soldeImmediatConvenu?: boolean;
}

export class ModifierSortieDto extends EnregistrerSortieDto {
  // Contrôle de version : la version lue à l'écran. Différente de celle en
  // base → 409 « modifiée entre-temps », rien n'est écrit.
  @IsInt({ message: "La version de la sortie doit être un nombre entier." })
  @Min(1, { message: "La version de la sortie doit être un nombre entier." })
  version!: number;
}
