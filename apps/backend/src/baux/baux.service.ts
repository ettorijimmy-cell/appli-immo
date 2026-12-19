import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  calculerDecompositionEcheanceEntree,
  calculerEcheanceMoisFinACreer,
  calculerResteARembourser,
  calculerStatutAppartementApresResiliation,
  calculerTropPercuTotalResiliation,
  centimesVersMontant,
  classerEcheancesParRapportAFin,
  deciderEcheanceApresFin,
  echeancesACorrigerApresCorrection,
  estDateIsoValide,
  MESSAGE_LOYER_BAIL_BROUILLON,
  MESSAGE_LOYER_CORRIGE_IDENTIQUE,
  MESSAGE_LOYER_NON_RENSEIGNE,
  MESSAGE_MOTIF_OBLIGATOIRE,
  MESSAGE_RESILIATION_PREAVIS_INCOHERENT,
  MESSAGE_REVISION_INTERDITE_DPE,
  messageEcheancesACorriger,
  MESSAGE_DEPOT_VIDE_HORS_BROUILLON,
  MESSAGE_LOYER_VIDE_HORS_BROUILLON,
  MESSAGE_MODELE_COURRIER_ABSENT_CORRECTION,
  MESSAGE_TRIMESTRE_REFERENCE_ABSENT,
  avertissementCourrierRevisionCorrige,
  calculerRevisionLoyer,
  messageCourrierRevisionDejaEnvoye,
  messageTacheRevisionAnnulee,
  motifAnnulationRevisionHorsBriky,
  messageCourrierRevisionMisAJour,
  dateConvenueRattachee,
  messageRefusDateEffetHorsBriky,
  messageRefusHorsBrikyAvantPremierAnniversaire,
  messageRefusPeriodeDejaTraitee,
  messageRefusRevisionPlusRecente,
  messageVerrouLoyer,
  MESSAGE_PROVISIONS_BAIL_BROUILLON,
  MESSAGE_PROVISIONS_IDENTIQUES,
  messageCorrectionProvisions,
  messageRefusDateEffetProvisions,
  messageVerrouProvisions,
  planCorrectionProvisions,
  montantEnCentimes,
  motifRenseigne,
  peutActiverBail,
  preremplirLoyerBail,
  recalculerEcheanceMoisFin,
  refusDateFinResiliation,
  refusDateFinResiliationApresPreavis,
  revisionInterditeParDpe,
  loyerALaSignature,
  verifierPlafondDepotGarantie,
  type DecisionEcheanceApresFin
} from "core";
import {
  appartements,
  bailPreavis,
  baux,
  bien,
  correctionProvisions,
  journalAudit,
  mettreAJourAvecAudit,
  mettreAJourFicheNonArchiveeAvecAudit,
  paiements,
  remboursements,
  revisionLoyer,
  tache,
  versements,
  type Database
} from "db";
import { and, desc, eq, gte, inArray, isNull, ne } from "drizzle-orm";
import { dateDuJourParis } from "../common/date-paris";
import { exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier } from "../common/fiche-archivee";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import type { CreateBailDto } from "./dto/create-bail.dto";
import {
  MESSAGE_DATE_FIN_RESILIATION_INVALIDE,
  MESSAGE_DATE_FIN_RESILIATION_OBLIGATOIRE,
  type ResilierBailDto
} from "./dto/resilier-bail.dto";
import type { UpdateBailDto } from "./dto/update-bail.dto";
import { preparerCourrierRevision } from "../taches/courrier-revision";
import { traitementPeriodeRevision } from "./periode-revision";

type BailRow = typeof baux.$inferSelect;

// Échéance de loyer d'un mois après la date de fin, gardée à la
// résiliation parce qu'elle a au moins un versement actif : tout ce qui a
// été reçu est un trop-perçu signalé (réponse de resilier()).
export interface EcheanceConserveeApresFin {
  paiementId: string;
  dateEcheance: string;
  montant: string;
  tropPercu: string;
  // Trop-perçu moins les remboursements déjà saisis sur ce paiement.
  resteARembourser: string;
}

// Fonction pure, exportée séparément de la classe pour rester testable sans
// connexion DB (voir baux.service.spec.ts). Le driver `postgres` (utilisé
// par Drizzle) peuple `code` (SQLSTATE) et `constraint_name` sur les
// erreurs de violation de contrainte — 23505 = unique_violation. On
// vérifie aussi le nom de la contrainte pour ne jamais absorber par erreur
// une violation d'un autre index unique.
export function estViolationIndexBauxActifUnique(erreur: unknown): boolean {
  return (
    erreur instanceof Error &&
    "code" in erreur &&
    (erreur as { code?: unknown }).code === "23505" &&
    "constraint_name" in erreur &&
    (erreur as { constraint_name?: unknown }).constraint_name === "baux_appartement_id_actif_unique"
  );
}

// Seuls statuts depuis lesquels un bail s'archive (un bail actif ou en
// préavis doit d'abord être résilié).
const STATUTS_BAIL_ARCHIVABLES: BailRow["statut"][] = ["brouillon", "resilie"];

// Verrous hors brouillon (lot A du 2026-12-11). Citation de l'art. 22,
// al. 6 de la loi n° 89-462 (tmp/textes-legaux-art22-23.md).
export function messageVerrouDepotGarantie(statut: string): string {
  return `Le dépôt de garantie ne peut plus être modifié : il « ne doit faire l'objet d'aucune révision durant l'exécution du contrat de location » (loi n° 89-462, art. 22). Statut actuel du bail : ${statut}.`;
}

export function messageVerrouTypeBail(statut: string): string {
  return `Le type de bail (vide ou meublé) ne se modifie que sur un bail en brouillon (statut actuel : ${statut}).`;
}

// Même montant au centime près ; un dépôt absent vaut 0 €.
function memeMontant(saisi: string, enregistre: string | null): boolean {
  return montantEnCentimes(saisi) === montantEnCentimes(enregistre ?? "0");
}

function messageBailNonArchivable(statut: string): string {
  return `Un bail actif ou en préavis doit d'abord être résilié avant d'être archivé (statut actuel : ${statut}).`;
}

