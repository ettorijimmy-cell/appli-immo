import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { estTypeResidentiel, type TypeBien } from "core";
import { appartements, baux, bien, type Database } from "db";
import { and, eq, inArray } from "drizzle-orm";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import type { CreateAppartementDto } from "./dto/create-appartement.dto";
import type { UpdateAppartementDto } from "./dto/update-appartement.dto";
import { archiverFiche, exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier, modifierFiche } from "../common/fiche-archivee";
import { desarchiverFiche, exigerArchiveePourDesarchiver, exigerParentNonArchive, messageBienArchive, tracerDesarchivage } from "../common/desarchivage";

type AppartementRow = typeof appartements.$inferSelect;

// type/nombrePiecesPrincipales/modeChauffage/modeEauChaude/typeEnergie :
// mentions du contrat-type résidentiel (décret n° 2015-587), sans objet
// pour un bien non résidentiel — les 5 sont rejetés si fournis pour un
// bien non résidentiel (audit du 2026-08-27, docs/backlog.md).
const CHAMPS_HABITATION = [
  "type",
  "nombrePiecesPrincipales",
  "modeChauffage",
  "modeEauChaude",
  "typeEnergie"
] as const;

// Sous-ensemble obligatoire à la création pour un bien résidentiel — déjà
// le comportement avant cet audit pour ces 4 champs (CreateAppartementDto
// les exigeait sans condition). typeEnergie en est volontairement exclu :
// aucun écran desktop (NewBienWizard, BienDetailView) ne le collecte
// aujourd'hui, le rendre obligatoire bloquerait toute création résidentielle
// tant que le frontend n'est pas mis à jour — corrige seulement le bug
// signalé (aucun chemin d'écriture), sans nouvelle obligation à la création
// (décision utilisateur, audit du 2026-08-27).
const CHAMPS_HABITATION_REQUIS_A_LA_CREATION = [
  "type",
  "nombrePiecesPrincipales",
  "modeChauffage",
  "modeEauChaude"
] as const;

// Compléments du 2026-11-22 (commit 4). Le désarchivage d'un bien
// viendra au commit 10 : le message ne promet aucun bouton.
const MESSAGE_BIEN_ARCHIVE =
  "Ce bien est archivé : aucun appartement ne peut y être ajouté tant qu'il n'est pas désarchivé.";

