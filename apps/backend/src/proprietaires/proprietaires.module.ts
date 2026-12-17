import { Module } from "@nestjs/common";
import { UsersModule } from "../users/users.module";
import { ProprietairesController } from "./proprietaires.controller";
import { ProprietairesService } from "./proprietaires.service";

@Module({
  imports: [UsersModule],
  controllers: [ProprietairesController],
  providers: [ProprietairesService],
  exports: [ProprietairesService]
})
export class ProprietairesModule {}
