import { IsEmail, IsIn, IsOptional, IsString, MinLength, ValidateIf } from "class-validator";
import { DateValide, messageDateInvalide, PasApresAujourdhui } from "../../common/date-valide.decorator";
import { LOCATAIRE_STATUTS_ETUDES } from "./create-locataire.dto";

// "archive" en est exclu : l'archivage passe exclusivement par l'endpoint
// dédié /locataires/:id/archiver (même principe que les autres entités).
const LOCATAIRE_STATUTS_MODIFIABLES = ["actif", "ancien"] as const;

export class UpdateLocataireDto {
  // @ValidateIf (pas @IsOptional) : nom/prenom ne doivent jamais pouvoir
  // passer à null — colonnes NOT NULL en base (packages/db/src/schema/
  // locataires.ts). @IsOptional() traite `null` comme "absent" et
  // sauterait @IsString/@MinLength, laissant passer un `nom: null`
  // explicite malgré son typage TS `string?` sans `| null` — la requête
  // remonterait alors jusqu'à une violation de contrainte Postgres
  // NOT NULL, exposée en 500 au lieu d'un 400 propre (même correctif que
  // numero sur UpdateAppartementDto, point 6c, docs/backlog.md).
  @ValidateIf((o) => o.nom !== undefined)
  @IsString()
  @MinLength(1)
  nom?: string;

  @ValidateIf((o) => o.prenom !== undefined)
  @IsString()
  @MinLength(1)
  prenom?: string;

  // `| null` sur les champs ci-dessous (point 6b, docs/backlog.md) : un
  // champ vidé dans EditLocataireForm doit être envoyé comme `null`
  // explicite pour effacer réellement la valeur en base — omettre la clé
  // laisserait l'ancienne valeur inchangée (même raisonnement que
  // UpdateGarantDto, commit f3513de). nom/prenom restent non vidables.
  @IsOptional()
  @IsEmail()
  email?: string | null;

  @IsOptional()
  @IsString()
  telephone?: string | null;

  @IsOptional()
  @IsString()
  adresse?: string | null;

  @IsOptional()
  @IsString()
  codePostal?: string | null;

  @IsOptional()
  @IsString()
  ville?: string | null;

  @IsOptional()
  @DateValide(messageDateInvalide("date de naissance"))
  @PasApresAujourdhui("date de naissance")
  dateNaissance?: string | null;

  // Lieu de naissance (chantier garants, commit 6), vidable.
  @IsOptional()
  @IsString()
  lieuNaissance?: string | null;

  @IsOptional()
  @IsIn(LOCATAIRE_STATUTS_MODIFIABLES)
  statut?: (typeof LOCATAIRE_STATUTS_MODIFIABLES)[number];

  // Statut d'études (chantier garants, 2026-11-08) : règles d'acceptation
  // d'une caution personne physique (packages/core, verifierGarantiesBail).
  @IsOptional()
  @IsIn(LOCATAIRE_STATUTS_ETUDES)
  statutEtudes?: (typeof LOCATAIRE_STATUTS_ETUDES)[number];
}
