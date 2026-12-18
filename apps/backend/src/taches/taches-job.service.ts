import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import {
  calculerRevisionLoyer,
  choisirIndicesRevision,
  messageRevisionEnAttenteIndices,
  dateFinBornanteRegularisation,
  decomposerDate,
  derniereDateAnniversairePassee,
  estEcheanceMoisNonDu,
  formaterDateCourteFr,
  libelleMoisDepuisDate,
  messageDatePeriodeInvalide,
  periodeRegularisationAnnuelle,
  refusContinuiteRegularisation,
  refusPeriodeRegularisationManuelle,
  resoudreModeleCourrier,
  revisionInterditeParDpe
} from "core";
import {
  alertes,
  appartements,
  bailLocataires,
  baux,
  bien,
  bilanRegularisationCharges,
  contact,
  documents,
  equipements,
  locataires,
  paiements,
  sinistre,
  tache,
  type Database
} from "db";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { traitementPeriodeRevision } from "../baux/periode-revision";
import { dateDuJourParis } from "../common/date-paris";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { IndicesIrlService } from "../indices-irl/indices-irl.service";
import { ModelesCourrierService } from "../modeles-courrier/modeles-courrier.service";
import { RegularisationChargesService, type BilanRegularisationBail } from "../regularisation-charges/regularisation-charges.service";
import { montantCourrier } from "./courrier-revision";

const LIBELLES_TYPE_EQUIPEMENT: Record<string, string> = {
  chaudiere: "chaudière",
  ballon_eau_chaude: "ballon d'eau chaude",
  autre: "équipement"
};

type AlerteRow = typeof alertes.$inferSelect;
type PaiementRow = typeof paiements.$inferSelect;

interface CibleResolue {
  bailId: string | null;
  appartementId: string | null;
  bienId: string | null;
  organisationId: string;
}

// Filet de sécurité derrière la vérification applicative (SELECT avant
// INSERT dans genererTacheRegularisationSiNecessaire) : deux appels
// concurrents pour le même (bailId, periodeRecurrence) peuvent tous les
// deux passer le pre-check et se disputer l'INSERT — même risque de
// double-clic que n'importe quel endpoint non protégé côté client. Même
// pattern que estViolationIndexBauxActifUnique (baux.service.ts) : 23505 =
// unique_violation, nom de contrainte vérifié pour ne jamais absorber par
// erreur la violation d'un autre index unique.
export function estViolationIndexRegularisationActiveUnique(erreur: unknown): boolean {
  return (
    erreur instanceof Error &&
    "code" in erreur &&
    (erreur as { code?: unknown }).code === "23505" &&
    "constraint_name" in erreur &&
    (erreur as { constraint_name?: unknown }).constraint_name === "tache_bail_periode_regularisation_active_unique"
  );
}

export interface ResultatDeclenchementRegularisation extends BilanRegularisationBail {
  tacheCreee: boolean;
  tacheId: string | null;
}

/**
 * Job planifié quotidien (Module Tâches, Étape 1, docs/backlog.md) : dérive
 * une tâche depuis chaque alerte active, pour les 3 types en périmètre
 * (impaye, entretien_equipement, document_expire) — bail_fin_proche et
 * document_expire_proche sont exclus, décision explicite (voir
 * docs/data-dictionary.md, section tache). Tourne après le job Alertes
 * (1h) pour ne traiter que des alertes déjà à jour pour la journée — 4h
 * choisi pour rester compatible avec les futures étapes (révision de loyer
 * aura besoin d'indices_irl à jour, job à 3h).
 *
 * Alertes et Tâches restent deux concepts distincts : ce job ne touche
 * jamais au cycle de vie d'une alerte (statut/derniereConditionVraie), et
 * la synchronisation d'une tâche déjà générée suit son propre cycle de vie
 * (a_faire/en_cours/fait/annulee), sans réutiliser
 * synchroniserAlerte/calculerActionAlerte.
 */
@Injectable()
export class TachesJobService {
  private readonly logger = new Logger(TachesJobService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly indicesIrlService: IndicesIrlService,
    private readonly modelesCourrierService: ModelesCourrierService,
    private readonly regularisationChargesService: RegularisationChargesService,
    private readonly requestContext: RequestContextService
  ) {}

  // Auteur des lignes créées (décision 1) : null pour le job planifié (hors
  // requête) ; l'utilisateur quand il déclenche lui-même la génération à
  // l'écran (déclenchement manuel).
  private auteur(): string | null {
    return this.requestContext.getUtilisateurId();
  }

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async executerJobQuotidien(): Promise<void> {
    const dateReference = dateDuJourParis();
    const nombreCreeesAlertes = await this.genererTachesDepuisAlertes();
    const revision = await this.genererTachesRevisionLoyerAvecAttente(dateReference);
    const nombreCreeesQuittance = await this.genererTachesQuittanceMensuelle();
    const nombreCreeesRegularisation = await this.genererTachesRegularisationCharges(dateReference);
    this.logger.log(
      `Job tâches exécuté : ${nombreCreeesAlertes} tâche(s) depuis alertes, ${revision.creees} révision(s) de loyer, ${revision.enAttente} révision(s) en attente des indices IRL, ${nombreCreeesQuittance} quittance(s) mensuelle(s), ${nombreCreeesRegularisation} régularisation(s) de charges.`
    );
  }

