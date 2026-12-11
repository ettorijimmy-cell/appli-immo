import { IsDateString, IsOptional, Matches } from "class-validator";
import { MontantSaisi } from "../../common/montant-saisi.decorator";

export class AppliquerRevisionDto {
  // Strictement positif (petites suites, décision 3) : ce montant devient
  // le loyer du bail.
  @MontantSaisi("nouveau loyer", "strictement_positif")
  nouveauLoyerValide!: string;

  // Lot B3 (décision 2 du 2026-12-11 10 h 47) : date de la demande au
  // locataire, aujourd'hui par défaut (date de Paris, côté service). La
  // révision prend effet à la plus tardive de la date convenue et de
  // cette date (art. 17-1 I, al. 4).
  @IsOptional()
  @IsDateString({ strict: true }, { message: "La date de la demande doit être une date valide (AAAA-MM-JJ)." })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date de la demande doit être une date valide (AAAA-MM-JJ)." })
  dateDemande?: string;
}