@Injectable()
export class BauxService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly requestContext: RequestContextService
  ) {}

  // Contrôle d'appartenance sur dto.appartementId (Priorité E3, chantier
  // scoping multi-organisation, Catégorie E, 2026-09-19) : n'était vérifié
  // que pour son existence — sans colonne organisationId propre sur baux,
  // un appartementId d'une autre organisation faisait apparaître le bail
  // créé (loyer, dates, dépôt de garantie) directement dans le dossier de
  // l'organisation propriétaire de l'appartement. Filtre ajouté à la même
  // requête déjà exécutée pour récupérer loyerReference, plutôt qu'une
  // requête séparée.
  async create(dto: CreateBailDto) {
    const organisationId = this.requestContext.getOrganisationId();
    const [ligne] = await this.db
      .select({ appartement: appartements })
      .from(appartements)
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(and(eq(appartements.id, dto.appartementId), ...(organisationId ? [eq(bien.organisationId, organisationId)] : [])))
      .limit(1);
    if (!ligne) {
      throw new NotFoundException("Appartement introuvable");
    }
    const appartement = ligne.appartement;

    const loyerMensuel = preremplirLoyerBail(dto.loyerMensuel, appartement.loyerReference);

    // Plafond légal du dépôt (art. 22, al. 1 ; art. 25-6), sur le loyer
    // réellement enregistré, pré-rempli compris (lot A du 2026-12-11).
    const refusPlafond = verifierPlafondDepotGarantie({
      typeBail: dto.typeBail,
      loyerMensuel,
      depotGarantie: dto.depotGarantie
    });
    if (refusPlafond !== null) {
      throw new BadRequestException(refusPlafond);
    }

    return this.db.transaction(async (tx) => {
      // Appartement archivé : aucun bail, même brouillon (compléments du
      // 2026-11-22, commit 4), après le 404 ci-dessus. Ligne relue en FOR KEY
      // SHARE jusqu'à l'insertion — même verrou que la clé étrangère
      // baux.appartement_id, incompatible avec le FOR UPDATE de
      // AppartementsService.archive.
      const [appartementActuel] = await tx
        .select({ archivedAt: appartements.archivedAt })
        .from(appartements)
        .where(eq(appartements.id, dto.appartementId))
        .limit(1)
        .for("key share");
      if (!appartementActuel) {
        throw new NotFoundException("Appartement introuvable");
      }
      if (appartementActuel.archivedAt) {
        throw new ConflictException(
          "Cet appartement est archivé : aucun bail ne peut y être créé tant qu'il n'est pas désarchivé."
        );
      }

      const [bail] = await tx
        .insert(baux)
        .values({
          updatedBy: this.requestContext.getUtilisateurId(),
          appartementId: dto.appartementId,
          typeBail: dto.typeBail,
          dateDebut: dto.dateDebut,
          dateFin: dto.dateFin,
          dateSignature: dto.dateSignature,
          loyerMensuel,
          depotGarantie: dto.depotGarantie,
          provisionsCharges: dto.provisionsCharges,
          jourEcheance: dto.jourEcheance,
          assuranceLoyersImpayes: dto.assuranceLoyersImpayes
        })
        .returning();
      if (!bail) {
        throw new Error("Échec de la création du bail");
      }
      return this.versDtoAvecSignature(tx, bail);
    });
  }

  // baux n'a pas de colonne organisationId directe : le scoping passe par
  // une double jointure baux -> appartements -> bien (bien.organisationId),
  // même chaîne que GarantsService.create() pour résoudre l'organisation
  // depuis un bail.
  async findAll(appartementId?: string) {
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const conditions = [
        eq(bien.organisationId, organisationId),
        ...(appartementId ? [eq(baux.appartementId, appartementId)] : [])
      ];
      const rows = await this.db
        .select({ bail: baux })
        .from(baux)
        .innerJoin(appartements, eq(appartements.id, baux.appartementId))
        .innerJoin(bien, eq(bien.id, appartements.bienId))
        .where(and(...conditions));
      return this.versDtos(this.db, rows.map((row) => row.bail));
    }
    const lignes = appartementId
      ? await this.db.select().from(baux).where(eq(baux.appartementId, appartementId))
      : await this.db.select().from(baux);
    return this.versDtos(this.db, lignes);
  }

  // Contrôle d'appartenance (Sous-commit 5c, chantier scoping
  // multi-organisation, 2026-09-18) : baux n'a pas de colonne
  // organisationId directe (voir findAll() ci-dessus), le contrôle passe
  // par une double jointure appartements -> bien. Même message que
  // "n'existe pas", aucune différence observable. Skip si organisationId
  // absent (hors contexte HTTP).
  async findById(id: string) {
    const [bail] = await this.db.select().from(baux).where(eq(baux.id, id)).limit(1);
    if (!bail) {
      throw new NotFoundException("Bail introuvable");
    }
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const [ligne] = await this.db
        .select({ id: baux.id })
        .from(baux)
        .innerJoin(appartements, eq(appartements.id, baux.appartementId))
        .innerJoin(bien, eq(bien.id, appartements.bienId))
        .where(and(eq(baux.id, id), eq(bien.organisationId, organisationId)))
        .limit(1);
      if (!ligne) {
        throw new NotFoundException("Bail introuvable");
      }
    }
    return this.versDtoAvecSignature(this.db, bail);
  }

  async update(id: string, dto: UpdateBailDto) {
    // Contrôle d'appartenance AVANT toute lecture/écriture (Priorité 3b,
    // Catégorie C, chantier scoping multi-organisation, 2026-09-19) :
    // réutilise verifierAppartenanceBail() (Priorité 2), déjà partagée par
    // activer()/resilier().
    await this.verifierAppartenanceBail(id);

    // Contrôles et écriture dans UNE transaction qui verrouille d'abord la
    // ligne du bail (SELECT … FOR UPDATE) — même verrou que le job,
    // resilier() et PreavisService (revue du commit 3b) : sans lui, une
    // déclaration de préavis pouvait s'intercaler entre la lecture du
    // statut et l'écriture de date_fin, laissant baux.date_fin et le
    // préavis actif en désaccord.
    return this.db.transaction(async (tx) => {
      const [bailExistant] = await tx.select().from(baux).where(eq(baux.id, id)).limit(1).for("update");
      if (!bailExistant) {
        throw new NotFoundException("Bail introuvable");
      }

      // Bail archivé : plus aucune modification (petites suites, décision 4
      // du 2026-11-22). Lu sous le verrou FOR UPDATE ci-dessus : un
      // archivage concurrent attend la fin de cette transaction, ou
      // l'inverse.
      exigerNonArchiveePourModifier(bailExistant);

      // Vrai préavis (décision 12 du 2026-11-15) : la date de fin d'un bail
      // en préavis est celle du préavis ; elle ne se modifie que par
      // l'action de préavis (corriger ou annuler), qui réaligne les
      // échéances. Les autres champs restent modifiables.
      if (dto.dateFin !== undefined && bailExistant.statut === "preavis") {
        throw new ConflictException(
          "Ce bail est en préavis : sa date de fin se modifie depuis le préavis (corriger ou annuler le préavis)."
        );
      }

      // date_debut devient figée dès qu'un bail sort de `brouillon` — même
      // principe que date_activation, jamais modifiable après coup
      // (docs/data-dictionary.md, section baux). Sans cette règle, le job
      // récurrent (Module 6) pourrait sauter silencieusement l'échéance du
      // mois courant si date_debut est repoussée après activation.
      if (dto.dateDebut !== undefined && bailExistant.statut !== "brouillon") {
        throw new ConflictException(
          "Impossible de modifier la date de début d'un bail qui n'est plus en brouillon."
        );
      }

      // Dépôt de garantie (lot A du 2026-12-11) :
      // - hors brouillon (actif, préavis, résilié ; l'archivé est refusé
      //   plus haut), dépôt et type verrouillés : le dépôt « ne doit faire
      //   l'objet d'aucune révision durant l'exécution du contrat de
      //   location » (art. 22, al. 6), et le type fixe son plafond. Une
      //   valeur renvoyée inchangée (formulaire complet) est acceptée ;
      // - en brouillon, plafond légal vérifié sur les valeurs qui seront
      //   enregistrées, seulement si l'un des trois champs est envoyé : un
      //   ancien brouillon au-delà du plafond reste modifiable sur le reste
      //   (l'activation, elle, le refusera).
      if (bailExistant.statut !== "brouillon") {
        // Décision 5 de 16 h 40 : `null` reçu en JSON (le DTO le laisse
        // passer, @IsOptional) → 400 lisible plutôt qu'une erreur 500 dans
        // montantEnCentimes. Un champ déjà vide renvoyé vide reste accepté.
        const loyerRecu: unknown = dto.loyerMensuel;
        const depotRecu: unknown = dto.depotGarantie;
        if (loyerRecu === null && bailExistant.loyerMensuel !== null) {
          throw new BadRequestException(MESSAGE_LOYER_VIDE_HORS_BROUILLON);
        }
        if (depotRecu === null && bailExistant.depotGarantie !== null) {
          throw new BadRequestException(MESSAGE_DEPOT_VIDE_HORS_BROUILLON);
        }
        if (
          dto.depotGarantie !== undefined &&
          depotRecu !== null &&
          !memeMontant(dto.depotGarantie, bailExistant.depotGarantie)
        ) {
          throw new ConflictException(messageVerrouDepotGarantie(bailExistant.statut));
        }
        if (dto.typeBail !== undefined && dto.typeBail !== bailExistant.typeBail) {
          throw new ConflictException(messageVerrouTypeBail(bailExistant.statut));
        }
        // Lot B4 (décision 4 du lot B, 2026-12-11) : hors brouillon, le
        // loyer ne change que par une révision ou « Corriger le loyer »
        // (tracés dans revision_loyer). Valeur inchangée acceptée
        // (formulaire complet). Un bail sans loyer (donnée ancienne) peut
        // recevoir son premier loyer ici : il n'y a rien à tracer.
        if (
          dto.loyerMensuel !== undefined &&
          loyerRecu !== null &&
          bailExistant.loyerMensuel !== null &&
          montantEnCentimes(dto.loyerMensuel) !== montantEnCentimes(bailExistant.loyerMensuel)
        ) {
          throw new ConflictException(messageVerrouLoyer(bailExistant.statut));
        }
        // Lot 5, D2 (décision 13) : hors brouillon, les provisions ne
        // changent que par « Corriger les provisions » (date d'effet, motif,
        // historique dans correction_provisions). Valeur inchangée acceptée
        // (formulaire complet) ; un premier montant sur un bail qui n'en
        // avait pas passe aussi par la correction (il change les échéances).
        const provisionsRecues: unknown = dto.provisionsCharges;
        if (
          provisionsRecues !== undefined &&
          !(
            (provisionsRecues === null && bailExistant.provisionsCharges === null) ||
            (typeof provisionsRecues === "string" && memeMontant(provisionsRecues, bailExistant.provisionsCharges))
          )
        ) {
          throw new ConflictException(messageVerrouProvisions(bailExistant.statut));
        }
      } else if (dto.typeBail !== undefined || dto.loyerMensuel !== undefined || dto.depotGarantie !== undefined) {
        const refusPlafond = verifierPlafondDepotGarantie({
          typeBail: dto.typeBail ?? bailExistant.typeBail,
          loyerMensuel: dto.loyerMensuel ?? bailExistant.loyerMensuel,
          depotGarantie: dto.depotGarantie ?? bailExistant.depotGarantie
        });
        if (refusPlafond !== null) {
          throw new BadRequestException(refusPlafond);
        }
      }

      // Champs listés explicitement plutôt qu'un `...dto` : même si un champ
      // `statut` parvenait un jour jusqu'ici (bug ailleurs, contournement du
      // typage), il ne serait jamais écrit — la seule voie pour changer le
      // statut d'un bail reste activer() / resilier() / archive() et le
      // préavis.
      const [bail] = await mettreAJourAvecAudit(
        tx,
        baux,
        id,
        {
          typeBail: dto.typeBail,
          dateDebut: dto.dateDebut,
          dateFin: dto.dateFin,
          dateSignature: dto.dateSignature,
          loyerMensuel: dto.loyerMensuel,
          depotGarantie: dto.depotGarantie,
          provisionsCharges: dto.provisionsCharges,
          jourEcheance: dto.jourEcheance,
          travauxRealises: dto.travauxRealises,
          honorairesBailleur: dto.honorairesBailleur,
          honorairesLocataire: dto.honorairesLocataire,
          trimestreReferenceRevision: dto.trimestreReferenceRevision,
          assuranceLoyersImpayes: dto.assuranceLoyersImpayes
        },
        this.requestContext.getUtilisateurId()
      );
      if (!bail) {
        throw new NotFoundException("Bail introuvable");
      }
      return this.versDtoAvecSignature(tx, bail as BailRow);
    });
  }

  /**
   * « Corriger le loyer » (lot B4, décisions de Jimmy du 2026-12-11
   * 16 h 04) : répare une erreur de saisie sur un bail hors brouillon.
   * Ligne revision_loyer de nature « correction », sans tâche, datée du
   * jour (Paris, non saisissable, décision 4), motif obligatoire. Elle vaut
   * depuis la dernière indexation (décision 1) : la sortie, le préavis et
   * les règles de révision l'ignorent. Aucune échéance n'est modifiée
   * (décision 2) : la réponse liste celles à revoir (packages/core,
   * echeancesACorrigerApresCorrection).
   */
  async corrigerLoyer(id: string, dto: { nouveauLoyer: string; motif: string }) {
    await this.verifierAppartenanceBail(id);
    if (!motifRenseigne(dto.motif)) {
      throw new BadRequestException(MESSAGE_MOTIF_OBLIGATOIRE);
    }
    return this.db.transaction(async (tx) => {
      // Décision de 17 h 40 : le courrier de la tâche de révision en
      // attente peut être réécrit. Verrou des tâches de révision ouvertes
      // du bail PUIS du bail, même ordre que TachesService.appliquerRevision
      // (pas d'interblocage) ; une application concurrente se termine
      // avant, et son indexation est vue ci-dessous. Même verrou que
      // l'envoi du courrier (TachesService.envoyerNotification, défaut
      // R2) : un envoi en cours se termine avant, la tâche est relue
      // « fait » et l'avertissement « déjà envoyé » est renvoyé.
      await tx
        .select({ id: tache.id })
        .from(tache)
        .where(
          and(eq(tache.bailId, id), eq(tache.type, "revision_loyer"), inArray(tache.statut, ["a_faire", "en_cours"]))
        )
        .for("update");
      const { bail, organisationId } = await this.lireBailPourChangementDeLoyer(tx, id);
      if (montantEnCentimes(dto.nouveauLoyer) === montantEnCentimes(bail.loyerMensuel)) {
        throw new BadRequestException(MESSAGE_LOYER_CORRIGE_IDENTIQUE);
      }
      const nouveauLoyer = centimesVersMontant(montantEnCentimes(dto.nouveauLoyer));

      // Lue AVANT l'insertion de la correction : seules les indexations
      // non archivées comptent (décision 2).
      const [derniereIndexation] = await tx
        .select({
          dateEffet: revisionLoyer.dateEffet,
          tacheId: revisionLoyer.tacheId,
          loyerAvant: revisionLoyer.loyerAvant,
          loyerApres: revisionLoyer.loyerApres,
          indiceReferenceValeur: revisionLoyer.indiceReferenceValeur,
          indicePrecedentValeur: revisionLoyer.indicePrecedentValeur
        })
        .from(revisionLoyer)
        .where(
          and(eq(revisionLoyer.bailId, id), eq(revisionLoyer.nature, "indexation"), isNull(revisionLoyer.archivedAt))
        )
        .orderBy(desc(revisionLoyer.dateEffet))
        .limit(1);

      await tx.insert(revisionLoyer).values({
        updatedBy: this.requestContext.getUtilisateurId(),
        bailId: id,
        nature: "correction",
        motif: dto.motif.trim(),
        dateEffet: dateDuJourParis(),
        loyerAvant: bail.loyerMensuel,
        loyerApres: nouveauLoyer,
        organisationId
      });
      const [bailCorrige] = await mettreAJourAvecAudit(
        tx,
        baux,
        id,
        { loyerMensuel: nouveauLoyer },
        this.requestContext.getUtilisateurId()
      );
      if (!bailCorrige) {
        throw new NotFoundException("Bail introuvable");
      }
      const { messageCourrier, avertissementCourrier } = await this.courrierRevisionApresCorrection(
        tx,
        bail,
        derniereIndexation,
        nouveauLoyer
      );

      return {
        bail: await this.versDtoAvecSignature(tx, bailCorrige as BailRow),
        ...(await this.echeancesARevoir(tx, bail, derniereIndexation?.dateEffet ?? null, nouveauLoyer, "corrige")),
        messageCourrier,
        avertissementCourrier
      };
    });
  }

  /**
   * « Corriger les provisions » (lot 5, défaut D2, décision 13 ; réponses
   * de Jimmy du 2026-12-18). Hors brouillon et hors archive. Sous le verrou
   * du bail (FOR UPDATE, même verrou que update(), le préavis et le job) :
   * - date d'effet saisie (début du bail ≤ date ≤ aujourd'hui, pas avant la
   *   dernière correction), motif obligatoire, valeur différente ;
   * - ligne correction_provisions (historique), provisions du bail mises à
   *   jour (trace d'audit) ;
   * - échéances de loyer datées à partir de la date d'effet : impayées au
   *   mois plein recalculées, les autres listées à revoir
   *   (planCorrectionProvisions, packages/core). Mois de fin d'un bail en
   *   préavis ou résilié : à revoir, jamais recalculé.
   */
  async corrigerProvisions(id: string, dto: { dateEffet: string; nouvellesProvisions: string; motif: string }) {
    await this.verifierAppartenanceBail(id);
    if (!motifRenseigne(dto.motif)) {
      throw new BadRequestException(MESSAGE_MOTIF_OBLIGATOIRE);
    }
    return this.db.transaction(async (tx) => {
      const [bail] = await tx.select().from(baux).where(eq(baux.id, id)).limit(1).for("update");
      if (!bail) {
        throw new NotFoundException("Bail introuvable");
      }
      exigerNonArchiveePourModifier(bail);
      if (bail.statut === "brouillon") {
        throw new ConflictException(MESSAGE_PROVISIONS_BAIL_BROUILLON);
      }
      const nouvellesProvisions = centimesVersMontant(montantEnCentimes(dto.nouvellesProvisions));
      // Sans provisions (NULL) vers 0,00 € : identique aussi (rien ne change).
      if (memeMontant(nouvellesProvisions, bail.provisionsCharges)) {
        throw new BadRequestException(MESSAGE_PROVISIONS_IDENTIQUES);
      }
      const [derniere] = await tx
        .select({ dateEffet: correctionProvisions.dateEffet })
        .from(correctionProvisions)
        .where(and(eq(correctionProvisions.bailId, id), isNull(correctionProvisions.archivedAt)))
        .orderBy(desc(correctionProvisions.dateEffet))
        .limit(1);
      const refusDate = messageRefusDateEffetProvisions(
        bail.dateDebut,
        dto.dateEffet,
        dateDuJourParis(),
        derniere?.dateEffet ?? null
      );
      if (refusDate) {
        throw new BadRequestException(refusDate);
      }
      const [logement] = await tx
        .select({ organisationId: bien.organisationId })
        .from(appartements)
        .innerJoin(bien, eq(bien.id, appartements.bienId))
        .where(eq(appartements.id, bail.appartementId))
        .limit(1);
      if (!logement) {
        throw new NotFoundException("Appartement introuvable");
      }

      // Échéances de loyer et versements actifs, lus sous le verrou du bail
      // (l'ajout et la modification d'un versement prennent aussi ce
      // verrou, VersementsService).
      const echeances = await tx
        .select({
          id: paiements.id,
          type: paiements.type,
          dateEcheance: paiements.dateEcheance,
          archivedAt: paiements.archivedAt,
          montant: paiements.montant,
          loyerHorsCharges: paiements.loyerHorsCharges,
          charges: paiements.charges
        })
        .from(paiements)
        .where(and(eq(paiements.bailId, id), eq(paiements.type, "loyer")));
      const ids = echeances.map((e) => e.id);
      const versementsActifs =
        ids.length > 0
          ? await tx
              .select({ paiementId: versements.paiementId, montant: versements.montant })
              .from(versements)
              .where(and(inArray(versements.paiementId, ids), isNull(versements.archivedAt)))
          : [];
      const moisDeFin =
        (bail.statut === "preavis" || bail.statut === "resilie") && bail.dateFin !== null ? bail.dateFin.slice(0, 7) : null;
      const plan = planCorrectionProvisions({
        echeances: echeances.map((e) => ({
          id: e.id,
          type: e.type,
          dateEcheance: e.dateEcheance,
          archivee: e.archivedAt !== null,
          montant: e.montant,
          loyerHorsCharges: e.loyerHorsCharges,
          charges: e.charges,
          montantRecu: centimesVersMontant(
            versementsActifs.filter((v) => v.paiementId === e.id).reduce((total, v) => total + montantEnCentimes(v.montant), 0)
          )
        })),
        dateEffet: dto.dateEffet,
        anciennesProvisions: bail.provisionsCharges,
        nouvellesProvisions,
        dateDebutBail: bail.dateDebut,
        moisDeFin
      });

      const utilisateurId = this.requestContext.getUtilisateurId();
      const [ligne] = await tx
        .insert(correctionProvisions)
        .values({
        bailId: id,
        dateEffet: dto.dateEffet,
        provisionsAvant: bail.provisionsCharges,
        provisionsApres: nouvellesProvisions,
        motif: dto.motif.trim(),
        organisationId: logement.organisationId,
        updatedBy: utilisateurId
        })
        .returning({ id: correctionProvisions.id });
      if (!ligne) {
        throw new Error("Échec de l'enregistrement de la correction des provisions");
      }
      // Trace d'audit (journal_audit), comme les actions du préavis.
      await tx.insert(journalAudit).values({
        entiteType: "correction_provisions",
        entiteId: ligne.id,
        action: "creation",
        donneesAvant: { bailId: id, provisionsCharges: bail.provisionsCharges },
        donneesApres: {
          bailId: id,
          provisionsCharges: nouvellesProvisions,
          dateEffet: dto.dateEffet,
          motif: dto.motif.trim(),
          echeancesRecalculees: plan.recalculs.map((r) => ({ paiementId: r.paiementId, montant: r.montant, charges: r.charges }))
        },
        utilisateurId
      });
      const [bailCorrige] = await mettreAJourAvecAudit(tx, baux, id, { provisionsCharges: nouvellesProvisions }, utilisateurId);
      if (!bailCorrige) {
        throw new NotFoundException("Bail introuvable");
      }
      // Aucun versement sur ces échéances : statut inchangé (impayé).
      for (const recalcul of plan.recalculs) {
        await mettreAJourAvecAudit(
          tx,
          paiements,
          recalcul.paiementId,
          { montant: recalcul.montant, loyerHorsCharges: recalcul.loyerHorsCharges, charges: recalcul.charges },
          utilisateurId
        );
      }
      return {
        bail: await this.versDtoAvecSignature(tx, bailCorrige as BailRow),
        echeancesRecalculees: plan.recalculs,
        echeancesARevoir: plan.aRevoir,
        messageEcheances: messageCorrectionProvisions(plan, nouvellesProvisions)
      };
    });
  }

  /**
   * Décisions de Jimmy du 2026-12-11 17 h 40. Seule la tâche de la
   * dernière indexation est concernée : la correction vaut depuis cette
   * indexation (Q1 (a) de 16 h 04) ; le courrier d'une révision plus
   * ancienne annonce un loyer juste et n'est jamais réécrit.
   * - tâche en_cours (courrier non envoyé) : courrier régénéré au loyer
   *   corrigé, par la même fonction qu'à l'application ; modèle absent →
   *   404 et la transaction entière est annulée ;
   * - tâche fait (courrier envoyé) : avertissement avec le montant du
   *   courrier envoyé ;
   * - sinon : null.
   * Décision 5 du 2026-12-14 (défaut R1) : un courrier régénéré qui
   * annonce un loyer égal à celui d'avant la révision, plus bas, ou
   * au-delà du maximum IRL renvoie en plus `avertissementCourrier`, non
   * bloquant (packages/core, avertissementCourrierRevisionCorrige).
   */
  private async courrierRevisionApresCorrection(
    tx: Pick<Database, "select" | "update">,
    bail: { id: string; appartementId: string },
    derniereIndexation:
      | {
          dateEffet: string;
          tacheId: string | null;
          loyerAvant: string;
          loyerApres: string;
          indiceReferenceValeur: string | null;
          indicePrecedentValeur: string | null;
        }
      | undefined,
    nouveauLoyer: string
  ): Promise<{ messageCourrier: string | null; avertissementCourrier: string | null }> {
    const rien = { messageCourrier: null, avertissementCourrier: null };
    if (!derniereIndexation?.tacheId) {
      return rien;
    }
    const [tacheRevision] = await tx
      .select({ id: tache.id, statut: tache.statut, metadata: tache.metadata })
      .from(tache)
      .where(and(eq(tache.id, derniereIndexation.tacheId), isNull(tache.archivedAt)))
      .limit(1);
    if (!tacheRevision) {
      return rien;
    }
    const metadata = (tacheRevision.metadata ?? {}) as Record<string, unknown>;
    if (tacheRevision.statut === "en_cours") {
      const courrier = await preparerCourrierRevision(tx, {
        bailId: bail.id,
        appartementId: bail.appartementId,
        loyerAvant: derniereIndexation.loyerAvant,
        loyerApres: nouveauLoyer,
        dateEffet: derniereIndexation.dateEffet
      });
      if (!courrier) {
        throw new NotFoundException(MESSAGE_MODELE_COURRIER_ABSENT_CORRECTION);
      }
      await mettreAJourAvecAudit(
        tx,
        tache,
        tacheRevision.id,
        {
          metadata: {
            ...metadata,
            notificationObjet: courrier.objet,
            notificationCorps: courrier.corps,
            notificationLoyerApres: nouveauLoyer
          }
        },
        this.requestContext.getUtilisateurId()
      );
      const { indiceReferenceValeur, indicePrecedentValeur } = derniereIndexation;
      const maximum =
        indiceReferenceValeur !== null && indicePrecedentValeur !== null
          ? calculerRevisionLoyer(derniereIndexation.loyerAvant, indiceReferenceValeur, indicePrecedentValeur)
          : null;
      return {
        messageCourrier: messageCourrierRevisionMisAJour(nouveauLoyer),
        avertissementCourrier: avertissementCourrierRevisionCorrige(derniereIndexation.loyerAvant, nouveauLoyer, maximum)
      };
    }
    if (tacheRevision.statut === "fait") {
      const loyerDuCourrier =
        typeof metadata.notificationLoyerApres === "string" ? metadata.notificationLoyerApres : derniereIndexation.loyerApres;
      return { messageCourrier: messageCourrierRevisionDejaEnvoye(loyerDuCourrier), avertissementCourrier: null };
    }
    return rien;
  }

  // Décision 2 de 16 h 04 (correction) et décision 3 de 16 h 40 (révision
  // hors Briky) : échéances déjà émises à revoir, jamais modifiées.
  // `depuis` null = depuis le début du bail.
  private async echeancesARevoir(
    tx: Pick<Database, "select">,
    bail: { id: string; dateDebut: string },
    depuis: string | null,
    nouveauLoyer: string,
    origine: "corrige" | "revise"
  ) {
    const echeances = await tx
      .select({
        id: paiements.id,
        type: paiements.type,
        dateEcheance: paiements.dateEcheance,
        archivedAt: paiements.archivedAt,
        loyerHorsCharges: paiements.loyerHorsCharges
      })
      .from(paiements)
      .where(eq(paiements.bailId, bail.id));
    const loyerCentimes = montantEnCentimes(nouveauLoyer);
    const echeancesACorriger = echeancesACorrigerApresCorrection({
      echeances: echeances.map((e) => ({
        id: e.id,
        type: e.type,
        dateEcheance: e.dateEcheance,
        archivee: e.archivedAt !== null,
        loyerHorsChargesCentimes: e.loyerHorsCharges === null ? null : montantEnCentimes(e.loyerHorsCharges)
      })),
      dateDebutBail: bail.dateDebut,
      dateDerniereIndexation: depuis,
      loyerCorrigeCentimes: loyerCentimes
    });
    return { echeancesACorriger, messageEcheances: messageEcheancesACorriger(echeancesACorriger, loyerCentimes, origine) };
  }

  /**
   * « Révision faite hors Briky » (lot B4) : indexation déjà notifiée au
   * locataire hors de l'application. Ligne revision_loyer de nature
   * « indexation », sans tâche ni indices, date d'effet saisie (du début du
   * bail à aujourd'hui, décision 4), motif obligatoire. Comptée comme
   * traitée pour sa période [date convenue, limite[ (rattrapage et
   * alertes). Refusée pour un logement classé F ou G (art. 17-1 III, même
   * message que la révision) et si une indexation plus récente existe.
   * Décisions de 16 h 40 : refusée sans trimestre de référence, avant le
   * premier anniversaire et dans une période déjà traitée ; la réponse
   * liste les échéances à revoir depuis la date d'effet.
   */
  async enregistrerRevisionHorsBriky(id: string, dto: { dateEffet: string; nouveauLoyer: string; motif: string }) {
    await this.verifierAppartenanceBail(id);
    if (!motifRenseigne(dto.motif)) {
      throw new BadRequestException(MESSAGE_MOTIF_OBLIGATOIRE);
    }
    return this.db.transaction(async (tx) => {
      // Défaut R3 (décision 6 du 2026-12-14) : la tâche « à faire » de la
      // même date convenue est annulée plus bas. Tâches de révision
      // ouvertes du bail verrouillées AVANT le bail, même ordre que
      // corrigerLoyer et TachesService.appliquerRevision (pas
      // d'interblocage) : une application concurrente se termine avant et
      // son indexation est vue (période déjà traitée → 409).
      await tx
        .select({ id: tache.id })
        .from(tache)
        .where(
          and(eq(tache.bailId, id), eq(tache.type, "revision_loyer"), inArray(tache.statut, ["a_faire", "en_cours"]))
        )
        .for("update");
      const { bail, organisationId, classeDpe } = await this.lireBailPourChangementDeLoyer(tx, id);
      const refusDate = messageRefusDateEffetHorsBriky(bail.dateDebut, dto.dateEffet, dateDuJourParis());
      if (refusDate) {
        throw new BadRequestException(refusDate);
      }
      // Décision 4 de 16 h 40 : sans clause d'indexation ni avant le
      // premier anniversaire, aucune révision n'est prévue.
      if (bail.trimestreReferenceRevision === null) {
        throw new ConflictException(MESSAGE_TRIMESTRE_REFERENCE_ABSENT);
      }
      const dateConvenue = dateConvenueRattachee(bail.dateDebut, dto.dateEffet);
      if (dateConvenue === null) {
        throw new BadRequestException(messageRefusHorsBrikyAvantPremierAnniversaire(dto.dateEffet, bail.dateDebut));
      }
      if (revisionInterditeParDpe(classeDpe)) {
        throw new ConflictException(MESSAGE_REVISION_INTERDITE_DPE);
      }
      // Décision 2 de 16 h 40 : une seule indexation par période.
      const traitement = await traitementPeriodeRevision(tx, { bailId: id, dateDebutBail: bail.dateDebut, dateConvenue });
      if (traitement) {
        throw new ConflictException(messageRefusPeriodeDejaTraitee(dateConvenue, traitement.dateEffet));
      }
      const [plusRecente] = await tx
        .select({ dateEffet: revisionLoyer.dateEffet })
        .from(revisionLoyer)
        .where(
          and(
            eq(revisionLoyer.bailId, id),
            eq(revisionLoyer.nature, "indexation"),
            isNull(revisionLoyer.archivedAt),
            gte(revisionLoyer.dateEffet, dto.dateEffet)
          )
        )
        .orderBy(desc(revisionLoyer.dateEffet))
        .limit(1);
      if (plusRecente) {
        throw new ConflictException(messageRefusRevisionPlusRecente(plusRecente.dateEffet));
      }
      const nouveauLoyer = centimesVersMontant(montantEnCentimes(dto.nouveauLoyer));
      await tx.insert(revisionLoyer).values({
        updatedBy: this.requestContext.getUtilisateurId(),
        bailId: id,
        nature: "indexation",
        motif: dto.motif.trim(),
        dateEffet: dto.dateEffet,
        loyerAvant: bail.loyerMensuel,
        loyerApres: nouveauLoyer,
        organisationId
      });
      const [bailRevise] = await mettreAJourAvecAudit(
        tx,
        baux,
        id,
        { loyerMensuel: nouveauLoyer },
        this.requestContext.getUtilisateurId()
      );
      if (!bailRevise) {
        throw new NotFoundException("Bail introuvable");
      }

      // Défaut R3 (décision 6) : la tâche de révision « à faire » de la même
      // date convenue n'a plus d'objet ; annulée dans la même transaction,
      // motif gardé dans ses métadonnées. Une tâche « en cours » ou « faite »
      // ne peut pas exister ici (période déjà traitée → 409 plus haut).
      const tachesAAnnuler = await tx
        .select({ id: tache.id, metadata: tache.metadata })
        .from(tache)
        .where(
          and(
            eq(tache.bailId, id),
            eq(tache.type, "revision_loyer"),
            eq(tache.statut, "a_faire"),
            eq(tache.dateEcheance, dateConvenue),
            isNull(tache.archivedAt)
          )
        );
      const motifAnnulation = motifAnnulationRevisionHorsBriky(dto.dateEffet, dateDuJourParis());
      for (const tacheAAnnuler of tachesAAnnuler) {
        await mettreAJourAvecAudit(
          tx,
          tache,
          tacheAAnnuler.id,
          {
            statut: "annulee",
            metadata: { ...((tacheAAnnuler.metadata ?? {}) as Record<string, unknown>), motifAnnulation }
          },
          this.requestContext.getUtilisateurId()
        );
      }

      return {
        bail: await this.versDtoAvecSignature(tx, bailRevise as BailRow),
        ...(await this.echeancesARevoir(tx, bail, dto.dateEffet, nouveauLoyer, "revise")),
        messageTacheAnnulee: tachesAAnnuler.length > 0 ? messageTacheRevisionAnnulee(dateConvenue) : null
      };
    });
  }

  // Bail verrouillé (FOR UPDATE, même verrou que update() et le préavis),
  // non archivé, hors brouillon (en brouillon le loyer se modifie depuis
  // « Modifier »), avec l'organisation et la classe DPE du logement.
  private async lireBailPourChangementDeLoyer(tx: Pick<Database, "select">, id: string) {
    const [bail] = await tx.select().from(baux).where(eq(baux.id, id)).limit(1).for("update");
    if (!bail) {
      throw new NotFoundException("Bail introuvable");
    }
    exigerNonArchiveePourModifier(bail);
    if (bail.statut === "brouillon") {
      throw new ConflictException(MESSAGE_LOYER_BAIL_BROUILLON);
    }
    const loyerMensuel = bail.loyerMensuel;
    if (loyerMensuel === null) {
      throw new ConflictException(MESSAGE_LOYER_NON_RENSEIGNE);
    }
    const [logement] = await tx
      .select({ organisationId: bien.organisationId, classeDpe: appartements.classeDpe })
      .from(appartements)
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(eq(appartements.id, bail.appartementId))
      .limit(1);
    if (!logement) {
      throw new NotFoundException("Appartement introuvable");
    }
    return { bail: { ...bail, loyerMensuel }, organisationId: logement.organisationId, classeDpe: logement.classeDpe };
  }

  // Transactionnel : l'activation du bail et le passage de l'appartement à
  // "loue" doivent réussir ou échouer ensemble (docs/backlog.md, Module 3).
  async activer(id: string) {
    // Contrôle d'appartenance AVANT l'ouverture de la transaction (Priorité 2,
    // Catégorie C, chantier scoping multi-organisation, 2026-09-19) : avant
    // toute lecture d'appartement, toute création de paiements (caution,
    // échéance d'entrée), toute modification du statut de l'appartement.
    await this.verifierAppartenanceBail(id);
    return this.db.transaction(async (tx) => {
      // Ligne du bail verrouillée (FOR UPDATE) jusqu'à la fin de
      // l'activation (commit 3b des petites suites, revue
      // financial-logic-reviewer) : un archivage simultané passé entre cette
      // lecture et l'UPDATE ci-dessous laissait sinon réécrire statut =
      // actif sur un bail archivé, puis créer caution et échéance d'entrée.
      // Avec le verrou, l'activation relit le bail archivé et refuse.
      const [bail] = await tx.select().from(baux).where(eq(baux.id, id)).limit(1).for("update");
      if (!bail) {
        throw new NotFoundException("Bail introuvable");
      }
      if (bail.statut !== "brouillon") {
        throw new ConflictException(
          `Seul un bail en brouillon peut être activé (statut actuel : ${bail.statut}).`
        );
      }

      // Appartement verrouillé APRÈS le bail (ordre « bail d'abord »), en
      // FOR NO KEY UPDATE : l'activation le réécrit plus bas (statut
      // « loue »). Incompatible avec le FOR UPDATE de
      // AppartementsService.archive (compléments du 2026-11-22, commit 4) :
      // un archivage en cours est attendu, puis l'appartement est relu
      // archivé et peutActiverBail refuse ; un archivage lancé après attend
      // cette activation, puis voit le bail actif. L'archivage ne verrouille
      // jamais de bail : pas de cycle.
      const [appartement] = await tx
        .select()
        .from(appartements)
        .where(eq(appartements.id, bail.appartementId))
        .limit(1)
        .for("no key update");
      if (!appartement) {
        throw new NotFoundException("Appartement introuvable");
      }
      // Contrôle sur la vraie source de vérité (baux), pas seulement sur le
      // champ miroir appartements.statut : ce dernier reste modifiable à la
      // main (Module 2, ex. correction de saisie) et pourrait sinon être
      // remis à "vacant" pendant qu'un bail est encore réellement actif,
      // permettant d'activer un second bail sur le même appartement.
      const bauxConcurrents = await tx
        .select()
        .from(baux)
        .where(
          and(
            eq(baux.appartementId, bail.appartementId),
            ne(baux.id, id),
            inArray(baux.statut, ["actif", "preavis"])
          )
        );
      if (bauxConcurrents.length > 0) {
        throw new ConflictException(
          "Impossible d'activer ce bail : un autre bail est déjà actif ou en préavis sur cet appartement."
        );
      }

      const verification = peutActiverBail(appartement.statut);
      if (!verification.ok) {
        throw new ConflictException(verification.raison);
      }
      // Appartement archivé : refus sur archived_at lui-même, après le
      // contrôle du statut (dont le message reste celui d'un archivage
      // normal, statut « archive ») — défaut D6 de l'audit du 2026-12-14 :
      // une ligne ancienne archivée restée « vacant » serait sinon acceptée.
      if (appartement.archivedAt) {
        throw new ConflictException(
          "Cet appartement est archivé : aucun bail ne peut y être activé tant qu'il n'est pas désarchivé."
        );
      }

      // jour_echeance n'intervient jamais sur la première échéance (voir
      // calculerDecompositionEcheanceEntree, packages/core) — il reste
      // requis ici uniquement pour ne jamais activer un bail qui ne pourrait plus
      // jamais être facturé une fois le job récurrent du Module 6
      // construit (docs/data-dictionary.md, section baux).
      if (bail.jourEcheance === null) {
        throw new ConflictException(
          "Impossible d'activer ce bail : le jour d'échéance doit être renseigné au préalable."
        );
      }
      if (bail.loyerMensuel === null) {
        throw new ConflictException(
          "Impossible d'activer ce bail : le loyer mensuel doit être renseigné au préalable."
        );
      }
      // Loyer strictement positif (petites suites, décision 3). Le DTO le
      // refuse déjà à la saisie, mais create() pré-remplit le loyer depuis
      // appartements.loyer_reference (>= 0) : seule l'activation, avant
      // toute échéance, ferme ce chemin — et couvre une ancienne donnée.
      if (montantEnCentimes(bail.loyerMensuel) <= 0) {
        throw new ConflictException("Impossible d'activer ce bail : le loyer mensuel doit être supérieur à 0 €.");
      }
      // Plafond légal du dépôt (lot A du 2026-12-11) : ferme le chemin d'un
      // brouillon saisi avant ce contrôle, avant toute échéance.
      const refusPlafond = verifierPlafondDepotGarantie({
        typeBail: bail.typeBail,
        loyerMensuel: bail.loyerMensuel,
        depotGarantie: bail.depotGarantie
      });
      if (refusPlafond !== null) {
        throw new ConflictException(`Impossible d'activer ce bail. ${refusPlafond}`);
      }

      const utilisateurId = this.requestContext.getUtilisateurId();
      // Posée ici, jamais modifiée ensuite (pas dans UpdateBailDto) — trace
      // historique du moment administratif de l'activation, mais n'entre
      // plus dans aucun calcul financier (docs/data-dictionary.md).
      const dateActivation = dateDuJourParis();
      // La pré-vérification bauxConcurrents ci-dessus couvre le cas normal
      // (séquentiel), mais ne protège pas contre une vraie course entre deux
      // appels concurrents à activer() qui passeraient tous les deux la
      // lecture avant qu'aucun ne committe (docs/backlog.md, dette
      // technique Module 3). L'index unique partiel
      // baux_appartement_id_actif_unique (packages/db/src/schema/baux.ts)
      // est la garantie réelle : Postgres sérialise les écritures
      // concurrentes au niveau de l'index B-tree lui-même, indépendamment
      // de tout verrou applicatif. Ce catch ne fait que traduire la
      // violation en erreur métier propre plutôt que de laisser remonter
      // une erreur SQL brute à l'UI.
      let bailActive: BailRow | undefined;
      try {
        const resultat = await mettreAJourAvecAudit(
          tx,
          baux,
          id,
          { statut: "actif", dateActivation },
          utilisateurId
        );
        bailActive = resultat[0] as BailRow | undefined;
      } catch (erreur) {
        if (estViolationIndexBauxActifUnique(erreur)) {
          throw new ConflictException(
            "Impossible d'activer ce bail : un autre bail est déjà actif ou en préavis sur cet appartement."
          );
        }
        throw erreur;
      }
      if (!bailActive) {
        throw new Error("Échec de l'activation du bail");
      }

      await mettreAJourAvecAudit(
        tx,
        appartements,
        bail.appartementId,
        { statut: "loue" },
        utilisateurId
      );

      // Génération des échéances à l'activation (docs/data-dictionary.md,
      // "Décision produit — génération des échéances à l'activation") :
      // seules la caution (si due) et la toute première échéance de loyer
      // sont créées ici, toutes deux exigibles à date_debut — l'entrée
      // réelle dans les lieux, jamais la date d'activation administrative
      // (qui peut lui être largement postérieure). Les échéances suivantes
      // seront produites par le job planifié quotidien du Module 6 —
      // jamais toutes générées d'avance.
      if (bail.depotGarantie && montantEnCentimes(bail.depotGarantie) > 0) {
        await tx.insert(paiements).values({
          updatedBy: this.requestContext.getUtilisateurId(),
          bailId: id,
          type: "depot_garantie",
          montant: bail.depotGarantie,
          dateEcheance: bail.dateDebut
        });
      }
      // loyerHorsCharges/charges FIGÉS dès la création, même principe que
      // AlertesJobService.genererEcheancesRecurrentes (packages/db/src/
      // schema/paiements.ts) — sans eux, validerCompletudeGenerationQuittance
      // bloquerait systématiquement la quittance du premier mois. Dérivés
      // via calculerDecompositionEcheanceEntree (packages/core) : charges
      // proratisé, loyerHorsCharges = montant - charges (jamais proratisé
      // indépendamment, voir sa documentation).
      const decompositionEntree = calculerDecompositionEcheanceEntree(
        bail.loyerMensuel,
        bail.provisionsCharges,
        bail.dateDebut
      );
      await tx.insert(paiements).values({
        updatedBy: this.requestContext.getUtilisateurId(),
        bailId: id,
        type: "loyer",
        montant: decompositionEntree.montant,
        dateEcheance: bail.dateDebut,
        loyerHorsCharges: decompositionEntree.loyerHorsCharges,
        charges: decompositionEntree.charges
      });

      return this.versDtoAvecSignature(tx, bailActive as BailRow);
    });
  }

  // Transactionnel, même principe que activer(). Le nouveau statut de
  // l'appartement est calculé par packages/core : ne repasse à "vacant" que
  // s'il était bien "loue" (garde contre l'écrasement d'un statut modifié
  // manuellement entre-temps, ex. "travaux").
  //
  // Clôture financière (chantier financier de la résiliation, décisions 4
  // à 6 du 2026-11-14 — calculs purs dans packages/core,
  // cloture-financiere-resiliation.ts) : date de fin obligatoire ; mois de
  // fin au prorata (Cas A/B, décomposition comprise) ; échéances de loyer
  // d'un mois après la fin archivées si aucun versement actif, sinon
  // conservées avec leur trop-perçu signalé. Jamais de suppression, jamais
  // de remboursement automatique.
  async resilier(id: string, dto: ResilierBailDto) {
    // Contrôle d'appartenance AVANT l'ouverture de la transaction (Priorité 2,
    // Catégorie C, chantier scoping multi-organisation, 2026-09-19) : avant
    // toute lecture d'appartement, toute création/modification de paiements
    // (prorata), toute modification du statut de l'appartement.
    await this.verifierAppartenanceBail(id);

    // Revérifié ici (ResilierBailDto le refuse déjà en HTTP) : un appel
    // direct au service ne doit jamais résilier sans date de fin.
    if (!dto.dateFin) {
      throw new BadRequestException(MESSAGE_DATE_FIN_RESILIATION_OBLIGATOIRE);
    }
    if (!estDateIsoValide(dto.dateFin)) {
      throw new BadRequestException(MESSAGE_DATE_FIN_RESILIATION_INVALIDE);
    }
    const dateFin = dto.dateFin;

    return this.db.transaction(async (tx) => {
      // Verrou de la ligne du bail (FOR UPDATE) jusqu'à la fin de la
      // transaction : le job de génération des échéances
      // (AlertesJobService.genererEcheancesRecurrentes) prend le même
      // verrou avant d'insérer. Soit il insère avant (son échéance est
      // alors lue et traitée ci-dessous), soit il attend la fin de cette
      // transaction, relit le bail, le voit « resilie » et n'insère rien.
      const [bail] = await tx.select().from(baux).where(eq(baux.id, id)).limit(1).for("update");
      if (!bail) {
        throw new NotFoundException("Bail introuvable");
      }
      if (bail.statut !== "actif" && bail.statut !== "preavis") {
        throw new ConflictException(
          `Seul un bail actif ou en préavis peut être résilié (statut actuel : ${bail.statut}).`
        );
      }

      // date_debut est le vrai début d'occupation (jamais date_activation,
      // purement administrative et absente de tout calcul financier — voir
      // activer() ci-dessus).
      if (dateFin < bail.dateDebut) {
        throw new ConflictException(
          "La date de fin ne peut pas précéder la date de début du bail."
        );
      }

      // Date de fin dans le futur refusée (chantier archivage, décision 16
      // du 2026-11-13 — voir refusDateFinResiliation, packages/core) : le
      // bail passerait aussitôt en « resilie », le job cesserait de générer
      // les échéances et les mois d'occupation restants ne seraient jamais
      // facturés. « Aujourd'hui » = date du jour à Paris.
      const refusDateFuture = refusDateFinResiliation(dateFin, dateDuJourParis());
      if (refusDateFuture) {
        throw new ConflictException(refusDateFuture);
      }

      // Vrai préavis (décision 10 du 2026-11-15) : un bail en préavis se
      // résilie au plus tard à la date de fin du préavis — au-delà,
      // l'occupation relève d'une indemnité d'occupation, gérée à part. Le
      // préavis actif est lu sous le même verrou ; il sera archivé avec le
      // motif « resilie » plus bas, dans cette transaction.
      const [preavisActif] =
        bail.statut === "preavis"
          ? await tx
              .select()
              .from(bailPreavis)
              .where(and(eq(bailPreavis.bailId, id), isNull(bailPreavis.archivedAt)))
          : [];
      // Préavis incohérent (aucune ligne active, ou date de fin du bail
      // différente de celle du préavis) : refus plutôt qu'une résiliation
      // sans limite (revue du commit 3b). Cet état n'apparaît par aucun
      // chemin normal (la déclaration écrit les deux ensemble) ; il se
      // répare depuis la fiche du bail (« Réparer le préavis »,
      // PreavisService.reparer, commit 9 des petites suites).
      if (bail.statut === "preavis" && (!preavisActif || preavisActif.dateFin !== bail.dateFin)) {
        throw new ConflictException(MESSAGE_RESILIATION_PREAVIS_INCOHERENT);
      }
      const refusApresPreavis = refusDateFinResiliationApresPreavis(dateFin, preavisActif?.dateFin ?? null);
      if (refusApresPreavis) {
        throw new ConflictException(refusApresPreavis);
      }

      const [appartement] = await tx
        .select()
        .from(appartements)
        .where(eq(appartements.id, bail.appartementId))
        .limit(1);
      if (!appartement) {
        throw new NotFoundException("Appartement introuvable");
      }

      // Échéances de loyer non archivées du bail, classées par rapport au
      // mois de fin (selon le mois de date_echeance), lues AVANT toute
      // écriture : une incohérence (deux échéances le mois de fin) annule
      // la résiliation sans rien avoir modifié.
      const echeancesLoyer = await tx
        .select()
        .from(paiements)
        .where(and(eq(paiements.bailId, id), eq(paiements.type, "loyer"), isNull(paiements.archivedAt)));
      const classees = classerEcheancesParRapportAFin(echeancesLoyer, dateFin);
      if (classees.moisFin.length > 1) {
        throw new ConflictException(
          `Plusieurs échéances de loyer (${classees.moisFin.length}) couvrent le mois de la date de fin. Gardez-en une seule (archivez les autres depuis Finances) avant de résilier.`
        );
      }

      const idsAVerifier = [...classees.moisFin, ...classees.apresMoisFin].map((echeance) => echeance.id);
      const versementsLus =
        idsAVerifier.length > 0
          ? await tx.select().from(versements).where(inArray(versements.paiementId, idsAVerifier))
          : [];
      const versementsDe = (paiementId: string) => versementsLus.filter((v) => v.paiementId === paiementId);
      // Remboursements déjà saisis sur ces paiements (revue
      // financial-logic-reviewer du commit 2) : en attendant le déploiement,
      // la consigne est de rembourser une échéance payée après la fin ; la
      // réponse doit alors dire ce qui RESTE à rembourser, comme le tableau
      // de bord (calculerResteARembourser, paiement par paiement).
      const remboursementsLus =
        idsAVerifier.length > 0
          ? await tx.select().from(remboursements).where(inArray(remboursements.paiementId, idsAVerifier))
          : [];
      const resteARembourserSur = (paiementId: string, tropPercuPaiement: string) =>
        calculerResteARembourser(
          tropPercuPaiement,
          remboursementsLus.filter((r) => r.paiementId === paiementId)
        );

      const utilisateurId = this.requestContext.getUtilisateurId();
      // dateResiliation : posée une seule fois ici, jamais retouchée ensuite
      // (pas dans UpdateBailDto, et resilier() rejette déjà toute nouvelle
      // résiliation via le garde-fou de statut ci-dessus). Timestamp exact
      // de la transition, distinct de dateFin (date métier de fin
      // d'occupation, parfois identique entre plusieurs baux) — sert à
      // départager sans ambiguïté plusieurs baux résiliés sur un même
      // appartement (docs/data-dictionary.md).
      const [bailResilie] = await mettreAJourAvecAudit(
        tx,
        baux,
        id,
        { statut: "resilie", dateFin, dateResiliation: new Date() },
        utilisateurId
      );
      if (!bailResilie) {
        throw new Error("Échec de la résiliation du bail");
      }

      if (preavisActif) {
        await mettreAJourAvecAudit(
          tx,
          bailPreavis,
          preavisActif.id,
          { archivedAt: new Date(), motifFin: "resilie" },
          utilisateurId
        );
      }

      // Appartement archivé (données anciennes : archivé en restant « loué »,
      // défaut D6 de l'audit du 2026-12-14) : son statut n'est pas touché,
      // la résiliation du bail se fait quand même. Condition dans l'UPDATE
      // lui-même (archived_at IS NULL).
      const nouveauStatutAppartement = calculerStatutAppartementApresResiliation(appartement.statut);
      await mettreAJourFicheNonArchiveeAvecAudit(
        tx,
        appartements,
        bail.appartementId,
        { statut: nouveauStatutAppartement },
        utilisateurId
      );

      // Mois de fin. Rien à proratiser sans loyer renseigné (toujours vrai
      // en pratique pour un bail actif/préavis — activer() l'exige — mais
      // gardé explicite plutôt que supposé).
      let tropPercu: { paiementId: string; montant: string } | null = null;
      let tropPercuMoisFin: string | null = null;
      let centimesResteARembourser = 0;
      if (bail.loyerMensuel) {
        const bailCloture = {
          loyerMensuel: bail.loyerMensuel,
          provisionsCharges: bail.provisionsCharges,
          dateDebut: bail.dateDebut
        };
        const [echeanceDuMois] = classees.moisFin;
        if (echeanceDuMois) {
          // Cas A : montant, décomposition et statut recalculés si
          // l'échéance est impayée ou partielle ; payée, elle reste telle
          // quelle. Trop-perçu toujours comparé au prorata, signalé
          // seulement (un remboursement reste un acte humain).
          const resultat = recalculerEcheanceMoisFin(
            { statut: echeanceDuMois.statut, versements: versementsDe(echeanceDuMois.id) },
            bailCloture,
            dateFin
          );
          if (resultat.miseAJour) {
            const { montant, loyerHorsCharges, charges, statut } = resultat.miseAJour;
            await mettreAJourAvecAudit(
              tx,
              paiements,
              echeanceDuMois.id,
              { montant, loyerHorsCharges, charges, statut },
              utilisateurId
            );
          }
          tropPercuMoisFin = resultat.tropPercu;
          centimesResteARembourser += montantEnCentimes(resteARembourserSur(echeanceDuMois.id, resultat.tropPercu));
          if (montantEnCentimes(resultat.tropPercu) > 0) {
            tropPercu = { paiementId: echeanceDuMois.id, montant: resultat.tropPercu };
          }
        } else {
          // Cas B : aucune échéance ne couvre ce mois — ne jamais laisser
          // une période d'occupation sans ligne de paiement. Décomposition
          // renseignée (quittance et régularisation des charges en ont
          // besoin). Rien n'est créé si le prorata est nul.
          const aCreer = calculerEcheanceMoisFinACreer(bailCloture, dateFin);
          if (aCreer) {
            await tx.insert(paiements).values({
              updatedBy: this.requestContext.getUtilisateurId(),
              bailId: id,
              type: "loyer",
              montant: aCreer.montant,
              loyerHorsCharges: aCreer.loyerHorsCharges,
              charges: aCreer.charges,
              dateEcheance: dateFin
            });
          }
        }
      }

      // Échéances d'un mois strictement après le mois de fin : le mois
      // n'est pas dû. Sans versement actif : archivée (même écriture que
      // PaiementsService.archive(), qui n'a ici aucun versement actif à
      // archiver en cascade). Avec au moins un versement actif : conservée
      // telle quelle, tout ce qui a été reçu est un trop-perçu signalé.
      let echeancesArchivees = 0;
      const echeancesConservees: EcheanceConserveeApresFin[] = [];
      const decisionsApresFin: DecisionEcheanceApresFin[] = [];
      for (const echeance of classees.apresMoisFin) {
        const decision = deciderEcheanceApresFin(versementsDe(echeance.id));
        decisionsApresFin.push(decision);
        if (decision.decision === "archiver") {
          await mettreAJourAvecAudit(tx, paiements, echeance.id, { archivedAt: new Date() }, utilisateurId);
          echeancesArchivees += 1;
        } else {
          const resteARembourser = resteARembourserSur(echeance.id, decision.tropPercu);
          centimesResteARembourser += montantEnCentimes(resteARembourser);
          echeancesConservees.push({
            paiementId: echeance.id,
            dateEcheance: echeance.dateEcheance,
            montant: echeance.montant,
            tropPercu: decision.tropPercu,
            resteARembourser
          });
        }
      }
      // Brut (tout ce qui a été reçu en trop) et net (après les
      // remboursements déjà saisis) : le desktop affiche le net.
      const tropPercuTotal = calculerTropPercuTotalResiliation(tropPercuMoisFin, decisionsApresFin);
      const resteARembourserTotal = centimesVersMontant(centimesResteARembourser);

      const bailResilieDto = await this.versDtoAvecSignature(tx, bailResilie as BailRow);
      return {
        id: bailResilieDto.id,
        createdAt: bailResilieDto.createdAt,
        updatedAt: bailResilieDto.updatedAt,
        updatedBy: bailResilieDto.updatedBy,
        version: bailResilieDto.version,
        archivedAt: bailResilieDto.archivedAt,
        appartementId: bailResilieDto.appartementId,
        typeBail: bailResilieDto.typeBail,
        statut: bailResilieDto.statut,
        loyerMensuel: bailResilieDto.loyerMensuel,
        depotGarantie: bailResilieDto.depotGarantie,
        provisionsCharges: bailResilieDto.provisionsCharges,
        jourEcheance: bailResilieDto.jourEcheance,
        dateDebut: bailResilieDto.dateDebut,
        dateFin: bailResilieDto.dateFin,
        dateActivation: bailResilieDto.dateActivation,
        dateSignature: bailResilieDto.dateSignature,
        dateResiliation: bailResilieDto.dateResiliation,
        travauxRealises: bailResilieDto.travauxRealises,
        honorairesBailleur: bailResilieDto.honorairesBailleur,
        honorairesLocataire: bailResilieDto.honorairesLocataire,
        // Trop-perçu du seul mois de fin (forme inchangée), puis la clôture
        // des mois suivants et le total à rembourser au locataire.
        tropPercu,
        echeancesArchivees,
        echeancesConservees,
        tropPercuTotal,
        resteARembourserTotal
      };
    });
  }

  async archive(id: string) {
    // Contrôle d'appartenance AVANT toute lecture/écriture (Priorité 3b,
    // Catégorie C, chantier scoping multi-organisation, 2026-09-19).
    await this.verifierAppartenanceBail(id);

    const [bail] = await this.db.select().from(baux).where(eq(baux.id, id)).limit(1);
    if (!bail) {
      throw new NotFoundException("Bail introuvable");
    }
    // Déjà archivé : 409 « Déjà archivé le … » avant le refus de statut
    // (petites suites, décision 4 du 2026-11-22).
    exigerNonArchiveePourArchiver(bail);
    if (!STATUTS_BAIL_ARCHIVABLES.includes(bail.statut)) {
      throw new ConflictException(messageBailNonArchivable(bail.statut));
    }

    // Conditions `archived_at IS NULL` ET statut brouillon/résilié dans
    // l'UPDATE lui-même (commit 3b des petites suites, compléments du
    // 2026-11-22 soir) : le statut lu ci-dessus peut avoir changé avant
    // l'écriture (activation simultanée : elle verrouille la ligne du bail
    // par FOR UPDATE dès sa lecture) ; Postgres réévalue alors la condition
    // sur la ligne à jour. Sans elle, un bail devenu actif était archivé. Deux archivages
    // simultanés ne réussissent pas non plus tous les deux.
    const [bailArchive] = await mettreAJourFicheNonArchiveeAvecAudit(
      this.db,
      baux,
      id,
      { statut: "archive", archivedAt: new Date() },
      this.requestContext.getUtilisateurId(),
      inArray(baux.statut, STATUTS_BAIL_ARCHIVABLES)
    );
    if (!bailArchive) {
      // Aucune ligne touchée : relue pour dire pourquoi.
      const [actuel] = await this.db.select().from(baux).where(eq(baux.id, id)).limit(1);
      if (!actuel) {
        throw new NotFoundException("Bail introuvable");
      }
      exigerNonArchiveePourArchiver(actuel);
      throw new ConflictException(messageBailNonArchivable(actuel.statut));
    }
    return this.versDtoAvecSignature(this.db, bailArchive as BailRow);
  }

  // Contrôle d'appartenance (Priorité 2, Catégorie C, chantier scoping
  // multi-organisation, 2026-09-19) : baux n'a pas de colonne organisationId
  // directe (voir findById() plus haut, même jointure appartements -> bien).
  // Utilisé par activer()/resilier() (avant l'ouverture de leur transaction
  // respective) et, depuis Priorité 3b, par update()/archive() — même
  // message que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP) : dans ce cas, le `!bail`
  // déjà présent dans chaque appelant continue de couvrir le cas "id
  // inexistant".
  private async verifierAppartenanceBail(id: string): Promise<void> {
    const organisationId = this.requestContext.getOrganisationId();
    if (!organisationId) {
      return;
    }
    const [ligne] = await this.db
      .select({ id: baux.id })
      .from(baux)
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(and(eq(baux.id, id), eq(bien.organisationId, organisationId)))
      .limit(1);
    if (!ligne) {
      throw new NotFoundException("Bail introuvable");
    }
  }

  // Loyer hors charges à la signature de chaque bail (point 39, décision 2
  // du 2026-12-19) : base du plafond légal du dépôt, pour le signal de la
  // fiche (desktop). Calculé par packages/core (loyerALaSignature) depuis
  // revision_loyer ; une seule requête pour une liste.
  private async versDtos(executeur: Pick<Database, "select">, lignes: readonly BailRow[]) {
    const ids = lignes.map((bail) => bail.id);
    const revisions =
      ids.length === 0
        ? []
        : await executeur
            .select({
              id: revisionLoyer.id,
              bailId: revisionLoyer.bailId,
              createdAt: revisionLoyer.createdAt,
              nature: revisionLoyer.nature,
              loyerAvant: revisionLoyer.loyerAvant,
              loyerApres: revisionLoyer.loyerApres,
              archivedAt: revisionLoyer.archivedAt
            })
            .from(revisionLoyer)
            .where(inArray(revisionLoyer.bailId, ids));
    return lignes.map((bail) =>
      this.versDto(
        bail,
        loyerALaSignature(
          bail.loyerMensuel,
          revisions.filter((revision) => revision.bailId === bail.id)
        )
      )
    );
  }

  private async versDtoAvecSignature(executeur: Pick<Database, "select">, bail: BailRow) {
    const [dto] = await this.versDtos(executeur, [bail]);
    return dto!;
  }

  private versDto(bail: BailRow, loyerSignature: string | null) {
    return {
      id: bail.id,
      createdAt: bail.createdAt,
      updatedAt: bail.updatedAt,
      updatedBy: bail.updatedBy,
      version: bail.version,
      archivedAt: bail.archivedAt,
      appartementId: bail.appartementId,
      typeBail: bail.typeBail,
      statut: bail.statut,
      loyerMensuel: bail.loyerMensuel,
      loyerSignature,
      depotGarantie: bail.depotGarantie,
      provisionsCharges: bail.provisionsCharges,
      jourEcheance: bail.jourEcheance,
      dateDebut: bail.dateDebut,
      dateFin: bail.dateFin,
      dateActivation: bail.dateActivation,
      dateSignature: bail.dateSignature,
      dateResiliation: bail.dateResiliation,
      travauxRealises: bail.travauxRealises,
      honorairesBailleur: bail.honorairesBailleur,
      honorairesLocataire: bail.honorairesLocataire,
      trimestreReferenceRevision: bail.trimestreReferenceRevision,
      assuranceLoyersImpayes: bail.assuranceLoyersImpayes
    };
  }
}
