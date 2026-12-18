import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { calculerStatutDocument } from "core";
import {
  appartements,
  baux,
  bien,
  candidat,
  depense,
  documents,
  etatsDesLieux,
  garants,
  immeublesLegacy,
  locataires,
  mettreAJourFicheNonArchiveeAvecAudit,
  scis,
  sinistre,
  type Database
} from "db";
import { and, eq, ilike, inArray, isNull, or, type SQL } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { AuditService } from "../audit/audit.service";
import { dateDuJourParis } from "../common/date-paris";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { resoudrePhaseEtatDesLieuxCourante } from "../etats-des-lieux-signature/resoudre-phase-etat-des-lieux";
import {
  verifierAjoutPhotoAutorise,
  verifierArchivagePhotoAutorise
} from "../etats-des-lieux-signature/verrou-photos-etat-des-lieux";
import { OrganisationResolutionService } from "../organisation-resolution/organisation-resolution.service";
import {
  DOCUMENT_ENTITE_TYPES,
  UUID_V7,
  type CreateDocumentDto,
  type DocumentCandidatRole,
  type DocumentCategorie,
  type DocumentEntiteType
} from "./dto/create-document.dto";
import type { RemplacerDocumentDto } from "./dto/remplacer-document.dto";
import type { UpdateDocumentDto } from "./dto/update-document.dto";
import { retirerPositionGps } from "./retirer-position-gps";
import { construireCheminStockage } from "./storage/construire-chemin-stockage";
import { DocumentStorageService } from "../storage/document-storage.service";
import { archiverFiche, exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier, modifierFiche } from "../common/fiche-archivee";

const MESSAGE_VERSION_NON_COURANTE = "Seule la version courante (non archivée) d'un document peut être remplacée.";

// Catégories jamais créées/modifiées/remplacées/archivées par les routes
// génériques de ce service (chantier Signatures puis chantier PDF étape 4,
// 2026-10-27) — chacune est écrite exclusivement par son propre service
// métier, par un insert/update direct dans sa propre transaction. Partagée
// par les 4 points de garde ci-dessous (creerDepuisBuffer/update/
// remplacerDocument/archiver) pour que les trois catégories restent
// toujours traitées de façon identique, jamais l'une mise à jour sans
// l'autre.
// Le scan d'une entrée papier (2026-11-06) en fait partie : seul
// EtatDesLieuxEntreePapierService l'écrit.
const CATEGORIES_RESERVEES: readonly DocumentCategorie[] = [
  "signature",
  "etat_des_lieux_docx",
  "etat_des_lieux_pdf",
  "etat_des_lieux_entree_papier"
];

// Désignation lisible de chaque catégorie réservée, pour les messages
// affichés à l'utilisateur (refus d'archivage).
const LIBELLES_CATEGORIES_RESERVEES: Partial<Record<DocumentCategorie, string>> = {
  signature: "Cette image de signature",
  etat_des_lieux_docx: "Ce document Word figé",
  etat_des_lieux_pdf: "Ce PDF figé",
  etat_des_lieux_entree_papier: "Ce scan de l'entrée papier"
};

export interface FindAllDocumentsFiltres {
  entiteType?: DocumentEntiteType;
  entiteId?: string;
  categorie?: DocumentCategorie;
  statut?: "valide" | "expire" | "archive";
  recherche?: string;
  avecArchives?: boolean;
  candidatRole?: DocumentCandidatRole;
}

type DocumentRow = typeof documents.$inferSelect;

