import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  bailAEuDesProvisions,
  calculerMontantRecuTotal,
  dateLimiteRestitution,
  loyerHorsChargesEnVigueurAuCentimes,
  montantEnCentimes,
  obligationsEnAttente,
  plafondProvisionCentimes,
  preremplissageRestitution,
  provisionPossible,
  regularisationSortieAFaire,
  regularisationSortieEnAttente,
  signalementSoldeAvantApprobation,
  reglementsDepuisRemboursements,
  RefusRestitutionDepot,
  situationRestitutionDepot,
  verifierSaisieSortie,
  type ObligationEnAttente,
  type PreremplissageRestitution,
  type EntreeRegularisationSortie,
  type RegularisationSortie,
  type SituationRestitution,
  type TypeHabitat
} from "core";
import {
  appartements,
  bailSortie,
  baux,
  bien,
  bilanRegularisationCharges,
  etatsDesLieux,
  mettreAJourAvecAudit,
  paiements,
  remboursements,
  revisionLoyer,
  versements,
  type Database
} from "db";
import { and, desc, eq, inArray, isNull, max } from "drizzle-orm";
import { AuditService } from "../audit/audit.service";
import { dateDuJourParis } from "../common/date-paris";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import type { EnregistrerSortieDto, ModifierSortieDto } from "./dto/sortie-locataire.dto";

const CODE_POSTGRES_VIOLATION_UNICITE = "23505";

function codePostgres(erreur: unknown): string | undefined {
  const code = (erreur as { code?: unknown } | null)?.code;
  if (typeof code === "string") {
    return code;
  }
  const codeCause = (erreur as { cause?: { code?: unknown } } | null)?.cause?.code;
  return typeof codeCause === "string" ? codeCause : undefined;
}

// Statuts du bail qui acceptent une nouvelle sortie (consigne de Jimmy :
// préavis ou résilié seulement).
const STATUTS_SORTIE: ReadonlyArray<LigneBail["statut"]> = ["preavis", "resilie"];
// Modification : aussi un bail archivé (relecture financial-logic-reviewer
// du commit 11, point 3) — un bail résilié peut être archivé avant
// l'approbation des comptes de l'immeuble ; sans cela, la date
// d'approbation ne pourrait plus être saisie et le délai du solde ne
// serait jamais calculé.
const STATUTS_MODIFICATION_SORTIE: ReadonlyArray<LigneBail["statut"]> = ["preavis", "resilie", "archive"];

export const MESSAGE_SORTIE_DEJA_ENREGISTREE = "Une sortie du locataire est déjà enregistrée pour ce bail : modifiez-la.";
export const MESSAGE_SORTIE_ABSENTE = "Aucune sortie du locataire n'est enregistrée pour ce bail.";
export const MESSAGE_SORTIE_MODIFIEE = "La sortie du locataire a été modifiée entre-temps : rechargez la fiche.";
export const MESSAGE_SORTIE_CONCURRENTE = "Une autre sortie du locataire vient d'être enregistrée pour ce bail : rechargez la fiche.";

type LigneSortie = typeof bailSortie.$inferSelect;
type LigneBail = typeof baux.$inferSelect;

export interface SortieLocataire {
  id: string;
  bailId: string;
  dateRemiseCles: string;
  modeRemiseCles: LigneSortie["modeRemiseCles"];
  nouvelleAdresseLocataire: string | null;
  adresseTransmiseLe: string | null;
  etatDesLieuxSortie: LigneSortie["etatDesLieuxSortie"];
  provisionConservee: string | null;
  dateApprobationComptesImmeuble: string | null;
  soldeImmediatConvenu: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
}

// Données du bail dont la sortie a besoin, montants en centimes.
export interface ContexteSortie {
  statutBail: LigneBail["statut"];
  dateDebutBail: string;
  typeHabitat: TypeHabitat | null;
  provisionPossible: { possible: boolean; message: string | null };
  depotRecuCentimes: number;
  plafondProvisionCentimes: number;
  // Loyer hors charges en vigueur à la remise des clés (décision 11.11) ;
  // null sans sortie active ou si le loyer du bail n'est pas renseigné.
  loyerHorsChargesCentimes: number | null;
  // Préremplissage du formulaire (etats_des_lieux.nouvelle_adresse_locataire).
  adresseEtatDesLieux: string | null;
  // Échéance du dépôt de garantie (rattachement du remboursement).
  paiementDepotId: string | null;
}