  async genererTachesDepuisAlertes(): Promise<number> {
    const alertesActives = await this.db.select().from(alertes).where(eq(alertes.statut, "active"));

    let nombreCreees = 0;
    for (const alerte of alertesActives) {
      // bail_fin_proche / document_expire_proche : hors périmètre de cette
      // étape (voir docs/data-dictionary.md, section tache) — l'alerte
      // seule suffit pour l'instant.
      if (alerte.type === "bail_fin_proche" || alerte.type === "document_expire_proche") {
        continue;
      }
      // Alertes de révision (lot B3, 2026-12-11) : jamais de tâche dérivée.
      // La tâche de révision vient du job planifié ; un anniversaire
      // prescrit n'a jamais de tâche (décision 1 de 10 h 31).
      if (alerte.type === "revision_loyer_limite_proche" || alerte.type === "revision_loyer_prescrite") {
        continue;
      }

      // Idempotence : ne jamais créer une deuxième tâche active pour la
      // même alerte source — même principe de vérification préalable que
      // synchroniserAlerte (AlertesJobService), pas une dépendance à la
      // violation de l'index unique partiel.
      const [tacheExistante] = await this.db
        .select({ id: tache.id })
        .from(tache)
        .where(and(eq(tache.alerteSourceId, alerte.id), inArray(tache.statut, ["a_faire", "en_cours"])))
        .limit(1);
      if (tacheExistante) {
        continue;
      }

      const cible = await this.resoudreCible(alerte);
      if (!cible) {
        continue;
      }

      // sinistre_stagnation : destinataire = contact assureur, pas un
      // locataire — mécanique de résolution de notification séparée (voir
      // construireMetadataSinistreStagnation).
      const { metadata, locataireId, sinistreId } =
        alerte.type === "sinistre_stagnation"
          ? { ...(await this.construireMetadataSinistreStagnation(alerte)), locataireId: null }
          : { ...(await this.construireMetadataNotification(alerte, cible)), sinistreId: null };

      await this.db.insert(tache).values({
        updatedBy: this.auteur(),
        type: alerte.type,
        statut: "a_faire",
        origine: "alerte",
        alerteSourceId: alerte.id,
        bailId: cible.bailId,
        appartementId: cible.appartementId,
        bienId: cible.bienId,
        locataireId,
        sinistreId,
        dateEcheance: alerte.dateReference,
        organisationId: cible.organisationId,
        metadata
      });
      nombreCreees += 1;
    }
    return nombreCreees;
  }

  /**
   * Dérive une tâche de révision pour chaque bail actif avec clause
   * d'indexation, sur la DERNIÈRE date anniversaire de `dateDebut` passée
   * (lot B2 du 2026-12-11 : rattrapage, plus seulement le jour exact —
   * packages/core, derniereDateAnniversairePassee ; date convenue supposée
   * = anniversaire, question ADIL 32). Cet anniversaire a toujours moins
   * d'un an : un anniversaire plus ancien n'a jamais de tâche (décision 1
   * du lot B ; art. 7-1, al. 2), seulement l'alerte de prescription (B3).
   *
   * `periodeRecurrence` = année de l'anniversaire, en texte. Idempotence :
   * aucune tâche si une tâche revision_loyer existe déjà pour cette
   * période, QUEL QUE SOIT son statut (une révision faite ou annulée n'est
   * jamais reproposée), ni si une indexation est déjà enregistrée à cette
   * date (`revision_loyer.date_effet`), ou, sans tâche (révision faite hors
   * Briky, lot B4), dans la période [anniversaire, limite[. L'index unique partiel
   * `tache_bail_periode_revision_active_unique` reste la garantie en cas
   * de concurrence. Indices (décision 1 du 2026-12-11 10 h 47, art. 17-1
   * I) : packages/core, choisirIndicesRevision — dernier indice du
   * trimestre de référence publié à la date anniversaire, comparé au même
   * trimestre de l'année précédente ; au moindre doute rien n'est créé, le
   * job repasse chaque jour. Logement classé F ou G (art. 17-1 III) :
   * aucune tâche.
   */
  async genererTachesRevisionLoyer(dateReference: string): Promise<number> {
    return (await this.genererTachesRevisionLoyerAvecAttente(dateReference)).creees;
  }

  /**
   * Même génération, avec le nombre de baux dont la révision attend les
   * indices IRL (défaut R4 de l'audit du 2026-12-14) : chacun est
   * journalisé en avertissement (raison en clair, par exemple DATE_JO
   * absente), et le total figure dans le message final du job.
   */
  async genererTachesRevisionLoyerAvecAttente(dateReference: string): Promise<{ creees: number; enAttente: number }> {
    const bauxAvecClauseIndexation = await this.db
      .select()
      .from(baux)
      .where(and(eq(baux.statut, "actif"), isNotNull(baux.trimestreReferenceRevision)));
    const dateDerniereVerificationInsee = await this.indicesIrlService.dateDerniereVerificationInsee();

    let nombreCreees = 0;
    let enAttente = 0;
    for (const bail of bauxAvecClauseIndexation) {
      if (bail.trimestreReferenceRevision === null || !bail.loyerMensuel) {
        continue;
      }
      const dateAnniversaire = derniereDateAnniversairePassee(bail.dateDebut, dateReference);
      if (dateAnniversaire === null) {
        continue;
      }
      const { annee: anneeAnniversaire } = decomposerDate(dateAnniversaire);

      const periodeRecurrence = String(anneeAnniversaire);
      const [tacheExistante] = await this.db
        .select({ id: tache.id })
        .from(tache)
        .where(
          and(
            eq(tache.bailId, bail.id),
            eq(tache.periodeRecurrence, periodeRecurrence),
            eq(tache.type, "revision_loyer")
          )
        )
        .limit(1);
      if (tacheExistante) {
        continue;
      }
      // Décision 19 du 2026-12-17 (défaut R5) : contrôle par PÉRIODE, la
      // même règle que l'application d'une tâche et la révision hors Briky
      // (traitementPeriodeRevision → packages/core, traitementDeLaPeriode).
      // Une indexation issue d'une tâche compte pour la date convenue de
      // sa tâche ; sans tâche, pour la période qui contient sa date
      // d'effet. Avant : une indexation issue de la tâche P appliquée le
      // jour de l'anniversaire suivant (accepté jusqu'à la décision 19)
      // était prise pour la révision de P+1, et la tâche P+1 n'était
      // jamais créée.
      const periodeDejaTraitee = await traitementPeriodeRevision(this.db, {
        bailId: bail.id,
        dateDebutBail: bail.dateDebut,
        dateConvenue: dateAnniversaire
      });
      if (periodeDejaTraitee) {
        continue;
      }

      // Art. 17-1 III (décision 6 du 2026-12-11 10 h 47) : logement classé F
      // ou G → aucune tâche ni proposition. Classe inconnue : la tâche est
      // créée, l'avertissement vient à l'application.
      const [logement] = await this.db
        .select({ classeDpe: appartements.classeDpe })
        .from(appartements)
        .where(eq(appartements.id, bail.appartementId))
        .limit(1);
      if (revisionInterditeParDpe(logement?.classeDpe ?? null)) {
        continue;
      }

      // Décision 1 (art. 17-1 I) : dernier indice du trimestre de référence
      // PUBLIÉ à la date anniversaire, comparé au même trimestre de l'année
      // précédente ; « attente » au moindre doute (le job repasse chaque
      // jour).
      const choix = choisirIndicesRevision({
        dateRevision: dateAnniversaire,
        indicesDuTrimestre: await this.indicesIrlService.indicesDuTrimestre(bail.trimestreReferenceRevision),
        dateDerniereVerificationInsee
      });
      if (choix.statut !== "ok") {
        this.logger.warn(
          messageRevisionEnAttenteIndices({
            bailId: bail.id,
            dateRevision: dateAnniversaire,
            trimestre: bail.trimestreReferenceRevision,
            raison: choix.raison
          })
        );
        enAttente += 1;
        continue;
      }
      const { reference: indiceReference, precedent: indicePrecedent } = choix;

      const cible = await this.resoudreDepuisAppartement(bail.appartementId);
      if (!cible) {
        continue;
      }

      // Résolu ici pour la même raison que dans genererTachesDepuisAlertes
      // (Module Tâches, Étape 3 — intégration Gmail, 2026-09-01) :
      // TachesService.envoyerNotification a besoin de locataireId pour
      // résoudre l'email du destinataire, une fois la révision appliquée
      // (statut='en_cours', appliquerRevision) — jamais résolu jusqu'ici
      // sur cette tâche.
      const titulaire = await this.resoudreTitulaire(bail.id);

      const loyerPropose = calculerRevisionLoyer(bail.loyerMensuel, indiceReference.valeur, indicePrecedent.valeur);

      await this.db.insert(tache).values({
        updatedBy: this.auteur(),
        type: "revision_loyer",
        statut: "a_faire",
        origine: "planifiee",
        bailId: bail.id,
        appartementId: bail.appartementId,
        locataireId: titulaire?.id ?? null,
        // Date convenue (anniversaire), même en rattrapage : c'est la date
        // d'effet de la révision (appliquerRevision) et le point de départ
        // de la limite d'un an (art. 7-1, al. 2).
        dateEcheance: dateAnniversaire,
        periodeRecurrence,
        organisationId: cible.organisationId,
        metadata: {
          loyerActuel: bail.loyerMensuel,
          loyerPropose,
          trimestreReference: bail.trimestreReferenceRevision,
          // Année de l'indice retenu (dernier publié à l'anniversaire), qui
          // peut précéder l'année de l'anniversaire.
          anneeReference: indiceReference.annee,
          indiceReferenceValeur: indiceReference.valeur,
          indicePrecedentValeur: indicePrecedent.valeur,
          datePublicationIndiceReference: indiceReference.datePublication
        }
      });
      nombreCreees += 1;
    }
    return { creees: nombreCreees, enAttente };
  }

