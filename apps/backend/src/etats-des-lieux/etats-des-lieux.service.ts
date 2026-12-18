import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { calculerStatutEtatDesLieux, motifAbandonValide, validerCompletudeEtatDesLieux } from "core";
import {
  appartements,
  baux,
  bien,
  elementsInventaireMeuble,
  etatDesLieuxCles,
  etatDesLieuxCompteurs,
  etatDesLieuxEquipementsDivers,
  etatDesLieuxInventaire,
  etatDesLieuxPieceCuisine,
  etatDesLieuxPieceEntree,
  etatDesLieuxPieceSejour,
  etatDesLieuxPiecesAutre,
  etatDesLieuxPiecesChambre,
  etatDesLieuxPiecesSalleDeBain,
  etatDesLieuxPiecesWc,
  etatsDesLieux,
  mettreAJourAvecAudit,
  type Database
} from "db";
import { and, desc, eq, inArray, isNotNull, isNull, type AnyColumn } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { resoudrePhasesSigneesEtatDesLieux } from "../etats-des-lieux-signature/resoudre-phase-etat-des-lieux";
import { CHAMPS_IDENTITE_PAR_TABLE } from "./classification-colonnes-etat-des-lieux";
import type { AbandonnerEtatDesLieuxDto } from "./dto/abandonner-etat-des-lieux.dto";
import type { CreateEtatDesLieuxDto } from "./dto/create-etat-des-lieux.dto";
import type { EtatElementDto } from "./dto/etat-element.dto";
import type { SubmitClesDto } from "./dto/submit-cles.dto";
import type { SubmitCompteursDto } from "./dto/submit-compteurs.dto";
import type { SubmitEquipementsDiversDto } from "./dto/submit-equipements-divers.dto";
import type { SubmitInventaireDto } from "./dto/submit-inventaire.dto";
import type { SubmitPieceAutreDto } from "./dto/submit-piece-autre.dto";
import type { SubmitPieceChambreDto } from "./dto/submit-piece-chambre.dto";
import type { SubmitPieceCuisineDto } from "./dto/submit-piece-cuisine.dto";
import type { SubmitPieceEntreeDto } from "./dto/submit-piece-entree.dto";
import type { SubmitPieceSalleDeBainDto } from "./dto/submit-piece-salle-de-bain.dto";
import type { SubmitPieceSejourDto } from "./dto/submit-piece-sejour.dto";
import type { SubmitPieceWcDto } from "./dto/submit-piece-wc.dto";
import type { UpdateEtatDesLieuxDto } from "./dto/update-etat-des-lieux.dto";
import { verifierChampsAutorises } from "./verrou-champs-etat-des-lieux";

export const MESSAGE_BROUILLON_ABANDONNE =
  "Ce brouillon d'état des lieux a été abandonné : il ne peut plus être modifié.";

export const MESSAGE_DATES_NON_SAISISSABLES =
  "Les dates d'entrée et de sortie ne se saisissent plus à la main : elles sont posées par la signature ou par la déclaration de l'entrée papier.";

// UUID version 7 (champ version = 7, variante RFC 9562) : seul format
// accepté pour l'id d'une nouvelle ligne créé par le téléphone.
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function estViolationUnicite(erreur: unknown): boolean {
  return typeof erreur === "object" && erreur !== null && "code" in erreur && erreur.code === "23505";
}

// La DTO expose les éléments (mur, sol, prises...) comme des objets
// imbriqués pour coller au parcours mobile pas-à-pas (un élément à la
// fois) ; le schéma reste littéral et plat (CLAUDE.md, Option B). Ces
// fonctions font le pont, en ne recopiant que les clés effectivement
// fournies (jamais d'écrasement à `undefined` d'une valeur déjà en base).
function aplatirElement(prefix: string, dto?: EtatElementDto): Record<string, unknown> {
  if (!dto) {
    return {};
  }
  const champs: Record<string, unknown> = {};
  if (dto.description !== undefined) {
    champs[`${prefix}Description`] = dto.description;
  }
  if (dto.etatEntree !== undefined) {
    champs[`${prefix}EtatEntree`] = dto.etatEntree;
  }
  if (dto.etatSortie !== undefined) {
    champs[`${prefix}EtatSortie`] = dto.etatSortie;
  }
  return champs;
}

interface SocleDto {
  mur?: EtatElementDto;
  sol?: EtatElementDto;
  vitrageVolets?: EtatElementDto;
  plafond?: EtatElementDto;
  eclairage?: EtatElementDto;
  prises?: EtatElementDto & { nombre?: number };
  observationsSortie?: string | null;
}

// Éléments communs à toutes les pièces du modèle réel.
function aplatirSocle(dto: SocleDto): Record<string, unknown> {
  const champs: Record<string, unknown> = {
    ...aplatirElement("mur", dto.mur),
    ...aplatirElement("sol", dto.sol),
    ...aplatirElement("vitrageVolets", dto.vitrageVolets),
    ...aplatirElement("plafond", dto.plafond),
    ...aplatirElement("eclairage", dto.eclairage),
    ...aplatirElement("prises", dto.prises)
  };
  if (dto.prises?.nombre !== undefined) {
    champs.prisesNombre = dto.prises.nombre;
  }
  if (dto.observationsSortie !== undefined) {
    champs.observationsSortie = dto.observationsSortie;
  }
  return champs;
}

function champsPieceEntree(dto: SubmitPieceEntreeDto) {
  return {
    ...aplatirSocle(dto),
    ...aplatirElement("porte", dto.porte),
    ...aplatirElement("sonnette", dto.sonnette)
  };
}

function champsPieceSejour(dto: SubmitPieceSejourDto) {
  return aplatirSocle(dto);
}

function champsPieceCuisine(dto: SubmitPieceCuisineDto) {
  const champs: Record<string, unknown> = {
    ...aplatirSocle(dto),
    ...aplatirElement("placards", dto.placards),
    ...aplatirElement("evier", dto.evier),
    ...aplatirElement("plaquesCuisson", dto.plaquesCuisson),
    ...aplatirElement("hotte", dto.hotte)
  };
  if (dto.electromenagerDescription !== undefined) {
    champs.electromenagerDescription = dto.electromenagerDescription;
  }
  return champs;
}

function champsPieceAvecNumero(dto: SubmitPieceChambreDto) {
  return aplatirSocle(dto);
}

function champsPieceSalleDeBain(dto: SubmitPieceSalleDeBainDto) {
  return {
    ...aplatirSocle(dto),
    ...aplatirElement("lavabo", dto.lavabo),
    ...aplatirElement("baignoire", dto.baignoire)
  };
}

function champsPieceWc(dto: SubmitPieceWcDto) {
  return {
    ...aplatirSocle(dto),
    ...aplatirElement("lavabo", dto.lavabo),
    ...aplatirElement("wc", dto.wc)
  };
}

function champsPieceAutre(dto: SubmitPieceAutreDto) {
  return {
    ...aplatirSocle(dto),
    libelle: dto.libelle
  };
}

function champsIdentiteSoumis(champs: Record<string, unknown>, identite: ReadonlySet<string>): Record<string, unknown> {
  const soumis: Record<string, unknown> = {};
  for (const champ of identite) {
    if (champs[champ] !== undefined) {
      soumis[champ] = champs[champ];
    }
  }
  return soumis;
}

function champDecimal(valeur: string | undefined, champs: Record<string, unknown>, cle: string) {
  if (valeur !== undefined) {
    champs[cle] = valeur;
  }
}

// Ne garde que les clés effectivement fournies par le client — une ligne
// de soumission de sortie qui ne renvoie pas les champs d'entrée ne doit
// jamais les écraser à `undefined` (même principe qu'aplatirElement).
function champsDefinis(obj: Record<string, unknown>): Record<string, unknown> {
  const champs: Record<string, unknown> = {};
  for (const [cle, valeur] of Object.entries(obj)) {
    if (valeur !== undefined) {
      champs[cle] = valeur;
    }
  }
  return champs;
}

