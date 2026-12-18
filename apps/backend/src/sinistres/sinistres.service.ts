import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { appartements, bien, contact, sinistre, type Database } from "db";
import { and, eq } from "drizzle-orm";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { UsersService } from "../users/users.service";
import type { CreateSinistreDto } from "./dto/create-sinistre.dto";
import type { UpdateSinistreDto } from "./dto/update-sinistre.dto";
import { archiverFiche, exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier, modifierFiche } from "../common/fiche-archivee";
import { desarchiverFiche, exigerArchiveePourDesarchiver, exigerParentNonArchive, messageAppartementArchive, messageBienArchive, tracerDesarchivage } from "../common/desarchivage";

type SinistreRow = typeof sinistre.$inferSelect;

// Module Suivi sinistre et assurance (2026-09-16). Objectif principal :
// détecter la stagnation d'un dossier (voir AlertesJobService.
// genererAlertesSinistreStagnation) — cette classe reste un CRUD simple,
// la logique de détection vit dans packages/core/alertes (CLAUDE.md).
@Injectable()
export class SinistresService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly requestContext: RequestContextService,
    private readonly usersService: UsersService
  ) {}

  async create(userId: string, dto: CreateSinistreDto) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new NotFoundException("Utilisateur introuvable");
    }
    // Contrôle d'appartenance sur les 3 rattachements optionnels (Priorité
    // E6d, chantier scoping multi-organisation, Catégorie E, 2026-09-19) :
    // sinistre.organisationId reste bien résolu depuis l'utilisateur
    // ci-dessus (le sinistre n'est jamais injecté chez un tiers), mais un id
    // étranger sur l'un de ces champs restait acceptable — sa conséquence :
    // toute vue résolvant ce champ pour l'affichage (adresse du bien, nom
    // de l'assureur) exposait des données d'une autre organisation. Champs
    // optionnels : aucune vérification déclenchée si absents.
    await this.verifierAppartenancesSinistre(dto);

    // Bien ou appartement archivé : aucun sinistre rattaché (défaut D4 de
    // l'audit du 2026-12-14), mêmes parents qu'au désarchivage (un contact
    // assureur archivé ne bloque pas). Relus en FOR KEY SHARE.
    const [ligne] = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(tx, bien, dto.bienId, messageBienArchive);
      await exigerParentNonArchive(tx, appartements, dto.appartementId, messageAppartementArchive);
      return tx
      .insert(sinistre)
      .values({
        updatedBy: this.requestContext.getUtilisateurId(),
        type: dto.type,
        bienId: dto.bienId,
        appartementId: dto.appartementId,
        contactAssureurId: dto.contactAssureurId,
        dateDeclaration: dto.dateDeclaration,
        description: dto.description,
        montantReclame: dto.montantReclame,
        montantIndemnise: dto.montantIndemnise,
        franchise: dto.franchise,
        notes: dto.notes,
        organisationId: user.organisationId
      })
      .returning();
    });
    if (!ligne) {
      throw new Error("Échec de la création du sinistre");
    }
    return this.versDto(ligne);
  }

  // Même pattern de scoping que CandidatsService/ContactsService — no-op
  // en dehors d'un contexte HTTP (scripts/tests directs). Mécanisme
  // centralisé (Commit 2, docs/data-dictionary.md) : lu directement
  // depuis le JWT décodé, jamais un lookup UsersService.
  async findAll() {
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const lignes = await this.db.select().from(sinistre).where(eq(sinistre.organisationId, organisationId));
      return lignes.map((ligne) => this.versDto(ligne));
    }
    const lignes = await this.db.select().from(sinistre);
    return lignes.map((ligne) => this.versDto(ligne));
  }

  // Contrôle d'appartenance (Sous-commit 5a, chantier scoping
  // multi-organisation, 2026-09-18) : même message que "n'existe pas",
  // aucune différence observable — même principe que B1-B6. Skip si
  // organisationId absent (hors contexte HTTP). Réutilise désormais
  // resoudreSinistreAvecAppartenance() (Priorité 3a, 2026-09-19), partagée
  // avec update()/archive() ci-dessous.
  async findById(id: string) {
    const ligne = await this.resoudreSinistreAvecAppartenance(id);
    return this.versDto(ligne);
  }

  // dateChangementStatut n'est mise à jour que si le statut soumis diffère
  // RÉELLEMENT de l'actuel (jamais sur un update qui laisse le statut
  // inchangé, ex. correction d'un montant) — c'est la seule donnée que lit
  // calculerAlerteSinistreStagnation, une écriture non conditionnelle la
  // ferait dériver de son sens ("depuis quand ce statut n'a pas bougé").
  async update(id: string, dto: UpdateSinistreDto) {
    // Contrôle d'appartenance AVANT toute lecture/écriture (Priorité 3a,
    // Catégorie C, chantier scoping multi-organisation, 2026-09-19).
    const actuel = await this.resoudreSinistreAvecAppartenance(id);
    exigerNonArchiveePourModifier(actuel);
    // Contrôle d'appartenance sur les 3 rattachements optionnels, quand
    // fournis (Priorité E6d, Catégorie E, 2026-09-19) — même raison que
    // create() ci-dessus.
    await this.verifierAppartenancesSinistre(dto);

    const statutChange = dto.statut !== undefined && dto.statut !== actuel.statut;

    // Bien ou appartement archivé (ceux que garderait la fiche après la
    // modification) : refus 409 (défaut D4).
    const ligne = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(tx, bien, dto.bienId !== undefined ? dto.bienId : actuel.bienId, messageBienArchive);
      await exigerParentNonArchive(
        tx,
        appartements,
        dto.appartementId !== undefined ? dto.appartementId : actuel.appartementId,
        messageAppartementArchive
      );
      return modifierFiche(
        tx,
        sinistre,
        id,
        { ...dto, ...(statutChange && { dateChangementStatut: new Date() }) },
        this.requestContext.getUtilisateurId(),
        "Sinistre introuvable"
      );
    });
    return this.versDto(ligne as SinistreRow);
  }

  // Désarchivage (commit 10 des petites suites, décisions de Jimmy du
  // 2026-11-29) : 404 d'appartenance → 409 « Cette fiche n'est pas
  // archivée. » → 409 parent archivé (relu en FOR KEY SHARE) → UPDATE
  // conditionnel ; jamais de cascade ; trace dans journal_audit. Voir
  // common/desarchivage.ts.
  // Statut inchangé ; refus si le bien ou l'appartement est archivé (un
  // contact lié archivé ne bloque pas).
  async desarchiver(id: string) {
    const ligne = await this.resoudreSinistreAvecAppartenance(id);
    exigerArchiveePourDesarchiver(ligne);
    const utilisateurId = this.requestContext.getUtilisateurId();
    const desarchive = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(tx, bien, ligne.bienId, messageBienArchive);
      await exigerParentNonArchive(tx, appartements, ligne.appartementId, messageAppartementArchive);
      const resultat = await desarchiverFiche(tx, sinistre, id, {}, utilisateurId, "Sinistre introuvable");
      await tracerDesarchivage(tx, "sinistre", id, utilisateurId, ligne);
      return resultat;
    });
    return this.versDto(desarchive as SinistreRow);
  }

  async archive(id: string) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3a, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    exigerNonArchiveePourArchiver(await this.resoudreSinistreAvecAppartenance(id));

    const ligne = await archiverFiche(
      this.db,
      sinistre,
      id,
      {},
      this.requestContext.getUtilisateurId(),
      "Sinistre introuvable"
    );
    return this.versDto(ligne as SinistreRow);
  }

  // Contrôle d'appartenance partagé (Sous-commit 5a pour findById(), étendu
  // en Priorité 3a/Catégorie C à update()/archive() — 2026-09-19) : même
  // message que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP).
  private async resoudreSinistreAvecAppartenance(id: string): Promise<SinistreRow> {
    const [ligne] = await this.db.select().from(sinistre).where(eq(sinistre.id, id)).limit(1);
    const organisationId = this.requestContext.getOrganisationId();
    if (!ligne || (organisationId && ligne.organisationId !== organisationId)) {
      throw new NotFoundException("Sinistre introuvable");
    }
    return ligne;
  }

  // Dispatch des 3 rattachements optionnels vers leur vérification
  // d'appartenance respective (Priorité E6d, chantier scoping
  // multi-organisation, Catégorie E, 2026-09-19) — appelé identiquement par
  // create() et update() ci-dessus. `!== undefined` : distingue "champ non
  // transmis" (aucune vérification) de "champ transmis", même idiome
  // qu'EvenementsCalendrierService.verifierAppartenancesEvenement (E6c).
  private async verifierAppartenancesSinistre(dto: {
    bienId?: string;
    appartementId?: string;
    contactAssureurId?: string;
  }): Promise<void> {
    if (dto.bienId !== undefined) {
      await this.verifierAppartenanceBien(dto.bienId);
    }
    if (dto.appartementId !== undefined) {
      await this.verifierAppartenanceAppartement(dto.appartementId);
    }
    if (dto.contactAssureurId !== undefined) {
      await this.verifierAppartenanceContact(dto.contactAssureurId);
    }
  }

  // Reproduit BienService.resoudreBienAvecAppartenance (privée, non
  // réutilisable ici — SinistresModule ne dépend pas de BienModule), même
  // pattern qu'E1-E6c. Skip si organisationId absent (hors contexte HTTP).
  private async verifierAppartenanceBien(bienId: string): Promise<void> {
    const organisationId = this.requestContext.getOrganisationId();
    if (!organisationId) {
      return;
    }
    const [ligne] = await this.db
      .select({ id: bien.id })
      .from(bien)
      .where(and(eq(bien.id, bienId), eq(bien.organisationId, organisationId)))
      .limit(1);
    if (!ligne) {
      throw new NotFoundException("Bien introuvable");
    }
  }

  // Reproduit AppartementsService.resoudreAppartementAvecAppartenance
  // (privée, non réutilisable ici), même pattern que
  // CandidatsService.verifierAppartenanceAppartement (E6a) : appartements
  // n'a pas de colonne organisationId propre, jointure via bien requise.
  // Skip si organisationId absent (hors contexte HTTP).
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

  // Reproduit ContactsService.resoudreContactAvecAppartenance (privée, non
  // réutilisable ici — SinistresModule ne dépend pas de ContactsModule).
  // Skip si organisationId absent (hors contexte HTTP).
  private async verifierAppartenanceContact(contactId: string): Promise<void> {
    const organisationId = this.requestContext.getOrganisationId();
    if (!organisationId) {
      return;
    }
    const [ligne] = await this.db
      .select({ id: contact.id })
      .from(contact)
      .where(and(eq(contact.id, contactId), eq(contact.organisationId, organisationId)))
      .limit(1);
    if (!ligne) {
      throw new NotFoundException("Contact introuvable");
    }
  }

  private versDto(ligne: SinistreRow) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      type: ligne.type,
      statut: ligne.statut,
      dateChangementStatut: ligne.dateChangementStatut,
      bienId: ligne.bienId,
      appartementId: ligne.appartementId,
      contactAssureurId: ligne.contactAssureurId,
      dateDeclaration: ligne.dateDeclaration,
      description: ligne.description,
      montantReclame: ligne.montantReclame,
      montantIndemnise: ligne.montantIndemnise,
      franchise: ligne.franchise,
      notes: ligne.notes,
      organisationId: ligne.organisationId
    };
  }
}
