import { Body, Controller, Get, HttpCode, Param, Patch, Post } from "@nestjs/common";
import { AnnulerPreavisDto } from "./dto/annuler-preavis.dto";
import { DeclarerPreavisDto } from "./dto/declarer-preavis.dto";
import { ApercuReparationPreavisDto, ReparerPreavisDto } from "./dto/reparer-preavis.dto";
import { PreavisService } from "./preavis.service";

// Préavis d'un bail (résiliation, conception 2 « vrai préavis ») : voir
// PreavisService pour l'ordre des contrôles et les écritures.
@Controller("baux")
export class PreavisController {
  constructor(private readonly preavisService: PreavisService) {}

  @Get(":id/preavis")
  consulter(@Param("id") id: string) {
    return this.preavisService.consulter(id);
  }

  @Post(":id/preavis")
  declarer(@Param("id") id: string, @Body() dto: DeclarerPreavisDto) {
    return this.preavisService.declarer(id, dto);
  }

  @Patch(":id/preavis")
  corriger(@Param("id") id: string, @Body() dto: DeclarerPreavisDto) {
    return this.preavisService.corriger(id, dto);
  }

  @Patch(":id/preavis/annuler")
  annuler(@Param("id") id: string, @Body() dto: AnnulerPreavisDto) {
    return this.preavisService.annuler(id, dto);
  }

  // Réparation d'un préavis incohérent (commit 9 des petites suites).
  // Aperçu (lecture seule) des échéances qu'elle créera : POST pour porter
  // la date déclarée, rien n'est écrit.
  @Post(":id/preavis/reparer/apercu")
  @HttpCode(200)
  apercuReparation(@Param("id") id: string, @Body() dto: ApercuReparationPreavisDto) {
    return this.preavisService.apercuReparation(id, dto);
  }

  @Post(":id/preavis/reparer")
  reparer(@Param("id") id: string, @Body() dto: ReparerPreavisDto) {
    return this.preavisService.reparer(id, dto);
  }
}
