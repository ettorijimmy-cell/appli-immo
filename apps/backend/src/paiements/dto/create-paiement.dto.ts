import { IsIn, IsOptional, IsUUID } from "class-validator";
import { DateValide, messageDateInvalide } from "../../common/date-valide.decorator";
import { MontantSaisi } from "../../common/montant-saisi.decorator";

const PAIEMENT_TYPES = ["loyer", "charges", "depot_garantie"] as const;

export class CreatePaiementDto {
  @IsUUID()
  bailId!: string;

  @IsIn(PAIEMENT_TYPES)
  type!: (typeof PAIEMENT_TYPES)[number];

  // Strictement positif (petites suites, décision 3). Normalisé
  // virgule/point/espaces avant la validation par normaliserMontant
  // (packages/core) — seule définition de "comment interpréter un montant
  // en euros", partagée avec le rapprochement CSV
  // (apps/desktop/src/renderer/src/finances/RapprochementCsvView.tsx).
  @MontantSaisi("montant de l'échéance", "strictement_positif")
  montant!: string;

  // « dont charges » d'une échéance de loyer (décision 41 du 2026-12-17) :
  // le loyer hors charges est la différence. Facultatif : un desktop installé
  // avant ce champ ne l'envoie pas, son échéance reste à compléter. Refusé
  // pour un autre type (PaiementsService.create).
  @IsOptional()
  @MontantSaisi("dont charges", "positif_ou_nul")
  charges?: string;

  @DateValide(messageDateInvalide("date d'échéance"))
  dateEcheance!: string;
}
