import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { calculerMontantRecuTotal, formaterMontantChiffres, MOTIF_PROVISION_IMMEUBLE_COLLECTIF, montantEnCentimes } from "core";
import { appartements, bailSortie, baux, bien, paiements, remboursements, versements, type Database } from "db";
import { and, eq, isNull } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { AuditService } from "../audit/audit.service";
import { archiverFiche } from "../common/fiche-archivee";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { DocumentStorageService } from "../storage/document-storage.service";
import type { CreateRemboursementDto } from "./dto/create-remboursement.dto";
import { construireCheminPieceJustificative } from "./storage/construire-chemin-piece-justificative";
import { retirerPositionGps } from "../documents/retirer-position-gps";

type RemboursementRow = typeof remboursements.$inferSelect;

// Commit 3b des petites suites (compléments du 2026-11-22 soir) : aucun
// remboursement rattaché à une échéance archivée. Un bail archivé, lui,
// reste accepté (un bail ne se désarchive jamais : son dépôt de garantie
// doit pouvoir être restitué).
const MESSAGE_ECHEANCE_ARCHIVEE = "Cette échéance est archivée : aucun remboursement ne peut y être rattaché.";

@Injectable()
export class RemboursementsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly storage: DocumentStorageService,
    private readonly auditService: AuditService,
    private readonly requestContext: RequestContextService
  ) {}

  // remboursements n'a pas de colonne organisationId directe : le scoping
  // passe par une triple jointure remboursements -> baux -> appartements ->
  // bien (bien.organisationId), même profondeur que PaiementsService.
  async findAll(bailId?: string) {
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const conditions = [
        eq(bien.organisationId, organisationId),
        ...(bailId ? [eq(remboursements.bailId, bailId)] : [])
      ];
      const rows = await this.db
        .select({ remboursement: remboursements })
        .from(remboursements)
        .innerJoin(baux, eq(baux.id, remboursements.bailId))
        .innerJoin(appartements, eq(appartements.id, baux.appartementId))
        .innerJoin(bien, eq(bien.id, appartements.bienId))
        .where(and(...conditions));
      return rows.map((row) => this.versDto(row.remboursement));
    }
    const lignes = bailId
      ? await this.db.select().from(remboursements).where(eq(remboursements.bailId, bailId))
      : await this.db.select().from(remboursements);
    return lignes.map((remboursement) => this.versDto(remboursement));
  }

  // Toujours un acte humain explicite (docs/data-dictionary.md, section
  // "versements & remboursements") : ni resilier() ni aucun autre service
  // ne crée de remboursement seul. Si paiementId est renseigné, valide que
  // la somme des remboursements déjà actifs pour ce paiement + celui-ci ne
  // dépasse JAMAIS le montant réellement reçu sur ce paiement (versements
  // actifs) — rejet strict (ConflictException), sans exception, décision
  // tranchée avec l'utilisateur avant tout code.
  async create(dto: CreateRemboursementDto, fichier?: Express.Multer.File) {
    // Vérifié avant toute écriture de fichier (même raison que
    // DocumentsService.upload() -> verifierEntiteExiste()) : sans ce garde,
    // un bailId invalide laissait storage.enregistrer() écrire un blob
    // chiffré orphelin avant que l'insert échoue sur la contrainte FK
    // (financial-logic-reviewer, 2026-08-24).
    //
    // Contrôle d'appartenance sur dto.bailId (Priorité E3, chantier scoping
    // multi-organisation, Catégorie E, 2026-09-19) : n'était vérifié que
    // pour son existence — sans colonne organisationId propre sur
    // remboursements, un bailId d'une autre organisation faisait apparaître
    // le remboursement créé directement dans le dossier de l'organisation
    // propriétaire réelle du bail. Même chaîne de jointure que findAll()
    // ci-dessus. Skip si organisationId absent (hors contexte HTTP). Même
    // message "Bail introuvable" pour id inexistant et id d'une autre
    // organisation.
    const organisationId = this.requestContext.getOrganisationId();
    const [bail] = await this.db
      .select({ id: baux.id })
      .from(baux)
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(and(eq(baux.id, dto.bailId), ...(organisationId ? [eq(bien.organisationId, organisationId)] : [])))
      .limit(1);
    if (!bail) {
      throw new NotFoundException("Bail introuvable");
    }

    // Trop-perçu à 0 € (petites suites, compléments de la décision 3,
    // 2026-11-22) : le DTO accepte 0 pour montantRembourse parce qu'une
    // retenue totale sur le dépôt de garantie est légitime (motif et
    // justificatif exigés plus bas) ; un remboursement de trop-perçu, lui,
    // est strictement positif. Refus après le contrôle d'appartenance
    // (même 404 qu'avant pour un bail étranger) et avant toute lecture du
    // paiement ou écriture de pièce jointe.
    if (dto.type === "trop_percu" && montantEnCentimes(dto.montantRembourse) === 0) {
      throw new BadRequestException(
        "Montant invalide pour « montant remboursé » : un remboursement de trop-perçu doit être supérieur à 0 €. Un montant remboursé de 0 € n'est possible que pour une retenue totale sur le dépôt de garantie."
      );
    }

    if (dto.paiementId) {
      // Même contrôle d'appartenance que pour dto.bailId ci-dessus, même
      // raison (Priorité E3).
      const [paiement] = await this.db
        .select({ id: paiements.id, bailId: paiements.bailId, archivedAt: paiements.archivedAt })
        .from(paiements)
        .innerJoin(baux, eq(baux.id, paiements.bailId))
        .innerJoin(appartements, eq(appartements.id, baux.appartementId))
        .innerJoin(bien, eq(bien.id, appartements.bienId))
        .where(and(eq(paiements.id, dto.paiementId), ...(organisationId ? [eq(bien.organisationId, organisationId)] : [])))
        .limit(1);
      if (!paiement) {
        throw new NotFoundException("Paiement introuvable");
      }

      // Cohérence bailId/paiementId (correctif, chantier scoping
      // multi-organisation, signalé sans être corrigé à la Priorité E3,
      // 2026-09-22) : un paiementId d'un autre bail de la MÊME organisation
      // passait jusqu'ici la vérification d'appartenance ci-dessus (les
      // deux baux appartiennent bien à organisationId), et le plafond de
      // remboursement (montantRecu ci-dessous) était alors calculé sur les
      // versements de ce paiement étranger plutôt que sur ceux du bail
      // réellement remboursé. Ni "introuvable" ni "d'une autre
      // organisation" : les deux id sont individuellement valides, c'est
      // leur combinaison qui est incohérente — BadRequestException, jamais
      // NotFoundException, avant tout calcul de plafond.
      if (paiement.bailId !== dto.bailId) {
        throw new BadRequestException(
          "Ce paiement n'appartient pas au bail indiqué — vérifiez dto.paiementId et dto.bailId."
        );
      }

      // Échéance archivée : refus (409) après les 404/400 ci-dessus, avant
      // le calcul du plafond et toute écriture de pièce jointe. Revérifié
      // sous le verrou du bail au moment de l'insertion (plus bas).
      if (paiement.archivedAt) {
        throw new ConflictException(MESSAGE_ECHEANCE_ARCHIVEE);
      }

      // Contrôle anticipé (avant l'écriture de la pièce jointe), refait sous
      // le verrou du bail au moment de l'insertion (plus bas).
      await this.verifierPlafondRemboursement(this.db, dto.paiementId, dto.montantRembourse);
    }
    // Plafond au niveau du bail, avec ou sans échéance liée (décision 3 du
    // 2026-12-14, étendue aux remboursements liés par la décision 16 du
    // 2026-12-17). Contrôle anticipé, refait sous le verrou du bail.
    await this.verifierPlafondRemboursementBail(this.db, dto.bailId, dto.montantRembourse);

    // Motif de retenue + pièce jointe (docs/backlog.md, motif de retenue
    // dépôt de garantie) : requis ensemble uniquement pour une retenue
    // réelle sur dépôt de garantie, toujours absents sinon — décision
    // tranchée avec l'utilisateur avant tout code, aucune exception.
    const retenueReelle =
      dto.type === "depot_garantie" && montantEnCentimes(dto.montantRembourse) < montantEnCentimes(dto.montantOrigine);
    if (retenueReelle && (!dto.motifRetenue || !fichier)) {
      throw new BadRequestException(
        "Un motif de retenue et un justificatif sont requis lorsque le montant remboursé est inférieur au montant reçu."
      );
    }
    if (!retenueReelle && (dto.motifRetenue || fichier)) {
      throw new BadRequestException(
        "Motif de retenue et justificatif ne sont valables que pour un remboursement de dépôt de garantie avec retenue (montant remboursé inférieur au montant reçu)."
      );
    }

    // Motif « provision immeuble collectif » (petites suites, commit 11,
    // décision 11.9) : contrôle anticipé (avant l'écriture de la pièce
    // jointe), refait sous le verrou du bail au moment de l'insertion.
    await this.verifierRetenueProvision(this.db, dto);

    let pieceJustificative: {
      chemin: string;
      nomFichier: string;
      mimeType: string;
      tailleOctets: number;
    } | null = null;
    const remboursementId = uuidv7();
    if (retenueReelle && fichier) {
      const chemin = construireCheminPieceJustificative(remboursementId);
      // Décision 11 (défaut C2) : une photo de justificatif perd sa position
      // GPS à l'envoi, comme un document.
      await this.storage.enregistrer(retirerPositionGps(fichier.buffer), chemin, { chiffrer: true });
      pieceJustificative = {
        chemin,
        nomFichier: fichier.originalname,
        mimeType: fichier.mimetype,
        tailleOctets: fichier.size
      };
    }

    // Insertion sous le verrou du bail, comme la résiliation, le préavis et
    // l'archivage manuel d'une échéance (PaiementsService) : l'échéance liée
    // est relue après eux ; archivée entre-temps → même 409, rien n'est
    // inséré (la pièce jointe déjà écrite reste orpheline, comme pour tout
    // échec après son écriture).
    return this.db.transaction(async (tx) => {
      await tx.select({ id: baux.id }).from(baux).where(eq(baux.id, dto.bailId)).for("update");
      if (dto.paiementId) {
        const [echeance] = await tx
          .select({ archivedAt: paiements.archivedAt })
          .from(paiements)
          .where(eq(paiements.id, dto.paiementId))
          .limit(1);
        if (!echeance) {
          throw new NotFoundException("Paiement introuvable");
        }
        if (echeance.archivedAt) {
          throw new ConflictException(MESSAGE_ECHEANCE_ARCHIVEE);
        }
        // Plafond recalculé sous le verrou (commit 3b, revue
        // financial-logic-reviewer) : deux créations simultanées sur la même
        // échéance passaient sinon toutes les deux le contrôle anticipé et
        // dépassaient ensemble le montant reçu. Sérialisées par le verrou,
        // la seconde voit le remboursement de la première.
        await this.verifierPlafondRemboursement(tx, dto.paiementId, dto.montantRembourse);
      }
      // Même raison que ci-dessus, au niveau du bail : deux remboursements
      // créés en même temps sur le même bail sont sérialisés par le verrou ;
      // le second voit le premier.
      await this.verifierPlafondRemboursementBail(tx, dto.bailId, dto.montantRembourse);
      await this.verifierRetenueProvision(tx, dto);

      const [remboursement] = await tx
        .insert(remboursements)
        .values({
          updatedBy: this.requestContext.getUtilisateurId(),
          id: remboursementId,
          bailId: dto.bailId,
          paiementId: dto.paiementId ?? null,
          type: dto.type,
          montantOrigine: dto.montantOrigine,
          montantRembourse: dto.montantRembourse,
          commentaire: dto.commentaire ?? null,
          dateRemboursement: dto.dateRemboursement,
          mode: dto.mode,
          motifRetenue: dto.motifRetenue ?? null,
          pieceJustificativeChemin: pieceJustificative?.chemin ?? null,
          pieceJustificativeNomFichier: pieceJustificative?.nomFichier ?? null,
          pieceJustificativeMimeType: pieceJustificative?.mimeType ?? null,
          pieceJustificativeTailleOctets: pieceJustificative?.tailleOctets ?? null
        })
        .returning();
      if (!remboursement) {
        throw new Error("Échec de la création du remboursement");
      }
      return this.versDto(remboursement);
    });
  }

  // Plafond « total remboursé ≤ reçu » sur une échéance (versements et
  // remboursements actifs), rejet strict (ConflictException) — décision
  // tranchée avec l'utilisateur, voir create().
  private async verifierPlafondRemboursement(
    executeur: Pick<Database, "select">,
    paiementId: string,
    montantRembourse: string
  ): Promise<void> {
    const versementsActifs = await executeur
      .select()
      .from(versements)
      .where(and(eq(versements.paiementId, paiementId), isNull(versements.archivedAt)));
    const montantRecu = calculerMontantRecuTotal(versementsActifs);

    const remboursementsExistants = await executeur
      .select()
      .from(remboursements)
      .where(and(eq(remboursements.paiementId, paiementId), isNull(remboursements.archivedAt)));
    const centimesDejaRembourses = remboursementsExistants.reduce(
      (total, r) => total + montantEnCentimes(r.montantRembourse),
      0
    );

    if (centimesDejaRembourses + montantEnCentimes(montantRembourse) > montantEnCentimes(montantRecu)) {
      throw new ConflictException(
        "Le total des remboursements ne peut pas dépasser le montant réellement reçu sur ce paiement."
      );
    }
  }

  // Plafond d'un remboursement au niveau du bail (décision 3 de Jimmy,
  // 2026-12-14, défaut D3 de l'audit ; étendu par la décision 16 du
  // 2026-12-17 aux remboursements liés à une échéance, contrôlés en plus
  // sur leur échéance ci-dessus) : total reçu sur le bail
  // (versements actifs de toutes ses échéances, dépôt de garantie compris)
  // moins le total déjà remboursé sur le bail (remboursements actifs, avec
  // ou sans échéance liée). Rejet strict (409), comme le plafond par
  // échéance.
  private async verifierPlafondRemboursementBail(
    executeur: Pick<Database, "select">,
    bailId: string,
    montantRembourse: string
  ): Promise<void> {
    const versementsActifs = await executeur
      .select({ montant: versements.montant, archivedAt: versements.archivedAt })
      .from(versements)
      .innerJoin(paiements, eq(paiements.id, versements.paiementId))
      .where(and(eq(paiements.bailId, bailId), isNull(versements.archivedAt)));
    const centimesRecus = montantEnCentimes(calculerMontantRecuTotal(versementsActifs));

    const remboursementsActifs = await executeur
      .select({ montantRembourse: remboursements.montantRembourse })
      .from(remboursements)
      .where(and(eq(remboursements.bailId, bailId), isNull(remboursements.archivedAt)));
    const centimesDejaRembourses = remboursementsActifs.reduce(
      (total, r) => total + montantEnCentimes(r.montantRembourse),
      0
    );

    if (centimesDejaRembourses + montantEnCentimes(montantRembourse) > centimesRecus) {
      throw new ConflictException(
        `Le total des remboursements de ce bail ne peut pas dépasser le total réellement reçu sur le bail (reçu : ${formaterMontantChiffres(centimesRecus)} € ; déjà remboursé : ${formaterMontantChiffres(centimesDejaRembourses)} €).`
      );
    }
  }

  // Retenue « provision immeuble collectif » : la provision doit d'abord
  // être enregistrée dans la sortie du locataire (409 sinon, état du bail),
  // et la retenue lui être égale (400 sinon) — sans quoi la situation de
  // restitution (packages/core, reglementsDepuisRemboursements) compterait
  // un principal et un solde faux.
  private async verifierRetenueProvision(executeur: Pick<Database, "select">, dto: CreateRemboursementDto): Promise<void> {
    if (dto.motifRetenue !== MOTIF_PROVISION_IMMEUBLE_COLLECTIF) {
      return;
    }
    const [sortie] = await executeur
      .select({ provisionConservee: bailSortie.provisionConservee })
      .from(bailSortie)
      .where(and(eq(bailSortie.bailId, dto.bailId), isNull(bailSortie.archivedAt)))
      .limit(1);
    const provision = sortie?.provisionConservee ? montantEnCentimes(sortie.provisionConservee) : 0;
    if (provision === 0) {
      throw new ConflictException(
        "Aucune provision n'est enregistrée dans la sortie du locataire de ce bail : enregistrez-la d'abord (fiche du bail, « Sortie du locataire »)."
      );
    }
    const retenue = montantEnCentimes(dto.montantOrigine) - montantEnCentimes(dto.montantRembourse);
    if (retenue !== provision) {
      throw new BadRequestException(
        `La retenue « provision immeuble collectif » (${formaterMontantChiffres(retenue)} €) doit être égale à la provision enregistrée dans la sortie du locataire (${formaterMontantChiffres(provision)} €).`
      );
    }
  }

  async archive(id: string) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3b, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19) : réutilise
    // verifierAppartenanceRemboursement() (Commit B5), déjà partagée avec
    // telechargerPieceJustificative().
    await this.verifierAppartenanceRemboursement(id, "Remboursement introuvable");

    // Déjà archivé : 409 « Déjà archivé le … », sans écriture (petites
    // suites, décision 4 du 2026-11-22). verifierAppartenanceRemboursement
    // ne renvoie pas la ligne : le refus vient de la condition
    // `archived_at IS NULL` de l'UPDATE (archiverFiche), qui couvre aussi
    // deux archivages simultanés.
    const remboursement = await archiverFiche(
      this.db,
      remboursements,
      id,
      {},
      this.requestContext.getUtilisateurId(),
      "Remboursement introuvable"
    );
    return this.versDto(remboursement as RemboursementRow);
  }

  // Seul point de déchiffrement de la pièce justificative — même mécanisme
  // d'audit que DocumentsService.telecharger() : donnée personnelle
  // sensible (photo de dégradation, devis...), chaque accès est consigné.
  async telechargerPieceJustificative(
    id: string
  ): Promise<{ contenu: Buffer; nomFichier: string; mimeType: string }> {
    const [remboursement] = await this.db.select().from(remboursements).where(eq(remboursements.id, id)).limit(1);
    if (!remboursement || !remboursement.pieceJustificativeChemin) {
      throw new NotFoundException("Pièce justificative introuvable");
    }
    await this.verifierAppartenanceRemboursement(remboursement.id, "Pièce justificative introuvable");
    const contenu = await this.storage.lire(remboursement.pieceJustificativeChemin, { chiffrer: true });
    const utilisateurId = this.requestContext.getUtilisateurId();
    if (utilisateurId) {
      await this.auditService.logAccesDonneeSensible({
        entiteType: "remboursement_piece_justificative",
        entiteId: remboursement.id,
        utilisateurId
      });
    }
    return {
      contenu,
      nomFichier: remboursement.pieceJustificativeNomFichier ?? "piece-justificative",
      mimeType: remboursement.pieceJustificativeMimeType ?? "application/octet-stream"
    };
  }

  // Contrôle d'appartenance (Commit B5, chantier scoping multi-organisation,
  // 2026-09-18) : même chemin de jointure que findAll() (remboursements ->
  // baux -> appartements -> bien). `message` paramétré (Priorité 3b,
  // 2026-09-19) : telechargerPieceJustificative() a besoin de "Pièce
  // justificative introuvable" (même message que son propre garde sur
  // pieceJustificativeChemin absent, juste au-dessus), archive() a besoin de
  // "Remboursement introuvable" (même message que le `!remboursement`
  // ci-dessous, atteint hors contexte HTTP) — dans les deux cas, jamais de
  // distinction observable entre "introuvable" et "d'une autre organisation".
  private async verifierAppartenanceRemboursement(remboursementId: string, message: string): Promise<void> {
    const organisationId = this.requestContext.getOrganisationId();
    if (!organisationId) {
      return;
    }
    const [ligne] = await this.db
      .select({ id: remboursements.id })
      .from(remboursements)
      .innerJoin(baux, eq(baux.id, remboursements.bailId))
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(and(eq(remboursements.id, remboursementId), eq(bien.organisationId, organisationId)))
      .limit(1);
    if (!ligne) {
      throw new NotFoundException(message);
    }
  }

  // commentaire est exclu du Sync Stream remboursements (texte libre non
  // maîtrisé, réplication locale non chiffrée) mais reste légitimement
  // exposé ici : affiché dans BailTabs.tsx (app desktop authentifiée) —
  // deux décisions distinctes, confirmé avec l'utilisateur.
  // pieceJustificativeChemin (clé de stockage interne) n'est en revanche
  // jamais exposé, ici ni dans le Sync Stream — même règle que
  // documents.cheminStockage.
  private versDto(remboursement: RemboursementRow) {
    return {
      id: remboursement.id,
      createdAt: remboursement.createdAt,
      updatedAt: remboursement.updatedAt,
      updatedBy: remboursement.updatedBy,
      version: remboursement.version,
      archivedAt: remboursement.archivedAt,
      bailId: remboursement.bailId,
      paiementId: remboursement.paiementId,
      type: remboursement.type,
      montantOrigine: remboursement.montantOrigine,
      montantRembourse: remboursement.montantRembourse,
      commentaire: remboursement.commentaire,
      dateRemboursement: remboursement.dateRemboursement,
      mode: remboursement.mode,
      motifRetenue: remboursement.motifRetenue,
      pieceJustificativeNomFichier: remboursement.pieceJustificativeNomFichier,
      pieceJustificativeMimeType: remboursement.pieceJustificativeMimeType,
      pieceJustificativeTailleOctets: remboursement.pieceJustificativeTailleOctets
    };
  }
}
