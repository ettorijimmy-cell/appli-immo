import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import {
  calculerActionAlerte,
  dateConvenueRattachee,
  calculerAlerteBailFinProche,
  calculerAlerteDocumentExpire,
  calculerAlerteDocumentExpireProche,
  calculerAlerteEntretienEquipement,
  calculerAlerteImpaye,
  calculerAlerteSinistreStagnation,
  calculerBornesMoisCalendaire,
  calculerProchaineDateEntretien,
  calculerStatutDocument,
  echeanceRecurrenteAGenerer,
  etatAlertesRevisionLoyer,
  messageAlerteLimiteRevision,
  messageAlerteRevisionPrescrite,
  revisionInterditeParDpe
} from "core";
import {
  alertes,
  appartements,
  baux,
  documents,
  equipements,
  mettreAJourAvecAudit,
  paiements,
  revisionLoyer,
  sinistre,
  tache,
  type Database
} from "db";
import { and, desc, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import { dateDuJourParis } from "../common/date-paris";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { AlertesConfigService } from "./alertes-config.service";
import type { AlerteType } from "./alertes-config.service";

interface SynchroniserAlerteParams {
  type: AlerteType;
  entiteId: string;
  conditionActuelle: boolean;
  dateReference: string;
  message: string;
}

/**
 * Job planifié quotidien (docs/backlog.md, Module 6) : deux responsabilités
 * distinctes, dans cet ordre (la seconde doit voir les échéances que la
 * première vient de créer, notamment pour l'alerte impaye).
 *
 * 1. genererEcheancesRecurrentes : matérialise l'échéance de loyer du mois
 *    CALENDAIRE COURANT pour chaque bail actif/preavis qui n'en a pas déjà
 *    une — jamais un mois antérieur (voir docs/data-dictionary.md, section
 *    baux, "Décision produit — génération récurrente des échéances").
 * 2. genererAlertes : les 5 types, chacun via sa règle pure (packages/core)
 *    et `synchroniserAlerte` ci-dessous pour l'ouverture/fermeture — voir
 *    docs/data-dictionary.md, section alertes, pour le cycle de vie complet
 *    (active/traitee/ignoree/resolue).
 */
@Injectable()
export class AlertesJobService {
  private readonly logger = new Logger(AlertesJobService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly config: AlertesConfigService,
    private readonly requestContext: RequestContextService
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_1AM)
  async executerJobQuotidien(): Promise<void> {
    const dateReference = dateDuJourParis();
    await this.genererEcheancesRecurrentes(dateReference);
    await this.genererAlertes(dateReference);
    this.logger.log(`Job alertes/échéances exécuté pour ${dateReference}`);
  }

  async genererEcheancesRecurrentes(dateReference: string): Promise<void> {
    const bauxActifs = await this.db
      .select()
      .from(baux)
      .where(inArray(baux.statut, ["actif", "preavis"]));

    const { debutMoisInclus, debutMoisSuivantExclusif } = calculerBornesMoisCalendaire(dateReference);

    for (const bail of bauxActifs) {
      // Garde-fous défensifs : jourEcheance/loyerMensuel sont requis pour
      // activer() un bail (docs/data-dictionary.md), ne devraient jamais
      // être null ici.
      if (!bail.jourEcheance || !bail.loyerMensuel) {
        continue;
      }
      const debutMoisDateDebut = calculerBornesMoisCalendaire(bail.dateDebut).debutMoisInclus;
      if (debutMoisInclus < debutMoisDateDebut) {
        continue;
      }

      // Une transaction par bail, qui commence par verrouiller sa ligne
      // (FOR UPDATE) en revérifiant son statut : même verrou que
      // BauxService.resilier() (chantier financier de la résiliation,
      // 2026-11-14) et PreavisService. Une résiliation ou une action de
      // préavis en cours fait attendre ce passage ; à la reprise, Postgres
      // relit la ligne (statut, date de fin) avant toute décision. Sans ce
      // verrou, une échéance pouvait être créée juste après que resilier()
      // eut fini de trier les échéances du bail : un mois après la fin, dû,
      // jamais clôturé.
      //
      // Un bail en erreur (donnée incohérente, ex. préavis sans date de fin)
      // est journalisé et sauté : il ne bloque jamais la génération des
      // autres baux.
      try {
        await this.db.transaction(async (tx) => {
          const [bailVerrouille] = await tx
            .select()
            .from(baux)
            .where(and(eq(baux.id, bail.id), inArray(baux.statut, ["actif", "preavis"])))
            .for("update");
          if (!bailVerrouille) {
            return;
          }

          // Décision pure (packages/core, echeanceRecurrenteAGenerer,
          // vrai préavis décisions 2, 3 et 8) : pleine ; au prorata le mois
          // de la date de fin d'un bail EN PRÉAVIS ; aucune après ce mois.
          // Un bail actif garde le comportement d'origine (pleine, même
          // avec une date de fin).
          const aGenerer = echeanceRecurrenteAGenerer(bailVerrouille, dateReference);
          if (aGenerer.type === "aucune") {
            return;
          }

          const [echeanceExistante] = await tx
            .select({ id: paiements.id })
            .from(paiements)
            .where(
              and(
                eq(paiements.bailId, bail.id),
                eq(paiements.type, "loyer"),
                gte(paiements.dateEcheance, debutMoisInclus),
                lt(paiements.dateEcheance, debutMoisSuivantExclusif)
              )
            )
            .limit(1);
          if (echeanceExistante) {
            return;
          }

          await tx.insert(paiements).values({
            // Écrite par le job, pas par un utilisateur (décision 1).
            updatedBy: null,
            bailId: bail.id,
            type: "loyer",
            montant: aGenerer.montant,
            dateEcheance: aGenerer.dateEcheance,
            // Décomposition FIGÉE au moment de la génération (Module Tâches,
            // Étape 4 — quittance mensuelle, 2026-08-31) : jamais recalculée
            // si le bail est révisé ensuite — voir packages/db/src/schema/
            // paiements.ts. Provisions nulles : charges « 0.00 », jamais
            // NULL, pour que la quittance affiche explicitement zéro. Au
            // prorata, charges tronquées et loyer = montant − charges (même
            // règle que l'entrée et la résiliation).
            loyerHorsCharges: aGenerer.loyerHorsCharges,
            charges: aGenerer.charges
          });
        });
      } catch (erreur) {
        this.logger.error(
          `Échéance du ${dateReference} non générée pour le bail ${bail.id} : ${erreur instanceof Error ? erreur.message : String(erreur)}`
        );
      }
    }
  }

  async genererAlertes(dateReference: string): Promise<void> {
    await this.genererAlertesBailFinProche(dateReference);
    await this.genererAlertesDocuments(dateReference);
    await this.genererAlertesEntretienEquipement(dateReference);
    await this.genererAlertesImpaye(dateReference);
    await this.genererAlertesSinistreStagnation(dateReference);
    await this.genererAlertesRevisionLoyer(dateReference);
  }

  /**
   * Ouvre, ferme ou rouvre une alerte selon l'état de sa condition
   * déclenchante et son historique — voir docs/data-dictionary.md, section
   * alertes, pour le cycle de vie complet :
   * - Aucune alerte existante : crée si `conditionActuelle`, sinon rien.
   * - Dernière alerte `active` : ferme (`resolue`) si la condition n'est
   *   plus vraie, sinon ne touche à rien (déjà signalée) — `statut` seul
   *   porte l'information utilisateur, `derniereConditionVraie` suit en
   *   silence.
   * - Dernière alerte `resolue` : rouvre EN PLACE (`active`, même ligne)
   *   si la condition redevient vraie, sinon ne touche à rien.
   * - Dernière alerte `traitee`/`ignoree` : décision humaine définitive
   *   pour CETTE occurrence, le `statut` n'est JAMAIS réécrit. Une
   *   NOUVELLE ligne n'est créée que sur une vraie transition faux→vrai de
   *   `derniereConditionVraie` (ex. paiement repassé impayé via
   *   `annulerEnregistrement()` après avoir été marqué payé) — jamais
   *   simplement parce que la condition est encore vraie aujourd'hui
   *   (sinon une alerte `bail_fin_proche` déjà traitée, dont la condition
   *   reste vraie indéfiniment, se dupliquerait chaque jour).
   *
   * Toujours la ligne la plus récente qui fait foi (`ORDER BY created_at
   * DESC LIMIT 1`) : plusieurs lignes historiques peuvent coexister pour un
   * même (type, entiteId), une par occurrence.
   */
  private async synchroniserAlerte(params: SynchroniserAlerteParams): Promise<void> {
    const { type, entiteId, conditionActuelle, dateReference, message } = params;

    const [derniereAlerte] = await this.db
      .select()
      .from(alertes)
      .where(and(eq(alertes.type, type), eq(alertes.entiteId, entiteId)))
      .orderBy(desc(alertes.createdAt))
      .limit(1);

    // La décision (que faire ?) est une fonction pure de packages/core,
    // testée unitairement sans base de données — cette méthode ne fait
    // qu'exécuter l'action retournée (CLAUDE.md : logique métier hors
    // apps/backend).
    const action = calculerActionAlerte(
      derniereAlerte?.statut ?? null,
      derniereAlerte?.derniereConditionVraie ?? false,
      conditionActuelle
    );
    const utilisateurId = this.requestContext.getUtilisateurId();

    switch (action.action) {
      case "aucune":
        return;
      case "creer":
        // Écrite par le job, pas par un utilisateur (décision 1).
        await this.db
          .insert(alertes)
          .values({ type, entiteId, dateReference, message, derniereConditionVraie: true, updatedBy: null });
        return;
      case "fermer":
        await mettreAJourAvecAudit(
          this.db,
          alertes,
          derniereAlerte!.id,
          { statut: "resolue", derniereConditionVraie: false },
          utilisateurId
        );
        return;
      case "rouvrir":
        await mettreAJourAvecAudit(
          this.db,
          alertes,
          derniereAlerte!.id,
          { statut: "active", dateReference, message, derniereConditionVraie: true },
          utilisateurId
        );
        return;
      case "maj_condition":
        await mettreAJourAvecAudit(
          this.db,
          alertes,
          derniereAlerte!.id,
          { derniereConditionVraie: action.conditionVraie },
          utilisateurId
        );
        return;
    }
  }

  private async genererAlertesBailFinProche(dateReference: string): Promise<void> {
    const seuil = await this.config.getSeuil("bail_fin_proche");
    // Tous les baux (pas seulement actif/preavis) : un bail qui sort de ce
    // statut (résilié, archivé) doit pouvoir refermer une alerte encore
    // active — voir synchroniserAlerte.
    const tousLesBaux = await this.db.select().from(baux);

    for (const bail of tousLesBaux) {
      const enCours = bail.statut === "actif" || bail.statut === "preavis";
      const condition = enCours && calculerAlerteBailFinProche(bail.dateFin, seuil, dateReference);
      await this.synchroniserAlerte({
        type: "bail_fin_proche",
        entiteId: bail.id,
        conditionActuelle: condition,
        dateReference: bail.dateFin ?? dateReference,
        message: `Le bail se termine le ${bail.dateFin} (seuil ${seuil} j).`
      });
    }
  }

  private async genererAlertesDocuments(dateReference: string): Promise<void> {
    const seuilProche = await this.config.getSeuil("document_expire_proche");
    // Tous les documents (y compris archivés) : calculerStatutDocument gère
    // déjà archivedAt (statut "archive", jamais expire/valide), donc un
    // document archivé referme naturellement ses alertes.
    const tousLesDocuments = await this.db.select().from(documents);

    for (const document of tousLesDocuments) {
      const statut = calculerStatutDocument(document.dateExpiration, document.archivedAt !== null, dateReference);

      await this.synchroniserAlerte({
        type: "document_expire",
        entiteId: document.id,
        conditionActuelle: calculerAlerteDocumentExpire(statut),
        dateReference: document.dateExpiration ?? dateReference,
        message: `Le document "${document.nomFichier}" a expiré le ${document.dateExpiration}.`
      });

      await this.synchroniserAlerte({
        type: "document_expire_proche",
        entiteId: document.id,
        conditionActuelle: calculerAlerteDocumentExpireProche(
          document.dateExpiration,
          statut,
          seuilProche,
          dateReference
        ),
        dateReference: document.dateExpiration ?? dateReference,
        message: `Le document "${document.nomFichier}" expire le ${document.dateExpiration} (seuil ${seuilProche} j).`
      });
    }
  }

  private async genererAlertesEntretienEquipement(dateReference: string): Promise<void> {
    const seuil = await this.config.getSeuil("entretien_equipement");
    // Tous les équipements (y compris archivés) : un équipement archivé
    // doit pouvoir refermer une alerte encore active.
    const tousLesEquipements = await this.db.select().from(equipements);

    for (const equipement of tousLesEquipements) {
      const nonArchive = equipement.archivedAt === null;
      const condition =
        nonArchive &&
        calculerAlerteEntretienEquipement(
          equipement.dateDernierEntretien,
          equipement.intervalleEntretienMois,
          seuil,
          dateReference
        );
      const prochaineDate =
        equipement.dateDernierEntretien && equipement.intervalleEntretienMois
          ? calculerProchaineDateEntretien(equipement.dateDernierEntretien, equipement.intervalleEntretienMois)
          : dateReference;

      await this.synchroniserAlerte({
        type: "entretien_equipement",
        entiteId: equipement.id,
        conditionActuelle: condition,
        dateReference: prochaineDate,
        message: `Entretien de l'équipement (${equipement.type}) attendu le ${prochaineDate}.`
      });
    }
  }

  private async genererAlertesImpaye(dateReference: string): Promise<void> {
    const seuilGrace = await this.config.getSeuil("impaye");
    // Tous les paiements loyer/charges (y compris payés/archivés) : un
    // paiement qui redevient payé (ou est archivé) doit pouvoir refermer
    // une alerte encore active.
    const tousLesPaiements = await this.db.select().from(paiements).where(inArray(paiements.type, ["loyer", "charges"]));

    for (const paiement of tousLesPaiements) {
      const nonArchive = paiement.archivedAt === null;
      const enRetardStatut = paiement.statut === "impaye" || paiement.statut === "partiel";
      const condition = nonArchive && enRetardStatut && calculerAlerteImpaye(paiement.dateEcheance, seuilGrace, dateReference);

      await this.synchroniserAlerte({
        type: "impaye",
        entiteId: paiement.id,
        conditionActuelle: condition,
        dateReference: paiement.dateEcheance,
        message: `Paiement ${paiement.type} en retard, échéance du ${paiement.dateEcheance}.`
      });
    }
  }

  // Délai FIXE et IDENTIQUE quel que soit le statut du sinistre (décision
  // actée avec Jimmy, Module Suivi sinistre et assurance, 2026-09-16) —
  // voir calculerAlerteSinistreStagnation (packages/core). Tous les
  // sinistres (y compris archivés) : un sinistre archivé doit pouvoir
  // refermer une alerte encore active, même principe que les 4 générateurs
  // ci-dessus.
  private async genererAlertesSinistreStagnation(dateReference: string): Promise<void> {
    const seuil = await this.config.getSeuil("sinistre_stagnation");
    const tousLesSinistres = await this.db.select().from(sinistre);

    for (const ligne of tousLesSinistres) {
      const nonArchive = ligne.archivedAt === null;
      // dateChangementStatut est un timestamptz — converti en date ISO
      // (YYYY-MM-DD) avant d'entrer dans packages/core, qui ne manipule
      // jamais de Date native ni de fuseau horaire (CLAUDE.md).
      const dateChangementStatutIso = dateDuJourParis(ligne.dateChangementStatut);
      const condition =
        nonArchive && calculerAlerteSinistreStagnation(ligne.statut, dateChangementStatutIso, seuil, dateReference);

      await this.synchroniserAlerte({
        type: "sinistre_stagnation",
        entiteId: ligne.id,
        conditionActuelle: condition,
        dateReference: dateChangementStatutIso,
        message: `Le sinistre (${ligne.type}) n'a pas changé de statut (${ligne.statut}) depuis le ${dateChangementStatutIso} (seuil ${seuil} j).`
      });
    }
  }

  /**
   * Lot B3 des textes légaux (décision 4 de Jimmy, 2026-12-11 10 h 47) :
   * « limite proche » 60 jours avant la limite d'un an d'une révision non
   * appliquée, et « révision prescrite » pour un anniversaire manqué
   * (art. 7-1, al. 2 ; art. 17-1, I). Règles : packages/core,
   * etatAlertesRevisionLoyer — indépendantes des indices IRL. Bail concerné :
   * actif (même périmètre que la tâche de révision), avec clause
   * d'indexation (trimestre de référence), logement pas classé F ou G
   * (aucune révision possible, art. 17-1 III). Tous les baux sont parcourus
   * pour refermer une alerte devenue sans objet. Jamais de tâche dérivée.
   */
  private async genererAlertesRevisionLoyer(dateReference: string): Promise<void> {
    const tousLesBaux = await this.db
      .select({
        id: baux.id,
        statut: baux.statut,
        dateDebut: baux.dateDebut,
        createdAt: baux.createdAt,
        trimestreReferenceRevision: baux.trimestreReferenceRevision,
        classeDpe: appartements.classeDpe
      })
      .from(baux)
      .innerJoin(appartements, eq(appartements.id, baux.appartementId));

    // Anniversaires traités : tâche de révision appliquée (en cours, faite)
    // ou annulée (renonciation), et indexation enregistrée sans tâche
    // (révision faite hors Briky, historique) rattachée à la période
    // [date convenue, limite[ qui contient sa date d'effet (lot B4 ; une
    // correction de loyer ne compte jamais).
    const tachesTraitees = await this.db
      .select({ bailId: tache.bailId, dateEcheance: tache.dateEcheance })
      .from(tache)
      .where(and(eq(tache.type, "revision_loyer"), inArray(tache.statut, ["en_cours", "fait", "annulee"])));
    const revisionsSansTache = await this.db
      .select({ bailId: revisionLoyer.bailId, dateEffet: revisionLoyer.dateEffet, dateDebut: baux.dateDebut })
      .from(revisionLoyer)
      .innerJoin(baux, eq(baux.id, revisionLoyer.bailId))
      .where(
        and(isNull(revisionLoyer.tacheId), eq(revisionLoyer.nature, "indexation"), isNull(revisionLoyer.archivedAt))
      );
    const traitesParBail = new Map<string, string[]>();
    const ajouter = (bailId: string | null, date: string | null) => {
      if (!bailId || !date) return;
      traitesParBail.set(bailId, [...(traitesParBail.get(bailId) ?? []), date]);
    };
    tachesTraitees.forEach((t) => ajouter(t.bailId, t.dateEcheance));
    revisionsSansTache.forEach((r) => ajouter(r.bailId, dateConvenueRattachee(r.dateDebut, r.dateEffet)));

    for (const bail of tousLesBaux) {
      const concerne =
        bail.statut === "actif" && bail.trimestreReferenceRevision !== null && !revisionInterditeParDpe(bail.classeDpe);
      const etat = concerne
        ? etatAlertesRevisionLoyer({
            dateDebut: bail.dateDebut,
            // Décision 1 de 11 h 42 : jour de la saisie du bail dans
            // Briky, heure de Paris.
            dateSaisieBail: dateDuJourParis(bail.createdAt),
            dateReference,
            anniversairesTraites: traitesParBail.get(bail.id) ?? []
          })
        : { limiteProche: null, prescrite: null };

      await this.synchroniserAlerte({
        type: "revision_loyer_limite_proche",
        entiteId: bail.id,
        conditionActuelle: etat.limiteProche !== null,
        dateReference: etat.limiteProche?.dateLimite ?? dateReference,
        message: etat.limiteProche
          ? messageAlerteLimiteRevision(etat.limiteProche.dateConvenue, etat.limiteProche.dateLimite)
          : ""
      });
      await this.synchroniserAlerte({
        type: "revision_loyer_prescrite",
        entiteId: bail.id,
        conditionActuelle: etat.prescrite !== null,
        dateReference: etat.prescrite?.dateLimite ?? dateReference,
        message: etat.prescrite ? messageAlerteRevisionPrescrite(etat.prescrite.dateConvenue, etat.prescrite.dateLimite) : ""
      });
    }
  }
}