function champsCompteurs(dto: SubmitCompteursDto) {
  const champs: Record<string, unknown> = {};
  const electricite = dto.electricite;
  if (electricite) {
    champDecimal(electricite.numeroCompteurEntree, champs, "electriciteNumeroCompteurEntree");
    champDecimal(electricite.numeroCompteurSortie, champs, "electriciteNumeroCompteurSortie");
    champDecimal(electricite.releveHpEntree, champs, "electriciteReleveHpEntree");
    champDecimal(electricite.releveHpSortie, champs, "electriciteReleveHpSortie");
    champDecimal(electricite.releveHcEntree, champs, "electriciteReleveHcEntree");
    champDecimal(electricite.releveHcSortie, champs, "electriciteReleveHcSortie");
    champDecimal(electricite.ancienOccupantEntree, champs, "electriciteAncienOccupantEntree");
    champDecimal(electricite.ancienOccupantSortie, champs, "electriciteAncienOccupantSortie");
  }
  const gaz = dto.gaz;
  if (gaz) {
    champDecimal(gaz.numeroCompteurEntree, champs, "gazNumeroCompteurEntree");
    champDecimal(gaz.numeroCompteurSortie, champs, "gazNumeroCompteurSortie");
    champDecimal(gaz.releveEntree, champs, "gazReleveEntree");
    champDecimal(gaz.releveSortie, champs, "gazReleveSortie");
  }
  const eau = dto.eau;
  if (eau) {
    champDecimal(eau.releveFroideEntree, champs, "eauReleveFroideEntree");
    champDecimal(eau.releveFroideSortie, champs, "eauReleveFroideSortie");
    champDecimal(eau.releveChaudeEntree, champs, "eauReleveChaudeEntree");
    champDecimal(eau.releveChaudeSortie, champs, "eauReleveChaudeSortie");
  }
  return champs;
}