export interface SortieDuBail {
  actif: SortieLocataire | null;
  historique: SortieLocataire[];
  contexte: ContexteSortie;
  situation: SituationRestitution | null;
  // Situation incalculable (donnée devenue incohérente) : message à afficher.
  anomalie: string | null;
  enAttente: ObligationEnAttente[];
  preremplissage: PreremplissageRestitution | null;
  // Régularisation des charges de sortie (petites suites, commit 8) :
  // signalement calculé par packages/core (regularisationSortieAFaire) ;
  // null sans sortie active ou sans date de fin du bail.
  regularisationCharges: RegularisationSortie | null;
  // Signalement Q2 (décision du 2026-12-04, 08 h 40), non bloquant : solde
  // du dépôt réglé avant la saisie de la date d'approbation des comptes de
  // l'immeuble (signalementSoldeAvantApprobation, packages/core) ; null sinon.
  signalementApprobation: string | null;
}

// Ligne de la carte « Sorties à régulariser » (commit 8, décision Q1 :
// carte « Dépôts à restituer » élargie et renommée) : une ligne par bail
// tant qu'une restitution est due OU qu'une régularisation de sortie est à
// faire.
export interface LigneSortieARegulariser {
  bailId: string;
  appartementId: string;
  appartementNumero: string;
  bienId: string;
  bienNom: string | null;
  bienAdresse: string;
  // Prochaine restitution due (principal, puis solde) ; null si tout est réglé.
  restitution: ObligationEnAttente | null;
  // Régularisation des charges de sortie encore à faire ; null sinon.
  regularisationCharges: RegularisationSortie | null;
  // Signalement Q2 (solde réglé avant la saisie de la date d'approbation) :
  // garde la ligne sur la carte tant que la date n'est pas saisie.
  signalementApprobation: string | null;
  // Situation incalculable (donnée devenue incohérente) ou majoration non
  // calculable : la ligne reste affichée avec ce message (relecture du
  // commit 11, point 1 : un délai légal ne disparaît jamais en silence).
  anomalie: string | null;
}

function versSortie(ligne: LigneSortie): SortieLocataire {
  return {
    id: ligne.id,
    bailId: ligne.bailId,
    dateRemiseCles: ligne.dateRemiseCles,
    modeRemiseCles: ligne.modeRemiseCles,
    nouvelleAdresseLocataire: ligne.nouvelleAdresseLocataire,
    adresseTransmiseLe: ligne.adresseTransmiseLe,
    etatDesLieuxSortie: ligne.etatDesLieuxSortie,
    provisionConservee: ligne.provisionConservee,
    dateApprobationComptesImmeuble: ligne.dateApprobationComptesImmeuble,
    soldeImmediatConvenu: ligne.soldeImmediatConvenu,
    version: ligne.version,
    createdAt: ligne.createdAt,
    updatedAt: ligne.updatedAt,
    archivedAt: ligne.archivedAt
  };
}

function valeursSaisies(dto: EnregistrerSortieDto) {
  return {
    dateRemiseCles: dto.dateRemiseCles,
    modeRemiseCles: dto.modeRemiseCles,
    nouvelleAdresseLocataire: dto.nouvelleAdresseLocataire?.trim() || null,
    adresseTransmiseLe: dto.adresseTransmiseLe ?? null,
    etatDesLieuxSortie: dto.etatDesLieuxSortie ?? "non_renseigne",
    provisionConservee: dto.provisionConservee ?? null,
    dateApprobationComptesImmeuble: dto.dateApprobationComptesImmeuble ?? null,
    soldeImmediatConvenu: dto.soldeImmediatConvenu ?? false
  };
}

// Refus de packages/core (RefusRestitutionDepot) → 400 ; toute autre erreur
// remonte telle quelle.
function refusEn400(controle: () => void): void {
  try {
    controle();
  } catch (erreur) {
    if (erreur instanceof RefusRestitutionDepot) {
      throw new BadRequestException(erreur.message);
    }
    throw erreur;
  }
}

