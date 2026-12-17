import { IsIn, IsInt, IsOptional, Min } from "class-validator";
import { DateValide, messageDateInvalide, PasApresAujourdhui } from "../../common/date-valide.decorator";

const EQUIPEMENT_TYPES = ["chaudiere", "ballon_eau_chaude", "autre"] as const;

export class UpdateEquipementDto {
  @IsOptional()
  @IsIn(EQUIPEMENT_TYPES)
  type?: (typeof EQUIPEMENT_TYPES)[number];

  @IsOptional()
  @DateValide(messageDateInvalide("date du dernier entretien"))
  @PasApresAujourdhui("date du dernier entretien")
  dateDernierEntretien?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  intervalleEntretienMois?: number;
}
