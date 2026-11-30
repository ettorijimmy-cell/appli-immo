import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { CreateSciDto } from "./dto/create-sci.dto";
import { UpdateSciDto } from "./dto/update-sci.dto";
import { ScisService } from "./scis.service";

@Controller("scis")
export class ScisController {
  constructor(private readonly scisService: ScisService) {}

  @Post()
  create(@Req() req: Request, @Body() dto: CreateSciDto) {
    return this.scisService.create(req.user!.sub, dto);
  }

  @Get()
  findAll() {
    return this.scisService.findAll();
  }

  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.scisService.findById(id);
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() dto: UpdateSciDto) {
    return this.scisService.update(id, dto);
  }

  // Désarchivage (commit 10 des petites suites).
  @Post(":id/desarchiver")
  @HttpCode(200)
  desarchiver(@Param("id") id: string) {
    return this.scisService.desarchiver(id);
  }

  @Patch(":id/archiver")
  archive(@Param("id") id: string) {
    return this.scisService.archive(id);
  }
}