  /**
   * Dérive une tâche de quittance mensuelle pour chaque échéance de loyer
   * effectivement RÉGLÉE (Module Tâches, Étape 4, docs/backlog.md) —
   * jamais anticipée avant `paiements.statut = 'paye'` (une quittance
   * atteste un paiement reçu, pas une échéance à venir). origine=
   * 'planifiee', comme revision_loyer : aucune alerte source. Idempotence
   * via l'index unique partiel tache_paiement_active_unique (paiementId) —
   * même garde préalable que les deux autres générateurs de ce job, pas une
   * dépendance à la violation de l'index. Les échéances antérieures à
   * cette étape (loyerHorsCharges/charges NULL, colonnes ajoutées le
   * 2026-08-31) ne sont pas exclues ici : la tâche se crée quand même, la
   * génération du document bloquera explicitement plus tard
   * (validerCompletudeGenerationQuittance, packages/core) plutôt que de
   * les ignorer silencieusement.
   */
  async genererTachesQuittanceMensuelle(): Promise<number> {
    const paiementsRegles = await this.db
      .select()
      .from(paiements)
      .where(and(eq(paiements.type, "loyer"), eq(paiements.statut, "paye"), isNull(paiements.archivedAt)));

    let nombreCreees = 0;
    for (const paiement of paiementsRegles) {
      const [tacheExistante] = await this.db
        .select({ id: tache.id })
        .from(tache)
        .where(and(eq(tache.paiementId, paiement.id), inArray(tache.statut, ["a_faire", "en_cours"])))
        .limit(1);
      if (tacheExistante) {
        continue;
      }

      const cible = await this.resoudreDepuisBail(paiement.bailId);
      if (!cible || !cible.bailId) {
        continue;
      }

      // Mois non dû (chantier financier de la résiliation, décision 7 du
      // 2026-11-14) : une échéance payée d'un mois après la fin d'un bail
      // résilié est un trop-perçu, jamais un loyer à quittancer — la
      // génération serait refusée (409, QuittanceDocumentDocxService).
      // Aucune tâche plutôt qu'une tâche impossible à faire.
      const [bailDuPaiement] = await this.db
        .select({ statut: baux.statut, dateFin: baux.dateFin })
        .from(baux)
        .where(eq(baux.id, paiement.bailId))
        .limit(1);
      if (bailDuPaiement && estEcheanceMoisNonDu(paiement.dateEcheance, bailDuPaiement)) {
        continue;
      }

      const titulaire = await this.resoudreTitulaire(cible.bailId);
      const metadata = await this.construireMetadataQuittance(paiement, cible, titulaire);

      await this.db.insert(tache).values({
        updatedBy: this.auteur(),
        type: "quittance_mensuelle",
        statut: "a_faire",
        origine: "planifiee",
        bailId: cible.bailId,
        appartementId: cible.appartementId,
        paiementId: paiement.id,
        locataireId: titulaire?.id ?? null,
        dateEcheance: paiement.dateEcheance,
        organisationId: cible.organisationId,
        metadata
      });
      nombreCreees += 1;
    }
    return nombreCreees;
  }

