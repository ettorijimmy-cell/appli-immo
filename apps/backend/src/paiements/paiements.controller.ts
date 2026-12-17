import { Body, Controller, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { CompleterDetailDto } from "./dto/completer-detail.dto";
import { CreatePaiementDto } from "./dto/create-paiement.dto";
import { LoyerPrevuDto } from "./dto/loyer-prevu.dto";
import { RapprocherCsvDto } from "./dto/rapprocher-csv.dto";
import { UpdatePaiementDto } from "./dto/update-paiement.dto";
import { PaiementsService } from "./paiements.service";

@Controller("paiements")
export class PaiementsController {
  constructor(private readonly paiementsService: PaiementsService) {}

  @Post()
  create(@Body() dto: CreatePaiementDto) {
    return this.paiementsService.create(dto);
  }

  @Post("rapprocher-csv")
  rapprocherCsv(@Body() dto: RapprocherCsvDto) {
    return this.paiementsService.rapprocherCsv(dto);
  }

  @Get()
  findAll(@Query("bailId") bailId?: string) {
    return this.paiementsService.findAll(bailId);
  }

  // Avant ":id". Loyer et provisions prévus par le bail pour le mois de la
  // date : préremplissage de « dont charges » (décision 41).
  @Get("loyer-prevu")
  loyerPrevu(@Query() dto: LoyerPrevuDto) {
    return this.paiementsService.loyerPrevu(dto.bailId, dto.date);
  }

  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.paiementsService.findById(id);
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() dto: UpdatePaiementDto) {
    return this.paiementsService.update(id, dto);
  }

  // « Compléter loyer / charges » (décision 41).
  @Patch(":id/completer-detail")
  completerDetail(@Param("id") id: string, @Body() dto: CompleterDetailDto) {
    return this.paiementsService.completerDetail(id, dto);
  }

  @Patch(":id/archiver")
  archive(@Param("id") id: string) {
    return this.paiementsService.archive(id);
  }
}
