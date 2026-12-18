import { IsIn, IsOptional, IsString, IsUUID } from "class-validator";
import { DateValide, messageDateInvalide } from "../../common/date-valide.decorator";
import { MontantSaisi } from "../../common/montant-saisi.decorator";

const PAIEMENT_MODES = ["virement", "cheque", "especes", "caf"] as const;

export class CreateVersementDto {
  @IsUUID()
  paiementId!: string;

  // Strictement positif (petites suites, décision 3) ; normalise
  // virgule/point/espaces avant la validation (MontantSaisi).
  @MontantSaisi("montant du versement", "strictement_positif")
  montant!: string;

  @IsIn(PAIEMENT_MODES)
  mode!: (typeof PAIEMENT_MODES)[number];

  // Date qui existe (décision 4 du 2026-12-14) ; jamais après la date du
  // jour à Paris : contrôlé par VersementsService (refus 400).
  @DateValide(messageDateInvalide("date du versement"))
  dateVersement!: string;

  // Renseigné uniquement lors d'une confirmation de rapprochement CSV : le
  // libellé de la ligne de relevé retenue POUR CE versement.
  @IsOptional()
  @IsString()
  referenceRapprochement?: string;

  // Lot 1b (2026-12-18) : identifiant créé par le client à l'ouverture du
  // formulaire (ou par ligne de relevé). Rejoué avec le même contenu : le
  // versement déjà créé est rendu (200), rien n'est écrit ; avec un autre
  // contenu : 409.
  @IsOptional()
  @IsUUID()
  identifiantClient?: string;
}
