import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { appartements, bien, candidat, documents, mettreAJourFicheNonArchiveeAvecAudit, type Database } from "db";
import { and, eq, ne, sql } from "drizzle-orm";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { LocatairesService } from "../locataires/locataires.service";
import { UsersService } from "../users/users.service";
import type { CreateCandidatDto } from "./dto/create-candidat.dto";
import type { UpdateCandidatDto } from "./dto/update-candidat.dto";
import { archiverFiche, exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier, modifierFiche } from "../common/fiche-archivee";
import { desarchiverFiche, exigerArchiveePourDesarchiver, exigerParentNonArchive, messageAppartementArchive, tracerDesarchivage } from "../common/desarchivage";

type CandidatRow = typeof candidat.$inferSelect;

// Lue avant la transaction (réponse rapide), puis relue sous le verrou.
function exigerConvertible(ligne: Pick<CandidatRow, "statut" | "archivedAt">): void {
  if (ligne.statut === "converti") {
    throw new ConflictException("Ce candidat a déjà été converti en locataire.");
  }
  if (ligne.archivedAt) {
    throw new ConflictException("Ce candidat est archivé : il ne peut plus être converti en locataire.");
  }
}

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
        updatedBy: this.requestContext.getUtilisateurId(),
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
  // Transaction unique depuis le défaut X2 (audit du 2026-12-14) :
  // LocatairesService.create() reçoit la transaction, les trois écritures
  // réussissent ou échouent ensemble (voir ci-dessous).
  async convertirEnLocataire(userId: string, candidatId: string) {
    // Contrôle d'appartenance AVANT toute lecture/écriture exploitant le
    // candidat (Priorité 2, Catégorie C, chantier scoping multi-organisation,
    // 2026-09-19) : sans lui, un candidatId d'une autre organisation menait
    // à créer un vrai locataire à partir de ses données, et à réattribuer
    // ses documents (entiteType/entiteId réécrits) — divulgation ET
    // intégrité combinées.
    const candidatActuel = await this.resoudreCandidatAvecAppartenance(candidatId);
    // Déjà converti → 409 ; candidat archivé : conversion refusée, sans aucune écriture (ni
    // locataire créé, ni documents réattribués), après le 404 ci-dessus
    // (compléments du 2026-11-22 soir, fiches archivées).
    exigerConvertible(candidatActuel);

    // Une seule transaction (défaut X2 de l'audit du 2026-12-14) : candidat
    // verrouillé (FOR UPDATE) et relu, puis locataire, documents et statut
    // écrits ensemble. Deux conversions simultanées : la seconde attend la
    // première, relit « converti » et repart en 409 sans rien écrire ; un
    // archivage simultané, de même. L'UPDATE final porte aussi la condition
    // (non archivé, pas encore converti) : s'il ne touche rien, tout est
    // annulé, locataire compris.
    const utilisateurId = this.requestContext.getUtilisateurId();
    return this.db.transaction(async (tx) => {
      const [verrouille] = await tx.select().from(candidat).where(eq(candidat.id, candidatId)).limit(1).for("update");
      if (!verrouille) {
        throw new NotFoundException("Candidat introuvable");
      }
      exigerConvertible(verrouille);
      const prenom = verrouille.prenom;
      if (!prenom) {
        throw new BadRequestException(
          "Le prénom du candidat doit être renseigné avant la conversion en locataire — complétez sa fiche d'abord."
        );
      }

      const locataireCree = await this.locatairesService.create(
        userId,
        {
          nom: verrouille.nom,
          prenom,
          ...(verrouille.telephone && { telephone: verrouille.telephone }),
          ...(verrouille.email && { email: verrouille.email })
        },
        tx
      );

      await tx
        .update(documents)
        .set({
          entiteType: "locataire",
          entiteId: locataireCree.id,
          candidatRole: null,
          updatedAt: new Date(),
          updatedBy: utilisateurId,
          version: sql`${documents.version} + 1`
        })
        .where(
          and(eq(documents.entiteType, "candidat"), eq(documents.entiteId, candidatId), eq(documents.candidatRole, "candidat"))
        );

      const [candidatMisAJour] = await mettreAJourFicheNonArchiveeAvecAudit(
        tx,
        candidat,
        candidatId,
        { statut: "converti" },
        utilisateurId,
        ne(candidat.statut, "converti")
      );
      if (!candidatMisAJour) {
        // Impossible sous le verrou ; gardé pour ne jamais valider un
        // locataire sans candidat converti.
        throw new ConflictException("Ce candidat a déjà été converti en locataire, ou vient d'être archivé.");
      }

      return { locataire: locataireCree, candidat: this.versDto(candidatMisAJour as CandidatRow) };
    });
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