// Sortie du locataire : remise des clés et restitution du dépôt de garantie
// (petites suites, commit 11, décisions de Jimmy du 2026-11-30 ; loi
// n° 89-462, art. 22, applicable au meublé par l'art. 25-3). Délais,
// plafond de la provision et majoration INDICATIVE calculés par
// packages/core (baux/restitution-depot*.ts), jamais stockés ni écrits.
//
// Ordre des contrôles, pour chaque écriture :
// 1. 404 si le bail n'appartient pas à l'organisation (rien n'est révélé) ;
// 2. puis UNE transaction qui verrouille la ligne du bail (SELECT … FOR
//    UPDATE, même verrou que la résiliation, le préavis et les
//    remboursements) et refuse en 409 ce qui dépend de l'état : statut du
//    bail (préavis ou résilié pour enregistrer ; préavis, résilié ou
//    archivé pour modifier), sortie active
//    déjà présente ou absente, version périmée ;
// 3. puis 400 pour une saisie incohérente (verifierSaisieSortie), avec le
//    dépôt RÉELLEMENT reçu lu sous ce même verrou (décision 11.8).
// Une seule sortie active par bail (index unique partiel
// bail_sortie_active_unique) ; corrigée en place, archivée sans
// désarchivage, jamais supprimée (trigger de la migration 0080).
@Injectable()
export class SortieLocataireService {
  private readonly logger = new Logger(SortieLocataireService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly auditService: AuditService,
    private readonly requestContext: RequestContextService
  ) {}

  async consulter(bailId: string): Promise<SortieDuBail> {
    const { bail, typeHabitat } = await this.resoudreBailAvecAppartenance(bailId);
    return this.lire(this.db, bail, typeHabitat);
  }

  async enregistrer(bailId: string, dto: EnregistrerSortieDto): Promise<SortieDuBail> {
    const { organisationId, typeHabitat } = await this.resoudreBailAvecAppartenance(bailId);
    const utilisateurId = this.utilisateurObligatoire();

    return this.dansTransaction(async (tx) => {
      const bail = await this.verrouillerBail(tx, bailId);
      this.exigerStatutSortie(bail);
      if (await this.lireActive(tx, bailId)) {
        throw new ConflictException(MESSAGE_SORTIE_DEJA_ENREGISTREE);
      }
      await this.verifierSaisie(tx, bail, typeHabitat, dto);

      const [ligne] = await tx
        .insert(bailSortie)
        .values({ bailId, organisationId, ...valeursSaisies(dto), updatedBy: utilisateurId })
        .returning();
      if (!ligne) {
        throw new Error("Échec de l'enregistrement de la sortie du locataire");
      }
      await this.journaliser(tx, ligne.id, utilisateurId, null, { action: "enregistrement", bailId, ...resumeAudit(valeursSaisies(dto)) });
      return this.lire(tx, bail, typeHabitat);
    });
  }

  async modifier(bailId: string, dto: ModifierSortieDto): Promise<SortieDuBail> {
    const { typeHabitat } = await this.resoudreBailAvecAppartenance(bailId);
    const utilisateurId = this.utilisateurObligatoire();

    return this.dansTransaction(async (tx) => {
      const bail = await this.verrouillerBail(tx, bailId);
      this.exigerStatutSortie(bail, STATUTS_MODIFICATION_SORTIE);
      const active = await this.lireActive(tx, bailId);
      if (!active) {
        throw new ConflictException(MESSAGE_SORTIE_ABSENTE);
      }
      if (active.version !== dto.version) {
        throw new ConflictException(MESSAGE_SORTIE_MODIFIEE);
      }
      await this.verifierSaisie(tx, bail, typeHabitat, dto);

      await mettreAJourAvecAudit(tx, bailSortie, active.id, valeursSaisies(dto), utilisateurId);
      await this.journaliser(tx, active.id, utilisateurId, resumeAudit(active), {
        action: "modification",
        bailId,
        ...resumeAudit(valeursSaisies(dto))
      });
      return this.lire(tx, bail, typeHabitat);
    });
  }

