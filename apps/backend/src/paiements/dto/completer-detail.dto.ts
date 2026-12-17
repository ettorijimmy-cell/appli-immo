import { MontantSaisi } from "../../common/montant-saisi.decorator";

// « Compléter loyer / charges » (décision 41 du 2026-12-17) : seules les
// charges sont saisies, le loyer est total − charges.
export class CompleterDetailDto {
  @MontantSaisi("dont charges", "positif_ou_nul")
  charges!: string;
}
