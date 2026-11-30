import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from "@nestjs/common";
import { AppartementsService } from "./appartements.service";
import { CreateAppartementDto } from "./dto/create-appartement.dto";
import { UpdateAppartementDto } from "./dto/update-appartement.dto";

@Controller("appartements")
export class AppartementsController {
  constructor(private readonly appartementsService: AppartementsService) {}

  @Post()
  create(@Body() dto: CreateAppartementDto) {
    return this.appartementsService.create(dto);
  }

  @Get()
  findAll(@Query("bienId") bienId?: string) {
    return this.appartementsService.findAll(bienId);
  }

  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.appartementsService.findById(id);
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() dto: UpdateAppartementDto) {
    return this.appartementsService.update(id, dto);
  }

  // Désarchivage (commit 10 des petites suites).
  @Post(":id/desarchiver")
  @HttpCode(200)
  desarchiver(@Param("id") id: string) {
    return this.appartementsService.desarchiver(id);
  }

  @Patch(":id/archiver")
  archive(@Param("id") id: string) {
    return this.appartementsService.archive(id);
  }
}