@Injectable()
export class EtatsDesLieuxService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly requestContext: RequestContextService
  ) {}

  async getCatalogueInventaire() {
    return this.db
      .select()
      .from(elementsInventaireMeuble)
      .orderBy(elementsInventaireMeuble.categorie, elementsInventaireMeuble.ordreAffichage);
  }

  // Bail archivé : état des lieux accepté, volontairement (décision 17 du
  // 2026-12-17 ; pas de contrôle D4 ici).
  async create(dto: CreateEtatDesLieuxDto) {
    // Contrôle d'appartenance du bail AVANT tout autre contrôle (audit des
    // petites suites, 2026-11-22) : create() ne le vérifiait jamais. Une
    // autre organisation pouvait créer l'en-tête d'état des lieux d'un bail
    // étranger (bloquant ensuite son propriétaire, index unique), ou
    // apprendre par le 409 « existe déjà » ci-dessous que le bail et son
    // état des lieux existent. Même jointure que GarantsService.create
    // (baux -> appartements -> bien), même 404 pour « inexistant » et
    // « autre organisation » ; hors contexte HTTP, seule l'existence est
    // vérifiée, comme ailleurs.
    const bail = await this.bailAccessible(dto.bailId);

    // Un brouillon abandonné (archivé) ne bloque pas la création : seul un
    // état des lieux actif compte (index unique partiel
    // etats_des_lieux_bail_id_actif_unique, qui tranche aussi une course).
    const [existant] = await this.db
      .select({ id: etatsDesLieux.id })
      .from(etatsDesLieux)
      .where(and(eq(etatsDesLieux.bailId, dto.bailId), isNull(etatsDesLieux.archivedAt)))
      .limit(1);
    if (existant) {
      throw new ConflictException("Un état des lieux existe déjà pour ce bail");
    }
    const [appartement] = await this.db
      .select({
        bienId: appartements.bienId,
        nombreChambres: appartements.nombreChambres,
        nombreSallesDeBain: appartements.nombreSallesDeBain,
        nombreWc: appartements.nombreWc
      })
      .from(appartements)
      .where(eq(appartements.id, bail.appartementId))
      .limit(1);
    if (!appartement) {
      throw new NotFoundException("Appartement introuvable");
    }
    const [bienParent] = await this.db.select({ type: bien.type }).from(bien).where(eq(bien.id, appartement.bienId)).limit(1);
    if (!bienParent) {
      throw new NotFoundException("Bien introuvable");
    }
    // Étape obligatoire AVANT toute création : la composition réelle du
    // logement pilote le nombre d'étapes du parcours mobile pas-à-pas —
    // jamais un état des lieux démarré à zéro étape ou deviné (même
    // principe que validerCompletudeGenerationBail pour la génération du
    // bail, packages/core).
    const champsManquants = validerCompletudeEtatDesLieux({ ...appartement, bienType: bienParent.type });
    if (champsManquants.length > 0) {
      throw new BadRequestException({
        message: `Configuration de l'appartement incomplète : ${champsManquants.join(", ")}`,
        champsManquants
      });
    }

    let entete: typeof etatsDesLieux.$inferSelect | undefined;
    try {
      [entete] = await this.db
        .insert(etatsDesLieux)
        .values({ bailId: dto.bailId, updatedBy: this.requestContext.getUtilisateurId() })
        .returning();
    } catch (erreur) {
      if (estViolationUnicite(erreur)) {
        throw new ConflictException("Un état des lieux existe déjà pour ce bail");
      }
      throw erreur;
    }
    if (!entete) {
      throw new Error("Échec de la création de l'état des lieux");
    }
    return this.versDto(entete);
  }

  // `avecArchives` : les lignes archivées de clés/équipements
  // divers/inventaire restent en base (jamais de DELETE, voir
  // upsertEtArchiverParId) mais sont masquées par défaut — même principe
  // que DocumentsService.findAll. Nécessaire pour que le composant
  // ArchiveToggle/ArchiveBadge partagé (apps/desktop) puisse les
  // réafficher, au lieu de les rendre définitivement invisibles.
  // Contrôle d'appartenance (Sous-commit 5c, chantier scoping
  // multi-organisation, 2026-09-18 ; extrait dans verifierAppartenance() en
  // Priorité 4, 2026-09-19, partagé avec verifierExiste() — voir sa doc
  // ci-dessous pour le détail du chemin de jointure) : délègue désormais à
  // ce helper plutôt que de dupliquer la vérification d'organisation. Protège aussi
  // findByBailId() ci-dessous (délègue à this.findById()) et, par
  // ricochet, EtatDesLieuxDocumentDocxService.genererDocumentEtatDesLieuxDocx()
  // qui appelle cette méthode en interne (B3, audit du Commit 5 — voir
  // etat-des-lieux-document-docx-scoping.integration.spec.ts) : une
  // génération sur un état des lieux de sa propre organisation continue de
  // fonctionner normalement.
  async findById(id: string, avecArchives = false) {
    const [entete] = await this.db.select().from(etatsDesLieux).where(eq(etatsDesLieux.id, id)).limit(1);
    if (!entete) {
      throw new NotFoundException("État des lieux introuvable");
    }
    await this.verifierAppartenance(id);
    const filtreCles = avecArchives
      ? eq(etatDesLieuxCles.etatDesLieuxId, id)
      : and(eq(etatDesLieuxCles.etatDesLieuxId, id), isNull(etatDesLieuxCles.archivedAt));
    const filtreEquipementsDivers = avecArchives
      ? eq(etatDesLieuxEquipementsDivers.etatDesLieuxId, id)
      : and(eq(etatDesLieuxEquipementsDivers.etatDesLieuxId, id), isNull(etatDesLieuxEquipementsDivers.archivedAt));
    const filtreInventaire = avecArchives
      ? eq(etatDesLieuxInventaire.etatDesLieuxId, id)
      : and(eq(etatDesLieuxInventaire.etatDesLieuxId, id), isNull(etatDesLieuxInventaire.archivedAt));

    const [
      [entree],
      [sejour],
      [cuisine],
      chambres,
      sallesDeBain,
      wc,
      autres,
      [compteurs],
      cles,
      equipementsDivers,
      inventaire
    ] = await Promise.all([
      this.db.select().from(etatDesLieuxPieceEntree).where(eq(etatDesLieuxPieceEntree.etatDesLieuxId, id)).limit(1),
      this.db.select().from(etatDesLieuxPieceSejour).where(eq(etatDesLieuxPieceSejour.etatDesLieuxId, id)).limit(1),
      this.db.select().from(etatDesLieuxPieceCuisine).where(eq(etatDesLieuxPieceCuisine.etatDesLieuxId, id)).limit(1),
      this.db.select().from(etatDesLieuxPiecesChambre).where(eq(etatDesLieuxPiecesChambre.etatDesLieuxId, id)),
      this.db
        .select()
        .from(etatDesLieuxPiecesSalleDeBain)
        .where(eq(etatDesLieuxPiecesSalleDeBain.etatDesLieuxId, id)),
      this.db.select().from(etatDesLieuxPiecesWc).where(eq(etatDesLieuxPiecesWc.etatDesLieuxId, id)),
      this.db.select().from(etatDesLieuxPiecesAutre).where(eq(etatDesLieuxPiecesAutre.etatDesLieuxId, id)),
      this.db.select().from(etatDesLieuxCompteurs).where(eq(etatDesLieuxCompteurs.etatDesLieuxId, id)).limit(1),
      this.db.select().from(etatDesLieuxCles).where(filtreCles),
      this.db.select().from(etatDesLieuxEquipementsDivers).where(filtreEquipementsDivers),
      this.db
        .select({
          id: etatDesLieuxInventaire.id,
          elementId: etatDesLieuxInventaire.elementId,
          nombreEntree: etatDesLieuxInventaire.nombreEntree,
          etatEntree: etatDesLieuxInventaire.etatEntree,
          nombreSortie: etatDesLieuxInventaire.nombreSortie,
          etatSortie: etatDesLieuxInventaire.etatSortie,
          commentaire: etatDesLieuxInventaire.commentaire,
          commentaireSortie: etatDesLieuxInventaire.commentaireSortie,
          archivedAt: etatDesLieuxInventaire.archivedAt,
          ajouteeApresSignatureEntree: etatDesLieuxInventaire.ajouteeApresSignatureEntree,
          elementCode: elementsInventaireMeuble.code,
          elementLibelle: elementsInventaireMeuble.libelle,
          elementCategorie: elementsInventaireMeuble.categorie,
          elementOrdreAffichage: elementsInventaireMeuble.ordreAffichage
        })
        .from(etatDesLieuxInventaire)
        .innerJoin(elementsInventaireMeuble, eq(etatDesLieuxInventaire.elementId, elementsInventaireMeuble.id))
        .where(filtreInventaire)
    ]);

    return {
      ...(await this.versDto(entete)),
      entree: entree ? this.versDtoPieceEntree(entree) : null,
      sejour: sejour ? this.versDtoPieceSejour(sejour) : null,
      cuisine: cuisine ? this.versDtoPieceCuisine(cuisine) : null,
      chambres: chambres.map((chambre) => this.versDtoPieceChambre(chambre)),
      sallesDeBain: sallesDeBain.map((salleDeBain) => this.versDtoPieceSalleDeBain(salleDeBain)),
      wc: wc.map((piece) => this.versDtoPieceWc(piece)),
      autres: autres.map((autre) => this.versDtoPieceAutre(autre)),
      compteurs: compteurs ? this.versDtoCompteurs(compteurs) : null,
      cles: cles.map((ligne) => this.versDtoCles(ligne)),
      equipementsDivers: equipementsDivers.map((ligne) => this.versDtoEquipementDivers(ligne)),
      inventaire
    };
  }

  // L'état des lieux ACTIF du bail : un brouillon abandonné n'est jamais
  // renvoyé ici (voir listerAbandonnes ci-dessous).
  // Le bail est contrôlé d'abord (correctif A, 2026-12-03), même sans état
  // des lieux : auparavant, seul findById() contrôlait l'appartenance, par
  // ricochet, si bien qu'un bail inexistant ou d'une autre organisation
  // sans état des lieux répondait null. Même 404 que create().
  async findByBailId(bailId: string, avecArchives = false) {
    await this.bailAccessible(bailId);
    const [entete] = await this.db
      .select({ id: etatsDesLieux.id })
      .from(etatsDesLieux)
      .where(and(eq(etatsDesLieux.bailId, bailId), isNull(etatsDesLieux.archivedAt)))
      .limit(1);
    if (!entete) {
      return null;
    }
    return this.findById(entete.id, avecArchives);
  }

  // Brouillons abandonnés d'un bail, du plus récent au plus ancien (en-tête
  // seul : motif, date d'abandon, auteur). Limités à l'organisation
  // courante, même jointure que verifierAppartenance.
  async listerAbandonnes(bailId: string) {
    const organisationId = this.requestContext.getOrganisationId();
    const lignes = await this.db
      .select({
        id: etatsDesLieux.id,
        bailId: etatsDesLieux.bailId,
        createdAt: etatsDesLieux.createdAt,
        archivedAt: etatsDesLieux.archivedAt,
        motifAbandon: etatsDesLieux.motifAbandon,
        updatedBy: etatsDesLieux.updatedBy
      })
      .from(etatsDesLieux)
      .innerJoin(baux, eq(baux.id, etatsDesLieux.bailId))
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(
        and(
          eq(etatsDesLieux.bailId, bailId),
          isNotNull(etatsDesLieux.archivedAt),
          organisationId ? eq(bien.organisationId, organisationId) : undefined
        )
      )
      .orderBy(desc(etatsDesLieux.archivedAt));
    return lignes;
  }

  // Abandon d'un brouillon : archivage (jamais de DELETE), motif court
  // obligatoire, refusé dès qu'une phase est signée — un état des lieux
  // signé est un acte, jamais un brouillon. La ligne d'en-tête est
  // verrouillée (FOR UPDATE) le temps de la vérification et de l'écriture ;
  // la signature verrouille la même ligne avant d'écrire
  // (EtatsDesLieuxSignatureService.signerPhase) : les deux s'excluent, une
  // signature ne peut jamais atterrir sur un brouillon abandonné ni un
  // abandon passer entre la vérification et une signature concurrente.
  async abandonner(id: string, dto: AbandonnerEtatDesLieuxDto) {
    const motif = motifAbandonValide(dto.motif);
    if (!motif) {
      throw new BadRequestException("Le motif d'abandon est obligatoire.");
    }
    await this.verifierAppartenance(id);
    const entete = await this.db.transaction(async (tx) => {
      const [actuel] = await tx.select().from(etatsDesLieux).where(eq(etatsDesLieux.id, id)).for("update");
      if (!actuel) {
        throw new NotFoundException("État des lieux introuvable");
      }
      if (actuel.archivedAt) {
        throw new ConflictException("Ce brouillon d'état des lieux est déjà abandonné.");
      }
      const phases = await resoudrePhasesSigneesEtatDesLieux(tx, id);
      if (phases.entreeSignee || phases.sortieSignee) {
        throw new ConflictException(
          "Abandon refusé : cet état des lieux est signé, ce n'est plus un brouillon."
        );
      }
      const [archive] = await mettreAJourAvecAudit(
        tx,
        etatsDesLieux,
        id,
        { archivedAt: new Date(), motifAbandon: motif },
        this.requestContext.getUtilisateurId()
      );
      return archive as typeof etatsDesLieux.$inferSelect | undefined;
    });
    if (!entete) {
      throw new NotFoundException("État des lieux introuvable");
    }
    return this.versDto(entete);
  }

  // Seule nouvelleAdresseLocataire reste modifiable à la main, tant que la
  // sortie n'est pas signée (verifierChampsAutorises,
  // classification-colonnes-etat-des-lieux.ts). dateEntree/dateSortie ne se
  // saisissent plus librement (décision 11, 2026-11-06) : la signature
  // (EtatsDesLieuxSignatureService) ou la déclaration d'entrée papier
  // (EtatDesLieuxEntreePapierService) les pose, avec lieuEntree/lieuSortie,
  // dans leur propre transaction.
  async updateHeader(id: string, dto: UpdateEtatDesLieuxDto) {
    await this.verifierExiste(id);
    const phases = await resoudrePhasesSigneesEtatDesLieux(this.db, id);
    // Le verrou d'abord : un champ figé par une signature reste un conflit
    // (409), une date encore libre est une saisie refusée (400).
    verifierChampsAutorises(phases, etatsDesLieux, { ...dto }, null);
    if (dto.dateEntree !== undefined || dto.dateSortie !== undefined) {
      throw new BadRequestException(MESSAGE_DATES_NON_SAISISSABLES);
    }
    const [entete] = await mettreAJourAvecAudit(
      this.db,
      etatsDesLieux,
      id,
      { ...dto },
      this.requestContext.getUtilisateurId()
    );
    if (!entete) {
      throw new NotFoundException("État des lieux introuvable");
    }
    // mettreAJourAvecAudit est générique sur T extends TableAvecAudit : son
    // type de retour inféré élargit les colonnes propres à `etatsDesLieux`
    // (au-delà d'id/version/updatedAt/updatedBy) — la ligne existe bel et
    // bien avec sa forme complète (WHERE id = ... vient de matcher), ce cast
    // ne fait que rétablir un type déjà correct à l'exécution (même
    // pattern que DocumentsService.update).
    return this.versDto(entete as typeof etatsDesLieux.$inferSelect);
  }

  // Async depuis le chantier signatures (2026-10-25) : entreeSigneeParTous/
  // sortieSigneeParTous sont dérivés de l'existence d'une signature
  // BAILLEUR pour la phase (etat_des_lieux_signature, role='bailleur') —
  // jamais stockés, même principe que `statut` ci-dessous, et jamais
  // dérivés de date_entree/date_sortie (voir resoudrePhaseEtatDesLieuxCourante,
  // apps/backend/src/etats-des-lieux-signature, ces dates pouvant être
  // posées sans aucune signature). Suffisant de ne vérifier QUE le
  // bailleur : EtatsDesLieuxSignatureService écrit toujours sa signature
  // et celle de chaque locataire actif dans UNE SEULE transaction, jamais
  // l'une sans les autres — une signature locataire d'une phase ne peut
  // donc jamais exister sans la signature bailleur de cette même phase
  // (garanti par test, voir
  // etats-des-lieux-signature.integration.spec.ts).
  //
  // entreeSigneeParTous est le verrou (famille A : entrée numérique OU
  // papier) ; entreePapier dit laquelle des deux (null : numérique ou pas
  // encore signée). Les artefacts de la signature numérique se lisent avec
  // phaseSigneeNumeriquement (core), jamais avec entreeSigneeParTous seul.
  private async versDto(entete: typeof etatsDesLieux.$inferSelect) {
    const phases = await resoudrePhasesSigneesEtatDesLieux(this.db, entete.id);
    return {
      ...entete,
      statut: calculerStatutEtatDesLieux(entete.dateEntree, entete.dateSortie),
      entreeSigneeParTous: phases.entreeSignee,
      entreePapier: phases.entreePapier,
      sortieSigneeParTous: phases.sortieSignee
    };
  }

  private versDtoPieceEntree(ligne: typeof etatDesLieuxPieceEntree.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      porteDescription: ligne.porteDescription,
      porteEtatEntree: ligne.porteEtatEntree,
      porteEtatSortie: ligne.porteEtatSortie,
      sonnetteDescription: ligne.sonnetteDescription,
      sonnetteEtatEntree: ligne.sonnetteEtatEntree,
      sonnetteEtatSortie: ligne.sonnetteEtatSortie,
      murDescription: ligne.murDescription,
      murEtatEntree: ligne.murEtatEntree,
      murEtatSortie: ligne.murEtatSortie,
      solDescription: ligne.solDescription,
      solEtatEntree: ligne.solEtatEntree,
      solEtatSortie: ligne.solEtatSortie,
      vitrageVoletsDescription: ligne.vitrageVoletsDescription,
      vitrageVoletsEtatEntree: ligne.vitrageVoletsEtatEntree,
      vitrageVoletsEtatSortie: ligne.vitrageVoletsEtatSortie,
      plafondDescription: ligne.plafondDescription,
      plafondEtatEntree: ligne.plafondEtatEntree,
      plafondEtatSortie: ligne.plafondEtatSortie,
      eclairageDescription: ligne.eclairageDescription,
      eclairageEtatEntree: ligne.eclairageEtatEntree,
      eclairageEtatSortie: ligne.eclairageEtatSortie,
      prisesDescription: ligne.prisesDescription,
      prisesEtatEntree: ligne.prisesEtatEntree,
      prisesEtatSortie: ligne.prisesEtatSortie,
      prisesNombre: ligne.prisesNombre,
      observationsSortie: ligne.observationsSortie
    };
  }

  private versDtoPieceSejour(ligne: typeof etatDesLieuxPieceSejour.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      murDescription: ligne.murDescription,
      murEtatEntree: ligne.murEtatEntree,
      murEtatSortie: ligne.murEtatSortie,
      solDescription: ligne.solDescription,
      solEtatEntree: ligne.solEtatEntree,
      solEtatSortie: ligne.solEtatSortie,
      vitrageVoletsDescription: ligne.vitrageVoletsDescription,
      vitrageVoletsEtatEntree: ligne.vitrageVoletsEtatEntree,
      vitrageVoletsEtatSortie: ligne.vitrageVoletsEtatSortie,
      plafondDescription: ligne.plafondDescription,
      plafondEtatEntree: ligne.plafondEtatEntree,
      plafondEtatSortie: ligne.plafondEtatSortie,
      eclairageDescription: ligne.eclairageDescription,
      eclairageEtatEntree: ligne.eclairageEtatEntree,
      eclairageEtatSortie: ligne.eclairageEtatSortie,
      prisesDescription: ligne.prisesDescription,
      prisesEtatEntree: ligne.prisesEtatEntree,
      prisesEtatSortie: ligne.prisesEtatSortie,
      prisesNombre: ligne.prisesNombre,
      observationsSortie: ligne.observationsSortie
    };
  }

  private versDtoPieceCuisine(ligne: typeof etatDesLieuxPieceCuisine.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      murDescription: ligne.murDescription,
      murEtatEntree: ligne.murEtatEntree,
      murEtatSortie: ligne.murEtatSortie,
      solDescription: ligne.solDescription,
      solEtatEntree: ligne.solEtatEntree,
      solEtatSortie: ligne.solEtatSortie,
      vitrageVoletsDescription: ligne.vitrageVoletsDescription,
      vitrageVoletsEtatEntree: ligne.vitrageVoletsEtatEntree,
      vitrageVoletsEtatSortie: ligne.vitrageVoletsEtatSortie,
      plafondDescription: ligne.plafondDescription,
      plafondEtatEntree: ligne.plafondEtatEntree,
      plafondEtatSortie: ligne.plafondEtatSortie,
      eclairageDescription: ligne.eclairageDescription,
      eclairageEtatEntree: ligne.eclairageEtatEntree,
      eclairageEtatSortie: ligne.eclairageEtatSortie,
      prisesDescription: ligne.prisesDescription,
      prisesEtatEntree: ligne.prisesEtatEntree,
      prisesEtatSortie: ligne.prisesEtatSortie,
      prisesNombre: ligne.prisesNombre,
      observationsSortie: ligne.observationsSortie,
      placardsDescription: ligne.placardsDescription,
      placardsEtatEntree: ligne.placardsEtatEntree,
      placardsEtatSortie: ligne.placardsEtatSortie,
      evierDescription: ligne.evierDescription,
      evierEtatEntree: ligne.evierEtatEntree,
      evierEtatSortie: ligne.evierEtatSortie,
      plaquesCuissonDescription: ligne.plaquesCuissonDescription,
      plaquesCuissonEtatEntree: ligne.plaquesCuissonEtatEntree,
      plaquesCuissonEtatSortie: ligne.plaquesCuissonEtatSortie,
      hotteDescription: ligne.hotteDescription,
      hotteEtatEntree: ligne.hotteEtatEntree,
      hotteEtatSortie: ligne.hotteEtatSortie,
      electromenagerDescription: ligne.electromenagerDescription
    };
  }

  private versDtoCompteurs(ligne: typeof etatDesLieuxCompteurs.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      electriciteNumeroCompteurEntree: ligne.electriciteNumeroCompteurEntree,
      electriciteNumeroCompteurSortie: ligne.electriciteNumeroCompteurSortie,
      electriciteReleveHpEntree: ligne.electriciteReleveHpEntree,
      electriciteReleveHpSortie: ligne.electriciteReleveHpSortie,
      electriciteReleveHcEntree: ligne.electriciteReleveHcEntree,
      electriciteReleveHcSortie: ligne.electriciteReleveHcSortie,
      electriciteAncienOccupantEntree: ligne.electriciteAncienOccupantEntree,
      electriciteAncienOccupantSortie: ligne.electriciteAncienOccupantSortie,
      gazNumeroCompteurEntree: ligne.gazNumeroCompteurEntree,
      gazNumeroCompteurSortie: ligne.gazNumeroCompteurSortie,
      gazReleveEntree: ligne.gazReleveEntree,
      gazReleveSortie: ligne.gazReleveSortie,
      eauReleveFroideEntree: ligne.eauReleveFroideEntree,
      eauReleveFroideSortie: ligne.eauReleveFroideSortie,
      eauReleveChaudeEntree: ligne.eauReleveChaudeEntree,
      eauReleveChaudeSortie: ligne.eauReleveChaudeSortie
    };
  }

  private versDtoPieceChambre(ligne: typeof etatDesLieuxPiecesChambre.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      numero: ligne.numero,
      murDescription: ligne.murDescription,
      murEtatEntree: ligne.murEtatEntree,
      murEtatSortie: ligne.murEtatSortie,
      solDescription: ligne.solDescription,
      solEtatEntree: ligne.solEtatEntree,
      solEtatSortie: ligne.solEtatSortie,
      vitrageVoletsDescription: ligne.vitrageVoletsDescription,
      vitrageVoletsEtatEntree: ligne.vitrageVoletsEtatEntree,
      vitrageVoletsEtatSortie: ligne.vitrageVoletsEtatSortie,
      plafondDescription: ligne.plafondDescription,
      plafondEtatEntree: ligne.plafondEtatEntree,
      plafondEtatSortie: ligne.plafondEtatSortie,
      eclairageDescription: ligne.eclairageDescription,
      eclairageEtatEntree: ligne.eclairageEtatEntree,
      eclairageEtatSortie: ligne.eclairageEtatSortie,
      prisesDescription: ligne.prisesDescription,
      prisesEtatEntree: ligne.prisesEtatEntree,
      prisesEtatSortie: ligne.prisesEtatSortie,
      prisesNombre: ligne.prisesNombre,
      observationsSortie: ligne.observationsSortie,
      ajouteeApresSignatureEntree: ligne.ajouteeApresSignatureEntree
    };
  }

  private versDtoPieceSalleDeBain(ligne: typeof etatDesLieuxPiecesSalleDeBain.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      numero: ligne.numero,
      murDescription: ligne.murDescription,
      murEtatEntree: ligne.murEtatEntree,
      murEtatSortie: ligne.murEtatSortie,
      solDescription: ligne.solDescription,
      solEtatEntree: ligne.solEtatEntree,
      solEtatSortie: ligne.solEtatSortie,
      vitrageVoletsDescription: ligne.vitrageVoletsDescription,
      vitrageVoletsEtatEntree: ligne.vitrageVoletsEtatEntree,
      vitrageVoletsEtatSortie: ligne.vitrageVoletsEtatSortie,
      plafondDescription: ligne.plafondDescription,
      plafondEtatEntree: ligne.plafondEtatEntree,
      plafondEtatSortie: ligne.plafondEtatSortie,
      eclairageDescription: ligne.eclairageDescription,
      eclairageEtatEntree: ligne.eclairageEtatEntree,
      eclairageEtatSortie: ligne.eclairageEtatSortie,
      prisesDescription: ligne.prisesDescription,
      prisesEtatEntree: ligne.prisesEtatEntree,
      prisesEtatSortie: ligne.prisesEtatSortie,
      prisesNombre: ligne.prisesNombre,
      observationsSortie: ligne.observationsSortie,
      ajouteeApresSignatureEntree: ligne.ajouteeApresSignatureEntree,
      lavaboDescription: ligne.lavaboDescription,
      lavaboEtatEntree: ligne.lavaboEtatEntree,
      lavaboEtatSortie: ligne.lavaboEtatSortie,
      baignoireDescription: ligne.baignoireDescription,
      baignoireEtatEntree: ligne.baignoireEtatEntree,
      baignoireEtatSortie: ligne.baignoireEtatSortie
    };
  }

  private versDtoPieceWc(ligne: typeof etatDesLieuxPiecesWc.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      numero: ligne.numero,
      murDescription: ligne.murDescription,
      murEtatEntree: ligne.murEtatEntree,
      murEtatSortie: ligne.murEtatSortie,
      solDescription: ligne.solDescription,
      solEtatEntree: ligne.solEtatEntree,
      solEtatSortie: ligne.solEtatSortie,
      vitrageVoletsDescription: ligne.vitrageVoletsDescription,
      vitrageVoletsEtatEntree: ligne.vitrageVoletsEtatEntree,
      vitrageVoletsEtatSortie: ligne.vitrageVoletsEtatSortie,
      plafondDescription: ligne.plafondDescription,
      plafondEtatEntree: ligne.plafondEtatEntree,
      plafondEtatSortie: ligne.plafondEtatSortie,
      eclairageDescription: ligne.eclairageDescription,
      eclairageEtatEntree: ligne.eclairageEtatEntree,
      eclairageEtatSortie: ligne.eclairageEtatSortie,
      prisesDescription: ligne.prisesDescription,
      prisesEtatEntree: ligne.prisesEtatEntree,
      prisesEtatSortie: ligne.prisesEtatSortie,
      prisesNombre: ligne.prisesNombre,
      observationsSortie: ligne.observationsSortie,
      ajouteeApresSignatureEntree: ligne.ajouteeApresSignatureEntree,
      lavaboDescription: ligne.lavaboDescription,
      lavaboEtatEntree: ligne.lavaboEtatEntree,
      lavaboEtatSortie: ligne.lavaboEtatSortie,
      wcDescription: ligne.wcDescription,
      wcEtatEntree: ligne.wcEtatEntree,
      wcEtatSortie: ligne.wcEtatSortie
    };
  }

  private versDtoPieceAutre(ligne: typeof etatDesLieuxPiecesAutre.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      numero: ligne.numero,
      libelle: ligne.libelle,
      murDescription: ligne.murDescription,
      murEtatEntree: ligne.murEtatEntree,
      murEtatSortie: ligne.murEtatSortie,
      solDescription: ligne.solDescription,
      solEtatEntree: ligne.solEtatEntree,
      solEtatSortie: ligne.solEtatSortie,
      vitrageVoletsDescription: ligne.vitrageVoletsDescription,
      vitrageVoletsEtatEntree: ligne.vitrageVoletsEtatEntree,
      vitrageVoletsEtatSortie: ligne.vitrageVoletsEtatSortie,
      plafondDescription: ligne.plafondDescription,
      plafondEtatEntree: ligne.plafondEtatEntree,
      plafondEtatSortie: ligne.plafondEtatSortie,
      eclairageDescription: ligne.eclairageDescription,
      eclairageEtatEntree: ligne.eclairageEtatEntree,
      eclairageEtatSortie: ligne.eclairageEtatSortie,
      prisesDescription: ligne.prisesDescription,
      prisesEtatEntree: ligne.prisesEtatEntree,
      prisesEtatSortie: ligne.prisesEtatSortie,
      prisesNombre: ligne.prisesNombre,
      observationsSortie: ligne.observationsSortie,
      ajouteeApresSignatureEntree: ligne.ajouteeApresSignatureEntree
    };
  }

  // commentaire est exclu du Sync Stream (texte libre non maîtrisé,
  // réplication locale non chiffrée) mais reste légitimement exposé ici :
  // affiché dans ClesSection.tsx (app desktop authentifiée) — même
  // décision que RemboursementsService.versDto pour commentaire.
  private versDtoCles(ligne: typeof etatDesLieuxCles.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      typeCle: ligne.typeCle,
      libelleAutre: ligne.libelleAutre,
      nombreEntree: ligne.nombreEntree,
      nombreSortie: ligne.nombreSortie,
      commentaire: ligne.commentaire,
      commentaireSortie: ligne.commentaireSortie,
      ajouteeApresSignatureEntree: ligne.ajouteeApresSignatureEntree
    };
  }

  // commentaire : même décision que versDtoCles ci-dessus — affiché dans
  // EquipementsDiversSection.tsx.
  private versDtoEquipementDivers(ligne: typeof etatDesLieuxEquipementsDivers.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      libelle: ligne.libelle,
      nombreEntree: ligne.nombreEntree,
      etatEntree: ligne.etatEntree,
      nombreSortie: ligne.nombreSortie,
      etatSortie: ligne.etatSortie,
      commentaire: ligne.commentaire,
      commentaireSortie: ligne.commentaireSortie,
      ajouteeApresSignatureEntree: ligne.ajouteeApresSignatureEntree
    };
  }

  // commentaire : même décision que versDtoCles ci-dessus — affiché dans
  // InventaireSection.tsx. Utilisé uniquement par le chemin d'écriture
  // (upsertEtArchiverParElementId) : le chemin de lecture (findById) a sa
  // propre projection déjà explicite, enrichie du libellé/catégorie de
  // l'élément via jointure sur elements_inventaire_meuble.
  private versDtoInventaire(ligne: typeof etatDesLieuxInventaire.$inferSelect) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      etatDesLieuxId: ligne.etatDesLieuxId,
      elementId: ligne.elementId,
      nombreEntree: ligne.nombreEntree,
      etatEntree: ligne.etatEntree,
      nombreSortie: ligne.nombreSortie,
      etatSortie: ligne.etatSortie,
      commentaire: ligne.commentaire,
      commentaireSortie: ligne.commentaireSortie,
      ajouteeApresSignatureEntree: ligne.ajouteeApresSignatureEntree
    };
  }

  async submitPieceEntree(etatDesLieuxId: string, dto: SubmitPieceEntreeDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertUnique(etatDesLieuxPieceEntree, etatDesLieuxId, champsPieceEntree(dto), (ligne) =>
      this.versDtoPieceEntree(ligne)
    );
  }

  async submitPieceSejour(etatDesLieuxId: string, dto: SubmitPieceSejourDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertUnique(etatDesLieuxPieceSejour, etatDesLieuxId, champsPieceSejour(dto), (ligne) =>
      this.versDtoPieceSejour(ligne)
    );
  }

  async submitPieceCuisine(etatDesLieuxId: string, dto: SubmitPieceCuisineDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertUnique(etatDesLieuxPieceCuisine, etatDesLieuxId, champsPieceCuisine(dto), (ligne) =>
      this.versDtoPieceCuisine(ligne)
    );
  }

  async submitPieceChambre(etatDesLieuxId: string, dto: SubmitPieceChambreDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertParNumero(
      etatDesLieuxPiecesChambre,
      etatDesLieuxId,
      dto.numero,
      champsPieceAvecNumero(dto),
      (ligne) => this.versDtoPieceChambre(ligne)
    );
  }

  async submitPieceSalleDeBain(etatDesLieuxId: string, dto: SubmitPieceSalleDeBainDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertParNumero(
      etatDesLieuxPiecesSalleDeBain,
      etatDesLieuxId,
      dto.numero,
      champsPieceSalleDeBain(dto),
      (ligne) => this.versDtoPieceSalleDeBain(ligne)
    );
  }

  async submitPieceWc(etatDesLieuxId: string, dto: SubmitPieceWcDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertParNumero(etatDesLieuxPiecesWc, etatDesLieuxId, dto.numero, champsPieceWc(dto), (ligne) =>
      this.versDtoPieceWc(ligne)
    );
  }

  async submitPieceAutre(etatDesLieuxId: string, dto: SubmitPieceAutreDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertParNumero(etatDesLieuxPiecesAutre, etatDesLieuxId, dto.numero, champsPieceAutre(dto), (ligne) =>
      this.versDtoPieceAutre(ligne)
    );
  }

  async submitCompteurs(etatDesLieuxId: string, dto: SubmitCompteursDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertUnique(etatDesLieuxCompteurs, etatDesLieuxId, champsCompteurs(dto), (ligne) =>
      this.versDtoCompteurs(ligne)
    );
  }

  async submitCles(etatDesLieuxId: string, dto: SubmitClesDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertEtArchiverParId(
      etatDesLieuxCles,
      etatDesLieuxId,
      dto.lignes.map((ligne) => ({
        id: ligne.id,
        champs: champsDefinis({
          typeCle: ligne.typeCle,
          libelleAutre: ligne.libelleAutre,
          nombreEntree: ligne.nombreEntree,
          nombreSortie: ligne.nombreSortie,
          commentaire: ligne.commentaire,
          commentaireSortie: ligne.commentaireSortie
        })
      })),
      dto.idsASupprimer ?? [],
      (ligne) => this.versDtoCles(ligne)
    );
  }

  async submitEquipementsDivers(etatDesLieuxId: string, dto: SubmitEquipementsDiversDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertEtArchiverParId(
      etatDesLieuxEquipementsDivers,
      etatDesLieuxId,
      dto.lignes.map((ligne) => ({
        id: ligne.id,
        champs: champsDefinis({
          libelle: ligne.libelle,
          nombreEntree: ligne.nombreEntree,
          etatEntree: ligne.etatEntree,
          nombreSortie: ligne.nombreSortie,
          etatSortie: ligne.etatSortie,
          commentaire: ligne.commentaire,
          commentaireSortie: ligne.commentaireSortie
        })
      })),
      dto.idsASupprimer ?? [],
      (ligne) => this.versDtoEquipementDivers(ligne)
    );
  }

  async submitInventaire(etatDesLieuxId: string, dto: SubmitInventaireDto) {
    await this.verifierExiste(etatDesLieuxId);
    return this.upsertEtArchiverParElementId(
      etatDesLieuxId,
      dto.lignes.map((ligne) => ({
        elementId: ligne.elementId,
        champs: champsDefinis({
          nombreEntree: ligne.nombreEntree,
          etatEntree: ligne.etatEntree,
          nombreSortie: ligne.nombreSortie,
          etatSortie: ligne.etatSortie,
          commentaire: ligne.commentaire,
          commentaireSortie: ligne.commentaireSortie
        })
      })),
      dto.elementsASupprimer ?? []
    );
  }

  // Contrôle d'appartenance (Priorité 4, chantier scoping multi-organisation,
  // 2026-09-19) : verifierExiste() ne vérifiait jusqu'ici que l'existence de
  // la ligne, jamais l'appartenance à l'organisation — appelée en première
  // ligne par updateHeader() et les 11 submitX() (pièces, compteurs, clés,
  // équipements divers, inventaire). Ce sont des documents à valeur légale
  // dont le contenu source serait corrompu par une écriture d'une autre
  // organisation, même si la génération docx en sortie reste protégée (B3).
  // Délègue la vérification d'organisation à verifierAppartenance()
  // ci-dessous, le même helper que findById() (Sous-commit 5c) — un seul
  // point de vérité, même message "n'existe pas" dans les deux cas, aucune
  // différence observable. Seuls les 11 submitX() appellent verifierExiste()
  // en interne (vérifié par grep) ; aucun autre appelant.
  // Abandon d'un brouillon (2026-11-05) : un état des lieux archivé reste
  // lisible (findById) mais n'accepte plus aucune écriture — refus après
  // le contrôle d'appartenance, pour ne rien révéler d'une autre
  // organisation.
  private async verifierExiste(etatDesLieuxId: string): Promise<void> {
    const [entete] = await this.db
      .select({ id: etatsDesLieux.id, archivedAt: etatsDesLieux.archivedAt })
      .from(etatsDesLieux)
      .where(eq(etatsDesLieux.id, etatDesLieuxId))
      .limit(1);
    if (!entete) {
      throw new NotFoundException("État des lieux introuvable");
    }
    await this.verifierAppartenance(etatDesLieuxId);
    if (entete.archivedAt) {
      throw new ConflictException(MESSAGE_BROUILLON_ABANDONNE);
    }
  }

  // Bail existant et de l'organisation courante (jointure baux ->
  // appartements -> bien, comme GarantsService.create), sinon 404 « Bail
  // introuvable », identique pour « inexistant » et « autre organisation ».
  // Hors contexte HTTP, seule l'existence est vérifiée, comme ailleurs.
  private async bailAccessible(bailId: string): Promise<{ appartementId: string }> {
    const organisationId = this.requestContext.getOrganisationId();
    const [bail] = await this.db
      .select({ appartementId: baux.appartementId })
      .from(baux)
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(and(eq(baux.id, bailId), ...(organisationId ? [eq(bien.organisationId, organisationId)] : [])))
      .limit(1);
    if (!bail) {
      throw new NotFoundException("Bail introuvable");
    }
    return bail;
  }

  // Extrait de findById() (Sous-commit 5c) : etatsDesLieux n'a pas de
  // colonne organisationId directe, le contrôle passe par une triple
  // jointure baux -> appartements -> bien (via bailId), même chemin que
  // findAll() des autres services de cette profondeur. Skip si
  // organisationId absent (hors contexte HTTP, comportement préexistant
  // préservé). Suppose que l'existence de la ligne a déjà été vérifiée par
  // l'appelant.
  private async verifierAppartenance(etatDesLieuxId: string): Promise<void> {
    const organisationId = this.requestContext.getOrganisationId();
    if (!organisationId) {
      return;
    }
    const [ligne] = await this.db
      .select({ id: etatsDesLieux.id })
      .from(etatsDesLieux)
      .innerJoin(baux, eq(baux.id, etatsDesLieux.bailId))
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(and(eq(etatsDesLieux.id, etatDesLieuxId), eq(bien.organisationId, organisationId)))
      .limit(1);
    if (!ligne) {
      throw new NotFoundException("État des lieux introuvable");
    }
  }

  // Upsert d'une table 1:1 avec l'état des lieux (contrainte unique sur
  // etat_des_lieux_id) : entrée, séjour, cuisine, compteurs. `projeter`
  // applique la projection explicite propre à la table appelante (versDto*
  // ci-dessus) plutôt que de renvoyer la ligne brute — cette méthode reste
  // générique sur T, elle ne peut pas connaître elle-même le bon jeu de
  // colonnes à exposer.
  private async upsertUnique<
    T extends PgTable & {
      id: AnyColumn;
      etatDesLieuxId: AnyColumn;
      version: AnyColumn;
      updatedAt: AnyColumn;
      updatedBy: AnyColumn;
    },
    R
  >(
    table: T,
    etatDesLieuxId: string,
    champs: Record<string, unknown>,
    projeter: (ligne: T["$inferSelect"]) => R
  ): Promise<R> {
    const utilisateurId = this.requestContext.getUtilisateurId();
    const phases = await resoudrePhasesSigneesEtatDesLieux(this.db, etatDesLieuxId);
    const [existant] = await this.db
      .select()
      .from(table)
      .where(eq(table.etatDesLieuxId, etatDesLieuxId))
      .limit(1);
    verifierChampsAutorises(phases, table, champs, (existant as Record<string, unknown> | undefined) ?? null);
    if (existant) {
      const [ligne] = await mettreAJourAvecAudit(this.db, table, (existant as { id: string }).id, champs, utilisateurId);
      if (!ligne) {
        throw new NotFoundException("État des lieux introuvable");
      }
      return projeter(ligne as T["$inferSelect"]);
    }
    const [ligne] = await this.db
      .insert(table)
      .values({ etatDesLieuxId, ...champs, updatedBy: utilisateurId } as T["$inferInsert"])
      .returning();
    if (!ligne) {
      throw new Error("Échec de l'enregistrement de la pièce");
    }
    return projeter(ligne);
  }

  // Upsert d'une table à occurrences multiples, clé (etat_des_lieux_id,
  // numero) : chambres, salles de bain, wc, autres pièces.
  // Même principe que upsertUnique ci-dessus : `projeter` applique la
  // projection explicite propre à la table appelante, cette méthode reste
  // générique sur T.
  private async upsertParNumero<
    T extends PgTable & {
      id: AnyColumn;
      etatDesLieuxId: AnyColumn;
      numero: AnyColumn;
      version: AnyColumn;
      updatedAt: AnyColumn;
      updatedBy: AnyColumn;
    },
    R
  >(
    table: T,
    etatDesLieuxId: string,
    numero: number,
    champs: Record<string, unknown>,
    projeter: (ligne: T["$inferSelect"]) => R
  ): Promise<R> {
    const utilisateurId = this.requestContext.getUtilisateurId();
    const phases = await resoudrePhasesSigneesEtatDesLieux(this.db, etatDesLieuxId);
    const [existant] = await this.db
      .select()
      .from(table)
      .where(and(eq(table.etatDesLieuxId, etatDesLieuxId), eq(table.numero, numero)))
      .limit(1);
    // Une pièce absente à l'entrée suit la règle des lignes ajoutées après coup :
    // champs de sortie seulement (plus le libellé, l'identité d'une autre
    // pièce), et plus aucun ajout une fois la sortie signée.
    const identite = CHAMPS_IDENTITE_PAR_TABLE.get(table);
    if (!existant && phases.sortieSignee) {
      throw new ConflictException(
        "Modification refusée : aucune nouvelle pièce ne peut être ajoutée, la sortie de cet état des lieux est signée."
      );
    }
    verifierChampsAutorises(
      phases,
      table,
      champs,
      (existant as Record<string, unknown> | undefined) ?? (identite ? champsIdentiteSoumis(champs, identite) : null)
    );
    if (existant) {
      const [ligne] = await mettreAJourAvecAudit(this.db, table, (existant as { id: string }).id, champs, utilisateurId);
      if (!ligne) {
        throw new NotFoundException("État des lieux introuvable");
      }
      return projeter(ligne as T["$inferSelect"]);
    }
    const [ligne] = await this.db
      .insert(table)
      .values({
        etatDesLieuxId,
        numero,
        ...champs,
        ajouteeApresSignatureEntree: phases.entreeSignee,
        updatedBy: utilisateurId
      } as T["$inferInsert"])
      .returning();
    if (!ligne) {
      throw new Error("Échec de l'enregistrement de la pièce");
    }
    return projeter(ligne);
  }

  // Upsert par id explicite pour une liste (clés, équipements divers) :
  // jamais un remplacement en bloc. Une ligne sans id est une nouvelle
  // ligne ; une ligne avec un id qui ne correspond à aucune ligne
  // existante est une erreur (id périmé ou étranger) ; une ligne
  // existante non mentionnée dans `lignes` n'est jamais touchée. La
  // suppression n'est jamais implicite : seuls les ids listés dans
  // `idsASupprimer` sont archivés (jamais de DELETE sur une table
  // métier, CLAUDE.md). Sans cette contrainte, une soumission de sortie
  // qui ne renverrait pas les lignes déjà saisies à l'entrée les aurait
  // silencieusement effacées. Même principe que upsertUnique/
  // upsertParNumero : `projeter` applique la projection explicite propre
  // à la table appelante, cette méthode reste générique sur T.
  private async upsertEtArchiverParId<
    T extends PgTable & {
      id: AnyColumn;
      etatDesLieuxId: AnyColumn;
      archivedAt: AnyColumn;
      version: AnyColumn;
      updatedAt: AnyColumn;
      updatedBy: AnyColumn;
    },
    R
  >(
    table: T,
    etatDesLieuxId: string,
    lignes: { id?: string | undefined; champs: Record<string, unknown> }[],
    idsASupprimer: string[],
    projeter: (ligne: T["$inferSelect"]) => R
  ): Promise<R[]> {
    const utilisateurId = this.requestContext.getUtilisateurId();
    return this.db.transaction(async (tx) => {
      const phases = await resoudrePhasesSigneesEtatDesLieux(tx, etatDesLieuxId);
      const existantes = await tx
        .select()
        .from(table)
        .where(and(eq(table.etatDesLieuxId, etatDesLieuxId), isNull(table.archivedAt)));
      const idsExistants = new Set(existantes.map((ligne) => (ligne as { id: string }).id));
      const parId = new Map(existantes.map((ligne) => [(ligne as { id: string }).id, ligne as Record<string, unknown>]));

      // Ligne neuve avec un id créé par le téléphone (chantier hors
      // connexion, option A de Jimmy, 2026-12-12) : rejouer un envoi dont
      // la réponse s'est perdue met à jour la même ligne au lieu d'en
      // insérer une seconde. Seul un UUID v7 (convention des tables
      // métier) jamais vu dans TOUTE la table est accepté comme nouvel
      // id : l'id d'une ligne d'un autre état des lieux ou d'une ligne
      // archivée reste refusé comme avant (404) — jamais de correction de
      // la mauvaise ligne, jamais de résurrection d'une ligne archivée.
      const idsNeufs = lignes.map((ligne) => ligne.id).filter((id): id is string => !!id && !idsExistants.has(id));
      if (new Set(idsNeufs).size !== idsNeufs.length) {
        throw new BadRequestException("Deux nouvelles lignes ne peuvent pas porter le même identifiant.");
      }
      const idNonV7 = idsNeufs.find((id) => !UUID_V7.test(id));
      if (idNonV7) {
        throw new NotFoundException(`Ligne ${idNonV7} introuvable pour cet état des lieux`);
      }
      if (idsNeufs.length > 0) {
        const [dejaUtilise] = await tx
          .select()
          .from(table)
          .where(inArray(table.id, idsNeufs))
          .limit(1);
        if (dejaUtilise) {
          throw new NotFoundException(`Ligne ${(dejaUtilise as { id: string }).id} introuvable pour cet état des lieux`);
        }
      }

      for (const ligne of lignes) {
        if (ligne.id && idsExistants.has(ligne.id)) {
          verifierChampsAutorises(phases, table, ligne.champs, parId.get(ligne.id) ?? null);
          const [misAJour] = await mettreAJourAvecAudit(tx, table, ligne.id, ligne.champs, utilisateurId);
          if (!misAJour) {
            throw new NotFoundException(`Ligne ${ligne.id} introuvable pour cet état des lieux`);
          }
        } else {
          // Verrou de signature (revue 2026-10-25) : une ligne NEUVE après
          // la signature d'entrée représente un élément absent à l'entrée
          // et découvert avant la sortie (ex. une clé remise en cours de
          // bail) — autorisée UNIQUEMENT si elle ne renseigne aucun champ
          // "entree", seulement son identité (typeCle/libelleAutre,
          // libelle — CHAMPS_IDENTITE_PAR_TABLE) et des champs "sortie".
          // Plus aucune ligne neuve, quelle qu'elle soit, une fois la
          // sortie signée (document définitivement clos).
          if (phases.sortieSignee) {
            throw new ConflictException(
              "Modification refusée : aucune nouvelle ligne ne peut être ajoutée, la sortie de cet état des lieux est signée."
            );
          }
          if (phases.entreeSignee) {
            const identiteSoumise = champsIdentiteSoumis(
              ligne.champs,
              CHAMPS_IDENTITE_PAR_TABLE.get(table) ?? new Set<string>()
            );
            // `identiteSoumise` jouée comme "ligne existante" : verifierChampsAutorises
            // compare chaque champ d'identité à lui-même (toujours égal, donc
            // jamais gelé), tandis qu'un champ "entree" ou "commune" non listé
            // comme identité (ex. commentaire) n'a pas d'équivalent dans
            // `identiteSoumise` — comparaison à `undefined`, jamais égale,
            // donc normalement gelé comme sur une ligne existante.
            verifierChampsAutorises(phases, table, ligne.champs, identiteSoumise);
          }
          // Posé ici, à l'écriture — jamais déduit après coup d'un
          // horodatage ou d'un id (voir le commentaire sur la colonne,
          // packages/db/src/schema/etat-des-lieux-cles.ts, pour la
          // régression de test qui a motivé ce choix).
          await tx.insert(table).values({
            ...(ligne.id && { id: ligne.id }),
            etatDesLieuxId,
            ...ligne.champs,
            ajouteeApresSignatureEntree: phases.entreeSignee,
            updatedBy: utilisateurId
          } as T["$inferInsert"]);
        }
      }

      for (const id of idsASupprimer) {
        if (!idsExistants.has(id)) {
          throw new NotFoundException(`Ligne ${id} introuvable pour cet état des lieux`);
        }
        // Verrou de signature (revue 2026-10-26) : une ligne qui existait
        // déjà AU MOMENT de la signature d'entrée ne peut plus être
        // archivée ensuite — au même titre qu'une modification de ses
        // champs. En revanche une ligne ajoutée APRÈS cette signature
        // (ex. une clé remise en cours de bail, cf. le cas symétrique à
        // l'insertion ci-dessus) reste retirable tant que la sortie n'est
        // pas signée : elle ne décrit rien qui ait été constaté à l'entrée,
        // la retirer ne revient pas à corriger un fait déjà acté. Distingué
        // par le booléen posé à l'écriture (ajouteeApresSignatureEntree),
        // jamais par un horodatage ou un id — voir le commentaire sur la
        // colonne (packages/db/src/schema/etat-des-lieux-cles.ts).
        if (phases.sortieSignee) {
          throw new ConflictException(
            `Modification refusée : impossible d'archiver la ligne ${id}, la sortie de cet état des lieux est signée.`
          );
        }
        if (phases.entreeSignee && !parId.get(id)?.["ajouteeApresSignatureEntree"]) {
          throw new ConflictException(
            `Modification refusée : impossible d'archiver la ligne ${id}, l'entrée de cet état des lieux est signée.`
          );
        }
        const [archivee] = await mettreAJourAvecAudit(tx, table, id, { archivedAt: new Date() }, utilisateurId);
        if (!archivee) {
          throw new NotFoundException(`Ligne ${id} introuvable pour cet état des lieux`);
        }
      }

      const lignesActives = await tx
        .select()
        .from(table)
        .where(and(eq(table.etatDesLieuxId, etatDesLieuxId), isNull(table.archivedAt)));
      return lignesActives.map((ligne) => projeter(ligne as T["$inferSelect"]));
    });
  }

  // Même principe que upsertEtArchiverParId, mais pour l'inventaire
  // meublé : elementId est déjà une clé naturelle stable (contrainte
  // d'unicité (etat_des_lieux_id, element_id) en base), pas besoin d'un
  // id de ligne allé-retour côté client.
  private async upsertEtArchiverParElementId(
    etatDesLieuxId: string,
    lignes: { elementId: string; champs: Record<string, unknown> }[],
    elementsASupprimer: string[]
  ) {
    const utilisateurId = this.requestContext.getUtilisateurId();
    return this.db.transaction(async (tx) => {
      const phases = await resoudrePhasesSigneesEtatDesLieux(tx, etatDesLieuxId);
      const existantes = await tx
        .select()
        .from(etatDesLieuxInventaire)
        .where(
          and(eq(etatDesLieuxInventaire.etatDesLieuxId, etatDesLieuxId), isNull(etatDesLieuxInventaire.archivedAt))
        );
      const parElementId = new Map(existantes.map((ligne) => [ligne.elementId, ligne]));

      for (const ligne of lignes) {
        const existante = parElementId.get(ligne.elementId);
        if (existante) {
          verifierChampsAutorises(phases, etatDesLieuxInventaire, ligne.champs, existante as Record<string, unknown>);
          await mettreAJourAvecAudit(tx, etatDesLieuxInventaire, existante.id, ligne.champs, utilisateurId);
        } else {
          // Même règle que upsertEtArchiverParId ci-dessus : plus aucune
          // ligne neuve une fois la sortie signée ; après l'entrée seule,
          // une ligne neuve est autorisée uniquement sans champ "entree"
          // (elementId est l'identité ici, mais c'est une colonne
          // structurelle jamais présente dans `ligne.champs` — pas besoin
          // de l'y réinjecter comme pour cles/équipements divers).
          if (phases.sortieSignee) {
            throw new ConflictException(
              "Modification refusée : aucune nouvelle ligne d'inventaire ne peut être ajoutée, la sortie de cet état des lieux est signée."
            );
          }
          if (phases.entreeSignee) {
            verifierChampsAutorises(phases, etatDesLieuxInventaire, ligne.champs, null);
          }
          await tx.insert(etatDesLieuxInventaire).values({
            etatDesLieuxId,
            elementId: ligne.elementId,
            ...ligne.champs,
            ajouteeApresSignatureEntree: phases.entreeSignee,
            updatedBy: utilisateurId
          });
        }
      }

      for (const elementId of elementsASupprimer) {
        const existante = parElementId.get(elementId);
        if (!existante) {
          throw new NotFoundException(`Élément ${elementId} introuvable dans l'inventaire de cet état des lieux`);
        }
        // Même règle que upsertEtArchiverParId ci-dessus : une ligne
        // ajoutée après la signature d'entrée reste retirable jusqu'à la
        // signature de sortie ; une ligne qui existait déjà à l'entrée ne
        // l'est plus une fois celle-ci signée.
        if (phases.sortieSignee) {
          throw new ConflictException(
            `Modification refusée : impossible d'archiver l'élément ${elementId}, la sortie de cet état des lieux est signée.`
          );
        }
        if (phases.entreeSignee && !existante.ajouteeApresSignatureEntree) {
          throw new ConflictException(
            `Modification refusée : impossible d'archiver l'élément ${elementId}, l'entrée de cet état des lieux est signée.`
          );
        }
        await mettreAJourAvecAudit(
          tx,
          etatDesLieuxInventaire,
          existante.id,
          { archivedAt: new Date() },
          utilisateurId
        );
      }

      const lignesActives = await tx
        .select()
        .from(etatDesLieuxInventaire)
        .where(
          and(eq(etatDesLieuxInventaire.etatDesLieuxId, etatDesLieuxId), isNull(etatDesLieuxInventaire.archivedAt))
        );
      return lignesActives.map((ligne) => this.versDtoInventaire(ligne));
    });
  }
}