  // Archivage permis quel que soit le statut du bail : c'est le moyen de
  // retirer une sortie saisie par erreur (préavis annulé ensuite, par
  // exemple). Jamais de désarchivage : une nouvelle saisie la remplace.
  async archiver(bailId: string): Promise<SortieDuBail> {
    const { typeHabitat } = await this.resoudreBailAvecAppartenance(bailId);
    const utilisateurId = this.utilisateurObligatoire();

    return this.dansTransaction(async (tx) => {
      const bail = await this.verrouillerBail(tx, bailId);
      const active = await this.lireActive(tx, bailId);
      if (!active) {
        throw new ConflictException(MESSAGE_SORTIE_ABSENTE);
      }
      await mettreAJourAvecAudit(tx, bailSortie, active.id, { archivedAt: new Date() }, utilisateurId);
      await this.journaliser(tx, active.id, utilisateurId, resumeAudit(active), { action: "archivage", bailId });
      return this.lire(tx, bail, typeHabitat);
    });
  }

  // Carte « Sorties à régulariser » (décision 11.16, élargie au commit 8) :
  // sorties actives dont une restitution reste due (principal, puis solde)
  // OU dont la régularisation des charges de sortie est à faire OU dont le
  // solde a été réglé avant la saisie de la date d'approbation des comptes
  // (signalement Q2, 2026-12-04), calculées
  // à chaque appel, jamais stockées. Cloisonnée par baux → appartements →
  // bien. Une situation incalculable garde la ligne, avec son message.
  async sortiesARegulariser(): Promise<LigneSortieARegulariser[]> {
    const organisationId = this.requestContext.getOrganisationId();
    const lignes = await this.db
      .select({
        bail: baux,
        typeHabitat: bien.typeHabitat,
        appartementId: appartements.id,
        appartementNumero: appartements.numero,
        bienId: bien.id,
        bienNom: bien.nom,
        bienAdresse: bien.adresse
      })
      .from(bailSortie)
      .innerJoin(baux, eq(baux.id, bailSortie.bailId))
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(and(isNull(bailSortie.archivedAt), ...(organisationId ? [eq(bien.organisationId, organisationId)] : [])));

    const resultats: LigneSortieARegulariser[] = [];
    for (const ligne of lignes) {
      const lecture = await this.lire(this.db, ligne.bail, ligne.typeHabitat);
      const identite = {
        bailId: ligne.bail.id,
        appartementId: ligne.appartementId,
        appartementNumero: ligne.appartementNumero,
        bienId: ligne.bienId,
        bienNom: ligne.bienNom,
        bienAdresse: ligne.bienAdresse
      };
      let restitution: ObligationEnAttente | null = lecture.enAttente[0] ?? null;
      if (!restitution && lecture.situation === null && lecture.anomalie && lecture.actif && lecture.contexte.depotRecuCentimes > 0) {
        // Situation incalculable : la date limite du dépôt reste connue
        // (elle ne dépend que de la remise des clés) ; montant affiché =
        // tout le dépôt reçu, par prudence.
        this.logger.warn(`Bail ${ligne.bail.id} : situation de restitution incalculable (${lecture.anomalie}).`);
        restitution = {
          nature: "principal",
          montantDuCentimes: lecture.contexte.depotRecuCentimes,
          dateLimite: dateLimiteRestitution(lecture.actif.dateRemiseCles, lecture.actif.etatDesLieuxSortie),
          libelleDateManquante: null,
          dateReglement: null,
          majoration: null
        };
      }
      const regularisationCharges = regularisationSortieEnAttente(lecture.regularisationCharges) ? lecture.regularisationCharges : null;
      // Signalement Q2 : la ligne reste sur la carte tant que la date
      // d'approbation des comptes n'est pas saisie.
      const signalementApprobation = lecture.signalementApprobation;
      if (restitution || regularisationCharges || signalementApprobation) {
        resultats.push({ ...identite, restitution, regularisationCharges, signalementApprobation, anomalie: lecture.anomalie });
      }
    }
    // Date limite la plus proche d'abord (restitution, sinon régularisation
    // définitive) ; sans date en dernier.
    const dateDe = (ligne: LigneSortieARegulariser): string => {
      if (ligne.restitution?.dateLimite) {
        return ligne.restitution.dateLimite;
      }
      const regularisation = ligne.regularisationCharges;
      if (regularisation?.etat === "a_faire") {
        return regularisation.dateLimiteRestitution;
      }
      if (regularisation?.etat === "definitive_a_faire" && regularisation.dateLimite) {
        return regularisation.dateLimite;
      }
      return "9999-99-99";
    };
    const cle = (ligne: LigneSortieARegulariser) => `${dateDe(ligne)}|${ligne.bailId}`;
    return resultats.sort((a, b) => cle(a).localeCompare(cle(b)));
  }

