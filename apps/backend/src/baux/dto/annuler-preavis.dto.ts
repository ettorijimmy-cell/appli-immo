import { Equals, Matches } from "class-validator";

const FORMAT_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const MESSAGE_ACCORD_ANNULATION_OBLIGATOIRE =
  "L'annulation d'un préavis exige l'accord de l'autre partie : cochez « accord de l'autre partie obtenu ».";

// Annulation d'un préavis (point 32, décision 2 de Jimmy du 2026-12-19) : un
// congé délivré ne s'annule qu'avec l'accord de l'autre partie. Case « accord
// de l'autre partie obtenu » obligatoire, et date de l'accord ; toutes deux
// gardées dans l'historique du préavis. La date est contrôlée contre le
// préavis (pas avant la réception du congé) et le jour (pas dans le futur)
// par PreavisService.
export class AnnulerPreavisDto {
  @Equals(true, { message: MESSAGE_ACCORD_ANNULATION_OBLIGATOIRE })
  accordAutrePartie!: true;

  @Matches(FORMAT_DATE, { message: "La date de l'accord de l'autre partie doit être au format AAAA-MM-JJ." })
  dateAccord!: string;
}
