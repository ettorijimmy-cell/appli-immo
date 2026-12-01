import { Body, Controller, Get, Param, Patch, Post } from "@nestjs/common";
import { EnregistrerSortieDto, ModifierSortieDto } from "./dto/sortie-locataire.dto";
import { SortieLocataireService } from "./sortie-locataire.service";

// Sortie du locataire : remise des clés et restitution du dépôt de
// garantie (petites suites, commit 11). Voir SortieLocataireService pour
// l'ordre des contrôles (404 → 409 → 400) et le calcul de la situation.
@Controller("baux")
export class SortieLocataireController {
  constructor(private readonly sortieLocataireService: SortieLocataireService) {}

  @Get(":id/sortie")
  consulter(@Param("id") id: string) {
    return this.sortieLocataireService.consulter(id);
  }

  @Post(":id/sortie")
  enregistrer(@Param("id") id: string, @Body() dto: EnregistrerSortieDto) {
    return this.sortieLocataireService.enregistrer(id, dto);
  }

  @Patch(":id/sortie")
  modifier(@Param("id") id: string, @Body() dto: ModifierSortieDto) {
    return this.sortieLocataireService.modifier(id, dto);
  }

  @Patch(":id/sortie/archiver")
  archiver(@Param("id") id: string) {
    return this.sortieLocataireService.archiver(id);
  }
}
