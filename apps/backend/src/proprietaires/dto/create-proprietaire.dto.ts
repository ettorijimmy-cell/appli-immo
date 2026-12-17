import { IsEmail, IsOptional, IsString, Matches } from "class-validator";

// Seul le nom est exigé : l'adresse peut être complétée plus tard, la
// génération du bail et de l'acte de cautionnement la réclame
// (packages/core, adresseProprietaireManquante).
export class CreateProprietaireDto {
  @IsOptional()
  @IsString()
  prenom?: string;

  // Au moins un caractère autre qu'un espace : il est imprimé sur les
  // documents.
  @IsString()
  @Matches(/\S/, { message: "Le nom du propriétaire est obligatoire." })
  nom!: string;

  @IsOptional()
  @IsString()
  adresse?: string;

  @IsOptional()
  @IsString()
  codePostal?: string;

  @IsOptional()
  @IsString()
  ville?: string;

  @IsOptional()
  @IsEmail({}, { message: "L'adresse e-mail du propriétaire n'est pas valide." })
  email?: string;

  @IsOptional()
  @IsString()
  telephone?: string;
}
