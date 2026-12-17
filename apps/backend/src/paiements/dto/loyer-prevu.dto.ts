import { IsUUID } from "class-validator";
import { DateValide, messageDateInvalide } from "../../common/date-valide.decorator";

// GET /paiements/loyer-prevu?bailId=…&date=…
export class LoyerPrevuDto {
  @IsUUID()
  bailId!: string;

  @DateValide(messageDateInvalide("date d'échéance"))
  date!: string;
}
