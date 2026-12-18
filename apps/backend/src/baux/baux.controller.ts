import { Body, Controller, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { BauxService } from "./baux.service";
import { CorrigerLoyerDto, CorrigerProvisionsDto, RevisionHorsBrikyDto } from "./dto/changement-loyer.dto";
import { CreateBailDto } from "./dto/create-bail.dto";
import { ResilierBailDto } from "./dto/resilier-bail.dto";
import { UpdateBailDto } from "./dto/update-bail.dto";

@Controller("baux")
export class BauxController {
  constructor(private readonly bauxService: BauxService) {}

  @Post()
  create(@Body() dto: CreateBailDto) {
    return this.bauxService.create(dto);
  }

  @Get()
  findAll(@Query("appartementId") appartementId?: string) {
    return this.bauxService.findAll(appartementId);
  }

  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.bauxService.findById(id);
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() dto: UpdateBailDto) {
    return this.bauxService.update(id, dto);
  }

  @Patch(":id/activer")
  activer(@Param("id") id: string) {
    return this.bauxService.activer(id);
  }

  @Patch(":id/resilier")
  resilier(@Param("id") id: string, @Body() dto: ResilierBailDto) {
    return this.bauxService.resilier(id, dto);
  }

  @Patch(":id/archiver")
  archive(@Param("id") id: string) {
    return this.bauxService.archive(id);
  }

  // Lot B4 : « Corriger le loyer » (erreur de saisie, motif obligatoire).
  @Post(":id/corriger-loyer")
  corrigerLoyer(@Param("id") id: string, @Body() dto: CorrigerLoyerDto) {
    return this.bauxService.corrigerLoyer(id, dto);
  }

  // Lot 5, D2 : « Corriger les provisions » (date d'effet, motif).
  @Post(":id/corriger-provisions")
  corrigerProvisions(@Param("id") id: string, @Body() dto: CorrigerProvisionsDto) {
    return this.bauxService.corrigerProvisions(id, dto);
  }

  // Lot B4 : « Révision faite hors Briky » (indexation sans tâche).
  @Post(":id/revisions-hors-briky")
  enregistrerRevisionHorsBriky(@Param("id") id: string, @Body() dto: RevisionHorsBrikyDto) {
    return this.bauxService.enregistrerRevisionHorsBriky(id, dto);
  }
}
