import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { nomCompletProprietaire, type AdressePostale } from "core";
import {
  appartements,
  baux,
  bien,
  bienImmeubleDetail,
  mettreAJourAvecAudit,
  organisationSci,
  proprietaire,
  scis,
  type Database
} from "db";
import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { messageAppartementsNonArchives, messageBauxActifsBien } from "../common/refus-archivage-parent";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { UsersService } from "../users/users.service";
import type { CreateBienDto } from "./dto/create-bien.dto";
import type { UpdateBienDto } from "./dto/update-bien.dto";
import { archiverFiche, exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier, modifierFiche } from "../common/fiche-archivee";
import {
  desarchiverFiche,
  exigerArchiveePourDesarchiver,
  exigerParentNonArchive,
  messageProprietaireArchive,
  messageSciArchivee,
  tracerDesarchivage
} from "../common/desarchivage";

type BienRow = typeof bien.$inferSelect;
type BienImmeubleDetailRow = typeof bienImmeubleDetail.$inferSelect;
type ProprietaireRow = typeof proprietaire.$inferSelect;

// Bailleur d'un bien tel qu'imprimé sur les documents : siège de la SCI ou
// adresse de la fiche propriétaire.
export interface Bailleur {
  nom: string;
  adresse: AdressePostale;
  telephone: string | null;
}

