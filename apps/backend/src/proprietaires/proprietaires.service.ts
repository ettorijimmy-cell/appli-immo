import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { bien, proprietaire, type Database } from "db";
import { and, count, eq, isNull } from "drizzle-orm";
import { desarchiverFiche, exigerArchiveePourDesarchiver, tracerDesarchivage } from "../common/desarchivage";
import { archiverFiche, exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier, modifierFiche } from "../common/fiche-archivee";
import { messageBiensProprietaireNonArchives } from "../common/refus-archivage-parent";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { UsersService } from "../users/users.service";
import type { CreateProprietaireDto } from "./dto/create-proprietaire.dto";
import type { UpdateProprietaireDto } from "./dto/update-proprietaire.dto";

type ProprietaireRow = typeof proprietaire.$inferSelect;

const INTROUVABLE = "Propriétaire introuvable";

// Fiches des propriétaires en nom propre (C6, décisions 26 à 29). Même
// organisation des contrôles que ScisService : 404 d'appartenance, puis 409
// de fiche archivée, puis écriture conditionnelle.
@Injectable()
export class ProprietairesService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly usersService: UsersService,
    private readonly requestContext: RequestContextService
  ) {}

  async create(userId: string, dto: CreateProprietaireDto) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new NotFoundException("Utilisateur introuvable");
    }
    const [ligne] = await this.db
      .insert(proprietaire)
      .values({
        updatedBy: this.requestContext.getUtilisateurId(),
        // Jamais transmise par le client.
        organisationId: user.organisationId,
        prenom: dto.prenom,
        nom: dto.nom,
        adresse: dto.adresse,
        codePostal: dto.codePostal,
        ville: dto.ville,
        email: dto.email,
        telephone: dto.telephone
      })
      .returning();
    if (!ligne) {
      throw new Error("Échec de la création du propriétaire");
    }
    return this.versDto(ligne);
  }

  async findAll() {
    const organisationId = this.requestContext.getOrganisationId();
    const lignes = await this.db
      .select()
      .from(proprietaire)
      .where(organisationId ? eq(proprietaire.organisationId, organisationId) : undefined)
      .orderBy(proprietaire.nom, proprietaire.prenom);
    return lignes.map((ligne) => this.versDto(ligne));
  }

  async findById(id: string) {
    return this.versDto(await this.resoudreAvecAppartenance(id));
  }

  async update(id: string, dto: UpdateProprietaireDto) {
    exigerNonArchiveePourModifier(await this.resoudreAvecAppartenance(id));
    const ligne = await modifierFiche(
      this.db,
      proprietaire,
      id,
      { ...dto },
      this.requestContext.getUtilisateurId(),
      INTROUVABLE
    );
    return this.versDto(ligne as ProprietaireRow);
  }

  async archive(id: string) {
    exigerNonArchiveePourArchiver(await this.resoudreAvecAppartenance(id));

    // Refusé tant qu'un bien non archivé est rattaché (décision 26). Ligne
    // en FOR UPDATE, incompatible avec le FOR KEY SHARE pris par la création
    // et le désarchivage d'un bien : même principe que ScisService.archive.
    const utilisateurId = this.requestContext.getUtilisateurId();
    const ligne = await this.db.transaction(async (tx) => {
      const [actuel] = await tx.select().from(proprietaire).where(eq(proprietaire.id, id)).limit(1).for("update");
      if (!actuel) {
        throw new NotFoundException(INTROUVABLE);
      }
      exigerNonArchiveePourArchiver(actuel);
      const [biensActifs] = await tx
        .select({ n: count() })
        .from(bien)
        .where(and(eq(bien.proprietaireId, id), isNull(bien.archivedAt)));
      if (biensActifs && biensActifs.n > 0) {
        throw new ConflictException(messageBiensProprietaireNonArchives(biensActifs.n));
      }
      return archiverFiche(tx, proprietaire, id, { statut: "archive" }, utilisateurId, INTROUVABLE);
    });
    return this.versDto(ligne as ProprietaireRow);
  }

  // Voir common/desarchivage.ts ; aucun parent, jamais de cascade.
  async desarchiver(id: string) {
    const avant = await this.resoudreAvecAppartenance(id);
    exigerArchiveePourDesarchiver(avant);
    const utilisateurId = this.requestContext.getUtilisateurId();
    const ligne = await this.db.transaction(async (tx) => {
      const desarchive = await desarchiverFiche(tx, proprietaire, id, { statut: "actif" }, utilisateurId, INTROUVABLE);
      await tracerDesarchivage(tx, "proprietaire", id, utilisateurId, avant, "actif");
      return desarchive;
    });
    return this.versDto(ligne as ProprietaireRow);
  }

  // Même 404 pour une fiche inexistante ou d'une autre organisation ; pas de
  // contrôle hors contexte HTTP (organisationId absent).
  private async resoudreAvecAppartenance(id: string): Promise<ProprietaireRow> {
    const [ligne] = await this.db.select().from(proprietaire).where(eq(proprietaire.id, id)).limit(1);
    const organisationId = this.requestContext.getOrganisationId();
    if (!ligne || (organisationId && ligne.organisationId !== organisationId)) {
      throw new NotFoundException(INTROUVABLE);
    }
    return ligne;
  }

  private versDto(ligne: ProprietaireRow) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      organisationId: ligne.organisationId,
      prenom: ligne.prenom,
      nom: ligne.nom,
      adresse: ligne.adresse,
      codePostal: ligne.codePostal,
      ville: ligne.ville,
      email: ligne.email,
      telephone: ligne.telephone,
      statut: ligne.statut
    };
  }
}
