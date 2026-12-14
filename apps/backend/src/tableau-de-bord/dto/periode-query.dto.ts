import { DateValide, messageDateInvalide } from "../../common/date-valide.decorator";

export class PeriodeQueryDto {
  @DateValide(messageDateInvalide("début de la période"))
  debut!: string;

  @DateValide(messageDateInvalide("fin de la période"))
  fin!: string;
}
