import { CHOIX_REPARATION_PREAVIS, type ChoixReparationPreavis, type FormeIncoherencePreavis } from "core";
import { Type } from "class-transformer";
import { IsArray, IsIn, IsOptional, IsString, Matches, ValidateIf, ValidateNested } from "class-validator";
import { DeclarerPreavisDto } from "./declarer-preavis.dto";

const FORMES_INCOHERENCE_PREAVIS: readonly FormeIncoherencePreavis[] = [
  "sans_preavis_actif",
  "date_fin_divergente",
  "preavis_actif_hors_preavis"
];

// Échéance de loyer listée dans la confirmation (date et montant).
export class EcheanceACreerVueDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date d'une échéance vue doit être au format AAAA-MM-JJ." })
  dateEcheance!: string;

  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, { message: "Le montant d'une échéance vue doit être un montant décimal positif." })
  montant!: string;
}

// Aperçu des échéances qu'une réparation créera : le choix, et la date de
// fin déclarée pour « enregistrer le préavis manquant ».
export class ApercuReparationPreavisDto {
  @IsIn(CHOIX_REPARATION_PREAVIS, { message: "Choix de réparation du préavis invalide." })
  choix!: ChoixReparationPreavis;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date de fin du préavis doit être au format AAAA-MM-JJ." })
  dateFin?: string;
}

// Réparation d'un préavis incohérent (commit 9 des petites suites,
// décisions de Jimmy du 2026-11-29) : la forme vue à l'écran (contrôlée de
// nouveau sous le verrou du bail), le choix retenu, et la déclaration
// complète pour « enregistrer le préavis manquant » (option 1a) seulement.
// Format seulement ici ; la cohérence est contrôlée par PreavisService.
export class ReparerPreavisDto {
  @IsIn(FORMES_INCOHERENCE_PREAVIS, { message: "Forme d'incohérence du préavis invalide." })
  forme!: FormeIncoherencePreavis;

  @IsIn(CHOIX_REPARATION_PREAVIS, { message: "Choix de réparation du préavis invalide." })
  choix!: ChoixReparationPreavis;

  // Dates affichées dans la confirmation (vide = non renseignée) : refus
  // 409 si elles ne sont plus celles de la base sous le verrou (relecture
  // du commit 9 : la forme seule ne suffit pas, 2b appliquerait une autre
  // date que celle montrée).
  @ValidateIf((_objet, valeur) => valeur !== null)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date de fin du bail vue doit être au format AAAA-MM-JJ, ou vide." })
  dateFinBailVue!: string | null;

  @ValidateIf((_objet, valeur) => valeur !== null)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date de fin du préavis vue doit être au format AAAA-MM-JJ, ou vide." })
  dateFinPreavisVue!: string | null;

  // Échéances de loyer listées dans la confirmation (aperçu) : refus 409
  // si celles que la réparation créerait ne sont plus les mêmes (décision
  // de Jimmy du 2026-11-29 soir, Q2).
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EcheanceACreerVueDto)
  echeancesACreerVues!: EcheanceACreerVueDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => DeclarerPreavisDto)
  declaration?: DeclarerPreavisDto;
}
