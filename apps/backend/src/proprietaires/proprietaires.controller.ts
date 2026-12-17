import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { CreateProprietaireDto } from "./dto/create-proprietaire.dto";
import { UpdateProprietaireDto } from "./dto/update-proprietaire.dto";
import { ProprietairesService } from "./proprietaires.service";

@Controller("proprietaires")
export class ProprietairesController {
  constructor(private readonly proprietairesService: ProprietairesService) {}

  @Post()
  create(@Req() req: Request, @Body() dto: CreateProprietaireDto) {
    return this.proprietairesService.create(req.user!.sub, dto);
  }

  @Get()
  findAll() {
    return this.proprietairesService.findAll();
  }

  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.proprietairesService.findById(id);
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() dto: UpdateProprietaireDto) {
    return this.proprietairesService.update(id, dto);
  }

  @Post(":id/desarchiver")
  @HttpCode(200)
  desarchiver(@Param("id") id: string) {
    return this.proprietairesService.desarchiver(id);
  }

  @Patch(":id/archiver")
  archive(@Param("id") id: string) {
    return this.proprietairesService.archive(id);
  }
}