  // --- lecture ---

  private async lire(executeur: Database, bail: LigneBail, typeHabitat: TypeHabitat | null): Promise<SortieDuBail> {
    const lignes = await executeur
      .select()
      .from(bailSortie)
      .where(eq(bailSortie.bailId, bail.id))
      .orderBy(desc(bailSortie.createdAt), desc(bailSortie.id));
    const active = lignes.find((ligne) => ligne.archivedAt === null) ?? null;
    const { depotRecuCentimes, paiementDepotId } = await this.lireDepotRecu(executeur, bail.id);
    const [edl] = await executeur
      .select({ adresse: etatsDesLieux.nouvelleAdresseLocataire })
      .from(etatsDesLieux)
      .where(and(eq(etatsDesLieux.bailId, bail.id), isNull(etatsDesLieux.archivedAt)))
      .limit(1);

    const contexte: ContexteSortie = {
      statutBail: bail.statut,
      dateDebutBail: bail.dateDebut,
      typeHabitat,
      provisionPossible: provisionPossible(typeHabitat),
      depotRecuCentimes,
      plafondProvisionCentimes: plafondProvisionCentimes(depotRecuCentimes),
      loyerHorsChargesCentimes: null,
      adresseEtatDesLieux: edl?.adresse ?? null,
      paiementDepotId
    };
    const resultat: SortieDuBail = {
      actif: active ? versSortie(active) : null,
      historique: lignes.filter((ligne) => ligne.archivedAt !== null).map(versSortie),
      contexte,
      situation: null,
      anomalie: null,
      enAttente: [],
      preremplissage: null,
      regularisationCharges: null,
      signalementApprobation: null
    };
    if (!active) {
      return resultat;
    }

    // Loyer non renseigné (donnée ancienne) : délais et montants calculés
    // quand même, seule la majoration indicative est retirée, avec le
    // message (relecture du commit 11, point 1).
    const revisions = await executeur
      .select({ dateEffet: revisionLoyer.dateEffet, loyerAvant: revisionLoyer.loyerAvant, archivedAt: revisionLoyer.archivedAt })
      .from(revisionLoyer)
      // Lot B4 (décision 1) : seules les indexations ; une correction de
      // loyer (erreur de saisie) vaut depuis la dernière indexation, le
      // loyer en vigueur ne l'utilise jamais comme changement daté.
      .where(and(eq(revisionLoyer.bailId, bail.id), eq(revisionLoyer.nature, "indexation")));
    let loyer: number | null = null;
    try {
      loyer = loyerHorsChargesEnVigueurAuCentimes(active.dateRemiseCles, bail.loyerMensuel, revisions);
    } catch (erreur) {
      if (!(erreur instanceof RefusRestitutionDepot)) {
        throw erreur;
      }
      resultat.anomalie = erreur.message;
    }
    contexte.loyerHorsChargesCentimes = loyer;

    try {
      const reglements = reglementsDepuisRemboursements(
        await executeur.select().from(remboursements).where(eq(remboursements.bailId, bail.id))
      );
      const provision = active.provisionConservee === null ? null : montantEnCentimes(active.provisionConservee);
      const situation = situationRestitutionDepot({
        dateRemiseCles: active.dateRemiseCles,
        etatDesLieuxSortie: active.etatDesLieuxSortie,
        typeHabitat,
        depotRecuCentimes,
        provisionConserveeCentimes: provision,
        soldeImmediatConvenu: active.soldeImmediatConvenu,
        dateApprobationComptesImmeuble: active.dateApprobationComptesImmeuble,
        loyerHorsChargesCentimes: loyer ?? 0,
        nouvelleAdresseLocataire: active.nouvelleAdresseLocataire,
        adresseTransmiseLe: active.adresseTransmiseLe,
        reglements,
        aujourdHui: dateDuJourParis()
      });
      const sansMajoration = <T extends { majoration: unknown }>(obligation: T): T => ({ ...obligation, majoration: null });
      resultat.situation =
        loyer === null
          ? { principal: sansMajoration(situation.principal), solde: situation.solde ? sansMajoration(situation.solde) : null }
          : situation;
      resultat.enAttente = obligationsEnAttente(resultat.situation);
      resultat.preremplissage = preremplissageRestitution({
        situation,
        depotRecuCentimes,
        provisionConserveeCentimes: provision,
        reglements
      });
    } catch (erreur) {
      // Situation incalculable : situation absente, message affiché.
      if (!(erreur instanceof RefusRestitutionDepot)) {
        throw erreur;
      }
      resultat.anomalie = erreur.message;
    }
    const entreeRegularisation = await this.lireEntreeRegularisation(executeur, bail, active, typeHabitat, resultat.situation);
    resultat.regularisationCharges = regularisationSortieAFaire(entreeRegularisation);
    resultat.signalementApprobation = signalementSoldeAvantApprobation(entreeRegularisation);
    return resultat;
  }