  /**
   * Dérive une tâche de rappel de régularisation des charges pour chaque
   * bail actif dont c'est aujourd'hui l'anniversaire de `dateDebut` (Module
   * Régularisation des charges, Sous-commit C, docs/backlog.md) — même
   * pattern "date anniversaire" que `genererTachesRevisionLoyer`, mais sans
   * sa clause optionnelle (`trimestreReferenceRevision`) : tout bail actif
   * est candidat. Période couverte (commit 7 des petites suites, jour
   * frontière ; règle « pas de trou » du 2026-12-02) : du lendemain du
   * dernier bilan enregistré, ou de l'anniversaire précédent s'il n'y en a
   * aucun, à la veille d'aujourd'hui (incluse), éventuellement plus d'un an
   * (periodeRegularisationAnnuelle, packages/core) ; avant, la période
   * finissait aujourd'hui et la suivante reprenait le même jour, qui entrait
   * dans les deux bilans. Délègue le calcul + la création
   * idempotente à `genererTacheRegularisationSiNecessaire`, partagée avec
   * le déclenchement manuel (`declencherRegularisationManuelle`, appelé par
   * `BauxRegularisationChargesController`).
   */
  async genererTachesRegularisationCharges(dateReference: string): Promise<number> {
    const { mois: moisReference, jour: jourReference } = decomposerDate(dateReference);

    const bauxActifs = await this.db.select().from(baux).where(eq(baux.statut, "actif"));

    let nombreCreees = 0;
    for (const bail of bauxActifs) {
      const { mois: moisDebut, jour: jourDebut } = decomposerDate(bail.dateDebut);
      if (moisDebut !== moisReference || jourDebut !== jourReference) {
        continue;
      }

      try {
        // Sous le verrou du bail (compléments du 2026-11-28), comme le
        // déclenchement manuel : lecture du dernier bilan, calcul et
        // enregistrement dans la même transaction, jamais deux bilans qui
        // se chevauchent. Fin du dernier bilan enregistré pour ce bail
        // (manuel ou automatique, quel que soit son sens) : la période
        // reprend au lendemain, jamais le même jour. 29 février : début
        // replié sur le 28 (règle inchangée, dans periodeRegularisationAnnuelle).
        const resultat = await this.db.transaction(async (tx) => {
          // Statut relu sous le verrou : un bail résilié entre la lecture de
          // la liste et ce verrou ne reçoit pas de bilan annuel.
          const [verrouille] = await tx
            .select({ statut: baux.statut, dateDebut: baux.dateDebut, dateFin: baux.dateFin })
            .from(baux)
            .where(eq(baux.id, bail.id))
            .for("update");
          if (verrouille?.statut !== "actif") {
            return null;
          }
          const [dernierBilan] = await tx
            .select({ periodeFin: bilanRegularisationCharges.periodeFin })
            .from(bilanRegularisationCharges)
            .where(eq(bilanRegularisationCharges.bailId, bail.id))
            .orderBy(desc(bilanRegularisationCharges.periodeFin))
            .limit(1);
          // Dates du bail relues sous le verrou. La date de fin ne borne la
          // période qu'en préavis, résilié ou archivé (choix a du
          // 2026-12-02) : ce job ne traite que des baux actifs, dont la date
          // de fin (fin du contrat, reconduit tacitement) est ignorée.
          const periode = periodeRegularisationAnnuelle(
            dateReference,
            dernierBilan?.periodeFin ?? null,
            verrouille.dateDebut,
            dateFinBornanteRegularisation(verrouille.statut, verrouille.dateFin)
          );
          if (!periode) {
            return null;
          }
          return this.genererTacheRegularisationSiNecessaire(
            bail.id,
            periode.periodeDebut,
            periode.periodeFin,
            dateReference,
            tx as unknown as Database
          );
        });
        if (resultat?.tacheCreee) {
          nombreCreees += 1;
        }
      } catch (err) {
        // Un bail en échec (ex. violation de contrainte concurrente) ne
        // doit jamais interrompre le traitement des autres baux du job —
        // même discipline que construireMetadataNotification/
        // construireMetadataQuittance.
        const message = err instanceof Error ? err.message : String(err);
        this.logger.error(`Échec de génération de la régularisation de charges pour le bail ${bail.id} : ${message}`);
      }
    }
    return nombreCreees;
  }

  /**
   * Déclenchement manuel d'un bilan (POST /baux/:id/regularisation-charges,
   * commit 7 des petites suites, compléments du 2026-11-28). Ordre : 404
   * d'appartenance, puis les refus (409), puis le calcul. Les refus
   * (refusPeriodeRegularisationManuelle, packages/core) : fin avant le
   * début, fin après aujourd'hui (Paris), chevauchement d'un bilan existant
   * du même bail, trou après le dernier bilan, bilan avant le dernier ou
   * premier bilan avant le début du bail (règle « pas de trou », décision du
   * 2026-12-02 ; contrôlée aussi au point d'enregistrement,
   * genererTacheRegularisationSiNecessaire). Le contrôle du chevauchement et l'enregistrement du bilan
   * se font sous le verrou du bail (SELECT … FOR UPDATE, le même que la
   * résiliation, le préavis, les écritures financières et le déclenchement
   * automatique) : deux déclenchements simultanés ne peuvent pas produire
   * deux bilans qui se chevauchent. La tâche éventuelle est datée du jour
   * de Paris.
   */
  async declencherRegularisationManuelle(
    bailId: string,
    periodeDebut: string,
    periodeFin: string
  ): Promise<ResultatDeclenchementRegularisation> {
    await this.regularisationChargesService.verifierAppartenanceBail(bailId);
    const dateInvalide = messageDatePeriodeInvalide({ periodeDebut, periodeFin });
    if (dateInvalide) {
      throw new BadRequestException(dateInvalide);
    }
    const aujourdHui = dateDuJourParis();
    return this.db.transaction(async (tx) => {
      const [bail] = await tx
        .select({ statut: baux.statut, dateDebut: baux.dateDebut, dateFin: baux.dateFin })
        .from(baux)
        .where(eq(baux.id, bailId))
        .for("update");
      if (!bail) {
        throw new NotFoundException("Bail introuvable");
      }
      const bilansExistants = await this.periodesBilansDuBail(bailId, tx as unknown as Database);
      const refus = refusPeriodeRegularisationManuelle(
        { periodeDebut, periodeFin },
        bilansExistants,
        aujourdHui,
        bail.dateDebut,
        dateFinBornanteRegularisation(bail.statut, bail.dateFin)
      );
      if (refus) {
        throw new ConflictException(refus);
      }
      return this.genererTacheRegularisationSiNecessaire(bailId, periodeDebut, periodeFin, aujourdHui, tx as unknown as Database);
    });
  }

  private periodesBilansDuBail(bailId: string, executeur: Database) {
    return executeur
      .select({ periodeDebut: bilanRegularisationCharges.periodeDebut, periodeFin: bilanRegularisationCharges.periodeFin })
      .from(bilanRegularisationCharges)
      .where(eq(bilanRegularisationCharges.bailId, bailId));
  }