@Injectable()
export class BienService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly usersService: UsersService,
    private readonly requestContext: RequestContextService
  ) {}

  async create(userId: string, dto: CreateBienDto) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new NotFoundException("Utilisateur introuvable");
    }

    // Même contraintes que bien_sci_id_coherent / bien_nom_requis_si_immeuble
    // en base (packages/db/src/schema/bien.ts) — vérifiées ici pour un
    // message d'erreur clair avant d'atteindre la contrainte SQL.
    if (dto.proprietaireType === "sci" && !dto.sciId) {
      throw new BadRequestException("sciId est requis lorsque proprietaireType vaut 'sci'.");
    }
    if (dto.proprietaireType === "sci" && dto.nomProprietaire) {
      throw new BadRequestException("nomProprietaire doit être absent lorsque proprietaireType vaut 'sci'.");
    }
    if (dto.proprietaireType === "personne_physique" && dto.sciId) {
      throw new BadRequestException("sciId doit être absent lorsque proprietaireType vaut 'personne_physique'.");
    }
    if (dto.proprietaireType === "sci" && dto.proprietaireId) {
      throw new BadRequestException("proprietaireId doit être absent lorsque proprietaireType vaut 'sci'.");
    }
    if (dto.proprietaireType === "personne_physique" && !dto.proprietaireId && !dto.nomProprietaire?.trim()) {
      throw new BadRequestException("proprietaireId est requis lorsque proprietaireType vaut 'personne_physique'.");
    }
    if (dto.proprietaireId && dto.nomProprietaire) {
      throw new BadRequestException("proprietaireId et nomProprietaire ne peuvent pas être fournis ensemble.");
    }
    if (dto.type === "immeuble" && !dto.nom) {
      throw new BadRequestException("nom est requis pour un bien de type 'immeuble'.");
    }

    // Contrôle d'appartenance sur dto.sciId (Priorité E2, chantier scoping
    // multi-organisation, Catégorie E, 2026-09-19) : jusqu'ici inséré sans
    // aucun contrôle, même pas d'existence. bien.organisationId reste bien
    // résolu depuis l'utilisateur (voir insert ci-dessous), mais un sciId
    // d'une autre organisation restait acceptable — sa conséquence
    // concrète était que resoudreNomBailleur() (voir plus bas, durci dans
    // ce même commit) injectait le nom de la SCI étrangère comme
    // "bailleur" dans les documents de bail/quittance générés. Ne peut pas
    // réutiliser ComptesBancairesSciService.verifierAppartenanceSci (privée,
    // et BienModule ne dépend pas de ComptesBancairesSciModule) : même
    // vérification reproduite ici (voir verifierAppartenanceSci ci-dessous).
    if (dto.sciId) {
      await this.verifierAppartenanceSci(dto.sciId);
    }

    // typeHabitat/regimeJuridique (déplacés sur bien le 2026-08-26, voir
    // packages/db/src/schema/bien.ts) : dérivés automatiquement pour
    // 'maison' — vrai par définition d'une maison individuelle, aucune
    // saisie possible ni blocage de complétude envisageable pour ce type.
    // Requis explicitement pour tout autre type : ambigu par nature (un
    // appartement_isole ou un parking peuvent être dans un ensemble
    // collectif en copropriété) — même exigence qu'aujourd'hui sur un
    // immeuble, inchangée.
    let typeHabitat = dto.typeHabitat;
    let regimeJuridique = dto.regimeJuridique;
    if (dto.type === "maison") {
      typeHabitat = "individuel";
      regimeJuridique = "mono_propriete";
    } else if (!typeHabitat || !regimeJuridique) {
      throw new BadRequestException(`typeHabitat et regimeJuridique sont requis pour un bien de type '${dto.type}'.`);
    }

    return this.db.transaction(async (tx) => {
      // SCI archivée : aucun bien rattaché (compléments du 2026-11-22,
      // commit 4), après le 404 d'appartenance (verifierAppartenanceSci).
      // Ligne de la SCI en FOR KEY SHARE jusqu'à l'insertion — même verrou
      // que la clé étrangère bien.sci_id, incompatible avec le FOR UPDATE de
      // ScisService.archive (voir AppartementsService.create, même principe).
      if (dto.sciId) {
        const [sciParente] = await tx
          .select({ archivedAt: scis.archivedAt })
          .from(scis)
          .where(eq(scis.id, dto.sciId))
          .limit(1)
          .for("key share");
        if (!sciParente) {
          throw new NotFoundException("SCI introuvable");
        }
        if (sciParente.archivedAt) {
          throw new ConflictException(
            "Cette SCI est archivée : aucun bien ne peut y être rattaché tant qu'elle n'est pas désarchivée."
          );
        }
      }

      const ficheProprietaire =
        dto.proprietaireType === "personne_physique"
          ? await this.resoudreProprietairePourCreation(tx, user.organisationId, dto)
          : null;

      const [nouveauBien] = await tx
        .insert(bien)
        .values({
          updatedBy: this.requestContext.getUtilisateurId(),
          type: dto.type,
          proprietaireType: dto.proprietaireType,
          // organisationId résolu côté serveur depuis l'utilisateur
          // authentifié — jamais transmis par le client (même mécanisme
          // que ScisService.create -> creerRattachementProprietaire).
          organisationId: user.organisationId,
          sciId: dto.proprietaireType === "sci" ? (dto.sciId ?? null) : null,
          proprietaireId: ficheProprietaire?.id ?? null,
          // Repli pendant la transition (décision 26), exigé par
          // bien_sci_id_coherent.
          nomProprietaire: ficheProprietaire ? nomCompletProprietaire(ficheProprietaire) : null,
          adresse: dto.adresse,
          codePostal: dto.codePostal,
          ville: dto.ville,
          nom: dto.nom ?? null,
          anneeConstruction: dto.anneeConstruction,
          dateAcquisition: dto.dateAcquisition,
          valeurAcquisition: dto.valeurAcquisition,
          typeHabitat,
          regimeJuridique
        })
        .returning();
      if (!nouveauBien) {
        throw new Error("Échec de la création du bien");
      }

      // bien_immeuble_detail ne porte plus que syndic/nbLots/
      // chargesCoproAnnuelles (typeHabitat/regimeJuridique vivent
      // désormais sur bien ci-dessus) — toujours réservé au seul
      // type='immeuble', sans changement sur ce point.
      let detail: BienImmeubleDetailRow | null = null;
      if (dto.type === "immeuble") {
        const [detailRow] = await tx
          .insert(bienImmeubleDetail)
          .values({
            updatedBy: this.requestContext.getUtilisateurId(),
            bienId: nouveauBien.id,
            syndic: dto.syndic,
            nbLots: dto.nbLots,
            chargesCoproAnnuelles: dto.chargesCoproAnnuelles
          })
          .returning();
        detail = detailRow ?? null;
      }

      return this.versDto(nouveauBien, detail, ficheProprietaire);
    });
  }

  // Fiche du propriétaire d'un bien en nom propre à créer, relue en FOR KEY
  // SHARE : incompatible avec le FOR UPDATE de ProprietairesService.archive,
  // même principe que la SCI ci-dessus.
  // - proprietaireId : fiche de l'organisation (404 sinon), non archivée ;
  // - nomProprietaire (anciennes versions du desktop, à retirer avec la
  //   colonne) : fiche active de même nom dans l'organisation, sinon créée
  //   sans adresse — même règle que la reprise de la migration 0085.
  private async resoudreProprietairePourCreation(
    tx: Pick<Database, "select" | "insert">,
    organisationId: string,
    dto: CreateBienDto
  ): Promise<ProprietaireRow> {
    if (dto.proprietaireId) {
      const [fiche] = await tx
        .select()
        .from(proprietaire)
        .where(and(eq(proprietaire.id, dto.proprietaireId), eq(proprietaire.organisationId, organisationId)))
        .limit(1)
        .for("key share");
      if (!fiche) {
        throw new NotFoundException("Propriétaire introuvable");
      }
      if (fiche.archivedAt) {
        throw new ConflictException(
          "Ce propriétaire est archivé : aucun bien ne peut lui être rattaché tant qu'il n'est pas désarchivé."
        );
      }
      return fiche;
    }

    const nom = dto.nomProprietaire!.trim();
    const actives = await tx
      .select()
      .from(proprietaire)
      .where(and(eq(proprietaire.organisationId, organisationId), isNull(proprietaire.archivedAt)))
      .orderBy(proprietaire.createdAt)
      .for("key share");
    const existante = actives.find((fiche) => nomCompletProprietaire(fiche) === nom);
    if (existante) {
      return existante;
    }
    const [creee] = await tx
      .insert(proprietaire)
      .values({ organisationId, nom, updatedBy: this.requestContext.getUtilisateurId() })
      .returning();
    if (!creee) {
      throw new Error("Échec de la création du propriétaire");
    }
    return creee;
  }

  // organisationId est une colonne directe de bien (voir create() ci-dessus)
  // : aucune jointure requise, contrairement à ScisService/AppartementsService.
  async findAll(sciId?: string) {
    const organisationId = this.requestContext.getOrganisationId();
    const conditions = [
      ...(sciId ? [eq(bien.sciId, sciId)] : []),
      ...(organisationId ? [eq(bien.organisationId, organisationId)] : [])
    ];
    // and() sans condition : undefined, aucun filtre (hors contexte HTTP).
    const rows = await this.db
      .select({ bien, detail: bienImmeubleDetail, proprietaire })
      .from(bien)
      .leftJoin(bienImmeubleDetail, eq(bienImmeubleDetail.bienId, bien.id))
      .leftJoin(proprietaire, eq(proprietaire.id, bien.proprietaireId))
      .where(and(...conditions));
    return rows.map((row) => this.versDto(row.bien, row.detail, row.proprietaire));
  }

  // Contrôle d'appartenance (Sous-commit 5a, chantier scoping
  // multi-organisation, 2026-09-18) : même message que "n'existe pas",
  // aucune différence observable — même principe que B1-B6. Skip si
  // organisationId absent (hors contexte HTTP). Réutilise désormais
  // resoudreBienAvecAppartenance() (Priorité 3a, 2026-09-19), partagée avec
  // update()/archive() ci-dessous.
  async findById(id: string) {
    const { bienRow, detailRow, proprietaireRow } = await this.resoudreBienAvecAppartenance(id);
    return this.versDto(bienRow, detailRow, proprietaireRow);
  }

  /**
   * Résout le nom du bailleur à afficher sur un document généré (bail,
   * quittance — Module Tâches, Étape 4, docs/backlog.md) : sci.nom pour un
   * bien en SCI, nom de la fiche propriétaire pour un bien en nom propre
   * (repli : bien.nomProprietaire). Service
   * partagé entre bail-document-docx et le générateur de quittance — aucun
   * des deux ne doit résoudre cette logique lui-même (corrige le bug
   * découvert dans bail-document-docx.service.ts, qui échouait
   * (NotFoundException) pour tout bien proprietaireType='personne_physique'
   * faute d'alternative à sci.nom).
   *
   * Défense en profondeur (Priorité E2, chantier scoping multi-organisation,
   * Catégorie E, 2026-09-19) : la requête sur `scis` est filtrée via
   * organisation_sci sur l'organisation propriétaire du bien (bien.organisationId,
   * jamais celle de l'appelant HTTP — cette méthode peut être invoquée hors
   * contexte HTTP) plutôt qu'un JOIN direct sur scis.id. Ne dépend donc pas
   * uniquement du contrôle désormais posé à l'écriture (create()/update()
   * ci-dessous) : protège aussi d'éventuelles données historiques
   * incohérentes. Si le sciId d'un bien ne correspond pas à son
   * organisation, la méthode renvoie null plutôt que le nom d'une SCI
   * étrangère — les deux appelants (bail-document-docx,
   * quittance-document-docx) traitent déjà un résultat null comme un
   * "bailleur introuvable" bloquant la génération, pas comme une valeur
   * vide affichée telle quelle.
   */
  async resoudreNomBailleur(bienId: string): Promise<string | null> {
    return (await this.resoudreBailleur(bienId))?.nom ?? null;
  }

  // Même résolution, avec l'adresse et le téléphone (C6, décision 29).
  // executeur : la transaction de l'appelant, s'il en a une (décision 32).
  async resoudreBailleur(bienId: string, executeur: Pick<Database, "select"> = this.db): Promise<Bailleur | null> {
    const [ligne] = await executeur
      .select({
        proprietaireType: bien.proprietaireType,
        sciId: bien.sciId,
        nomProprietaire: bien.nomProprietaire,
        organisationId: bien.organisationId,
        fiche: proprietaire
      })
      .from(bien)
      // Même défense que pour la SCI : jamais une fiche d'une autre
      // organisation.
      .leftJoin(
        proprietaire,
        and(eq(proprietaire.id, bien.proprietaireId), eq(proprietaire.organisationId, bien.organisationId))
      )
      .where(eq(bien.id, bienId))
      .limit(1);
    if (!ligne) {
      return null;
    }
    if (ligne.proprietaireType === "personne_physique") {
      const { fiche } = ligne;
      const nom = fiche ? nomCompletProprietaire(fiche) : ligne.nomProprietaire;
      return nom
        ? {
            nom,
            adresse: { adresse: fiche?.adresse ?? null, codePostal: fiche?.codePostal ?? null, ville: fiche?.ville ?? null },
            telephone: fiche?.telephone ?? null
          }
        : null;
    }
    if (!ligne.sciId) {
      return null;
    }
    const [sci] = await executeur
      .select({
        nom: scis.nom,
        adresse: scis.adresse,
        codePostal: scis.codePostal,
        ville: scis.ville,
        telephone: scis.telephone
      })
      .from(scis)
      .innerJoin(organisationSci, eq(organisationSci.sciId, scis.id))
      .where(and(eq(scis.id, ligne.sciId), eq(organisationSci.organisationId, ligne.organisationId)))
      .limit(1);
    return sci
      ? {
          nom: sci.nom,
          adresse: { adresse: sci.adresse, codePostal: sci.codePostal, ville: sci.ville },
          telephone: sci.telephone
        }
      : null;
  }

  // Reproduit ComptesBancairesSciService.verifierAppartenanceSci (privée,
  // non réutilisable ici — BienModule ne dépend pas de
  // ComptesBancairesSciModule). Skip si organisationId absent (hors
  // contexte HTTP, comportement préexistant préservé). Même message que
  // "n'existe pas", aucune différence observable.
  private async verifierAppartenanceSci(sciId: string): Promise<void> {
    const organisationId = this.requestContext.getOrganisationId();
    if (!organisationId) {
      return;
    }
    const [rattachement] = await this.db
      .select({ sciId: organisationSci.sciId })
      .from(organisationSci)
      .where(and(eq(organisationSci.sciId, sciId), eq(organisationSci.organisationId, organisationId)))
      .limit(1);
    if (!rattachement) {
      throw new NotFoundException("SCI introuvable");
    }
  }

  async update(id: string, dto: UpdateBienDto) {
    // Contrôle d'appartenance AVANT toute lecture/écriture (Priorité 3a,
    // Catégorie C, chantier scoping multi-organisation, 2026-09-19).
    const { bienRow, proprietaireRow } = await this.resoudreBienAvecAppartenance(id);
    exigerNonArchiveePourModifier(bienRow);

    const { typeHabitat, regimeJuridique, syndic, nbLots, chargesCoproAnnuelles, ...bienChamps } = dto;

    // typeHabitat/regimeJuridique restent immuables pour un bien de type
    // 'maison' (dérivés à la création, jamais une préférence utilisateur —
    // voir create() ci-dessus) : rejeté explicitement plutôt que d'accepter
    // silencieusement une valeur qui contredirait la réalité légale.
    if (typeHabitat !== undefined || regimeJuridique !== undefined) {
      const [bienExistant] = await this.db.select({ type: bien.type }).from(bien).where(eq(bien.id, id)).limit(1);
      if (!bienExistant) {
        throw new NotFoundException("Bien introuvable");
      }
      if (bienExistant.type === "maison") {
        throw new BadRequestException(
          "typeHabitat et regimeJuridique sont dérivés automatiquement pour un bien de type 'maison' et ne peuvent pas être modifiés."
        );
      }
    }

    const bienMisAJour = await modifierFiche(
      this.db,
      bien,
      id,
      { ...bienChamps, typeHabitat, regimeJuridique },
      this.requestContext.getUtilisateurId(),
      "Bien introuvable"
    );

    const [detailExistant] = await this.db
      .select()
      .from(bienImmeubleDetail)
      .where(eq(bienImmeubleDetail.bienId, id))
      .limit(1);

    const champsDetail = { syndic, nbLots, chargesCoproAnnuelles };
    const detailFourni = Object.values(champsDetail).some((valeur) => valeur !== undefined);

    let detail: BienImmeubleDetailRow | null = detailExistant ?? null;
    if (detailFourni) {
      if (!detailExistant) {
        throw new BadRequestException(
          "Impossible de mettre à jour des champs propres à bien_immeuble_detail : ce bien n'est pas de type 'immeuble'."
        );
      }
      const [detailMisAJour] = await mettreAJourAvecAudit(
        this.db,
        bienImmeubleDetail,
        detailExistant.id,
        { ...champsDetail },
        this.requestContext.getUtilisateurId()
      );
      detail = (detailMisAJour as BienImmeubleDetailRow | undefined) ?? null;
    }

    return this.versDto(bienMisAJour as BienRow, detail, proprietaireRow);
  }

  // Désarchivage (commit 10 des petites suites, décisions de Jimmy du
  // 2026-11-29) : 404 d'appartenance → 409 « Cette fiche n'est pas
  // archivée. » → 409 parent archivé (relu en FOR KEY SHARE) → UPDATE
  // conditionnel ; jamais de cascade ; trace dans journal_audit. Voir
  // common/desarchivage.ts.
  async desarchiver(id: string) {
    const { bienRow, detailRow, proprietaireRow } = await this.resoudreBienAvecAppartenance(id);
    exigerArchiveePourDesarchiver(bienRow);
    const utilisateurId = this.requestContext.getUtilisateurId();
    const bienDesarchive = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(tx, scis, bienRow.sciId, messageSciArchivee);
      await exigerParentNonArchive(tx, proprietaire, bienRow.proprietaireId, messageProprietaireArchive);
      const ligne = await desarchiverFiche(tx, bien, id, { statut: "actif" }, utilisateurId, "Bien introuvable");
      await tracerDesarchivage(tx, "bien", id, utilisateurId, bienRow, "actif");
      return ligne;
    });
    return this.versDto(bienDesarchive as BienRow, detailRow, proprietaireRow);
  }

  async archive(id: string) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3a, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    const { bienRow, proprietaireRow } = await this.resoudreBienAvecAppartenance(id);
    exigerNonArchiveePourArchiver(bienRow);

    // Jamais un bien qui a encore un bail actif ou en préavis, ou des
    // appartements non archivés (petites suites, décision 5 du 2026-11-22).
    // Ligne du bien verrouillée (FOR UPDATE) le temps du contrôle et de
    // l'écriture : la création d'un appartement pose, par sa clé étrangère,
    // un verrou de clé (FOR KEY SHARE) sur le bien jusqu'à sa validation —
    // incompatible avec FOR UPDATE. Un appartement en cours de création est
    // donc soit validé avant le contrôle (et compté), soit créé après
    // l'archivage. Aucun autre verrou n'est pris ici : pas d'interblocage
    // possible avec les verrous de bail (activation, résiliation…).
    const utilisateurId = this.requestContext.getUtilisateurId();
    const bienArchive = await this.db.transaction(async (tx) => {
      const [actuel] = await tx.select().from(bien).where(eq(bien.id, id)).limit(1).for("update");
      if (!actuel) {
        throw new NotFoundException("Bien introuvable");
      }
      exigerNonArchiveePourArchiver(actuel);

      const [bauxEnCours] = await tx
        .select({ n: count() })
        .from(baux)
        .innerJoin(appartements, eq(appartements.id, baux.appartementId))
        .where(and(eq(appartements.bienId, id), inArray(baux.statut, ["actif", "preavis"])));
      if (bauxEnCours && bauxEnCours.n > 0) {
        throw new ConflictException(messageBauxActifsBien(bauxEnCours.n));
      }
      const [appartementsActifs] = await tx
        .select({ n: count() })
        .from(appartements)
        .where(and(eq(appartements.bienId, id), isNull(appartements.archivedAt)));
      if (appartementsActifs && appartementsActifs.n > 0) {
        throw new ConflictException(messageAppartementsNonArchives(appartementsActifs.n));
      }

      return archiverFiche(tx, bien, id, { statut: "archive" }, utilisateurId, "Bien introuvable");
    });
    const [detail] = await this.db
      .select()
      .from(bienImmeubleDetail)
      .where(eq(bienImmeubleDetail.bienId, id))
      .limit(1);
    return this.versDto(bienArchive as BienRow, detail ?? null, proprietaireRow);
  }

  // Contrôle d'appartenance partagé (Sous-commit 5a pour findById(), étendu
  // en Priorité 3a/Catégorie C à update()/archive() — 2026-09-19) : même
  // message que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP).
  private async resoudreBienAvecAppartenance(
    id: string
  ): Promise<{ bienRow: BienRow; detailRow: BienImmeubleDetailRow | null; proprietaireRow: ProprietaireRow | null }> {
    const [row] = await this.db
      .select({ bien, detail: bienImmeubleDetail, proprietaire })
      .from(bien)
      .leftJoin(bienImmeubleDetail, eq(bienImmeubleDetail.bienId, bien.id))
      .leftJoin(proprietaire, eq(proprietaire.id, bien.proprietaireId))
      .where(eq(bien.id, id))
      .limit(1);
    const organisationId = this.requestContext.getOrganisationId();
    if (!row || (organisationId && row.bien.organisationId !== organisationId)) {
      throw new NotFoundException("Bien introuvable");
    }
    return { bienRow: row.bien, detailRow: row.detail, proprietaireRow: row.proprietaire };
  }

  private versDto(bienRow: BienRow, detail: BienImmeubleDetailRow | null, fiche: ProprietaireRow | null) {
    return {
      id: bienRow.id,
      createdAt: bienRow.createdAt,
      updatedAt: bienRow.updatedAt,
      updatedBy: bienRow.updatedBy,
      version: bienRow.version,
      archivedAt: bienRow.archivedAt,
      type: bienRow.type,
      proprietaireType: bienRow.proprietaireType,
      sciId: bienRow.sciId,
      proprietaireId: bienRow.proprietaireId,
      // Nom actuel de la fiche ; la colonne n'est qu'un repli.
      nomProprietaire: fiche ? nomCompletProprietaire(fiche) : bienRow.nomProprietaire,
      organisationId: bienRow.organisationId,
      adresse: bienRow.adresse,
      codePostal: bienRow.codePostal,
      ville: bienRow.ville,
      nom: bienRow.nom,
      anneeConstruction: bienRow.anneeConstruction,
      dateAcquisition: bienRow.dateAcquisition,
      valeurAcquisition: bienRow.valeurAcquisition,
      typeHabitat: bienRow.typeHabitat,
      regimeJuridique: bienRow.regimeJuridique,
      statut: bienRow.statut,
      syndic: detail?.syndic ?? null,
      nbLots: detail?.nbLots ?? null,
      chargesCoproAnnuelles: detail?.chargesCoproAnnuelles ?? null
    };
  }
}