  // Régularisation des charges de sortie (petites suites, commit 8) : le
  // dernier bilan du bail (tous les bilans, comme l'écran Charges, le
  // contrôle de chevauchement et le job — relecture du commit 8, S-6) et
  // les parts de charges FIGÉES des
  // échéances de loyer (bail ayant eu des provisions, plan B.5) ; la règle
  // est dans packages/core (regularisationSortieAFaire, et le signalement Q2
  // signalementSoldeAvantApprobation, sur la même entrée).
  private async lireEntreeRegularisation(
    executeur: Database,
    bail: LigneBail,
    active: LigneSortie,
    typeHabitat: TypeHabitat | null,
    situation: SituationRestitution | null
  ): Promise<EntreeRegularisationSortie> {
    const [dernier] = await executeur
      .select({ fin: max(bilanRegularisationCharges.periodeFin) })
      .from(bilanRegularisationCharges)
      .where(eq(bilanRegularisationCharges.bailId, bail.id));
    const echeances = await executeur
      .select({ type: paiements.type, montant: paiements.montant, charges: paiements.charges, archivedAt: paiements.archivedAt })
      .from(paiements)
      .where(eq(paiements.bailId, bail.id));
    return {
      sortieActive: true,
      statutBail: bail.statut,
      dateDebutBail: bail.dateDebut,
      dateFinBail: bail.dateFin,
      aEuDesProvisions: bailAEuDesProvisions(bail.provisionsCharges, echeances),
      finDernierBilan: dernier?.fin ?? null,
      dateLimiteRestitution: dateLimiteRestitution(active.dateRemiseCles, active.etatDesLieuxSortie),
      typeHabitat,
      provisionConserveeCentimes: active.provisionConservee === null ? null : montantEnCentimes(active.provisionConservee),
      soldeImmediatConvenu: active.soldeImmediatConvenu,
      dateApprobationComptesImmeuble: active.dateApprobationComptesImmeuble,
      soldeRegleLe: situation?.solde?.dateReglement ?? null
    };
  }

  // Dépôt RÉELLEMENT reçu (décision 11.8) : versements actifs des échéances
  // depot_garantie actives du bail.
  private async lireDepotRecu(
    executeur: Database,
    bailId: string
  ): Promise<{ depotRecuCentimes: number; paiementDepotId: string | null }> {
    const echeances = await executeur
      .select({ id: paiements.id })
      .from(paiements)
      .where(and(eq(paiements.bailId, bailId), eq(paiements.type, "depot_garantie"), isNull(paiements.archivedAt)))
      .orderBy(paiements.dateEcheance, paiements.createdAt);
    if (echeances.length === 0) {
      return { depotRecuCentimes: 0, paiementDepotId: null };
    }
    if (echeances.length > 1) {
      this.logger.warn(`Bail ${bailId} : ${echeances.length} échéances de dépôt de garantie actives, leurs versements sont additionnés.`);
    }
    const versementsActifs = await executeur
      .select()
      .from(versements)
      .where(and(inArray(versements.paiementId, echeances.map((echeance) => echeance.id)), isNull(versements.archivedAt)));
    return {
      depotRecuCentimes: montantEnCentimes(calculerMontantRecuTotal(versementsActifs)),
      paiementDepotId: echeances[0]!.id
    };
  }

  // --- contrôles ---

