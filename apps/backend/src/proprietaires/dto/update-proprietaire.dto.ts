import { IsEmail, IsOptional, IsString, Matches, ValidateIf } from "class-validator";

// `null` explicite = champ à effacer (même convention que UpdateSciDto) ;
// clé absente = champ inchangé.
export class UpdateProprietaireDto {
  @IsOptional()
  @IsString()
  prenom?: string | null;

  // @ValidateIf et non @IsOptional : `nom` ne peut jamais passer à null
  // (colonne NOT NULL).
  @ValidateIf((o) => o.nom !== undefined)
  @IsString()
  @Matches(/\S/, { message: "Le nom du propriétaire est obligatoire." })
  nom?: string;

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
  @IsEmail({}, { message: "L'adresse e-mail du propriétaire n'est pas valide." })
  email?: string | null;

  @IsOptional()
  @IsString()
  telephone?: string | null;
}
