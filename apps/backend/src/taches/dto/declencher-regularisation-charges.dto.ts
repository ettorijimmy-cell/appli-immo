import { Matches } from "class-validator";
import { DateValide, messageDateInvalide } from "../../common/date-valide.decorator";

// Bornes explicites, jamais calculées implicitement depuis la date du jour
// (décision actée avec l'utilisateur, Module Régularisation des charges,
// Sous-commit C) : un déclenchement manuel sert aussi à un départ de
// locataire avant la première année, période qui ne peut pas se deviner.
//
// AAAA-MM-JJ strict (commit 7 des petites suites) : une date avec heure
// fausserait le contrôle du chevauchement (comparaison de chaînes) ; la
// validité calendaire est contrôlée ensuite par le service (400 explicite).
const DATE_AAAA_MM_JJ = /^\d{4}-\d{2}-\d{2}$/;
const MESSAGE_DATE_AAAA_MM_JJ = "La date doit être au format AAAA-MM-JJ.";

export class DeclencherRegularisationChargesDto {
  @DateValide(messageDateInvalide("début de la période"))
  @Matches(DATE_AAAA_MM_JJ, { message: MESSAGE_DATE_AAAA_MM_JJ })
  periodeDebut!: string;

  @DateValide(messageDateInvalide("fin de la période"))
  @Matches(DATE_AAAA_MM_JJ, { message: MESSAGE_DATE_AAAA_MM_JJ })
  periodeFin!: string;
}