@Injectable()
export class DocumentsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly storage: DocumentStorageService,
    private readonly auditService: AuditService,
    private readonly requestContext: RequestContextService,
    private readonly organisationResolution: OrganisationResolutionService
  ) {}

  // Fiche archivée : document accepté, volontairement (décision 17 du
  // 2026-12-17 ; pas de contrôle D4 ici).
  async upload(dto: CreateDocumentDto, fichier: Express.Multer.File) {
    return this.creerDepuisBuffer(dto, fichier.buffer, fichier.originalname, fichier.mimetype, fichier.size);
  }

  // Extrait d'upload() (Module Messagerie, 2026-09-16) : le contenu binaire
  // ne vient pas toujours d'un upload multipart — l'action "Classer dans
  // Documents" d'une pièce jointe de message a déjà le buffer en main
  // (relu depuis le storage via MessagesCommunicationService), sans jamais
  // passer par Express.Multer.File. Même logique de validation/stockage
  // dans les deux cas.
  async creerDepuisBuffer(
    dto: CreateDocumentDto,
    contenu: Buffer,
    nomFichier: string,
    mimeType: string,
    tailleOctets: number
  ) {
    // Chantier Signatures (2026-10-25) puis chantier PDF étape 4
    // (2026-10-27) : ces catégories ne sont jamais créées par cette route
    // générique (upload() ou MessagesCommunicationService
    // .classerDansDocuments(), les deux seuls appelants) — chacune est
    // écrite par son propre service métier, par un insert direct dans sa
    // propre transaction. Un client qui tenterait de poster l'une d'elles
    // par cette voie produirait un document qui ressemble à l'original sans
    // jamais être couvert par la ligne (etat_des_lieux_signature, ou le
    // mécanisme de génération PDF) qui en atteste — refus avant tout autre
    // traitement.
    if (CATEGORIES_RESERVEES.includes(dto.categorie)) {
      throw new BadRequestException(
        `La catégorie '${dto.categorie}' ne peut pas être utilisée pour un envoi de document : elle est réservée à son service de génération.`
      );
    }
    await this.verifierEntiteExiste(dto.entiteType, dto.entiteId);
    this.verifierPieceValideSelonEntiteType(dto.entiteType, dto.etatDesLieuxPieceType, dto.etatDesLieuxPieceNumero);
    this.verifierCandidatRoleSelonEntiteType(dto.entiteType, dto.candidatRole);
    // Rejeu d'un envoi déjà accepté (décision 12, brouillon local du
    // téléphone) : le document existant est rendu tel quel. Avant le verrou
    // de signature : un envoi accepté avant la signature reste un succès
    // s'il est rejoué après (réponse perdue).
    if (dto.identifiantClient !== undefined) {
      if (!UUID_V7.test(dto.identifiantClient)) {
        throw new BadRequestException("L'identifiant client d'un document doit être un UUID v7.");
      }
      const existant = await this.documentDejaEnvoye(dto);
      if (existant) {
        return existant;
      }
    }
    // Verrou de signature (chantier Signatures, 2026-10-25) : plus aucun
    // document ne peut être ajouté à un état des lieux signé en sortie —
    // voir verrou-photos-etat-des-lieux.ts (fonction pure, aucune
    // dépendance de ce module vers EtatsDesLieuxModule).
    if (dto.entiteType === "etat_des_lieux") {
      await verifierAjoutPhotoAutorise(this.db, dto.entiteId);
    }
    const etatDesLieuxPhase = await this.resoudrePhaseEtatDesLieuxPourUpload(dto.entiteType, dto.entiteId);

    // L'id est généré ici (plutôt que laissé au $defaultFn du schéma) car il
    // fait partie du chemin de stockage — il doit être connu avant l'écriture
    // du blob, pas seulement après l'insertion de la ligne.
    const documentId = uuidv7();
    const cheminStockage = construireCheminStockage(dto.entiteType, dto.entiteId, documentId);
    // Décision 11 (défaut C2) : position GPS effacée des photos à l'envoi,
    // date de prise de vue conservée ; même taille, pixels inchangés.
    await this.storage.enregistrer(retirerPositionGps(contenu), cheminStockage);

    const insertion = this.db.insert(documents).values({
      updatedBy: this.requestContext.getUtilisateurId(),
      id: documentId,
      entiteType: dto.entiteType,
      entiteId: dto.entiteId,
      categorie: dto.categorie,
      dateExpiration: dto.dateExpiration ?? null,
      nomFichier,
      mimeType,
      tailleOctets,
      cheminStockage,
      etatDesLieuxPieceType: dto.etatDesLieuxPieceType ?? null,
      etatDesLieuxPieceNumero: dto.etatDesLieuxPieceNumero ?? null,
      etatDesLieuxPhase,
      candidatRole: dto.candidatRole ?? null,
      identifiantClient: dto.identifiantClient ?? null
    });
    // Deux envois simultanés du même identifiant client : l'index unique
    // documents_identifiant_client_unique tranche, le perdant rend le
    // document du gagnant (son blob, déjà écrit, reste sans ligne : jamais
    // lu ni listé).
    const [document] =
      dto.identifiantClient !== undefined
        ? await insertion.onConflictDoNothing().returning()
        : await insertion.returning();
    if (!document) {
      const gagnant = dto.identifiantClient !== undefined ? await this.documentDejaEnvoye(dto) : null;
      if (gagnant) {
        return gagnant;
      }
      throw new Error("Échec de l'enregistrement du document");
    }
    return this.versDto(document);
  }

  // Document déjà créé par un envoi portant le même identifiant client pour
  // la même entité. Le même identifiant pour une autre pièce ou une autre
  // catégorie est une erreur du client : conflit, jamais le document d'une
  // autre pièce.
  private async documentDejaEnvoye(dto: CreateDocumentDto) {
    if (dto.identifiantClient === undefined) {
      return null;
    }
    const [existant] = await this.db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.entiteType, dto.entiteType),
          eq(documents.entiteId, dto.entiteId),
          eq(documents.identifiantClient, dto.identifiantClient)
        )
      )
      .limit(1);
    if (!existant) {
      return null;
    }
    const memeContenu =
      existant.categorie === dto.categorie &&
      existant.etatDesLieuxPieceType === (dto.etatDesLieuxPieceType ?? null) &&
      existant.etatDesLieuxPieceNumero === (dto.etatDesLieuxPieceNumero ?? null) &&
      existant.candidatRole === (dto.candidatRole ?? null);
    if (!memeContenu) {
      throw new ConflictException("Cet identifiant client désigne déjà un autre document de cette fiche.");
    }
    return this.versDto(existant);
  }

  // Versioning (docs/backlog.md, dette technique) : crée la nouvelle version
  // chaînée à `documentPrecedentId`, puis archive l'ancienne — dans la même
  // transaction pour ne jamais laisser un état intermédiaire incohérent
  // (nouvelle version créée mais ancienne toujours 'valide', ou l'inverse)
  // si l'une des deux écritures échoue. entiteType/entiteId/le chemin de
  // stockage sont hérités de l'ancienne version, jamais re-saisis. Le blob
  // est écrit sur le storage avant la transaction, même ordre que upload()
  // — le storage n'est de toute façon jamais couvert par une transaction
  // SQL.
  async remplacerDocument(documentPrecedentId: string, dto: RemplacerDocumentDto, fichier: Express.Multer.File) {
    const [ancien] = await this.db.select().from(documents).where(eq(documents.id, documentPrecedentId)).limit(1);
    if (!ancien) {
      throw new NotFoundException("Document à remplacer introuvable");
    }
    // Contrôle d'appartenance AVANT toute écriture (Priorité 2, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19) : réutilise
    // resoudreEntiteIdsOrganisation (Sous-commit 4c), même principe que
    // findById()/telecharger() — sans lui, un documentPrecedentId d'une
    // autre organisation menait à créer une nouvelle version chaînée à un
    // document étranger et à archiver ce dernier. Même message que
    // "n'existe pas". Skip si organisationId absent (hors contexte HTTP).
    // Placé AVANT les refus de catégorie réservée (audit des petites
    // suites, 2026-11-22) : le 409 ci-dessous révélait sinon l'existence et
    // la catégorie d'un document d'une autre organisation.
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const idsValides = await this.organisationResolution.resoudreEntiteIdsOrganisation(ancien.entiteType, organisationId);
      if (!idsValides.includes(ancien.entiteId)) {
        throw new NotFoundException("Document à remplacer introuvable");
      }
    }
    // Même raisonnement que creerDepuisBuffer()/update() : ni remplacer un
    // document réservé existant (signature, docx figé, PDF), ni en créer un
    // nouveau par cette voie (categorie demandée) — ce chemin créerait aussi
    // une nouvelle ligne `documents` dans une de ces catégories en dehors de
    // son service de génération dédié.
    if (CATEGORIES_RESERVEES.includes(ancien.categorie)) {
      throw new ConflictException(`Un document '${ancien.categorie}' ne peut jamais être remplacé.`);
    }
    if (CATEGORIES_RESERVEES.includes(dto.categorie)) {
      throw new BadRequestException(
        `La catégorie '${dto.categorie}' ne peut pas être affectée par cette route : elle est réservée à son service de génération.`
      );
    }
    // Garde l'invariant "une seule version courante non chaînée par chaîne"
    // (docs/data-dictionary.md, section documents) : on ne remplace jamais
    // une version déjà archivée, qu'elle le soit via un remplacement
    // précédent ou via archiver() manuel — dans ce dernier cas, un nouvel
    // upload sans lien de version reste possible via upload(), jamais
    // bloqué par cette garde.
    if (ancien.archivedAt !== null) {
      throw new ConflictException(MESSAGE_VERSION_NON_COURANTE);
    }
    this.verifierPieceValideSelonEntiteType(ancien.entiteType, dto.etatDesLieuxPieceType, dto.etatDesLieuxPieceNumero);

    const documentId = uuidv7();
    const cheminStockage = construireCheminStockage(ancien.entiteType, ancien.entiteId, documentId);
    // Décision 11 (défaut C2) : comme creerDepuisBuffer.
    await this.storage.enregistrer(retirerPositionGps(fichier.buffer), cheminStockage);

    const utilisateurId = this.requestContext.getUtilisateurId();
    return this.db.transaction(async (tx) => {
      // Ancienne version archivée EN PREMIER, avec la condition
      // `archived_at IS NULL` dans l'UPDATE lui-même (compléments du
      // 2026-11-22 soir) : le contrôle `archivedAt !== null` ci-dessus lit
      // la ligne avant l'écriture du fichier sur le stockage ; un archivage
      // manuel ou un second remplacement de la même version passé entre les
      // deux aboutissait sinon à deux versions courantes chaînées à la même
      // ancienne (ou à une version courante chaînée à une version archivée à
      // la main), et réécrivait l'archived_at de l'ancienne. Aucune ligne
      // touchée → même 409, la transaction est annulée (aucune nouvelle
      // version) ; le fichier déjà écrit sur le stockage reste orphelin,
      // comme pour tout échec après cette écriture.
      const [archive] = await mettreAJourFicheNonArchiveeAvecAudit(
        tx,
        documents,
        documentPrecedentId,
        { archivedAt: new Date(), statut: "archive" },
        utilisateurId
      );
      if (!archive) {
        throw new ConflictException(MESSAGE_VERSION_NON_COURANTE);
      }

      const [nouveau] = await tx
        .insert(documents)
        .values({
          updatedBy: this.requestContext.getUtilisateurId(),
          id: documentId,
          entiteType: ancien.entiteType,
          entiteId: ancien.entiteId,
          categorie: dto.categorie,
          dateExpiration: dto.dateExpiration ?? null,
          nomFichier: fichier.originalname,
          mimeType: fichier.mimetype,
          tailleOctets: fichier.size,
          cheminStockage,
          etatDesLieuxPieceType: dto.etatDesLieuxPieceType ?? null,
          etatDesLieuxPieceNumero: dto.etatDesLieuxPieceNumero ?? null,
          candidatRole: ancien.candidatRole,
          documentPrecedentId
        })
        .returning();
      if (!nouveau) {
        throw new Error("Échec de l'enregistrement du nouveau document");
      }

      return this.versDto(nouveau);
    });
  }

  // Scoping (chantier scoping multi-organisation, Commit 4, sous-commit 4c,
  // 2026-09-18) : entiteType est un filtre OPTIONNEL au niveau de l'API
  // (DocumentsListView.tsx, l'écran "Documents" global, l'appelle sans
  // filtre — tous types confondus). Deux sous-chemins, jamais un seul
  // pattern généralisé à tort :
  // - entiteType fourni : résolution du seul chemin correspondant (voir
  //   resoudreEntiteIdsOrganisation ci-dessous), puis IN sur entiteId.
  // - entiteType absent : résolution des 11 chemins séparément, combinés
  //   en OR — (entiteType = X AND entiteId IN idsValidesDeX) pour chaque
  //   X — jamais une jointure unique qui supposerait à tort un chemin
  //   commun à toutes les lignes.
  async findAll(filtres: FindAllDocumentsFiltres) {
    const conditions: SQL[] = [];
    if (filtres.entiteType) {
      conditions.push(eq(documents.entiteType, filtres.entiteType));
    }
    if (filtres.entiteId) {
      conditions.push(eq(documents.entiteId, filtres.entiteId));
    }
    if (filtres.categorie) {
      conditions.push(eq(documents.categorie, filtres.categorie));
    }
    if (filtres.candidatRole) {
      conditions.push(eq(documents.candidatRole, filtres.candidatRole));
    }
    if (!filtres.avecArchives) {
      conditions.push(isNull(documents.archivedAt));
    }
    if (filtres.recherche) {
      conditions.push(ilike(documents.nomFichier, `%${filtres.recherche}%`));
    }

    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      if (filtres.entiteType) {
        const idsValides = await this.organisationResolution.resoudreEntiteIdsOrganisation(filtres.entiteType, organisationId);
        if (idsValides.length === 0) {
          return [];
        }
        conditions.push(inArray(documents.entiteId, idsValides));
      } else {
        const branchesParType = await Promise.all(
          DOCUMENT_ENTITE_TYPES.map(async (type) => {
            const idsValides = await this.organisationResolution.resoudreEntiteIdsOrganisation(type, organisationId);
            return idsValides.length > 0
              ? and(eq(documents.entiteType, type), inArray(documents.entiteId, idsValides))
              : undefined;
          })
        );
        const branches = branchesParType.filter((branche): branche is SQL => branche !== undefined);
        if (branches.length === 0) {
          return [];
        }
        conditions.push(or(...branches) as SQL);
      }
    }

    const lignes = await this.db
      .select()
      .from(documents)
      .where(conditions.length > 0 ? and(...conditions) : undefined);

    const enrichis = lignes.map((ligne) => this.versDto(ligne));
    if (filtres.statut) {
      return enrichis.filter((document) => document.statut === filtres.statut);
    }
    return enrichis;
  }

  // Extrait vers OrganisationResolutionService (audit scoping alertes,
  // 2026-10-03) — partagé avec AlertesService, qui a besoin des mêmes
  // chemins de résolution pour 2 de ses 5 types d'alerte (bail, sinistre).
  // Tous les appels ci-dessous passent désormais par ce service injecté,
  // comportement inchangé.

  // Contrôle d'appartenance (Sous-commit 5d, chantier scoping
  // multi-organisation, 2026-09-18) : réutilise resoudreEntiteIdsOrganisation
  // (Sous-commit 4c), même principe que telecharger() (commit B4) — jamais
  // une deuxième logique de résolution polymorphe. Même message que
  // "n'existe pas", aucune différence observable. Skip si organisationId
  // absent (hors contexte HTTP). Réutilise désormais
  // resoudreDocumentAvecAppartenance() (Priorité 3b, 2026-09-19), partagée
  // avec update()/archiver() ci-dessous. telecharger() et remplacerDocument()
  // gardent leur propre copie inline (établie séparément aux commits
  // B4/Priorité 2), non touchées ici.
  async findById(id: string) {
    const document = await this.resoudreDocumentAvecAppartenance(id);
    return this.versDto(document);
  }

  async update(id: string, dto: UpdateDocumentDto) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3b, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    const existant = await this.resoudreDocumentAvecAppartenance(id);
    exigerNonArchiveePourModifier(existant);
    // Chantier Signatures (2026-10-25) puis chantier PDF étape 4
    // (2026-10-27) : un document de catégorie réservée (signature, docx
    // figé, PDF) est écrit par son propre service métier dans sa propre
    // transaction — jamais un document que le client doit pouvoir
    // reclasser ou dont il doit pouvoir changer la date d'expiration.
    // Refus inconditionnel, quelle que soit la phase signée ou non (ces
    // documents sont immuables dès leur création, pas seulement après
    // coup).
    if (CATEGORIES_RESERVEES.includes(existant.categorie)) {
      throw new ConflictException(`Un document '${existant.categorie}' ne peut jamais être modifié.`);
    }
    // Même raisonnement que creerDepuisBuffer() : un document existant ne
    // peut pas non plus être RECLASSÉ dans une catégorie réservée par cette
    // route — produirait un document qui ressemble à l'original sans
    // jamais être couvert par son mécanisme de génération dédié.
    if (dto.categorie !== undefined && CATEGORIES_RESERVEES.includes(dto.categorie)) {
      throw new BadRequestException(
        `La catégorie '${dto.categorie}' ne peut pas être affectée par cette route : elle est réservée à son service de génération.`
      );
    }

    const document = await modifierFiche(
      this.db,
      documents,
      id,
      { categorie: dto.categorie, dateExpiration: dto.dateExpiration },
      this.requestContext.getUtilisateurId(),
      "Document introuvable"
    );
    // mettreAJourAvecAudit est générique sur T extends TableAvecAudit : son
    // type de retour inféré élargit les colonnes propres à `documents`
    // (au-delà d'id/version/updatedAt/updatedBy) — la ligne existe bel et
    // bien avec sa forme complète (WHERE id = ... vient de matcher), ce cast
    // ne fait que rétablir un type déjà correct à l'exécution.
    return this.versDto(document as DocumentRow);
  }

  async archiver(id: string) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3b, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    const existant = await this.resoudreDocumentAvecAppartenance(id);
    exigerNonArchiveePourArchiver(existant);
    // Même règle que update() ci-dessus : un document de catégorie
    // réservée (signature, docx figé, PDF) n'est jamais archivable par la
    // route générique, inconditionnellement.
    if (CATEGORIES_RESERVEES.includes(existant.categorie)) {
      // Libellé lisible plutôt que le nom technique de la catégorie
      // (chantier archivage, décision 4 du 2026-11-12) : ce message
      // s'affiche tel quel dans la confirmation du desktop.
      throw new ConflictException(
        `${LIBELLES_CATEGORIES_RESERVEES[existant.categorie] ?? "Ce document"} fait partie de l'état des lieux et ne peut pas être archivé : il est conservé comme preuve.`
      );
    }
    // Verrou de signature (chantier Signatures, 2026-10-25) : une photo de
    // la phase entrée ne peut plus être archivée une fois l'entrée signée,
    // aucune ne peut plus l'être une fois la sortie signée.
    if (existant.entiteType === "etat_des_lieux") {
      await verifierArchivagePhotoAutorise(this.db, existant.entiteId, existant.etatDesLieuxPhase);
    }

    const document = await archiverFiche(
      this.db,
      documents,
      id,
      { statut: "archive" },
      this.requestContext.getUtilisateurId(),
      "Document introuvable"
    );
    return this.versDto(document as DocumentRow);
  }

  // Contrôle d'appartenance partagé (Sous-commit 5d pour findById(), étendu
  // en Priorité 3b/Catégorie C à update()/archiver() — 2026-09-19). Même
  // message que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP).
  private async resoudreDocumentAvecAppartenance(id: string): Promise<DocumentRow> {
    const [document] = await this.db.select().from(documents).where(eq(documents.id, id)).limit(1);
    if (!document) {
      throw new NotFoundException("Document introuvable");
    }
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const idsValides = await this.organisationResolution.resoudreEntiteIdsOrganisation(document.entiteType, organisationId);
      if (!idsValides.includes(document.entiteId)) {
        throw new NotFoundException("Document introuvable");
      }
    }
    return document;
  }

  // Seul point de déchiffrement du contenu d'un document — chaque appel
  // consigne un accès à un document sensible dans journal_audit (CLAUDE.md,
  // même mécanisme que l'IBAN/BIC, AuditService.logAccesDocumentSensible).
  async telecharger(id: string): Promise<{ contenu: Buffer; document: DocumentRow }> {
    const [document] = await this.db.select().from(documents).where(eq(documents.id, id)).limit(1);
    if (!document) {
      throw new NotFoundException("Document introuvable");
    }
    // Contrôle d'appartenance (Commit B4, chantier scoping multi-organisation,
    // 2026-09-18) : réutilise resoudreEntiteIdsOrganisation (Sous-commit 4c)
    // plutôt que de dupliquer les 11 chemins de résolution — même message
    // que le document inexistant ci-dessus, avant tout déchiffrement.
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const idsValides = await this.organisationResolution.resoudreEntiteIdsOrganisation(document.entiteType, organisationId);
      if (!idsValides.includes(document.entiteId)) {
        throw new NotFoundException("Document introuvable");
      }
    }
    const contenu = await this.storage.lire(document.cheminStockage);
    const utilisateurId = this.requestContext.getUtilisateurId();
    if (utilisateurId) {
      await this.auditService.logAccesDocumentSensible({ entiteId: document.id, utilisateurId });
    }
    return { contenu, document };
  }

  // Projection explicite plutôt qu'un spread de la ligne brute :
  // chemin_stockage (clé interne de stockage, disque ou bucket selon
  // DocumentStorageService) ne doit jamais atteindre le frontend — un
  // spread laisserait passer silencieusement tout futur champ interne
  // ajouté à la table, sans qu'on ait à y repenser ici.
  private versDto(document: DocumentRow) {
    const dateReference = dateDuJourParis();
    return {
      id: document.id,
      createdAt: document.createdAt,
      updatedAt: document.updatedAt,
      updatedBy: document.updatedBy,
      version: document.version,
      archivedAt: document.archivedAt,
      entiteType: document.entiteType,
      entiteId: document.entiteId,
      categorie: document.categorie,
      dateExpiration: document.dateExpiration,
      nomFichier: document.nomFichier,
      mimeType: document.mimeType,
      tailleOctets: document.tailleOctets,
      etatDesLieuxPieceType: document.etatDesLieuxPieceType,
      etatDesLieuxPieceNumero: document.etatDesLieuxPieceNumero,
      etatDesLieuxPhase: document.etatDesLieuxPhase,
      candidatRole: document.candidatRole,
      documentPrecedentId: document.documentPrecedentId,
      statut: calculerStatutDocument(document.dateExpiration, document.archivedAt !== null, dateReference)
    };
  }

  // Partagé entre upload() et remplacerDocument() : etatDesLieuxPieceType/
  // Numero n'ont de sens que pour entiteType = 'etat_des_lieux' (voir
  // docs/data-dictionary.md, section documents).
  private verifierPieceValideSelonEntiteType(
    entiteType: DocumentEntiteType,
    etatDesLieuxPieceType: string | undefined,
    etatDesLieuxPieceNumero: number | undefined
  ): void {
    if ((etatDesLieuxPieceType || etatDesLieuxPieceNumero !== undefined) && entiteType !== "etat_des_lieux") {
      throw new BadRequestException(
        "etatDesLieuxPieceType/etatDesLieuxPieceNumero ne sont valables que pour entiteType 'etat_des_lieux'."
      );
    }
  }

  // Distingue un document du candidat de celui de son garant (extension
  // checklist candidat, 2026-09-15) — obligatoire pour entiteType =
  // 'candidat' (sinon impossible de savoir à qui il appartient), interdit
  // pour les 6 autres entiteType (voir packages/db/src/schema/documents.ts).
  private verifierCandidatRoleSelonEntiteType(
    entiteType: DocumentEntiteType,
    candidatRole: DocumentCandidatRole | undefined
  ): void {
    if (entiteType === "candidat" && !candidatRole) {
      throw new BadRequestException("candidatRole est obligatoire pour entiteType 'candidat'.");
    }
    if (candidatRole && entiteType !== "candidat") {
      throw new BadRequestException("candidatRole n'est valable que pour entiteType 'candidat'.");
    }
  }

  // Chantier signatures (2026-10-25) : distingue une photo prise à la
  // visite d'entrée de celle prise à la sortie (voir
  // docs/data-dictionary.md, section documents, et
  // etat-des-lieux-signature.ts). Jamais transmis par le client — déduit
  // de resoudrePhaseEtatDesLieuxCourante (source de vérité unique,
  // partagée avec le futur verrou), JAMAIS de date_entree/date_sortie :
  // ces dates peuvent être posées sans aucune signature (bouton
  // "Terminer" du parcours mobile avant ce chantier, correction manuelle
  // côté desktop, état des lieux papier ressaisi après coup) — seule
  // l'existence d'une signature bailleur fait foi. `null` pour les 10
  // autres entiteType, où la notion de phase n'a pas de sens.
  private async resoudrePhaseEtatDesLieuxPourUpload(
    entiteType: DocumentEntiteType,
    entiteId: string
  ): Promise<"entree" | "sortie" | null> {
    if (entiteType !== "etat_des_lieux") {
      return null;
    }
    return resoudrePhaseEtatDesLieuxCourante(this.db, entiteId);
  }

  // Le lien polymorphe n'a pas de contrainte de clé étrangère possible
  // (5 tables cibles) : cette vérification applicative en tient lieu.
  //
  // Contrôle d'appartenance (Priorité E5, chantier scoping
  // multi-organisation, Catégorie E, 2026-09-19) : ne vérifiait jusqu'ici
  // que l'existence — un entiteId d'une autre organisation menait à écrire
  // le blob chiffré sur disque PUIS à insérer une ligne documents rattachée
  // à cette entité étrangère (potentiellement une pièce d'identité, un
  // RIB), visible dans le dossier de l'organisation propriétaire réelle.
  // Réutilise resoudreEntiteIdsOrganisation() (Sous-commit 4c), même
  // principe que remplacerDocument() ci-dessus : existence d'abord (pour
  // conserver le comportement hors-contexte-HTTP existant), puis
  // appartenance via idsValides.includes(entiteId) si organisationId
  // présent. Seul appelant interne : creerDepuisBuffer() (donc upload() ET,
  // par ricochet, MessagesCommunicationService.classerDansDocuments() —
  // ferme le volet signalé en Priorité 2/3a et jamais corrigé depuis, sans
  // aucun changement dans messages-communication.service.ts). Même message
  // que "n'existe pas" dans les deux cas, aucune différence observable.
  private async verifierEntiteExiste(entiteType: DocumentEntiteType, entiteId: string): Promise<void> {
    const [ligne] = await (() => {
      switch (entiteType) {
        case "sci":
          return this.db.select({ id: scis.id }).from(scis).where(eq(scis.id, entiteId)).limit(1);
        case "immeuble":
          return this.db
            .select({ id: immeublesLegacy.id })
            .from(immeublesLegacy)
            .where(eq(immeublesLegacy.id, entiteId))
            .limit(1);
        case "appartement":
          return this.db
            .select({ id: appartements.id })
            .from(appartements)
            .where(eq(appartements.id, entiteId))
            .limit(1);
        case "locataire":
          return this.db
            .select({ id: locataires.id })
            .from(locataires)
            .where(eq(locataires.id, entiteId))
            .limit(1);
        case "bail":
          return this.db.select({ id: baux.id }).from(baux).where(eq(baux.id, entiteId)).limit(1);
        case "etat_des_lieux":
          return this.db
            .select({ id: etatsDesLieux.id })
            .from(etatsDesLieux)
            .where(eq(etatsDesLieux.id, entiteId))
            .limit(1);
        case "garant":
          return this.db.select({ id: garants.id }).from(garants).where(eq(garants.id, entiteId)).limit(1);
        // Migration bien (2026-08-26, docs/backlog.md) : sans ce cas, aucun
        // document ne peut se rattacher à un bien non-immeuble (maison,
        // parking, bureau, local_commercial), ni à un immeuble créé après
        // cette date via BienService — 'immeuble' ci-dessus reste réservé
        // aux documents déjà rattachés à une ligne immeubles existante.
        case "bien":
          return this.db.select({ id: bien.id }).from(bien).where(eq(bien.id, entiteId)).limit(1);
        // Module Charges et fiscalité, Étape 1 (2026-09-06, docs/backlog.md) :
        // permet de rattacher un document à une dépense — aucun flux
        // d'upload réel n'existe encore pour ce cas.
        case "depense":
          return this.db.select({ id: depense.id }).from(depense).where(eq(depense.id, entiteId)).limit(1);
        // Module Calendrier/Candidats (2026-09-15) : pièces jointes d'un
        // candidat locataire.
        case "candidat":
          return this.db.select({ id: candidat.id }).from(candidat).where(eq(candidat.id, entiteId)).limit(1);
        // Module Suivi sinistre et assurance (2026-09-16) : photos, rapport
        // d'expertise, courriers assureur.
        case "sinistre":
          return this.db.select({ id: sinistre.id }).from(sinistre).where(eq(sinistre.id, entiteId)).limit(1);
      }
    })();
    if (!ligne) {
      throw new NotFoundException(
        `Aucune entité de type '${entiteType}' avec l'id fourni : impossible d'y rattacher un document.`
      );
    }
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const idsValides = await this.organisationResolution.resoudreEntiteIdsOrganisation(entiteType, organisationId);
      if (!idsValides.includes(entiteId)) {
        throw new NotFoundException(
          `Aucune entité de type '${entiteType}' avec l'id fourni : impossible d'y rattacher un document.`
        );
      }
    }
  }
}
