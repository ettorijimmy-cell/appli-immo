import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { BauxController } from "./baux.controller";
import { BauxService } from "./baux.service";
import { PreavisController } from "./preavis.controller";
import { PreavisService } from "./preavis.service";
import { SortieLocataireController } from "./sortie-locataire.controller";
import { SortieLocataireService } from "./sortie-locataire.service";

// AuditModule importé explicitement (PreavisService journalise ses
// déclarations) : il est global dans l'application, mais plusieurs tests
// d'intégration montent BauxModule sans lui.
@Module({
  imports: [AuditModule],
  controllers: [BauxController, PreavisController, SortieLocataireController],
  providers: [BauxService, PreavisService, SortieLocataireService],
  exports: [BauxService, PreavisService, SortieLocataireService]
})
export class BauxModule {}
