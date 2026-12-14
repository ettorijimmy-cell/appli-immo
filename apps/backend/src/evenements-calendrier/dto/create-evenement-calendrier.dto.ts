import { IsIn, IsOptional, IsString, IsUUID, MinLength } from "class-validator";
import { DateValide, messageDateInvalide } from "../../common/date-valide.decorator";

export const EVENEMENT_TYPES = [
  "intervention_artisan",
  "visite_candidat",
  "etat_des_lieux",
  // Module Suivi sinistre et assurance (2026-09-16) : rendez-vous
  // d'expertise, voir sinistreId ci-dessous.
  "expertise_sinistre",
  "autre"
] as const;
export type EvenementType = (typeof EVENEMENT_TYPES)[number];

// bienId/appartementId/contactId/candidatId sont tous indépendamment
// optionnels — aucune contrainte au niveau schéma ni DTO liant un `type`
// donné à un rattachement obligatoire (ex. visite_candidat n'impose pas
// candidatId), laissé à l'appréciation de l'utilisateur au moment de la
// saisie plutôt qu'une rigidité prématurée (voir packages/db/src/schema/
// evenement-calendrier.ts).
export class CreateEvenementCalendrierDto {
  @IsIn(EVENEMENT_TYPES)
  type!: EvenementType;

  @IsString()
  @MinLength(1)
  titre!: string;

  @DateValide(messageDateInvalide("début de l'événement"), { horodatage: true })
  dateDebut!: string;

  @IsOptional()
  @DateValide(messageDateInvalide("fin de l'événement"), { horodatage: true })
  dateFin?: string;

  @IsOptional()
  @IsUUID()
  bienId?: string;

  @IsOptional()
  @IsUUID()
  appartementId?: string;

  @IsOptional()
  @IsUUID()
  contactId?: string;

  @IsOptional()
  @IsUUID()
  candidatId?: string;

  @IsOptional()
  @IsUUID()
  sinistreId?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}
