import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  avertissementEcheancesPayeesModifiees,
  avertissementRevisionApresActionPreavis,
  centimesVersMontant,
  choixReparationPreavis,
  classerPreavisARegulariser,
  dateFinPreavisProposee,
  datesArchiveesDuPreavisEnCours,
  echeancesSauteesACreer,
  estDateIsoValide,
  formaterDateCourteFr,
  formeDuChoixReparation,
  MESSAGE_SITUATION_PREAVIS_CHANGEE,
  messageRefusPreavisIncoherent,
  montantEnCentimes,
  motifClotureReparationPreavis,
  planRealignementEcheances,
  RefusRealignement,
  refuserSiPlafondEcheancesDepasse,
  refuserSiEcheancePayeeApresNouvelleFin,
  refuserSiRevisionDepuisPremierMoisTouche,
  validerDeclarationPreavis,
  type EcheanceACreer,
  type EcheanceARealigner,
  type EcheanceConserveePreavis,
  type MiseAJourEcheance,
  type PlanRealignement,
  type BailRealignement,
  type PreavisARegulariser
} from "core";
import {
  appartements,
  bailPreavis,
  baux,
  correctionProvisions,
  bien,
  mettreAJourAvecAudit,
  paiements,
  remboursements,
  revisionLoyer,
  versements,
  type Database
} from "db";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { AuditService } from "../audit/audit.service";
import { dateDuJourParis } from "../common/date-paris";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { MESSAGE_ACCORD_ANNULATION_OBLIGATOIRE, type AnnulerPreavisDto } from "./dto/annuler-preavis.dto";
import type { DeclarerPreavisDto } from "./dto/declarer-preavis.dto";
import type { ApercuReparationPreavisDto, ReparerPreavisDto } from "./dto/reparer-preavis.dto";

const CODE_POSTGRES_VIOLATION_UNICITE = "23505";

