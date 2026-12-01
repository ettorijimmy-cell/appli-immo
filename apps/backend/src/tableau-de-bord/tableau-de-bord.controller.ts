import { Controller, Get, Query } from "@nestjs/common";
import { DerniereSauvegardeService } from "./derniere-sauvegarde.service";
import { PeriodeQueryDto } from "./dto/periode-query.dto";
import { RevenusLocatifsQueryDto } from "./dto/revenus-locatifs-query.dto";
import { TableauDeBordService } from "./tableau-de-bord.service";

@Controller("tableau-de-bord")
export class TableauDeBordController {
  constructor(
    private readonly tableauDeBordService: TableauDeBordService,
    private readonly derniereSauvegardeService: DerniereSauvegardeService
  ) {}

  @Get("derniere-sauvegarde")
  getDerniereSauvegarde() {
    return this.derniereSauvegardeService.getDerniereSauvegarde();
  }

  @Get("en-tete")
  getEnTete() {
    return this.tableauDeBordService.getEnTete();
  }

  @Get("cartes")
  getCartes() {
    return this.tableauDeBordService.getCartes();
  }

  @Get("revenus-locatifs")
  getRevenusLocatifs(@Query() query: RevenusLocatifsQueryDto) {
    return this.tableauDeBordService.getRevenusLocatifs(query.debut, query.fin, {
      ...(query.bienId !== undefined && { bienId: query.bienId }),
      ...(query.sciId !== undefined && { sciId: query.sciId })
    });
  }

  @Get("synthese")
  getSynthese(@Query() query: PeriodeQueryDto) {
    return this.tableauDeBordService.getSynthese(query.debut, query.fin);
  }

  @Get("remboursements-en-attente")
  getRemboursementsEnAttente() {
    return this.tableauDeBordService.getRemboursementsEnAttente();
  }

  // Carte « Préavis à régulariser » (commit 6 des petites suites).
  @Get("preavis-a-regulariser")
  getPreavisARegulariser() {
    return this.tableauDeBordService.getPreavisARegulariser();
  }

  // Carte « Sorties à régulariser » (petites suites, commits 11 et 8).
  @Get("sorties-a-regulariser")
  getSortiesARegulariser() {
    return this.tableauDeBordService.getSortiesARegulariser();
  }

  @Get("checklist-documentaire")
  getChecklistDocumentaire() {
    return this.tableauDeBordService.getChecklistDocumentaire();
  }

  @Get("completude-documents")
  getCompletudeDocumentaire(
    @Query("entiteType") entiteType: "appartement" | "locataire" | "garant" | "candidat",
    @Query("entiteId") entiteId: string,
    @Query("role") role?: "candidat" | "garant"
  ) {
    return this.tableauDeBordService.getCompletudeDocumentaire(entiteType, entiteId, role);
  }
}