  private async resoudreBailAvecAppartenance(
    bailId: string
  ): Promise<{ bail: LigneBail; organisationId: string; typeHabitat: TypeHabitat | null }> {
    const organisationIdContexte = this.requestContext.getOrganisationId();
    const [ligne] = await this.db
      .select({ bail: baux, organisationId: bien.organisationId, typeHabitat: bien.typeHabitat })
      .from(baux)
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(and(eq(baux.id, bailId), ...(organisationIdContexte ? [eq(bien.organisationId, organisationIdContexte)] : [])))
      .limit(1);
    if (!ligne) {
      throw new NotFoundException("Bail introuvable");
    }
    return ligne;
  }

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

  private exigerStatutSortie(bail: LigneBail, statuts: ReadonlyArray<LigneBail["statut"]> = STATUTS_SORTIE): void {
    if (!statuts.includes(bail.statut)) {
      throw new ConflictException(
        `La sortie du locataire ne s'enregistre que pour un bail en préavis ou résilié (statut actuel : ${bail.statut}).`
      );
    }
  }

  private async lireActive(tx: Database, bailId: string): Promise<LigneSortie | null> {
    const [ligne] = await tx
      .select()
      .from(bailSortie)
      .where(and(eq(bailSortie.bailId, bailId), isNull(bailSortie.archivedAt)))
      .limit(1);
    return ligne ?? null;
  }

  // 400 après les 409 : dates et provision, sur le dépôt reçu lu sous le
  // verrou du bail.
  private async verifierSaisie(tx: Database, bail: LigneBail, typeHabitat: TypeHabitat | null, dto: EnregistrerSortieDto) {
    const { depotRecuCentimes } = await this.lireDepotRecu(tx, bail.id);
    const valeurs = valeursSaisies(dto);
    refusEn400(() =>
      verifierSaisieSortie({
        dateRemiseCles: valeurs.dateRemiseCles,
        dateDebutBail: bail.dateDebut,
        aujourdHui: dateDuJourParis(),
        nouvelleAdresseLocataire: valeurs.nouvelleAdresseLocataire,
        adresseTransmiseLe: valeurs.adresseTransmiseLe,
        typeHabitat,
        depotRecuCentimes,
        provisionCentimes: valeurs.provisionConservee === null ? 0 : montantEnCentimes(valeurs.provisionConservee),
        soldeImmediatConvenu: valeurs.soldeImmediatConvenu,
        dateApprobationComptesImmeuble: valeurs.dateApprobationComptesImmeuble
      })
    );
  }

  private async journaliser(
    tx: Database,
    sortieId: string,
    utilisateurId: string,
    donneesAvant: Record<string, unknown> | null,
    donneesApres: Record<string, unknown>
  ): Promise<void> {
    await this.auditService.logCreation({ entiteType: "bail_sortie", entiteId: sortieId, utilisateurId, donneesAvant, donneesApres }, tx);
  }

  private async dansTransaction<T>(travail: (tx: Database) => Promise<T>): Promise<T> {
    try {
      return await this.db.transaction(async (tx) => travail(tx as unknown as Database));
    } catch (erreur) {
      if (codePostgres(erreur) === CODE_POSTGRES_VIOLATION_UNICITE) {
        throw new ConflictException(MESSAGE_SORTIE_CONCURRENTE);
      }
      throw erreur;
    }
  }
}

// Journal d'audit : la nouvelle adresse du locataire (donnée personnelle)
// n'y est jamais copiée en clair, seulement sa présence.
function resumeAudit(valeurs: ReturnType<typeof valeursSaisies> | LigneSortie): Record<string, unknown> {
  return {
    dateRemiseCles: valeurs.dateRemiseCles,
    modeRemiseCles: valeurs.modeRemiseCles,
    adresseRenseignee: valeurs.nouvelleAdresseLocataire !== null,
    adresseTransmiseLe: valeurs.adresseTransmiseLe,
    etatDesLieuxSortie: valeurs.etatDesLieuxSortie,
    provisionConservee: valeurs.provisionConservee,
    dateApprobationComptesImmeuble: valeurs.dateApprobationComptesImmeuble,
    soldeImmediatConvenu: valeurs.soldeImmediatConvenu,
    ...("version" in valeurs ? { version: valeurs.version } : {})
  };
}

