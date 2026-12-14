import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { appartements, bien, candidat, documents, mettreAJourAvecAudit, type Database } from "db";
import { and, eq, sql } from "drizzle-orm";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { LocatairesService } from "../locataires/locataires.service";
import { UsersService } from "../users/users.service";
import type { CreateCandidatDto } from "./dto/create-candidat.dto";
import type { UpdateCandidatDto } from "./dto/update-candidat.dto";
import { archiverFiche, exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier, modifierFiche } from "../common/fiche-archivee";
import { desarchiverFiche, exigerArchiveePourDesarchiver, exigerParentNonArchive, messageAppartementArchive, tracerDesarchivage } from "../common/desarchivage";

type CandidatRow = typeof candidat.$inferSelect;

@Injectable()
export class CandidatsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly requestContext: RequestContextService,
    private readonly usersService: UsersService,
    private readonly locatairesService: LocatairesService
  ) {}

  async create(userId: string, dto: CreateCandidatDto) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new NotFoundException("Utilisateur introuvable");
    }
    // Contrôle d'appartenance sur dto.appartementId (Priorité E6a, chantier
    // scoping multi-organisation, Catégorie E, 2026-09-19) : candidat.
    // organisationId reste bien résolu depuis l'utilisateur ci-dessus (le
    // candidat n'est jamais injecté chez un tiers), mais un appartementId
    // d'une autre organisation restait acceptable — sa conséquence : toute
    // vue résolvant ce champ pour l'affichage (adresse, numéro) expose des
    // données patrimoniales d'une autre organisation. Champ optionnel :
    // aucune vérification déclenchée si absent.
    if (dto.appartementId) {
      await this.verifierAppartenanceAppartement(dto.appartementId);
    }

    // Appartement archivé : aucun candidat rattaché (défaut D4 de l'audit
    // du 2026-12-14). Parent relu en FOR KEY SHARE, comme au désarchivage.
    const [ligne] = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(tx, appartements, dto.appartementId, messageAppartementArchive);
      return tx
      .insert(candidat)
      .values({
        nom: dto.nom,
        prenom: dto.prenom,
        telephone: dto.telephone,
        email: dto.email,
        appartementId: dto.appartementId,
        notes: dto.notes,
        statut: dto.statut,
        revenuMensuelNet: dto.revenuMensuelNet,
        loyerVise: dto.loyerVise,
        situationProfessionnelle: dto.situationProfessionnelle,
        garantNom: dto.garantNom,
        garantRevenuMensuelNet: dto.garantRevenuMensuelNet,
        organisationId: user.organisationId
      })
      .returning();
    });
    if (!ligne) {
      throw new Error("Échec de la création du candidat");
    }
    return this.versDto(ligne);
  }

  // Même pattern de scoping que ContactsService/LocatairesService — no-op
  // en dehors d'un contexte HTTP (scripts/tests directs). Mécanisme
  // centralisé (Commit 2, docs/data-dictionary.md) : lu directement
  // depuis le JWT décodé, jamais un lookup UsersService.
  async findAll() {
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const lignes = await this.db.select().from(candidat).where(eq(candidat.organisationId, organisationId));
      return lignes.map((ligne) => this.versDto(ligne));
    }
    const lignes = await this.db.select().from(candidat);
    return lignes.map((ligne) => this.versDto(ligne));
  }

  // Contrôle d'appartenance (Sous-commit 5a, chantier scoping
  // multi-organisation, 2026-09-18) : même message que "n'existe pas",
  // aucune différence observable — même principe que B1-B6. Skip si
  // organisationId absent (hors contexte HTTP). Réutilise désormais
  // resoudreCandidatAvecAppartenance() (Priorité 2, Catégorie C,
  // 2026-09-19), partagée avec convertirEnLocataire() ci-dessous.
  async findById(id: string) {
    const ligne = await this.resoudreCandidatAvecAppartenance(id);
    return this.versDto(ligne);
  }

  async update(id: string, dto: UpdateCandidatDto) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3a, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    const actuel = await this.resoudreCandidatAvecAppartenance(id);
    exigerNonArchiveePourModifier(actuel);
    // Contrôle d'appartenance sur dto.appartementId, quand fourni (Priorité
    // E6a, Catégorie E, 2026-09-19) — même raison que create() ci-dessus.
    if (dto.appartementId !== undefined) {
      await this.verifierAppartenanceAppartement(dto.appartementId);
    }

    // Appartement archivé (celui que garderait la fiche après la
    // modification) : refus 409 (défaut D4).
    const ligne = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(
        tx,
        appartements,
        dto.appartementId !== undefined ? dto.appartementId : actuel.appartementId,
        messageAppartementArchive
      );
      return modifierFiche(tx, candidat, id, { ...dto }, this.requestContext.getUtilisateurId(), "Candidat introuvable");
    });
    return this.versDto(ligne as CandidatRow);
  }

  // Désarchivage (commit 10 des petites suites, décisions de Jimmy du
  // 2026-11-29) : 404 d'appartenance → 409 « Cette fiche n'est pas
  // archivée. » → 409 parent archivé (relu en FOR KEY SHARE) → UPDATE
  // conditionnel ; jamais de cascade ; trace dans journal_audit. Voir
  // common/desarchivage.ts.
  // Statut inchangé ; refus si l'appartement visé est archivé.
  async desarchiver(id: string) {
    const ligne = await this.resoudreCandidatAvecAppartenance(id);
    exigerArchiveePourDesarchiver(ligne);
    const utilisateurId = this.requestContext.getUtilisateurId();
    const desarchive = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(tx, appartements, ligne.appartementId, messageAppartementArchive);
      const resultat = await desarchiverFiche(tx, candidat, id, {}, utilisateurId, "Candidat introuvable");
      await tracerDesarchivage(tx, "candidat", id, utilisateurId, ligne);
      return resultat;
    });
    return this.versDto(desarchive as CandidatRow);
  }

  async archive(id: string) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3a, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    exigerNonArchiveePourArchiver(await this.resoudreCandidatAvecAppartenance(id));

    const ligne = await archiverFiche(
      this.db,
      candidat,
      id,
      {},
      this.requestContext.getUtilisateurId(),
      "Candidat introuvable"
    );
    return this.versDto(ligne as CandidatRow);
  }

  // Extension checklist candidat (2026-09-15) : crée un locataire directement
  // depuis candidat.nom/prenom/telephone/email (aucune ressaisie — prenom a
  // été séparé de nom exactement pour permettre cette copie directe, voir
  // packages/db/src/schema/candidat.ts) et passe candidat.statut à
  // 'converti'. Ne génère JAMAIS de bail : les données de bail (dates,
  // loyer réel) n'existent pas dans le dossier candidat, ce serait les
  // deviner — la création du bail reste un geste séparé via l'écran
  // Patrimoine existant, décision actée avec Jimmy.
  //
  // Documents : ceux du candidat lui-même (candidat_role='candidat') sont
  // rattachés au nouveau locataire (entiteType/entiteId mis à jour,
  // candidat_role vidé — n'a plus de sens hors contexte candidat). Ceux du
  // garant (candidat_role='garant') restent sur le dossier candidat
  // archivé : aucune destination logique à cette étape, la conversion ne
  // crée aucune entité `garant` réelle.
  //
  // Pas de transaction DB unique ici (LocatairesService.create() a sa
  // propre connexion) : un échec d'une étape après la création du
  // locataire laisserait les trois écritures désynchronisées. Risque
  // accepté pour une action manuelle et peu fréquente plutôt que de
  // dupliquer l'insertion de locataire dans ce service pour partager une
  // transaction — à revoir si ce cas se présente réellement en pratique.
  async convertirEnLocataire(userId: string, candidatId: string) {
    // Contrôle d'appartenance AVANT toute lecture/écriture exploitant le
    // candidat (Priorité 2, Catégorie C, chantier scoping multi-organisation,
    // 2026-09-19) : sans lui, un candidatId d'une autre organisation menait
    // à créer un vrai locataire à partir de ses données, et à réattribuer
    // ses documents (entiteType/entiteId réécrits) — divulgation ET
    // intégrité combinées.
    const candidatActuel = await this.resoudreCandidatAvecAppartenance(candidatId);
    if (candidatActuel.statut === "converti") {
      throw new ConflictException("Ce candidat a déjà été converti en locataire.");
    }
    // Candidat archivé : conversion refusée, sans aucune écriture (ni
    // locataire créé, ni documents réattribués), après le 404 ci-dessus
    // (compléments du 2026-11-22 soir, fiches archivées). Pas de condition
    // dans l'UPDATE final : le locataire est déjà créé à ce stade, hors
    // transaction (voir plus haut) — course préexistante, signalée.
    if (candidatActuel.archivedAt) {
      throw new ConflictException("Ce candidat est archivé : il ne peut plus être converti en locataire.");
    }
    if (!candidatActuel.prenom) {
      throw new BadRequestException(
        "Le prénom du candidat doit être renseigné avant la conversion en locataire — complétez sa fiche d'abord."
      );
    }

    const locataireCree = await this.locatairesService.create(userId, {
      nom: candidatActuel.nom,
      prenom: candidatActuel.prenom,
      ...(candidatActuel.telephone && { telephone: candidatActuel.telephone }),
      ...(candidatActuel.email && { email: candidatActuel.email })
    });

    await this.db
      .update(documents)
      .set({
        entiteType: "locataire",
        entiteId: locataireCree.id,
        candidatRole: null,
        updatedAt: new Date(),
        updatedBy: this.requestContext.getUtilisateurId(),
        version: sql`${documents.version} + 1`
      })
      .where(
        and(eq(documents.entiteType, "candidat"), eq(documents.entiteId, candidatId), eq(documents.candidatRole, "candidat"))
      );

    const [candidatMisAJour] = await mettreAJourAvecAudit(
      this.db,
      candidat,
      candidatId,
      { statut: "converti" },
      this.requestContext.getUtilisateurId()
    );
    if (!candidatMisAJour) {
      throw new Error(
        `Le locataire ${locataireCree.id} a été créé, mais la mise à jour du statut du candidat ${candidatId} a échoué — vérifier manuellement.`
      );
    }

    return { locataire: locataireCree, candidat: this.versDto(candidatMisAJour as CandidatRow) };
  }

  // Contrôle d'appartenance partagé (Sous-commit 5a pour findById(), étendu
  // en Priorité 2/Catégorie C à convertirEnLocataire() — 2026-09-19) : même
  // message que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP). Renvoie la ligne brute (pas
  // le DTO) : convertirEnLocataire() a besoin des colonnes internes
  // (nom/prenom/telephone/email/statut), pas de la projection publique.
  private async resoudreCandidatAvecAppartenance(id: string): Promise<CandidatRow> {
    const [ligne] = await this.db.select().from(candidat).where(eq(candidat.id, id)).limit(1);
    const organisationId = this.requestContext.getOrganisationId();
    if (!ligne || (organisationId && ligne.organisationId !== organisationId)) {
      throw new NotFoundException("Candidat introuvable");
    }
    return ligne;
  }

  // Reproduit AppartementsService.resoudreAppartementAvecAppartenance
  // (privée, non réutilisable ici — CandidatsModule ne dépend pas
  // d'AppartementsModule), même pattern qu'E1-E5. Skip si organisationId
  // absent (hors contexte HTTP).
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

  private versDto(ligne: CandidatRow) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      nom: ligne.nom,
      prenom: ligne.prenom,
      telephone: ligne.telephone,
      email: ligne.email,
      appartementId: ligne.appartementId,
      notes: ligne.notes,
      statut: ligne.statut,
      revenuMensuelNet: ligne.revenuMensuelNet,
      loyerVise: ligne.loyerVise,
      situationProfessionnelle: ligne.situationProfessionnelle,
      garantNom: ligne.garantNom,
      garantRevenuMensuelNet: ligne.garantRevenuMensuelNet,
      organisationId: ligne.organisationId
    };
  }
}