  /**
   * Calcule le bilan de régularisation d'un bail sur une période donnée,
   * le persiste TOUJOURS (`bilan_regularisation_charges`, Sous-commit F,
   * 2026-10-05 — comble le trou où un bilan faveur_locataire/equilibre ne
   * laissait auparavant aucune trace), et, si `sens='faveur_proprietaire'`,
   * crée en plus la tâche de rappel correspondante — jamais si
   * `faveur_locataire`/`equilibre` (affichage seul, décision produit
   * explicite) : la persistance du bilan est désormais inconditionnelle,
   * la création de tâche reste conditionnelle. Partagée par le
   * déclenchement automatique (`genererTachesRegularisationCharges`) et le
   * déclenchement manuel (`RegularisationChargesController`), pour ne
   * jamais dupliquer la logique d'idempotence. `periodeRecurrence` porte
   * la période exacte (`"periodeDebut_periodeFin"`), pas une année civile
   * comme `revision_loyer` — voir
   * `tache_bail_periode_regularisation_active_unique`, docs/data-dictionary.md.
   *
   * `resoudreDepuisBail` est désormais appelé dans tous les cas (avant,
   * seulement si faveur_proprietaire) : organisationId est nécessaire pour
   * persister le bilan quel que soit le sens — effet de bord positif, un
   * bail non résolvable (appartement/bien introuvable) est désormais
   * rejeté de façon uniforme plutôt que de retourner silencieusement un
   * résultat sans tâche quand le sens n'était pas faveur_proprietaire.
   */
  async genererTacheRegularisationSiNecessaire(
    bailId: string,
    periodeDebut: string,
    periodeFin: string,
    dateEcheance: string,
    // Transaction de l'appelant qui tient le verrou du bail : la tâche et
    // le bilan y sont écrits (une écriture par une autre connexion
    // attendrait ce verrou — leur clé étrangère vers le bail le demande).
    executeur: Database = this.db
  ): Promise<ResultatDeclenchementRegularisation> {
    // Règle « pas de trou » (décision du 2026-12-02), au point
    // d'enregistrement : seul chemin d'écriture d'un bilan, commun au
    // déclenchement manuel et au job anniversaire. Chevauchement, trou, et
    // premier bilan avant le début du bail refusés (409), avant tout calcul.
    // Verrou du bail repris dans la transaction de l'appelant (sans effet de
    // plus quand il la tient déjà). Les deux appelants de production (job
    // anniversaire et déclenchement manuel) passent leur transaction : aucun
    // bilan ne peut être enregistré entre cette lecture et l'INSERT
    // ci-dessous. Sans exécuteur (tests seulement), le verrou est relâché
    // aussitôt : le contrôle a lieu, sans protection contre la concurrence.
    const [bailVerrouille] = await executeur
      .select({ statut: baux.statut, dateDebut: baux.dateDebut, dateFin: baux.dateFin })
      .from(baux)
      .where(eq(baux.id, bailId))
      .for("update");
    if (!bailVerrouille) {
      throw new NotFoundException("Bail introuvable");
    }
    const refus = refusContinuiteRegularisation(
      { periodeDebut, periodeFin },
      await this.periodesBilansDuBail(bailId, executeur),
      bailVerrouille.dateDebut,
      dateFinBornanteRegularisation(bailVerrouille.statut, bailVerrouille.dateFin)
    );
    if (refus) {
      throw new ConflictException(refus);
    }
    // Lectures par la même transaction (décision 32) : jamais une seconde
    // connexion attendue pendant que celle-ci tient le verrou du bail.
    const bilan = await this.regularisationChargesService.calculerBilanPourBail(bailId, periodeDebut, periodeFin, executeur);
    const cible = await this.resoudreDepuisBail(bailId, executeur);
    if (!cible) {
      throw new NotFoundException("Bail introuvable");
    }

    let tacheCreee = false;
    let tacheId: string | null = null;

    if (bilan.sens === "faveur_proprietaire") {
      const periodeRecurrence = `${periodeDebut}_${periodeFin}`;
      const conditionTacheActive = and(
        eq(tache.bailId, bailId),
        eq(tache.periodeRecurrence, periodeRecurrence),
        eq(tache.type, "regularisation_charges"),
        inArray(tache.statut, ["a_faire", "en_cours"])
      );
      const [tacheExistante] = await executeur.select({ id: tache.id }).from(tache).where(conditionTacheActive).limit(1);

      if (tacheExistante) {
        tacheId = tacheExistante.id;
      } else {
        const titulaire = await this.resoudreTitulaire(bailId, executeur);
        const metadata = await this.construireMetadataRegularisation(cible, titulaire, bilan, executeur);

        try {
          // Point de sauvegarde : un échec de cet INSERT (index unique,
          // appel concurrent) ne doit pas annuler la transaction de
          // l'appelant, qui relit ensuite la tâche existante.
          const [creee] = await executeur.transaction(async (sp) =>
            sp
              .insert(tache)
              .values({
                updatedBy: this.auteur(),
                type: "regularisation_charges",
                statut: "a_faire",
                origine: "planifiee",
                bailId,
                appartementId: cible.appartementId,
                locataireId: titulaire?.id ?? null,
                dateEcheance,
                periodeRecurrence,
                organisationId: cible.organisationId,
                metadata
              })
              .returning({ id: tache.id })
          );
          tacheCreee = true;
          tacheId = creee!.id;
        } catch (err) {
          if (!estViolationIndexRegularisationActiveUnique(err)) {
            throw err;
          }
          // Un autre appel concurrent a créé la tâche entre le pre-check et
          // cet INSERT (ex. double-clic sur le déclenchement manuel) —
          // jamais une deuxième tâche, retourne celle qui vient d'être
          // créée par l'autre appel plutôt que de laisser l'erreur remonter.
          const [tacheConcurrente] = await executeur.select({ id: tache.id }).from(tache).where(conditionTacheActive).limit(1);
          tacheId = tacheConcurrente?.id ?? null;
        }
      }
    }

    await executeur.insert(bilanRegularisationCharges).values({
      updatedBy: this.auteur(),
      bailId,
      periodeDebut,
      periodeFin,
      provisionsRecues: bilan.provisionsRecues,
      chargesReelles: bilan.chargesReelles,
      solde: bilan.solde,
      sens: bilan.sens,
      tacheId,
      organisationId: cible.organisationId
    });

    return { ...bilan, tacheCreee, tacheId };
  }

