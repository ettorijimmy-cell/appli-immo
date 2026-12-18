import { IsDateString, IsString, Matches, MaxLength } from "class-validator";
import { MontantSaisi } from "../../common/montant-saisi.decorator";

// Lot B4 (décisions de Jimmy du 2026-12-11 16 h 04). Le motif vide ou
// blanc est refusé par le service (MESSAGE_MOTIF_OBLIGATOIRE, packages/core),
// avec le même message que le CHECK revision_loyer_motif_si_sans_tache.

const MESSAGE_MOTIF_TEXTE = "Indiquez le motif (obligatoire).";

export class CorrigerLoyerDto {
  @MontantSaisi("loyer corrigé", "strictement_positif")
  nouveauLoyer!: string;

  @IsString({ message: MESSAGE_MOTIF_TEXTE })
  @MaxLength(500, { message: "Le motif ne peut pas dépasser 500 caractères." })
  motif!: string;
}

// Lot 5, D2 (décision 13) : « Corriger les provisions ».
export class CorrigerProvisionsDto {
  @IsDateString({ strict: true }, { message: "La date d'effet doit être une date valide (AAAA-MM-JJ)." })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date d'effet doit être une date valide (AAAA-MM-JJ)." })
  dateEffet!: string;

  @MontantSaisi("nouvelles provisions pour charges", "positif_ou_nul")
  nouvellesProvisions!: string;

  @IsString({ message: MESSAGE_MOTIF_TEXTE })
  @MaxLength(500, { message: "Le motif ne peut pas dépasser 500 caractères." })
  motif!: string;
}

export class RevisionHorsBrikyDto {
  @IsDateString({ strict: true }, { message: "La date d'effet doit être une date valide (AAAA-MM-JJ)." })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date d'effet doit être une date valide (AAAA-MM-JJ)." })
  dateEffet!: string;

  @MontantSaisi("nouveau loyer", "strictement_positif")
  nouveauLoyer!: string;

  @IsString({ message: MESSAGE_MOTIF_TEXTE })
  @MaxLength(500, { message: "Le motif ne peut pas dépasser 500 caractères." })
  motif!: string;
}