function codePostgres(erreur: unknown): string | undefined {
  const code = (erreur as { code?: unknown; cause?: { code?: unknown } } | null)?.code;
  if (typeof code === "string") {
    return code;
  }
  const codeCause = (erreur as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof codeCause === "string" ? codeCause : undefined;
}

// Refus métier de packages/core (RefusRealignement) → 409, rien n'est
// écrit (la transaction est annulée) ; toute autre erreur remonte telle
// quelle.
function refusRealignementEn409<T>(calcul: () => T): T {
  try {
    return calcul();
  } catch (erreur) {
    if (erreur instanceof RefusRealignement) {
      throw new ConflictException(erreur.message);
    }
    throw erreur;
  }
}

// Premier mois touché (créé ou recalculé ; dans un recul, dès le mois de
// l'ancienne fin, `ancienneFinSiRecul`) : borne du contrôle des révisions
// (Q8), pour la réparation comme pour corriger() et annuler().
function premierMoisTouche(
  plan: PlanRealignement,
  rattrapage: readonly EcheanceACreer[],
  echeances: ReadonlyArray<{ id: string; dateEcheance: string }>,
  ancienneFinSiRecul: string | null
): string | null {
  const dateParId = new Map(echeances.map((echeance) => [echeance.id, echeance.dateEcheance]));
  const moisTouches = [
    ...plan.miseAJour.map((miseAJour) => dateParId.get(miseAJour.paiementId)),
    ...plan.creations.map((creation) => creation.dateEcheance),
    ...rattrapage.map((creation) => creation.dateEcheance),
    ...(ancienneFinSiRecul !== null ? [ancienneFinSiRecul] : [])
  ]
    .filter((date): date is string => date !== undefined)
    .map((date) => date.slice(0, 7))
    .sort();
  return moisTouches[0] ?? null;
}

function joindreAvertissements(...messages: (string | null)[]): string | null {
  const presents = messages.filter((message): message is string => message !== null);
  return presents.length === 0 ? null : presents.join(" ");
}

function echeancesDeLaPrevision(prevision: { plan: PlanRealignement | null; rattrapage: EcheanceACreer[] }) {
  return [...(prevision.plan?.creations ?? []), ...prevision.rattrapage];
}

type LignePreavis = typeof bailPreavis.$inferSelect;
type LigneBail = typeof baux.$inferSelect;
type PreavisIncoherent = Extract<PreavisARegulariser, { motif: "preavis_incoherent" }>;

export interface Preavis {
  id: string;
  bailId: string;
  auteur: LignePreavis["auteur"];
  dateReception: string;
  modeRemise: LignePreavis["modeRemise"];
  dureeMois: number;
  motifReduit: LignePreavis["motifReduit"];
  dateFinProposee: string;
  dateFin: string;
  dateFinBailAvant: string | null;
  motifFin: LignePreavis["motifFin"];
  accordAnnulationAutrePartie: boolean | null;
  dateAccordAnnulation: string | null;
  declareeLe: Date;
  declareePar: string;
  archivedAt: Date | null;
}

export interface EcheanceCreee extends EcheanceACreer {
  paiementId: string;
}

// Ce que l'action a fait sur les échéances de loyer (même esprit que la
// réponse de BauxService.resilier()) : jamais de remboursement automatique,
// un trop-perçu est seulement signalé.
export interface RealignementEffectue {
  echeancesRecalculees: MiseAJourEcheance[];
  echeancesArchivees: string[];
  echeancesConservees: EcheanceConserveePreavis[];
  echeancesCreees: EcheanceCreee[];
  tropPercuMoisFin: { paiementId: string; tropPercu: string; resteARembourser: string } | null;
  tropPercuTotal: string;
  resteARembourserTotal: string;
}

export interface ResultatActionPreavis {
  bailId: string;
  statut: LigneBail["statut"];
  dateFin: string | null;
  preavis: Preavis | null;
  realignement: RealignementEffectue;
  /**
   * Lot 5, P1 : correction ou annulation faite alors qu'une révision de
   * loyer est intervenue pendant ou après les mois recalculés ou recréés
   * (avertissementRevisionApresActionPreavis, packages/core).
   * Décision 53 : correction, annulation ou réparation qui modifie une
   * échéance déjà payée (avertissementEcheancesPayeesModifiees). Les deux
   * messages sont mis bout à bout. Absent de la déclaration.
   */
  avertissement?: string | null;
}

const REALIGNEMENT_VIDE: RealignementEffectue = {
  echeancesRecalculees: [],
  echeancesArchivees: [],
  echeancesConservees: [],
  echeancesCreees: [],
  tropPercuMoisFin: null,
  tropPercuTotal: "0.00",
  resteARembourserTotal: "0.00"
};

export interface ApercuReparationPreavis {
  echeancesACreer: EcheanceACreer[];
}

export const MESSAGE_ECHEANCES_A_CREER_CHANGEES = "Les échéances à créer ont changé depuis l'affichage : rechargez la fiche.";

// Ce qu'une réparation fera sur les échéances, calculé sous le verrou (ou
// sans écrire pour l'aperçu) : plan de réalignement (packages/core) et
// rattrapage des mois sautés quand baux.date_fin était vide.
interface PrevisionReparation {
  plan: PlanRealignement | null;
  rattrapage: EcheanceACreer[];
}

export interface PreavisDuBail {
  actif: Preavis | null;
  historique: Preavis[];
}

function versPreavis(ligne: LignePreavis): Preavis {
  return {
    id: ligne.id,
    bailId: ligne.bailId,
    auteur: ligne.auteur,
    dateReception: ligne.dateReception,
    modeRemise: ligne.modeRemise,
    dureeMois: ligne.dureeMois,
    motifReduit: ligne.motifReduit,
    dateFinProposee: ligne.dateFinProposee,
    dateFin: ligne.dateFin,
    dateFinBailAvant: ligne.dateFinBailAvant,
    motifFin: ligne.motifFin,
    accordAnnulationAutrePartie: ligne.accordAnnulationAutrePartie,
    dateAccordAnnulation: ligne.dateAccordAnnulation,
    declareeLe: ligne.declareeLe,
    declareePar: ligne.declareePar,
    archivedAt: ligne.archivedAt
  };
}

// Préavis d'un bail (résiliation, conception 2 « vrai préavis », décisions
// de Jimmy du 2026-11-15, points 1 à 13 — calculs purs dans packages/core,
// baux/preavis.ts) : déclarer, corriger, annuler, consulter.
//
// Ordre des contrôles, pour chaque action :
// 1. 404 si le bail n'appartient pas à l'organisation (avant toute autre
//    réponse, rien n'est révélé) ;
// 2. 400 si la déclaration est incohérente (validerDeclarationPreavis,
//    contrôlée contre le type et la date de début du bail) ;
// 3. puis UNE transaction qui verrouille la ligne du bail (SELECT … FOR
//    UPDATE, même verrou que resilier() et le job de génération) et refuse
//    en 409 ce qui dépend de l'état du bail (statut, préavis actif, date de
//    fin dépassée pour une annulation, échéances incohérentes).
// Écritures, toutes dans cette transaction : la ligne bail_preavis
// (insertion, ou archivage « corrige » / « annule » puis insertion — jamais
// d'UPDATE des champs de fond, triggers de la migration 0079), baux.statut
// et baux.date_fin, puis les échéances de loyer selon
// planRealignementEcheances (mettreAJourAvecAudit pour les recalculs et les
// archivages, insertion pour les créations).
@Injectable()
export class PreavisService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly auditService: AuditService,
    private readonly requestContext: RequestContextService
  ) {}

  async declarer(bailId: string, dto: DeclarerPreavisDto): Promise<ResultatActionPreavis> {
    const { bail, organisationId } = await this.resoudreBailAvecAppartenance(bailId);
    this.verifierDeclaration(bail, dto);
    const utilisateurId = this.utilisateurObligatoire();

    return this.dansTransaction(async (tx) => {
      const bailVerrouille = await this.verrouillerBail(tx, bailId);
      // Revalidée sous verrou (revue du commit 3a) : le type de bail lu
      // avant la transaction a pu changer entre-temps.
      this.verifierDeclaration(bailVerrouille, dto);
      // Préavis incohérent (commit 9 des petites suites) : renvoi vers la
      // réparation, y compris un préavis resté ouvert sur un bail actif
      // (l'index unique refusait sinon avec un faux message de course).
      const incoherence = this.incoherence(bailVerrouille, await this.lireLigneActive(tx, bailId));
      if (incoherence) {
        throw new ConflictException(messageRefusPreavisIncoherent(incoherence));
      }
      if (bailVerrouille.statut === "preavis") {
        throw new ConflictException("Ce bail est déjà en préavis : corrigez le préavis existant ou annulez-le.");
      }
      if (bailVerrouille.statut !== "actif") {
        throw new ConflictException(
          `Seul un bail actif peut recevoir un préavis (statut actuel : ${bailVerrouille.statut}).`
        );
      }

      const instant = new Date();
      const realignement = await this.realigner(tx, bailVerrouille, null, dto.dateFin, utilisateurId, instant);
      const nouvelle = await this.insererPreavis(
        tx,
        bailVerrouille,
        organisationId,
        dto,
        bailVerrouille.dateFin,
        utilisateurId,
        instant
      );
      const bailApres = await this.ecrireBail(tx, bailId, { statut: "preavis", dateFin: dto.dateFin }, utilisateurId);
      await this.auditService.logCreation(
        {
          entiteType: "bail_preavis",
          entiteId: nouvelle.id,
          utilisateurId,
          donneesAvant: null,
          donneesApres: { action: "declaration", bailId, ...this.resumeDeclaration(dto) }
        },
        tx
      );
      return { bailId, statut: bailApres.statut, dateFin: bailApres.dateFin, preavis: versPreavis(nouvelle), realignement };
    });
  }

  async corriger(bailId: string, dto: DeclarerPreavisDto): Promise<ResultatActionPreavis> {
    const { bail, organisationId } = await this.resoudreBailAvecAppartenance(bailId);
    this.verifierDeclaration(bail, dto);
    const utilisateurId = this.utilisateurObligatoire();

    return this.dansTransaction(async (tx) => {
      const bailVerrouille = await this.verrouillerBail(tx, bailId);
      this.verifierDeclaration(bailVerrouille, dto);
      const active = await this.preavisActifObligatoire(tx, bailVerrouille);

      const instant = new Date();
      const { realignement, avertissement } = await this.realignerAvecControles(
        tx,
        bailVerrouille,
        active.dateFin,
        dto.dateFin,
        utilisateurId,
        instant
      );
      // Archivée AVANT l'insertion (un seul préavis actif par bail).
      await mettreAJourAvecAudit(tx, bailPreavis, active.id, { archivedAt: new Date(), motifFin: "corrige" }, utilisateurId);
      const nouvelle = await this.insererPreavis(
        tx,
        bailVerrouille,
        organisationId,
        dto,
        active.dateFinBailAvant,
        utilisateurId,
        instant
      );
      const bailApres = await this.ecrireBail(tx, bailId, { dateFin: dto.dateFin }, utilisateurId);
      await this.auditService.logCreation(
        {
          entiteType: "bail_preavis",
          entiteId: nouvelle.id,
          utilisateurId,
          donneesAvant: { id: active.id, dateFin: active.dateFin, dureeMois: active.dureeMois, auteur: active.auteur },
          donneesApres: { action: "correction", bailId, ...this.resumeDeclaration(dto) }
        },
        tx
      );
      return {
        bailId,
        statut: bailApres.statut,
        dateFin: bailApres.dateFin,
        preavis: versPreavis(nouvelle),
        realignement,
        avertissement
      };
    });
  }

  // Point 32 (décision 2 du 2026-12-19) : accord de l'autre partie
  // obligatoire (case cochée et date), gardé sur la ligne archivée. Le DTO
  // ne contrôle que le format ; revérifié ici pour un appel interne. Date :
  // pas dans le futur (Paris), pas avant la réception du congé.
  async annuler(bailId: string, accord: AnnulerPreavisDto): Promise<ResultatActionPreavis> {
    await this.resoudreBailAvecAppartenance(bailId);
    const utilisateurId = this.utilisateurObligatoire();
    if (accord.accordAutrePartie !== true) {
      throw new BadRequestException(MESSAGE_ACCORD_ANNULATION_OBLIGATOIRE);
    }
    if (!estDateIsoValide(accord.dateAccord)) {
      throw new BadRequestException("La date de l'accord de l'autre partie est invalide.");
    }
    if (accord.dateAccord > dateDuJourParis()) {
      throw new BadRequestException("La date de l'accord de l'autre partie ne peut pas être dans le futur.");
    }

    return this.dansTransaction(async (tx) => {
      const bailVerrouille = await this.verrouillerBail(tx, bailId);
      const active = await this.preavisActifObligatoire(tx, bailVerrouille);
      // Décision 13 : annulable jusqu'à la date de fin incluse ; au-delà,
      // le préavis est terminé et le bail se résilie.
      if (dateDuJourParis() > active.dateFin) {
        throw new ConflictException(
          "Le préavis est terminé : il ne peut plus être annulé. Résiliez le bail à la date de fin du préavis ou avant."
        );
      }
      if (accord.dateAccord < active.dateReception) {
        throw new BadRequestException(
          `La date de l'accord de l'autre partie ne peut pas précéder la réception du congé (${formaterDateCourteFr(active.dateReception)}).`
        );
      }

      const { realignement, avertissement } = await this.realignerAvecControles(
        tx,
        bailVerrouille,
        active.dateFin,
        null,
        utilisateurId,
        new Date()
      );
      const [archivee] = await mettreAJourAvecAudit(
        tx,
        bailPreavis,
        active.id,
        {
          archivedAt: new Date(),
          motifFin: "annule",
          accordAnnulationAutrePartie: true,
          dateAccordAnnulation: accord.dateAccord
        },
        utilisateurId
      );
      const bailApres = await this.ecrireBail(
        tx,
        bailId,
        { statut: "actif", dateFin: active.dateFinBailAvant },
        utilisateurId
      );
      await this.auditService.logCreation(
        {
          entiteType: "bail_preavis",
          entiteId: active.id,
          utilisateurId,
          donneesAvant: { id: active.id, dateFin: active.dateFin },
          donneesApres: {
            action: "annulation",
            bailId,
            dateFinBailRetablie: active.dateFinBailAvant,
            accordAutrePartie: true,
            dateAccord: accord.dateAccord
          }
        },
        tx
      );
      return {
        bailId,
        statut: bailApres.statut,
        dateFin: bailApres.dateFin,
        preavis: archivee ? versPreavis(archivee as LignePreavis) : null,
        realignement,
        avertissement
      };
    });
  }

  async consulter(bailId: string): Promise<PreavisDuBail> {
    await this.resoudreBailAvecAppartenance(bailId);
    const lignes = await this.db
      .select()
      .from(bailPreavis)
      .where(eq(bailPreavis.bailId, bailId))
      .orderBy(desc(bailPreavis.createdAt), desc(bailPreavis.id));
    const actif = lignes.find((ligne) => ligne.archivedAt === null) ?? null;
    return {
      actif: actif ? versPreavis(actif) : null,
      historique: lignes.filter((ligne) => ligne.archivedAt !== null).map(versPreavis)
    };
  }

  // Réparation d'un préavis incohérent (commit 9 des petites suites,
  // décisions de Jimmy du 2026-11-29), action manuelle « Réparer le
  // préavis » de la fiche du bail. Ordre : 404 d'appartenance, 400 (choix
  // d'une autre forme, déclaration absente ou incohérente), puis sous le
  // verrou du bail : reclassement (409 si la forme n'est plus celle vue à
  // l'écran), écritures, trace d'audit « reparation ». Jamais de DELETE ni
  // de modification d'une ligne de préavis (trigger de la migration 0079) :
  // archivage une seule fois, ou nouvelle ligne.
  // - enregistrer_preavis_manquant (forme 1) : nouvelle ligne, date de fin
  //   d'origine reprise de la dernière ligne archivée ; baux.date_fin = date
  //   confirmée ; échéances réalignées depuis baux.date_fin ;
  // - date_du_preavis (forme 2, 2a) : baux.date_fin = fin du préavis ;
  //   échéances réalignées depuis baux.date_fin ;
  // - date_du_bail (forme 2, 2b) : ligne archivée « corrige », nouvelle ligne
  //   à la date du bail ; échéances réalignées depuis la fin de l'ancienne
  //   ligne (celle des réalignements précédents) ;
  // - clore_preavis (forme 3) : ligne archivée (motifClotureReparationPreavis),
  //   bail inchangé, bail archivé compris ; sur un bail actif, échéances
  //   réalignées comme une annulation (Q1), inchangées sinon.
  // Les échéances à créer (réalignement et rattrapage) sont celles de
  // l'aperçu montré à l'écran : 409 si elles ont changé sous le verrou.
  async reparer(bailId: string, dto: ReparerPreavisDto): Promise<ResultatActionPreavis> {
    const { bail, organisationId } = await this.resoudreBailAvecAppartenance(bailId);
    const utilisateurId = this.utilisateurObligatoire();
    if (formeDuChoixReparation(dto.choix) !== dto.forme) {
      throw new BadRequestException("Ce choix de réparation ne correspond pas à la forme du préavis.");
    }
    if (dto.choix === "enregistrer_preavis_manquant") {
      if (!dto.declaration) {
        throw new BadRequestException("La déclaration du préavis manquant est obligatoire.");
      }
      this.verifierDeclaration(bail, dto.declaration);
    }

    return this.dansTransaction(async (tx) => {
      const bailVerrouille = await this.verrouillerBail(tx, bailId);
      const active = await this.lireLigneActive(tx, bailId);
      const classement = this.incoherence(bailVerrouille, active);
      if (
        classement === null ||
        classement.forme !== dto.forme ||
        classement.dateFinBail !== dto.dateFinBailVue ||
        classement.dateFinPreavis !== dto.dateFinPreavisVue
      ) {
        throw new ConflictException(MESSAGE_SITUATION_PREAVIS_CHANGEE);
      }
      if (!choixReparationPreavis(classement).includes(dto.choix)) {
        throw new ConflictException("La date de fin du bail est vide : seule la date du préavis peut être retenue.");
      }
      const declarationDateDuBail = dto.choix === "date_du_bail" ? this.declarationDateDuBail(bailVerrouille, active!) : null;
      // Instant de la réparation : archivages d'échéances et declaree_le
      // d'une ligne insérée (1a, 2b), identiques (option b du défaut B).
      const instant = new Date();
      // Les échéances qui seront créées sont listées dans la confirmation
      // (aperçu) : refus si elles ne sont plus les mêmes sous le verrou (le
      // job a pu passer, une échéance être archivée, le mois changer).
      const prevision = await this.prevoirReparation(tx, bailVerrouille, active, dto.choix, dto.declaration?.dateFin ?? null);
      // Décision 53 : échéances payées modifiées par la réparation, lues
      // avant toute écriture.
      const avertissementPayees = await this.avertissementPayees(tx, bailId, prevision.plan);
      const aCreer = echeancesDeLaPrevision(prevision);
      const cle = (liste: readonly { dateEcheance: string; montant: string }[]) =>
        liste.map((e) => `${e.dateEcheance}|${montantEnCentimes(e.montant)}`).join(",");
      if (cle(aCreer) !== cle(dto.echeancesACreerVues)) {
        throw new ConflictException(MESSAGE_ECHEANCES_A_CREER_CHANGEES);
      }
      const avant = {
        statut: bailVerrouille.statut,
        dateFin: bailVerrouille.dateFin,
        preavisActif: active ? { id: active.id, dateFin: active.dateFin } : null
      };
      const tracer = (ligne: LignePreavis, details: Record<string, unknown>) =>
        this.auditService.logCreation(
          {
            entiteType: "bail_preavis",
            entiteId: ligne.id,
            utilisateurId,
            donneesAvant: avant,
            donneesApres: {
              action: "reparation",
              bailId,
              forme: dto.forme,
              choix: dto.choix,
              ...details,
              // Échéances créées (réalignement et rattrapage), celles de la
              // confirmation (relecture du delta Q1/Q2, point 9).
              echeancesCreees: aCreer.map(({ dateEcheance, montant }) => ({ dateEcheance, montant }))
            }
          },
          tx
        );
      const resultat = (
        bailApres: LigneBail,
        preavis: LignePreavis | null,
        realignement: RealignementEffectue
      ): ResultatActionPreavis => ({
        bailId,
        statut: bailApres.statut,
        dateFin: bailApres.dateFin,
        preavis: preavis ? versPreavis(preavis) : null,
        realignement,
        avertissement: avertissementPayees
      });

      switch (dto.choix) {
        case "enregistrer_preavis_manquant": {
          const declaration = dto.declaration!;
          this.verifierDeclaration(bailVerrouille, declaration);
          const [derniereArchivee] = await tx
            .select()
            .from(bailPreavis)
            .where(and(eq(bailPreavis.bailId, bailId), isNotNull(bailPreavis.archivedAt)))
            .orderBy(desc(bailPreavis.createdAt), desc(bailPreavis.id))
            .limit(1);
          const realignement = await this.appliquerPrevision(tx, bailVerrouille, prevision, utilisateurId, instant);
          const nouvelle = await this.insererPreavis(
            tx,
            bailVerrouille,
            organisationId,
            declaration,
            derniereArchivee?.dateFinBailAvant ?? null,
            utilisateurId,
            instant
          );
          const bailApres = await this.ecrireBail(tx, bailId, { dateFin: declaration.dateFin }, utilisateurId);
          await tracer(nouvelle, this.resumeDeclaration(declaration));
          return resultat(bailApres, nouvelle, realignement);
        }
        case "date_du_preavis": {
          const ligne = active!;
          const realignement = await this.appliquerPrevision(tx, bailVerrouille, prevision, utilisateurId, instant);
          const bailApres = await this.ecrireBail(tx, bailId, { dateFin: ligne.dateFin }, utilisateurId);
          await tracer(ligne, { dateFin: ligne.dateFin });
          return resultat(bailApres, ligne, realignement);
        }
        case "date_du_bail": {
          const ligne = active!;
          const dateFinBail = bailVerrouille.dateFin!;
          const declaration = declarationDateDuBail!;
          const realignement = await this.appliquerPrevision(tx, bailVerrouille, prevision, utilisateurId, instant);
          await mettreAJourAvecAudit(tx, bailPreavis, ligne.id, { archivedAt: new Date(), motifFin: "corrige" }, utilisateurId);
          const nouvelle = await this.insererPreavis(
            tx,
            bailVerrouille,
            organisationId,
            declaration,
            ligne.dateFinBailAvant,
            utilisateurId,
            instant
          );
          await tracer(nouvelle, { ligneCorrigee: ligne.id, dateFin: dateFinBail });
          return resultat(bailVerrouille, nouvelle, realignement);
        }
        case "clore_preavis": {
          const ligne = active!;
          const motifFin = motifClotureReparationPreavis(bailVerrouille.statut, bailVerrouille.dateResiliation);
          // Bail actif : même réalignement qu'une annulation (décision de
          // Jimmy du 2026-11-29 soir, Q1), avant l'archivage, comme annuler().
          // Brouillon, résilié, archivé : échéances inchangées.
          const realignement = await this.appliquerPrevision(tx, bailVerrouille, prevision, utilisateurId, instant);
          const [close] = await mettreAJourAvecAudit(
            tx,
            bailPreavis,
            ligne.id,
            { archivedAt: new Date(), motifFin },
            utilisateurId
          );
          await tracer(ligne, { motifFin, realignement: prevision.plan !== null });
          return resultat(bailVerrouille, (close as LignePreavis | undefined) ?? null, realignement);
        }
      }
    });
  }

  // Aperçu des échéances qu'une réparation créera (confirmation de la fiche
  // du bail) : même calcul que reparer(), sans verrou ni écriture. Refus
  // 409 identiques (plafond du rattrapage, trop-perçu déjà remboursé).
  async apercuReparation(bailId: string, dto: ApercuReparationPreavisDto): Promise<ApercuReparationPreavis> {
    const { bail } = await this.resoudreBailAvecAppartenance(bailId);
    if (dto.choix === "enregistrer_preavis_manquant" && !dto.dateFin) {
      throw new BadRequestException("La date de fin du préavis est obligatoire pour l'aperçu.");
    }
    if (dto.dateFin && dto.dateFin < bail.dateDebut) {
      throw new BadRequestException("La date de fin du préavis ne peut pas précéder la date de début du bail.");
    }
    const active = await this.lireLigneActive(this.db, bailId);
    const prevision = await this.prevoirReparation(this.db, bail, active, dto.choix, dto.dateFin ?? null);
    return { echeancesACreer: echeancesDeLaPrevision(prevision) };
  }

  // --- Contrôles ---

  private async lireLigneActive(tx: Database, bailId: string): Promise<LignePreavis | null> {
    const [active] = await tx
      .select()
      .from(bailPreavis)
      .where(and(eq(bailPreavis.bailId, bailId), isNull(bailPreavis.archivedAt)));
    return active ?? null;
  }

  // Classement de la carte « Préavis à régulariser » (packages/core), lu
  // sous le verrou : null si le préavis n'est pas incohérent.
  private incoherence(bail: LigneBail, active: LignePreavis | null): PreavisIncoherent | null {
    const classement = classerPreavisARegulariser(
      { statut: bail.statut, dateFin: bail.dateFin },
      active ? { dateFin: active.dateFin } : null,
      dateDuJourParis()
    );
    return classement?.motif === "preavis_incoherent" ? classement : null;
  }

  private async resoudreBailAvecAppartenance(bailId: string): Promise<{ bail: LigneBail; organisationId: string }> {
    const organisationIdContexte = this.requestContext.getOrganisationId();
    const [ligne] = await this.db
      .select({ bail: baux, organisationId: bien.organisationId })
      .from(baux)
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(
        and(eq(baux.id, bailId), ...(organisationIdContexte ? [eq(bien.organisationId, organisationIdContexte)] : []))
      )
      .limit(1);
    if (!ligne) {
      throw new NotFoundException("Bail introuvable");
    }
    return ligne;
  }

  private verifierDeclaration(bail: LigneBail, dto: DeclarerPreavisDto): void {
    const problemes = validerDeclarationPreavis({
      typeBail: bail.typeBail,
      auteur: dto.auteur,
      motifReduit: dto.motifReduit ?? null,
      dureeMois: dto.dureeMois,
      dateReception: dto.dateReception,
      dateFin: dto.dateFin,
      dateDebutBail: bail.dateDebut
    });
    if (problemes.length > 0) {
      throw new BadRequestException(problemes.join(" "));
    }
  }

  // Sans utilisateur, la déclaration n'aurait pas d'auteur : refus, comme la
  // remise du bail à la caution.
  private utilisateurObligatoire(): string {
    const utilisateurId = this.requestContext.getUtilisateurId();
    if (!utilisateurId) {
      throw new NotFoundException("Bail introuvable");
    }
    return utilisateurId;
  }

  private async verrouillerBail(tx: Database, bailId: string): Promise<LigneBail> {
    const [bail] = await tx.select().from(baux).where(eq(baux.id, bailId)).limit(1).for("update");
    if (!bail) {
      throw new NotFoundException("Bail introuvable");
    }
    return bail;
  }

  private async preavisActifObligatoire(tx: Database, bail: LigneBail): Promise<LignePreavis> {
    const active = await this.lireLigneActive(tx, bail.id);
    // Garde-fou (revue du commit 3a) : baux.date_fin doit être la date de
    // fin du préavis actif, sinon le réalignement partirait d'une mauvaise
    // « ancienne fin ». Bail en préavis sans ligne active, ou dates
    // divergentes : renvoi vers la réparation (commit 9 des petites suites).
    if (bail.statut === "preavis") {
      const incoherence = this.incoherence(bail, active);
      if (incoherence) {
        throw new ConflictException(messageRefusPreavisIncoherent(incoherence));
      }
    }
    if (bail.statut !== "preavis" || !active) {
      throw new ConflictException("Ce bail n'a pas de préavis en cours.");
    }
    return active;
  }

  // --- Écritures ---

  private async insererPreavis(
    tx: Database,
    bail: LigneBail,
    organisationId: string,
    dto: DeclarerPreavisDto,
    dateFinBailAvant: string | null,
    utilisateurId: string,
    instant: Date
  ): Promise<LignePreavis> {
    const [ligne] = await tx
      .insert(bailPreavis)
      .values({
        bailId: bail.id,
        organisationId,
        auteur: dto.auteur,
        dateReception: dto.dateReception,
        modeRemise: dto.modeRemise ?? null,
        dureeMois: dto.dureeMois,
        motifReduit: dto.motifReduit ?? null,
        dateFinProposee: dateFinPreavisProposee(dto.dateReception, dto.dureeMois),
        dateFin: dto.dateFin,
        dateFinBailAvant,
        declareeLe: instant,
        declareePar: utilisateurId,
        updatedBy: utilisateurId
      })
      .returning();
    if (!ligne) {
      throw new Error("Échec de l'enregistrement du préavis");
    }
    return ligne;
  }

  private async ecrireBail(
    tx: Database,
    bailId: string,
    valeurs: { statut?: "actif" | "preavis"; dateFin: string | null },
    utilisateurId: string
  ): Promise<LigneBail> {
    const [bail] = await mettreAJourAvecAudit(tx, baux, bailId, valeurs, utilisateurId);
    if (!bail) {
      throw new Error("Échec de la mise à jour du bail");
    }
    return bail as LigneBail;
  }

  // Lit les échéances de loyer NON archivées du bail avec leurs versements
  // et remboursements, calcule le plan (packages/core) et l'applique.
  private async realigner(
    tx: Database,
    bail: LigneBail,
    ancienneFin: string | null,
    nouvelleFin: string | null,
    utilisateurId: string,
    instant: Date
  ): Promise<RealignementEffectue> {
    const plan = await this.planifier(tx, bail, ancienneFin, nouvelleFin);
    return this.appliquerPlan(tx, bail, plan, utilisateurId, instant);
  }

  // Lot 5, P1 : corriger() et annuler() passent par les contrôles de la
  // réparation, avant toute écriture :
  // - Q10 (refus, 409) : un recul qui crée des mois alors qu'une échéance
  //   payée est datée après la nouvelle fin (elle deviendrait un
  //   trop-perçu pendant qu'un mois est recréé impayé) ;
  // - Q8 et Q9 (avertissement, réponse de Jimmy du 2026-12-18 : « faire +
  //   avertir ») : révision de loyer depuis le premier mois touché ; un
  //   refus serait sans issue, la révision restant en place.
  // Pas de plafond de 12 créations (Q4 : réparation seulement).
  private async realignerAvecControles(
    tx: Database,
    bail: LigneBail,
    ancienneFin: string,
    nouvelleFin: string | null,
    utilisateurId: string,
    instant: Date
  ): Promise<{ realignement: RealignementEffectue; avertissement: string | null }> {
    const plan = await this.planifier(tx, bail, ancienneFin, nouvelleFin);
    const echeances = await this.lireEcheancesLoyerAvecRecu(tx, bail.id);
    const recul = nouvelleFin === null || nouvelleFin > ancienneFin;
    // Q10 : correction seulement (l'annulation n'a pas de nouvelle fin).
    if (nouvelleFin !== null && recul) {
      refusRealignementEn409(() =>
        refuserSiEcheancePayeeApresNouvelleFin(nouvelleFin, plan.creations.length, echeances, "correction")
      );
    }
    const premier = premierMoisTouche(plan, [], echeances, recul ? ancienneFin : null);
    const avertissementRevision =
      premier === null ? null : avertissementRevisionApresActionPreavis(premier, await this.revisionsAControler(tx, bail.id));
    const avertissementPayees = await this.avertissementPayees(tx, bail.id, plan);
    const realignement = await this.appliquerPlan(tx, bail, plan, utilisateurId, instant);
    return { realignement, avertissement: joindreAvertissements(avertissementRevision, avertissementPayees) };
  }

  // Bail pour le plan (packages/core), avec l'historique de « Corriger les
  // provisions » (décision 53 : provisions en vigueur à la date de chaque
  // mois recalculé ou recréé ; loyer actuel, décision 49). Appelé après
  // planifier(), qui a déjà refusé un bail sans loyer ou sans jour.
  private async bailRealignement(tx: Database, bail: LigneBail): Promise<BailRealignement> {
    const corrections = await tx
      .select({
        dateEffet: correctionProvisions.dateEffet,
        provisionsAvant: correctionProvisions.provisionsAvant,
        archivedAt: correctionProvisions.archivedAt,
        id: correctionProvisions.id
      })
      .from(correctionProvisions)
      .where(eq(correctionProvisions.bailId, bail.id));
    return {
      loyerMensuel: bail.loyerMensuel!,
      provisionsCharges: bail.provisionsCharges,
      dateDebut: bail.dateDebut,
      jourEcheance: bail.jourEcheance!,
      correctionsProvisions: corrections.map((c) => ({
        dateEffet: c.dateEffet,
        provisionsAvant: c.provisionsAvant,
        archivee: c.archivedAt !== null,
        id: c.id
      }))
    };
  }

  // Décision 53 : échéances PAYÉES que le plan modifie (statut ou
  // montant), lues avant toute écriture du plan. null si aucune.
  private async avertissementPayees(tx: Database, bailId: string, plan: PlanRealignement | null): Promise<string | null> {
    if (plan === null || plan.miseAJour.length === 0) {
      return null;
    }
    const echeances = await tx
      .select({ id: paiements.id, dateEcheance: paiements.dateEcheance, montant: paiements.montant, statut: paiements.statut })
      .from(paiements)
      .where(and(eq(paiements.bailId, bailId), eq(paiements.type, "loyer"), isNull(paiements.archivedAt)));
    return avertissementEcheancesPayeesModifiees(plan, echeances);
  }

  // Plan de réalignement, sans écriture. Refus métier (deux échéances le
  // même mois, mois déjà remboursé à remonter) : 409 avec le message de
  // core. Toute autre erreur (donnée invalide, versement négatif) remonte
  // telle quelle (500, journalisée).
  private async planifier(
    tx: Database,
    bail: LigneBail,
    ancienneFin: string | null,
    nouvelleFin: string | null
  ): Promise<PlanRealignement> {
    if (!bail.loyerMensuel || !bail.jourEcheance) {
      throw new ConflictException(
        "Le loyer mensuel et le jour d'échéance du bail doivent être renseignés avant de gérer un préavis."
      );
    }
    const echeances = await tx
      .select()
      .from(paiements)
      .where(and(eq(paiements.bailId, bail.id), eq(paiements.type, "loyer"), isNull(paiements.archivedAt)));
    // Défaut B : échéances de loyer ARCHIVÉES, pour recréer à l'annulation
    // ou au recul un mois à venir que le job ne générerait jamais (sa
    // requête compte aussi les échéances archivées du mois). Option (b) :
    // seulement celles archivées depuis la déclaration du préavis en cours
    // (datesArchiveesDuPreavisEnCours, packages/core), lu avant toute
    // écriture de l'action (la ligne active l'est encore).
    const archivees = await tx
      .select({ dateEcheance: paiements.dateEcheance, archivedAt: paiements.archivedAt })
      .from(paiements)
      .where(and(eq(paiements.bailId, bail.id), eq(paiements.type, "loyer"), isNotNull(paiements.archivedAt)));
    const lignesPreavis = await tx
      .select({ declareeLe: bailPreavis.declareeLe, archivedAt: bailPreavis.archivedAt, motifFin: bailPreavis.motifFin })
      .from(bailPreavis)
      .where(eq(bailPreavis.bailId, bail.id));
    const datesEcheancesArchivees = datesArchiveesDuPreavisEnCours(
      archivees.map((archivee) => ({ dateEcheance: archivee.dateEcheance, archiveeLe: archivee.archivedAt!.toISOString() })),
      lignesPreavis.map((ligne) => ({
        declareeLe: ligne.declareeLe.toISOString(),
        archivee: ligne.archivedAt !== null,
        motifFin: ligne.motifFin
      }))
    );
    const ids = echeances.map((echeance) => echeance.id);
    const versementsLus = ids.length > 0 ? await tx.select().from(versements).where(inArray(versements.paiementId, ids)) : [];
    const remboursementsLus =
      ids.length > 0 ? await tx.select().from(remboursements).where(inArray(remboursements.paiementId, ids)) : [];
    const echeancesARealigner: EcheanceARealigner[] = echeances.map((echeance) => ({
      id: echeance.id,
      dateEcheance: echeance.dateEcheance,
      montant: echeance.montant,
      loyerHorsCharges: echeance.loyerHorsCharges,
      charges: echeance.charges,
      statut: echeance.statut,
      versements: versementsLus.filter((v) => v.paiementId === echeance.id),
      remboursements: remboursementsLus.filter((r) => r.paiementId === echeance.id)
    }));
    const bailPourPlan = await this.bailRealignement(tx, bail);
    return refusRealignementEn409(() =>
      planRealignementEcheances({
        bail: bailPourPlan,
        ancienneFin,
        nouvelleFin,
        echeances: echeancesARealigner,
        datesEcheancesArchivees,
        dateReference: dateDuJourParis()
      })
    );
  }

  // `instant` : celui de l'action, le même que la declaree_le d'une ligne
  // de préavis insérée par cette action (option b du défaut B : une
  // échéance archivée par la déclaration doit vérifier archived_at >=
  // declaree_le ; deux new Date() successifs la plaçaient quelques
  // millisecondes AVANT).
  private async appliquerPlan(
    tx: Database,
    bail: LigneBail,
    plan: PlanRealignement,
    utilisateurId: string,
    instant: Date
  ): Promise<RealignementEffectue> {
    for (const miseAJour of plan.miseAJour) {
      const { paiementId, montant, loyerHorsCharges, charges, statut } = miseAJour;
      await mettreAJourAvecAudit(tx, paiements, paiementId, { montant, loyerHorsCharges, charges, statut }, utilisateurId);
    }
    for (const paiementId of plan.archivages) {
      await mettreAJourAvecAudit(tx, paiements, paiementId, { archivedAt: instant }, utilisateurId);
    }
    const echeancesCreees = await this.creerEcheances(tx, bail.id, plan.creations);

    const centimesTropPercu =
      (plan.tropPercuMoisFin ? montantEnCentimes(plan.tropPercuMoisFin.tropPercu) : 0) +
      plan.conservations.reduce((total, c) => total + montantEnCentimes(c.tropPercu), 0);
    const centimesReste =
      (plan.tropPercuMoisFin ? montantEnCentimes(plan.tropPercuMoisFin.resteARembourser) : 0) +
      plan.conservations.reduce((total, c) => total + montantEnCentimes(c.resteARembourser), 0);

    return {
      echeancesRecalculees: plan.miseAJour,
      echeancesArchivees: plan.archivages,
      echeancesConservees: plan.conservations,
      echeancesCreees,
      tropPercuMoisFin: plan.tropPercuMoisFin,
      tropPercuTotal: centimesVersMontant(centimesTropPercu),
      resteARembourserTotal: centimesVersMontant(centimesReste)
    };
  }

  private async creerEcheances(tx: Database, bailId: string, creations: readonly EcheanceACreer[]): Promise<EcheanceCreee[]> {
    const echeancesCreees: EcheanceCreee[] = [];
    for (const creation of creations) {
      const [ligne] = await tx
        .insert(paiements)
        .values({
          updatedBy: this.requestContext.getUtilisateurId(),
          bailId,
          type: "loyer",
          montant: creation.montant,
          loyerHorsCharges: creation.loyerHorsCharges,
          charges: creation.charges,
          dateEcheance: creation.dateEcheance
        })
        .returning({ id: paiements.id });
      if (!ligne) {
        throw new Error("Échec de la création d'une échéance de loyer");
      }
      echeancesCreees.push({ paiementId: ligne.id, ...creation });
    }
    return echeancesCreees;
  }

  // Option 2b : la ligne corrigée reprend la déclaration, à la date du
  // bail ; 409 si cette date est incompatible avec le congé.
  private declarationDateDuBail(bail: LigneBail, ligne: LignePreavis): DeclarerPreavisDto {
    const dateFinBail = bail.dateFin!;
    const declaration: DeclarerPreavisDto = {
      auteur: ligne.auteur,
      dateReception: ligne.dateReception,
      modeRemise: ligne.modeRemise,
      dureeMois: ligne.dureeMois,
      motifReduit: ligne.motifReduit,
      dateFin: dateFinBail
    };
    const problemes = validerDeclarationPreavis({
      typeBail: bail.typeBail,
      auteur: declaration.auteur,
      motifReduit: declaration.motifReduit ?? null,
      dureeMois: declaration.dureeMois,
      dateReception: declaration.dateReception,
      dateFin: declaration.dateFin,
      dateDebutBail: bail.dateDebut
    });
    if (problemes.length > 0) {
      throw new ConflictException(
        `La date de fin du bail (${formaterDateCourteFr(dateFinBail)}) ne peut pas devenir celle du préavis : ${problemes.join(" ")}`
      );
    }
    return declaration;
  }

  // Réalignement d'une réparation, sans écriture :
  // - enregistrer_preavis_manquant (1a) : depuis baux.date_fin vers la date
  //   déclarée ; date_du_preavis (2a) : vers la fin du préavis ; si
  //   baux.date_fin était vide, rattrapage des mois sautés par le job
  //   (echeancesSauteesACreer, décision Q2), calculé sur l'état AVANT
  //   réalignement ;
  // - date_du_bail (2b) : depuis la fin de l'ancienne ligne vers la date du
  //   bail ;
  // - clore_preavis (3) : bail actif seulement, depuis la fin du préavis vers
  //   « aucune fin », comme annuler() (Q1).
  // Sans ligne active ou sans date là où il en faut une : rien (reparer()
  // a déjà refusé en 409 ; l'aperçu n'affiche rien).
  private async prevoirReparation(
    tx: Database,
    bail: LigneBail,
    active: LignePreavis | null,
    choix: ReparerPreavisDto["choix"],
    dateFinDeclaree: string | null
  ): Promise<PrevisionReparation> {
    let ancienneFin: string | null;
    let nouvelleFin: string | null;
    switch (choix) {
      case "enregistrer_preavis_manquant":
        if (dateFinDeclaree === null) {
          return { plan: null, rattrapage: [] };
        }
        ancienneFin = bail.dateFin;
        nouvelleFin = dateFinDeclaree;
        break;
      case "date_du_preavis":
        if (!active) {
          return { plan: null, rattrapage: [] };
        }
        ancienneFin = bail.dateFin;
        nouvelleFin = active.dateFin;
        break;
      case "date_du_bail":
        if (!active || bail.dateFin === null) {
          return { plan: null, rattrapage: [] };
        }
        ancienneFin = active.dateFin;
        nouvelleFin = bail.dateFin;
        break;
      case "clore_preavis":
        if (!active || bail.statut !== "actif") {
          return { plan: null, rattrapage: [] };
        }
        ancienneFin = active.dateFin;
        nouvelleFin = null;
        break;
    }
    if (nouvelleFin !== null && nouvelleFin < bail.dateDebut) {
      throw new ConflictException(
        `La date de fin retenue (${formaterDateCourteFr(nouvelleFin)}) précède la date de début du bail (${formaterDateCourteFr(bail.dateDebut)}) : corrigez d'abord le bail.`
      );
    }
    const plan = await this.planifier(tx, bail, ancienneFin, nouvelleFin);
    const echeances = await this.lireEcheancesLoyerAvecRecu(tx, bail.id);
    // Recul : la fin s'éloigne (ou disparaît, clôture sur bail actif).
    const recul = ancienneFin !== null && (nouvelleFin === null || nouvelleFin > ancienneFin);
    // Q10 resserré (commit 9b) : seulement si le recul crée des mois et
    // qu'une échéance payée est datée après la NOUVELLE fin.
    if (recul) {
      refusRealignementEn409(() => refuserSiEcheancePayeeApresNouvelleFin(nouvelleFin, plan.creations.length, echeances));
    }
    let rattrapage: EcheanceACreer[] = [];
    if (ancienneFin === null && nouvelleFin !== null) {
      const bailPourRattrapage = await this.bailRealignement(tx, bail);
      rattrapage = refusRealignementEn409(() =>
        echeancesSauteesACreer({
          bail: bailPourRattrapage,
          nouvelleFin,
          echeancesExistantes: echeances,
          dateReference: dateDuJourParis()
        })
      );
    }
    return this.controlerPrevision(
      tx,
      bail,
      { plan, rattrapage },
      premierMoisTouche(plan, rattrapage, echeances, recul ? ancienneFin : null)
    );
  }

  // Révisions de loyer à contrôler (Q8 et Q9 : date retenue = la plus
  // tardive de date_effet et de la date d'application, created_at en date
  // de Paris ; révisions non archivées). Lot B4 (décision 1) : seules les
  // indexations ; une correction de loyer (erreur de saisie) vaut depuis
  // la dernière indexation.
  private async revisionsAControler(tx: Database, bailId: string) {
    const revisions = await tx
      .select({ dateEffet: revisionLoyer.dateEffet, createdAt: revisionLoyer.createdAt })
      .from(revisionLoyer)
      .where(and(eq(revisionLoyer.bailId, bailId), eq(revisionLoyer.nature, "indexation"), isNull(revisionLoyer.archivedAt)));
    return revisions.map((r) => ({ dateEffet: r.dateEffet, dateApplication: dateDuJourParis(r.createdAt) }));
  }

  // Toutes les échéances de loyer du bail (archivées comprises), avec la
  // somme de leurs versements actifs (messages des refus Q6, Q7 et Q10).
  private async lireEcheancesLoyerAvecRecu(tx: Database, bailId: string) {
    const toutes = await tx
      .select({ id: paiements.id, dateEcheance: paiements.dateEcheance, archivedAt: paiements.archivedAt, montant: paiements.montant })
      .from(paiements)
      .where(and(eq(paiements.bailId, bailId), eq(paiements.type, "loyer")));
    const ids = toutes.map((echeance) => echeance.id);
    const versementsActifs =
      ids.length > 0
        ? await tx
            .select({ paiementId: versements.paiementId, montant: versements.montant })
            .from(versements)
            .where(and(inArray(versements.paiementId, ids), isNull(versements.archivedAt)))
        : [];
    return toutes.map((echeance) => ({
      id: echeance.id,
      dateEcheance: echeance.dateEcheance,
      archivee: echeance.archivedAt !== null,
      montant: echeance.montant,
      montantRecu: centimesVersMontant(
        versementsActifs
          .filter((v) => v.paiementId === echeance.id)
          .reduce((total, v) => total + montantEnCentimes(v.montant), 0)
      )
    }));
  }

  // Contrôles sur TOUTES les échéances d'une réparation, aperçu et
  // réparation, avant toute écriture : plafond de 12 sur les créations
  // (Q4), puis révision de loyer à partir du premier mois touché (Q8 et
  // Q9 : date retenue = la plus tardive de date_effet et de la date
  // d'application, created_at en date de Paris ; révisions non archivées).
  private async controlerPrevision(
    tx: Database,
    bail: LigneBail,
    prevision: PrevisionReparation,
    premierMoisTouche: string | null
  ): Promise<PrevisionReparation> {
    const dates = echeancesDeLaPrevision(prevision).map((e) => e.dateEcheance);
    refusRealignementEn409(() => refuserSiPlafondEcheancesDepasse(dates));
    if (premierMoisTouche !== null) {
      const revisions = await this.revisionsAControler(tx, bail.id);
      refusRealignementEn409(() => refuserSiRevisionDepuisPremierMoisTouche(premierMoisTouche, revisions));
    }
    return prevision;
  }

  private async appliquerPrevision(
    tx: Database,
    bail: LigneBail,
    prevision: PrevisionReparation,
    utilisateurId: string,
    instant: Date
  ): Promise<RealignementEffectue> {
    const realignement = prevision.plan
      ? await this.appliquerPlan(tx, bail, prevision.plan, utilisateurId, instant)
      : REALIGNEMENT_VIDE;
    const creees = await this.creerEcheances(tx, bail.id, prevision.rattrapage);
    return { ...realignement, echeancesCreees: [...realignement.echeancesCreees, ...creees] };
  }

  private resumeDeclaration(dto: DeclarerPreavisDto): Record<string, unknown> {
    return {
      auteur: dto.auteur,
      dateReception: dto.dateReception,
      modeRemise: dto.modeRemise ?? null,
      dureeMois: dto.dureeMois,
      motifReduit: dto.motifReduit ?? null,
      dateFin: dto.dateFin
    };
  }

  // Deux actions simultanées sur le même bail : le verrou les sérialise ;
  // l'index unique partiel reste le dernier rempart (409).
  private async dansTransaction<T>(travail: (tx: Database) => Promise<T>): Promise<T> {
    try {
      return await this.db.transaction(async (tx) => travail(tx as unknown as Database));
    } catch (erreur) {
      if (codePostgres(erreur) === CODE_POSTGRES_VIOLATION_UNICITE) {
        throw new ConflictException("Un autre préavis vient d'être enregistré pour ce bail : rechargez puis réessayez.");
      }
      throw erreur;
    }
  }
}