  /**
   * Résout la notification de rappel de régularisation — même discipline
   * "jamais silencieux" que `construireMetadataQuittance` : résolue au
   * moment de la génération de la tâche (pas d'étape d'application
   * séparée, contrairement à `revision_loyer`).
   */
  private async construireMetadataRegularisation(
    cible: CibleResolue,
    titulaire: { id: string; nom: string; prenom: string } | null,
    bilan: BilanRegularisationBail,
    executeur: Database
  ): Promise<Record<string, unknown>> {
    // Les montants du bilan sont toujours posés sur la tâche, même si la
    // notification ne peut pas être résolue (titulaire/bien/modèle
    // manquant) — seul le texte de notification est conditionnel, jamais
    // la donnée financière elle-même.
    const donneesBilan = {
      provisionsRecues: bilan.provisionsRecues,
      chargesReelles: bilan.chargesReelles,
      solde: bilan.solde
    };
    if (!titulaire) {
      return { ...donneesBilan, ...this.signalNotificationIndisponible("aucun titulaire actif sur le bail") };
    }
    if (!cible.appartementId) {
      return { ...donneesBilan, ...this.signalNotificationIndisponible("appartement introuvable") };
    }
    try {
      // Point de sauvegarde : ces lectures passent par la transaction de
      // l'appelant (décision 32), et leur échec est rattrapé plus bas ; sans
      // lui, il annulerait aussi le bilan.
      const { appartementId } = cible;
      const { libelleBien, modele } = await executeur.transaction(async (sp) => ({
        libelleBien: await this.resoudreLibelleBien(appartementId, sp),
        modele: await this.modelesCourrierService.findByCode("regularisation_charges", sp)
      }));
      if (!libelleBien) {
        return { ...donneesBilan, ...this.signalNotificationIndisponible("bien introuvable") };
      }
      if (!modele) {
        return { ...donneesBilan, ...this.signalNotificationIndisponible("modèle de courrier 'regularisation_charges' introuvable") };
      }
      const variables = {
        nomLocataire: `${titulaire.prenom} ${titulaire.nom}`,
        libelleBien,
        montant: montantCourrier(bilan.solde),
        periodeDebut: formaterDateCourteFr(bilan.periodeDebut),
        periodeFin: formaterDateCourteFr(bilan.periodeFin)
      };
      const { objet, corps } = resoudreModeleCourrier({ objet: modele.objet, corps: modele.corps }, variables);
      return { ...donneesBilan, notificationObjet: objet, notificationCorps: corps };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Échec de résolution de la notification de régularisation pour le bail ${bilan.bailId} : ${message}`
      );
      return { ...donneesBilan, ...this.signalNotificationIndisponible(`erreur de résolution : ${message}`) };
    }
  }

  // alertes n'a pas de colonne entiteType générique (contrairement à
  // documents) : la table cible se déduit de `type` (voir
  // docs/data-dictionary.md, section alertes). bail_fin_proche/
  // document_expire_proche sont déjà exclus par le garde dans
  // genererTachesDepuisAlertes — les deux cas ci-dessous ne sont là que
  // pour l'exhaustivité du switch (jamais atteints en pratique).
  private async resoudreCible(alerte: AlerteRow): Promise<CibleResolue | null> {
    switch (alerte.type) {
      case "bail_fin_proche":
      case "document_expire_proche":
      case "revision_loyer_limite_proche":
      case "revision_loyer_prescrite":
        return null;
      case "impaye": {
        const [paiement] = await this.db
          .select({ bailId: paiements.bailId })
          .from(paiements)
          .where(eq(paiements.id, alerte.entiteId))
          .limit(1);
        if (!paiement) return null;
        return this.resoudreDepuisBail(paiement.bailId);
      }
      case "entretien_equipement": {
        const [equipement] = await this.db
          .select({ appartementId: equipements.appartementId })
          .from(equipements)
          .where(eq(equipements.id, alerte.entiteId))
          .limit(1);
        if (!equipement) return null;
        return this.resoudreDepuisAppartement(equipement.appartementId);
      }
      // Module Suivi sinistre et assurance (2026-09-16) : sinistre porte déjà
      // bienId/appartementId/organisationId directement, aucune traversée
      // bail/appartement nécessaire (contrairement aux 3 cas ci-dessus).
      case "sinistre_stagnation": {
        const [sinistreLigne] = await this.db
          .select({ bienId: sinistre.bienId, appartementId: sinistre.appartementId, organisationId: sinistre.organisationId })
          .from(sinistre)
          .where(eq(sinistre.id, alerte.entiteId))
          .limit(1);
        if (!sinistreLigne) return null;
        return {
          bailId: null,
          appartementId: sinistreLigne.appartementId,
          bienId: sinistreLigne.bienId,
          organisationId: sinistreLigne.organisationId
        };
      }
      case "document_expire": {
        const [document] = await this.db
          .select({ entiteType: documents.entiteType, entiteId: documents.entiteId })
          .from(documents)
          .where(eq(documents.id, alerte.entiteId))
          .limit(1);
        if (!document) return null;
        switch (document.entiteType) {
          case "appartement":
            return this.resoudreDepuisAppartement(document.entiteId);
          case "bail":
            return this.resoudreDepuisBail(document.entiteId);
          case "bien": {
            const [bienTrouve] = await this.db
              .select({ organisationId: bien.organisationId })
              .from(bien)
              .where(eq(bien.id, document.entiteId))
              .limit(1);
            if (!bienTrouve) return null;
            return {
              bailId: null,
              appartementId: null,
              bienId: document.entiteId,
              organisationId: bienTrouve.organisationId
            };
          }
          default:
            // sci, locataire, garant, etat_des_lieux : hors périmètre de
            // cette étape (voir docs/data-dictionary.md, section tache).
            return null;
        }
      }
    }
  }

  private async resoudreDepuisBail(
    bailId: string,
    executeur: Pick<Database, "select"> = this.db
  ): Promise<CibleResolue | null> {
    const [bail] = await executeur.select({ appartementId: baux.appartementId }).from(baux).where(eq(baux.id, bailId)).limit(1);
    if (!bail) return null;
    const cible = await this.resoudreDepuisAppartement(bail.appartementId, executeur);
    return cible ? { ...cible, bailId } : null;
  }

  private async resoudreDepuisAppartement(
    appartementId: string,
    executeur: Pick<Database, "select"> = this.db
  ): Promise<CibleResolue | null> {
    const [appartement] = await executeur
      .select({ bienId: appartements.bienId })
      .from(appartements)
      .where(eq(appartements.id, appartementId))
      .limit(1);
    if (!appartement) return null;
    const [bienTrouve] = await executeur
      .select({ organisationId: bien.organisationId })
      .from(bien)
      .where(eq(bien.id, appartement.bienId))
      .limit(1);
    if (!bienTrouve) return null;
    return { bailId: null, appartementId, bienId: null, organisationId: bienTrouve.organisationId };
  }

  /**
   * Résout la notification à joindre à une tâche dérivée d'une alerte
   * (impaye/entretien_equipement/document_expire uniquement — extension du
   * 2026-08-31, docs/backlog.md). Jamais d'envoi silencieusement absent :
   * chaque cas où la notification ne peut pas être construite pose un
   * signal explicite (`notificationIndisponible` + motif) dans le
   * `metadata` de la tâche plutôt que de la laisser vide sans explication.
   * Ne laisse jamais une erreur de résolution (modèle mal formé, donnée
   * source manquante) faire échouer tout le job — une tâche mal notifiée
   * reste préférable à un job qui s'arrête au milieu de la nuit.
   *
   * Retourne aussi `locataireId` (Module Tâches, Étape 3 — intégration
   * Gmail, 2026-09-01) : le titulaire est déjà résolu ici pour construire
   * le texte de la notification, mais n'était jusqu'ici jamais persisté
   * sur la tâche elle-même — trou bloquant pour
   * TachesService.envoyerNotification, qui a besoin de locataireId pour
   * résoudre l'email du destinataire sans re-résoudre le titulaire une
   * seconde fois au moment de l'envoi.
   */
  private async construireMetadataNotification(
    alerte: AlerteRow,
    cible: CibleResolue
  ): Promise<{ metadata: Record<string, unknown> | undefined; locataireId: string | null }> {
    if (alerte.type !== "impaye" && alerte.type !== "entretien_equipement" && alerte.type !== "document_expire") {
      return { metadata: undefined, locataireId: null };
    }
    // bienId seul (document_expire attaché directement à un bien, sans
    // appartement) : hors périmètre de cette extension (audit du
    // 2026-08-31, "cas appartement/bail" uniquement) — aucun titulaire
    // possible à notifier, ce n'est pas une absence de donnée à signaler.
    if (!cible.appartementId) {
      return { metadata: undefined, locataireId: null };
    }

    try {
      const bailId = cible.bailId ?? (await this.resoudreBailActifPourAppartement(cible.appartementId));
      if (!bailId) {
        return { metadata: this.signalNotificationIndisponible("aucun bail actif sur cet appartement"), locataireId: null };
      }

      const titulaire = await this.resoudreTitulaire(bailId);
      if (!titulaire) {
        return { metadata: this.signalNotificationIndisponible("aucun titulaire actif sur le bail"), locataireId: null };
      }

      const libelleBien = await this.resoudreLibelleBien(cible.appartementId);
      if (!libelleBien) {
        return { metadata: this.signalNotificationIndisponible("bien introuvable"), locataireId: titulaire.id };
      }

      const modele = await this.modelesCourrierService.findByCode(alerte.type);
      if (!modele) {
        return {
          metadata: this.signalNotificationIndisponible(`modèle de courrier '${alerte.type}' introuvable`),
          locataireId: titulaire.id
        };
      }

      const variables = await this.construireVariablesNotification(
        alerte,
        `${titulaire.prenom} ${titulaire.nom}`,
        libelleBien
      );
      if (!variables) {
        return { metadata: this.signalNotificationIndisponible("données source introuvables"), locataireId: titulaire.id };
      }

      const { objet, corps } = resoudreModeleCourrier({ objet: modele.objet, corps: modele.corps }, variables);
      return { metadata: { notificationObjet: objet, notificationCorps: corps }, locataireId: titulaire.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Échec de résolution de la notification pour l'alerte ${alerte.id} (${alerte.type}) : ${message}`
      );
      return { metadata: this.signalNotificationIndisponible(`erreur de résolution : ${message}`), locataireId: null };
    }
  }

  private signalNotificationIndisponible(motif: string): Record<string, unknown> {
    return { notificationIndisponible: true, motifNotificationIndisponible: motif };
  }

  /**
   * Résout la notification pour une tâche quittance_mensuelle — même
   * discipline que construireMetadataNotification (jamais silencieux, une
   * erreur de résolution ne doit jamais arrêter le job au milieu de la
   * nuit) mais mécanique séparée : origine='planifiee', pas d'AlerteRow ici
   * (voir genererTachesRevisionLoyer pour le même choix). `periode` est
   * dérivée de dateEcheance (mois/année de l'échéance réglée), jamais de
   * la date du jour.
   */
  private async construireMetadataQuittance(
    paiement: PaiementRow,
    cible: CibleResolue,
    titulaire: { id: string; nom: string; prenom: string } | null
  ): Promise<Record<string, unknown>> {
    if (!titulaire) {
      return this.signalNotificationIndisponible("aucun titulaire actif sur le bail");
    }
    if (!cible.appartementId) {
      return this.signalNotificationIndisponible("appartement introuvable");
    }
    try {
      const libelleBien = await this.resoudreLibelleBien(cible.appartementId);
      if (!libelleBien) {
        return this.signalNotificationIndisponible("bien introuvable");
      }
      const modele = await this.modelesCourrierService.findByCode("quittance_mensuelle");
      if (!modele) {
        return this.signalNotificationIndisponible("modèle de courrier 'quittance_mensuelle' introuvable");
      }
      const { annee } = decomposerDate(paiement.dateEcheance);
      const periode = `${libelleMoisDepuisDate(paiement.dateEcheance)} ${annee}`;
      const variables = {
        nomLocataire: `${titulaire.prenom} ${titulaire.nom}`,
        libelleBien,
        periode,
        montant: montantCourrier(paiement.montant)
      };
      const { objet, corps } = resoudreModeleCourrier({ objet: modele.objet, corps: modele.corps }, variables);
      return { notificationObjet: objet, notificationCorps: corps };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Échec de résolution de la notification pour le paiement ${paiement.id} (quittance_mensuelle) : ${message}`);
      return this.signalNotificationIndisponible(`erreur de résolution : ${message}`);
    }
  }

  private async construireVariablesNotification(
    alerte: AlerteRow,
    nomLocataire: string,
    libelleBien: string
  ): Promise<Record<string, string> | null> {
    switch (alerte.type) {
      case "impaye": {
        const [paiement] = await this.db.select().from(paiements).where(eq(paiements.id, alerte.entiteId)).limit(1);
        if (!paiement) return null;
        return {
          nomLocataire,
          libelleBien,
          montant: montantCourrier(paiement.montant),
          dateEcheance: formaterDateCourteFr(paiement.dateEcheance),
          typePaiement: paiement.type === "charges" ? "charges" : "loyer"
        };
      }
      case "entretien_equipement": {
        const [equipement] = await this.db
          .select()
          .from(equipements)
          .where(eq(equipements.id, alerte.entiteId))
          .limit(1);
        if (!equipement) return null;
        return {
          nomLocataire,
          libelleBien,
          typeEquipement: LIBELLES_TYPE_EQUIPEMENT[equipement.type] ?? equipement.type,
          dateEcheance: formaterDateCourteFr(alerte.dateReference)
        };
      }
      case "document_expire": {
        const [document] = await this.db.select().from(documents).where(eq(documents.id, alerte.entiteId)).limit(1);
        if (!document) return null;
        return {
          nomLocataire,
          libelleBien,
          nomDocument: document.nomFichier,
          dateExpiration: document.dateExpiration ? formaterDateCourteFr(document.dateExpiration) : ""
        };
      }
      default:
        return null;
    }
  }

  // Au plus un titulaire non archivé par bail est garanti par l'index
  // unique partiel bail_locataires_bail_id_titulaire_actif_unique
  // (2026-08-31, docs/data-dictionary.md, section bail_locataires) —
  // .limit(1) est donc déterministe, jamais un choix arbitraire parmi
  // plusieurs candidats. Retourne null si le bail n'a aucun titulaire
  // (uniquement des colocataire) — cas volontairement non contraint, à
  // gérer explicitement par l'appelant plutôt que de deviner un notifié.
  private async resoudreTitulaire(
    bailId: string,
    executeur: Pick<Database, "select"> = this.db
  ): Promise<{ id: string; nom: string; prenom: string } | null> {
    const [lien] = await executeur
      .select({ locataireId: bailLocataires.locataireId })
      .from(bailLocataires)
      .where(
        and(eq(bailLocataires.bailId, bailId), eq(bailLocataires.role, "titulaire"), isNull(bailLocataires.archivedAt))
      )
      .limit(1);
    if (!lien) return null;
    const [locataire] = await executeur
      .select({ id: locataires.id, nom: locataires.nom, prenom: locataires.prenom })
      .from(locataires)
      .where(eq(locataires.id, lien.locataireId))
      .limit(1);
    return locataire ?? null;
  }

  // entretien_equipement et document_expire (cas appartement) n'ont qu'un
  // appartementId, pas de bailId direct (contrairement à impaye et
  // document_expire cas bail) — remonte au bail actif/préavis de cet
  // appartement, au plus un par construction
  // (baux_appartement_id_actif_unique).
  private async resoudreBailActifPourAppartement(appartementId: string): Promise<string | null> {
    const [bailActif] = await this.db
      .select({ id: baux.id })
      .from(baux)
      .where(and(eq(baux.appartementId, appartementId), inArray(baux.statut, ["actif", "preavis"])))
      .limit(1);
    return bailActif?.id ?? null;
  }

  private async resoudreLibelleBien(
    appartementId: string,
    executeur: Pick<Database, "select"> = this.db
  ): Promise<string | null> {
    const [appartement] = await executeur
      .select()
      .from(appartements)
      .where(eq(appartements.id, appartementId))
      .limit(1);
    if (!appartement) return null;
    const [bienTrouve] = await executeur.select().from(bien).where(eq(bien.id, appartement.bienId)).limit(1);
    if (!bienTrouve) return null;
    return `${bienTrouve.nom ?? bienTrouve.adresse} — n°${appartement.numero}`;
  }

  // Un sinistre peut être rattaché à un bien seul, sans appartement précis
  // (ex. toiture d'un immeuble entier) — pas de "n°" dans ce cas,
  // contrairement à resoudreLibelleBien ci-dessus.
  private async resoudreLibelleBienDepuisBienId(bienId: string): Promise<string | null> {
    const [bienTrouve] = await this.db.select().from(bien).where(eq(bien.id, bienId)).limit(1);
    return bienTrouve ? bienTrouve.nom ?? bienTrouve.adresse : null;
  }

  /**
   * Résout la notification de relance pour une tâche sinistre_stagnation —
   * mécanique séparée de construireMetadataNotification (Module Suivi
   * sinistre et assurance, 2026-09-16) : le destinataire est un CONTACT
   * (l'assureur), jamais un locataire titulaire d'un bail — le mécanisme
   * tenant-centric ci-dessus ne s'applique pas ici. Même discipline
   * "jamais silencieux" : chaque cas non résolu pose un signal explicite
   * dans le metadata plutôt que de le laisser vide.
   */
  private async construireMetadataSinistreStagnation(
    alerte: AlerteRow
  ): Promise<{ metadata: Record<string, unknown>; sinistreId: string | null }> {
    try {
      const [sinistreLigne] = await this.db.select().from(sinistre).where(eq(sinistre.id, alerte.entiteId)).limit(1);
      if (!sinistreLigne) {
        return { metadata: this.signalNotificationIndisponible("sinistre introuvable"), sinistreId: null };
      }
      if (!sinistreLigne.contactAssureurId) {
        return {
          metadata: this.signalNotificationIndisponible("aucun contact assureur renseigné sur ce sinistre"),
          sinistreId: sinistreLigne.id
        };
      }

      const [contactLigne] = await this.db
        .select()
        .from(contact)
        .where(eq(contact.id, sinistreLigne.contactAssureurId))
        .limit(1);
      if (!contactLigne) {
        return {
          metadata: this.signalNotificationIndisponible("contact assureur introuvable"),
          sinistreId: sinistreLigne.id
        };
      }

      const libelleBien = sinistreLigne.appartementId
        ? await this.resoudreLibelleBien(sinistreLigne.appartementId)
        : sinistreLigne.bienId
          ? await this.resoudreLibelleBienDepuisBienId(sinistreLigne.bienId)
          : null;
      if (!libelleBien) {
        return { metadata: this.signalNotificationIndisponible("bien introuvable"), sinistreId: sinistreLigne.id };
      }

      const modele = await this.modelesCourrierService.findByCode("sinistre_stagnation");
      if (!modele) {
        return {
          metadata: this.signalNotificationIndisponible("modèle de courrier 'sinistre_stagnation' introuvable"),
          sinistreId: sinistreLigne.id
        };
      }

      const variables = {
        nomAssureur: contactLigne.nom,
        libelleBien,
        typeSinistre: sinistreLigne.type,
        dateDeclaration: formaterDateCourteFr(sinistreLigne.dateDeclaration)
      };
      const { objet, corps } = resoudreModeleCourrier({ objet: modele.objet, corps: modele.corps }, variables);
      return { metadata: { notificationObjet: objet, notificationCorps: corps }, sinistreId: sinistreLigne.id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Échec de résolution de la notification pour l'alerte ${alerte.id} (sinistre_stagnation) : ${message}`
      );
      return { metadata: this.signalNotificationIndisponible(`erreur de résolution : ${message}`), sinistreId: null };
    }
  }
}
