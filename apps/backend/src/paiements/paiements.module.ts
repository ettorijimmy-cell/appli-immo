import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { PaiementsController } from "./paiements.controller";
import { PaiementsService } from "./paiements.service";

@Module({
  imports: [AuditModule],
  controllers: [PaiementsController],
  providers: [PaiementsService],
  exports: [PaiementsService]
})
export class PaiementsModule {}