@Injectable()
export class AppartementsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly requestContext: RequestContextService
  ) {}

  async create(dto: CreateAppartementDto) {
    // Bien parent lu une première fois hors transaction (404 d'appartenance,
    // type pour les validations), puis relu sous verrou au moment d'insérer.
    const bienType = await this.recupererTypeBien(dto.bienId);

    const champsHabitation: Record<(typeof CHAMPS_HABITATION)[number], unknown> = {
      type: dto.type,
      nombrePiecesPrincipales: dto.nombrePiecesPrincipales,
      modeChauffage: dto.modeChauffage,
      modeEauChaude: dto.modeEauChaude,
      typeEnergie: dto.typeEnergie
    };
    this.validerChampsHabitation(bienType, champsHabitation);
    this.validerDepensesEnergie(dto.depensesEnergieMin, dto.depensesEnergieMax);

    return this.db.transaction(async (tx) => {
      // Bien archivé : aucune création (compléments du 2026-11-22, commit 4),
      // après le 404 ci-dessus. Ligne du bien lue en FOR KEY SHARE jusqu'à la
      // fin de l'insertion : c'est le verrou que pose de toute façon la clé
      // étrangère de l'INSERT, et il est incompatible avec le FOR UPDATE de
      // BienService.archive. Un archivage en cours est donc attendu, puis vu ;
      // un archivage lancé après attend cette création (et compte
      // l'appartement). Le plus léger possible : il ne bloque pas une simple
      // modification du bien (FOR NO KEY UPDATE).
      const [bienParent] = await tx
        .select({ archivedAt: bien.archivedAt })
        .from(bien)
        .where(eq(bien.id, dto.bienId))
        .limit(1)
        .for("key share");
      if (!bienParent) {
        throw new NotFoundException("Bien introuvable");
      }
      if (bienParent.archivedAt) {
        throw new ConflictException(MESSAGE_BIEN_ARCHIVE);
      }

      const [appartement] = await tx
        .insert(appartements)
        .values({
          updatedBy: this.requestContext.getUtilisateurId(),
          bienId: dto.bienId,
          numero: dto.numero,
          type: dto.type,
          surface: dto.surface,
          tantieme: dto.tantieme,
          loyerReference: dto.loyerReference,
          nombrePiecesPrincipales: dto.nombrePiecesPrincipales,
          modeChauffage: dto.modeChauffage,
          modeEauChaude: dto.modeEauChaude,
          typeEnergie: dto.typeEnergie,
          classeDpe: dto.classeDpe,
          depensesEnergieMin: dto.depensesEnergieMin,
          depensesEnergieMax: dto.depensesEnergieMax,
          anneeReferencePrixEnergie: dto.anneeReferencePrixEnergie,
          equipementCuisine: dto.equipementCuisine,
          dependancesAnnexes: dto.dependancesAnnexes,
          nombreChambres: dto.nombreChambres,
          nombreSallesDeBain: dto.nombreSallesDeBain,
          nombreWc: dto.nombreWc,
          autrePiece1: dto.autrePiece1,
          autrePiece2: dto.autrePiece2
        })
        .returning();
      if (!appartement) {
        throw new Error("Échec de la création de l'appartement");
      }
      return this.versDto(appartement);
    });
  }

  // appartements n'a pas de colonne organisationId directe : le scoping
  // passe par une jointure vers bien (bien.organisationId), même chaîne que
  // BauxService/EquipementsService.
  async findAll(bienId?: string) {
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const conditions = [
        eq(bien.organisationId, organisationId),
        ...(bienId ? [eq(appartements.bienId, bienId)] : [])
      ];
      const rows = await this.db
        .select({ appartement: appartements })
        .from(appartements)
        .innerJoin(bien, eq(bien.id, appartements.bienId))
        .where(and(...conditions));
      return rows.map((row) => this.versDto(row.appartement));
    }
    const lignes = bienId
      ? await this.db.select().from(appartements).where(eq(appartements.bienId, bienId))
      : await this.db.select().from(appartements);
    return lignes.map((appartement) => this.versDto(appartement));
  }

  // Contrôle d'appartenance (Sous-commit 5c, chantier scoping
  // multi-organisation, 2026-09-18) : appartements n'a pas de colonne
  // organisationId directe (voir findAll() ci-dessus), le contrôle passe
  // par une jointure vers bien. Même message que "n'existe pas", aucune
  // différence observable. Skip si organisationId absent (hors contexte
  // HTTP).
  async findById(id: string) {
    const appartement = await this.resoudreAppartementAvecAppartenance(id);
    return this.versDto(appartement);
  }

  async update(id: string, dto: UpdateAppartementDto) {
    // Contrôle d'appartenance AVANT toute lecture/écriture (Priorité 3b,
    // Catégorie C, chantier scoping multi-organisation, 2026-09-19).
    exigerNonArchiveePourModifier(await this.resoudreAppartementAvecAppartenance(id));

    if (dto.statut === "loue") {
      await this.verifierBailActifOuPreavisExiste(id);
    }

    const champsHabitationFournis = CHAMPS_HABITATION.filter((champ) => dto[champ] !== undefined);
    if (champsHabitationFournis.length > 0) {
      const [appartementExistant] = await this.db
        .select({ bienId: appartements.bienId })
        .from(appartements)
        .where(eq(appartements.id, id))
        .limit(1);
      if (!appartementExistant) {
        throw new NotFoundException("Appartement introuvable");
      }
      const bienType = await this.recupererTypeBien(appartementExistant.bienId);
      // Sur update, seuls les champs effectivement fournis sont vérifiés —
      // jamais de blocage sur un champ absent de la requête (contrairement
      // à create()) : un appartement résidentiel déjà créé avant ce
      // durcissement reste modifiable normalement, un champ à la fois.
      if (!estTypeResidentiel(bienType)) {
        throw new BadRequestException(
          `Champs sans objet pour un bien non résidentiel (${bienType}) : ${champsHabitationFournis.join(", ")}.`
        );
      }
      // Point 6c (docs/backlog.md) : un `null` explicite sur l'un de ces 4
      // champs est syntaxiquement accepté par UpdateAppartementDto (sinon
      // sa valeur ne pourrait jamais être testée ici), mais toujours
      // obligatoire pour un bien résidentiel — jamais effaçable, à la
      // différence de equipementCuisine/dependancesAnnexes par exemple.
      const champsEffacesInterdits = CHAMPS_HABITATION_REQUIS_A_LA_CREATION.filter(
        (champ) => dto[champ] === null
      );
      if (champsEffacesInterdits.length > 0) {
        throw new BadRequestException(
          `Champs obligatoires pour un appartement résidentiel, ne peuvent jamais être effacés : ${champsEffacesInterdits.join(", ")}.`
        );
      }
    }

    if (dto.depensesEnergieMin !== undefined || dto.depensesEnergieMax !== undefined) {
      const [appartementExistant] = await this.db
        .select({ depensesEnergieMin: appartements.depensesEnergieMin, depensesEnergieMax: appartements.depensesEnergieMax })
        .from(appartements)
        .where(eq(appartements.id, id))
        .limit(1);
      if (!appartementExistant) {
        throw new NotFoundException("Appartement introuvable");
      }
      // `dto.xxx === undefined` (pas `??`) : un `null` explicite (champ à
      // effacer) ne doit jamais retomber sur la valeur existante en base
      // pour cette vérification croisée min <= max — sinon le `null` voulu
      // par l'appelant serait silencieusement remplacé par l'ancienne
      // valeur au moment de la comparaison (le `null` reste correctement
      // écrit ensuite par mettreAJourAvecAudit, seule cette comparaison
      // serait faussée).
      this.validerDepensesEnergie(
        dto.depensesEnergieMin === undefined
          ? appartementExistant.depensesEnergieMin ?? undefined
          : dto.depensesEnergieMin ?? undefined,
        dto.depensesEnergieMax === undefined
          ? appartementExistant.depensesEnergieMax ?? undefined
          : dto.depensesEnergieMax ?? undefined
      );
    }

    const appartement = await modifierFiche(
      this.db,
      appartements,
      id,
      { ...dto },
      this.requestContext.getUtilisateurId(),
      "Appartement introuvable"
    );
    return this.versDto(appartement as AppartementRow);
  }

  // Désarchivage (commit 10 des petites suites, décisions de Jimmy du
  // 2026-11-29) : 404 d'appartenance → 409 « Cette fiche n'est pas
  // archivée. » → 409 parent archivé (relu en FOR KEY SHARE) → UPDATE
  // conditionnel ; jamais de cascade ; trace dans journal_audit. Voir
  // common/desarchivage.ts.
  // Statut rétabli : « vacant » (modifiable ensuite).
  async desarchiver(id: string) {
    const ligne = await this.resoudreAppartementAvecAppartenance(id);
    exigerArchiveePourDesarchiver(ligne);
    const utilisateurId = this.requestContext.getUtilisateurId();
    const appartement = await this.db.transaction(async (tx) => {
      await exigerParentNonArchive(tx, bien, ligne.bienId, messageBienArchive);
      // Jamais « vacant » s'il est loué (compléments du 2026-11-30 soir, Q2) :
      // un appartement archivé avant la règle du 2026-11-12 peut avoir un
      // bail actif ou en préavis. Appartement verrouillé (FOR UPDATE) avant la
      // lecture des baux, comme archive() : une activation (FOR NO KEY UPDATE
      // sur l'appartement) est attendue, et elle refuse de toute façon un
      // appartement archivé. Un bail brouillon ou résilié n'empêche rien.
      await tx.select({ id: appartements.id }).from(appartements).where(eq(appartements.id, id)).limit(1).for("update");
      const [bailEnCours] = await tx
        .select({ id: baux.id })
        .from(baux)
        .where(and(eq(baux.appartementId, id), inArray(baux.statut, ["actif", "preavis"])))
        .limit(1);
      if (bailEnCours) {
        throw new ConflictException(
          "Cet appartement a un bail actif ou en préavis : il ne peut pas être désarchivé au statut « vacant ». Résiliez d'abord ce bail, puis désarchivez l'appartement."
        );
      }
      const desarchive = await desarchiverFiche(tx, appartements, id, { statut: "vacant" }, utilisateurId, "Appartement introuvable");
      await tracerDesarchivage(tx, "appartements", id, utilisateurId, ligne, "vacant");
      return desarchive;
    });
    return this.versDto(appartement as AppartementRow);
  }

  async archive(id: string) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3b, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19).
    exigerNonArchiveePourArchiver(await this.resoudreAppartementAvecAppartenance(id));

    return this.db.transaction(async (tx) => {
      // Ligne de l'appartement verrouillée (FOR UPDATE) le temps du contrôle
      // des baux et de l'écriture (compléments du 2026-11-22, commit 4) :
      // BauxService.activer lit l'appartement en FOR NO KEY UPDATE après avoir
      // verrouillé le bail, et la création d'un bail le lit en FOR KEY SHARE —
      // deux verrous incompatibles avec celui-ci. Une activation en cours est
      // donc attendue, puis son bail actif est vu (409) ; une activation lancée
      // après attend cet archivage, puis voit l'appartement archivé. Cet
      // archivage ne verrouille que l'appartement : aucun cycle avec l'ordre
      // « bail d'abord » de l'activation.
      const [actuel] = await tx.select().from(appartements).where(eq(appartements.id, id)).limit(1).for("update");
      if (!actuel) {
        throw new NotFoundException("Appartement introuvable");
      }
      exigerNonArchiveePourArchiver(actuel);

      // Jamais un appartement occupé (chantier archivage, décision 4 du
      // 2026-11-12) : archivé avec un bail actif ou en préavis, il sortirait
      // du tableau de bord, de la fiscalité et de la répartition des
      // dépenses alors que le logement est loué. Après l'appartenance (404
      // d'abord), comme partout. Un bail brouillon ou résilié n'empêche rien.
      const [bailEnCours] = await tx
        .select({ id: baux.id })
        .from(baux)
        .where(and(eq(baux.appartementId, id), inArray(baux.statut, ["actif", "preavis"])))
        .limit(1);
      if (bailEnCours) {
        throw new ConflictException(
          "Cet appartement a un bail actif ou en préavis. Résiliez d'abord ce bail, puis archivez l'appartement."
        );
      }

      const appartement = await archiverFiche(
        tx,
        appartements,
        id,
        { statut: "archive" },
        this.requestContext.getUtilisateurId(),
        "Appartement introuvable"
      );
      return this.versDto(appartement as AppartementRow);
    });
  }

  // Contrôle d'appartenance partagé (Sous-commit 5c pour findById(), étendu
  // en Priorité 3b/Catégorie C à update()/archive() — 2026-09-19) : même
  // message que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP).
  private async resoudreAppartementAvecAppartenance(id: string): Promise<AppartementRow> {
    const [appartement] = await this.db.select().from(appartements).where(eq(appartements.id, id)).limit(1);
    if (!appartement) {
      throw new NotFoundException("Appartement introuvable");
    }
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const [ligne] = await this.db
        .select({ id: bien.id })
        .from(bien)
        .where(and(eq(bien.id, appartement.bienId), eq(bien.organisationId, organisationId)))
        .limit(1);
      if (!ligne) {
        throw new NotFoundException("Appartement introuvable");
      }
    }
    return appartement;
  }

  // Contrôle d'appartenance sur bienId (Priorité E3, chantier scoping
  // multi-organisation, Catégorie E, 2026-09-19) : appelée depuis create()
  // avec dto.bienId (fourni par l'appelant, jamais vérifié jusqu'ici) et
  // depuis update() avec appartementExistant.bienId (déjà implicitement
  // sûr — l'appartement a été résolu via resoudreAppartementAvecAppartenance
  // juste avant, donc son bienId appartient déjà à l'organisation
  // appelante ; le filtre ici est donc redondant mais sans effet pour ce
  // second appel). Skip si organisationId absent (hors contexte HTTP).
  // Même message "Bien introuvable" que pour un id inexistant.
  private async recupererTypeBien(bienId: string): Promise<TypeBien> {
    const organisationId = this.requestContext.getOrganisationId();
    const [bienParent] = await this.db
      .select({ type: bien.type })
      .from(bien)
      .where(and(eq(bien.id, bienId), ...(organisationId ? [eq(bien.organisationId, organisationId)] : [])))
      .limit(1);
    if (!bienParent) {
      throw new NotFoundException("Bien introuvable");
    }
    return bienParent.type;
  }

  // Résidentiel : 4 des 5 champs sont obligatoires à la création (voir
  // CHAMPS_HABITATION_REQUIS_A_LA_CREATION), typeEnergie reste optionnel.
  // Non résidentiel : rejet explicite si l'un des 5 est fourni, plutôt
  // qu'un `type=T3` incohérent sur un parking entrant en base par erreur
  // de saisie (décision utilisateur, audit du 2026-08-27).
  private validerChampsHabitation(
    bienType: TypeBien,
    champs: Record<(typeof CHAMPS_HABITATION)[number], unknown>
  ): void {
    if (estTypeResidentiel(bienType)) {
      const manquants = CHAMPS_HABITATION_REQUIS_A_LA_CREATION.filter((champ) => champs[champ] === undefined);
      if (manquants.length > 0) {
        throw new BadRequestException(`Champs obligatoires manquants pour un appartement résidentiel : ${manquants.join(", ")}.`);
      }
      return;
    }
    const fournis = CHAMPS_HABITATION.filter((champ) => champs[champ] !== undefined);
    if (fournis.length > 0) {
      throw new BadRequestException(
        `Champs sans objet pour un bien non résidentiel (${bienType}) : ${fournis.join(", ")}.`
      );
    }
  }

  // Mentions de performance énergétique (contrat-type, décret n° 2015-587)
  // — un montant unique inscrit au DPE se saisit dans les deux champs
  // (min = max, donc toujours valide ici), jamais un rejet "égal" refusé.
  // Même principe que la vérification dateFin >= dateDebut sur les baux :
  // en service, jamais au niveau du DTO (un seul champ fourni ne peut pas
  // se comparer à lui-même via class-validator).
  private validerDepensesEnergie(min: string | undefined, max: string | undefined): void {
    if (min === undefined || max === undefined) {
      return;
    }
    if (Number(min) > Number(max)) {
      throw new BadRequestException("depensesEnergieMin doit être inférieur ou égal à depensesEnergieMax.");
    }
  }

  // Gap 2 — concurrence Module 3 (docs/backlog.md, dette technique) :
  // empêche un appartement "loué fantôme" (statut forcé manuellement sans
  // bail réel derrière) tout en préservant la correction légitime d'une
  // désynchronisation existante — peu importe comment le bail actif/en
  // préavis est arrivé à cet état, seule son existence compte, jamais
  // l'obligation de passer par activer().
  private async verifierBailActifOuPreavisExiste(appartementId: string): Promise<void> {
    const [bail] = await this.db
      .select({ id: baux.id })
      .from(baux)
      .where(and(eq(baux.appartementId, appartementId), inArray(baux.statut, ["actif", "preavis"])))
      .limit(1);
    if (!bail) {
      throw new ConflictException(
        "Impossible de passer cet appartement en 'loué' : aucun bail actif ou en préavis n'existe pour cet appartement."
      );
    }
  }

  // identifiant_fiscal (donnée fiscale nominative, packages/db/src/schema/
  // appartements.ts) n'est pas exposé ici (il était aussi exclu du Sync
  // Stream PowerSync appartements, retiré le 2026-12-12) — aucun DTO
  // create/update ne permet de le saisir aujourd'hui, et aucun code
  // frontend n'en dépend en lecture.
  private versDto(appartement: AppartementRow) {
    return {
      id: appartement.id,
      createdAt: appartement.createdAt,
      updatedAt: appartement.updatedAt,
      updatedBy: appartement.updatedBy,
      version: appartement.version,
      archivedAt: appartement.archivedAt,
      bienId: appartement.bienId,
      numero: appartement.numero,
      type: appartement.type,
      surface: appartement.surface,
      tantieme: appartement.tantieme,
      loyerReference: appartement.loyerReference,
      nombrePiecesPrincipales: appartement.nombrePiecesPrincipales,
      modeChauffage: appartement.modeChauffage,
      modeEauChaude: appartement.modeEauChaude,
      typeEnergie: appartement.typeEnergie,
      equipementCuisine: appartement.equipementCuisine,
      dependancesAnnexes: appartement.dependancesAnnexes,
      nombreChambres: appartement.nombreChambres,
      nombreSallesDeBain: appartement.nombreSallesDeBain,
      nombreWc: appartement.nombreWc,
      autrePiece1: appartement.autrePiece1,
      autrePiece2: appartement.autrePiece2,
      classeDpe: appartement.classeDpe,
      depensesEnergieMin: appartement.depensesEnergieMin,
      depensesEnergieMax: appartement.depensesEnergieMax,
      anneeReferencePrixEnergie: appartement.anneeReferencePrixEnergie,
      statut: appartement.statut
    };
  }
}
