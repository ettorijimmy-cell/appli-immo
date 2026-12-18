import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { appartements, bien, equipements, type Database } from "db";
import { and, eq } from "drizzle-orm";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import type { CreateEquipementDto } from "./dto/create-equipement.dto";
import type { UpdateEquipementDto } from "./dto/update-equipement.dto";
import { archiverFiche, exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier, modifierFiche } from "../common/fiche-archivee";
import { desarchiverFiche, exigerArchiveePourDesarchiver, exigerParentNonArchive, messageAppartementArchive, tracerDesarchivage } from "../common/desarchivage";

type EquipementRow = typeof equipements.$inferSelect;

@Injectable()
export class EquipementsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly requestContext: RequestContextService
  ) {}

  async create(dto: CreateEquipementDto) {
    await this.verifierAppartenanceAppartement(dto.appartementId);

    // Appartement archivé : aucun équipement ajouté (défaut D4 de l'audit
    // du 2026-12-14). Parent relu en FOR KEY SHARE, comme au désarchivage.
    const equipement = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(tx, appartements, dto.appartementId, messageAppartementArchive);
      const [cree] = await tx
        .insert(equipements)
        .values({
          updatedBy: this.requestContext.getUtilisateurId(),
          appartementId: dto.appartementId,
          type: dto.type,
          dateDernierEntretien: dto.dateDernierEntretien,
          intervalleEntretienMois: dto.intervalleEntretienMois
        })
        .returning();
      return cree;
    });
    if (!equipement) {
      throw new Error("Échec de la création de l'équipement");
    }
    return this.versDto(equipement);
  }

  // Contrôle d'appartenance sur dto.appartementId (Priorité E3, chantier
  // scoping multi-organisation, Catégorie E, 2026-09-19) : create() ne
  // vérifiait jusqu'ici ni l'existence ni l'appartenance — un appartementId
  // d'une autre organisation faisait apparaître l'équipement créé (et ses
  // alertes d'entretien, Module 6) directement dans le dossier de
  // l'organisation propriétaire réelle. Même chaîne de jointure que
  // findAll() ci-dessus. Skip si organisationId absent (hors contexte
  // HTTP). Même message "Appartement introuvable" pour id inexistant et
  // id d'une autre organisation.
  private async verifierAppartenanceAppartement(appartementId: string): Promise<void> {
    const organisationId = this.requestContext.getOrganisationId();
    if (!organisationId) {
      return;
    }
    const [ligne] = await this.db
      .select({ id: appartements.id })
      .from(appartements)
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(and(eq(appartements.id, appartementId), eq(bien.organisationId, organisationId)))
      .limit(1);
    if (!ligne) {
      throw new NotFoundException("Appartement introuvable");
    }
  }

  // equipements n'a pas de colonne organisationId directe : le scoping
  // passe par une double jointure equipements -> appartements -> bien
  // (bien.organisationId), même chaîne que BauxService.findAll().
  async findAll(appartementId?: string) {
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const conditions = [
        eq(bien.organisationId, organisationId),
        ...(appartementId ? [eq(equipements.appartementId, appartementId)] : [])
      ];
      const rows = await this.db
        .select({ equipement: equipements })
        .from(equipements)
        .innerJoin(appartements, eq(appartements.id, equipements.appartementId))
        .innerJoin(bien, eq(bien.id, appartements.bienId))
        .where(and(...conditions));
      return rows.map((row) => this.versDto(row.equipement));
    }
    const lignes = appartementId
      ? await this.db.select().from(equipements).where(eq(equipements.appartementId, appartementId))
      : await this.db.select().from(equipements);
    return lignes.map((equipement) => this.versDto(equipement));
  }

  // Contrôle d'appartenance (Sous-commit 5c, chantier scoping
  // multi-organisation, 2026-09-18) : equipements n'a pas de colonne
  // organisationId directe (voir findAll() ci-dessus), le contrôle passe
  // par une double jointure appartements -> bien. Même message que
  // "n'existe pas", aucune différence observable. Skip si organisationId
  // absent (hors contexte HTTP).
  async findById(id: string) {
    const equipement = await this.resoudreEquipementAvecAppartenance(id);
    return this.versDto(equipement);
  }

  async update(id: string, dto: UpdateEquipementDto) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3b, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    const ligne = await this.resoudreEquipementAvecAppartenance(id);
    exigerNonArchiveePourModifier(ligne);

    // Appartement archivé : équipement non modifiable (défaut D4).
    const equipement = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(tx, appartements, ligne.appartementId, messageAppartementArchive);
      return modifierFiche(tx, equipements, id, { ...dto }, this.requestContext.getUtilisateurId(), "Équipement introuvable");
    });
    return this.versDto(equipement as EquipementRow);
  }

  // Désarchivage (commit 10 des petites suites, décisions de Jimmy du
  // 2026-11-29) : 404 d'appartenance → 409 « Cette fiche n'est pas
  // archivée. » → 409 parent archivé (relu en FOR KEY SHARE) → UPDATE
  // conditionnel ; jamais de cascade ; trace dans journal_audit. Voir
  // common/desarchivage.ts.
  async desarchiver(id: string) {
    const ligne = await this.resoudreEquipementAvecAppartenance(id);
    exigerArchiveePourDesarchiver(ligne);
    const utilisateurId = this.requestContext.getUtilisateurId();
    const equipement = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(tx, appartements, ligne.appartementId, messageAppartementArchive);
      const desarchive = await desarchiverFiche(tx, equipements, id, {}, utilisateurId, "Équipement introuvable");
      await tracerDesarchivage(tx, "equipements", id, utilisateurId, ligne);
      return desarchive;
    });
    return this.versDto(equipement as EquipementRow);
  }

  // Pas de colonne `statut` dédiée (voir docs/data-dictionary.md) :
  // archivedAt seul suffit, pas de cycle de vie à états multiples ici.
  async archive(id: string) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3b, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    exigerNonArchiveePourArchiver(await this.resoudreEquipementAvecAppartenance(id));

    const equipement = await archiverFiche(
      this.db,
      equipements,
      id,
      {},
      this.requestContext.getUtilisateurId(),
      "Équipement introuvable"
    );
    return this.versDto(equipement as EquipementRow);
  }

  // Contrôle d'appartenance partagé (Sous-commit 5c pour findById(), étendu
  // en Priorité 3b/Catégorie C à update()/archive() — 2026-09-19) : même
  // message que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP).
  private async resoudreEquipementAvecAppartenance(id: string): Promise<EquipementRow> {
    const [equipement] = await this.db.select().from(equipements).where(eq(equipements.id, id)).limit(1);
    if (!equipement) {
      throw new NotFoundException("Équipement introuvable");
    }
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const [ligne] = await this.db
        .select({ id: equipements.id })
        .from(equipements)
        .innerJoin(appartements, eq(appartements.id, equipements.appartementId))
        .innerJoin(bien, eq(bien.id, appartements.bienId))
        .where(and(eq(equipements.id, id), eq(bien.organisationId, organisationId)))
        .limit(1);
      if (!ligne) {
        throw new NotFoundException("Équipement introuvable");
      }
    }
    return equipement;
  }

  private versDto(equipement: EquipementRow) {
    return {
      id: equipement.id,
      createdAt: equipement.createdAt,
      updatedAt: equipement.updatedAt,
      updatedBy: equipement.updatedBy,
      version: equipement.version,
      archivedAt: equipement.archivedAt,
      appartementId: equipement.appartementId,
      type: equipement.type,
      dateDernierEntretien: equipement.dateDernierEntretien,
      intervalleEntretienMois: equipement.intervalleEntretienMois
    };
  }
}
