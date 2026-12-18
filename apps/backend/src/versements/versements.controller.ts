import { Body, Controller, Get, HttpStatus, Param, Patch, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { CreateVersementDto } from "./dto/create-versement.dto";
import { VersementsService } from "./versements.service";

@Controller("versements")
export class VersementsController {
  constructor(private readonly versementsService: VersementsService) {}

  // 201 à la création ; 200 quand la requête est rejouée avec le même
  // identifiant client (versement déjà enregistré, rien n'est écrit).
  @Post()
  async ajouter(@Body() dto: CreateVersementDto, @Res({ passthrough: true }) reponse: Response) {
    const { versement, rejoue, avertissement } = await this.versementsService.enregistrer(dto);
    if (rejoue) {
      reponse.status(HttpStatus.OK);
    }
    // Décision 12 (défaut D8) : période de charges déjà régularisée, ou null.
    return { ...versement, avertissement };
  }

  @Get()
  findAll(@Query("paiementId") paiementId?: string) {
    return this.versementsService.findAll(paiementId);
  }

  @Patch(":id/annuler")
  annuler(@Param("id") id: string) {
    return this.versementsService.annuler(id);
  }
}
