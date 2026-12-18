import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  calculerRevisionLoyer,
  messageCourrierDejaEnvoyeVerifierBoite,
  dateEffetRevision,
  dateLimiteRevision,
  MESSAGE_DEMANDE_REVISION_FUTURE,
  MESSAGE_REVISION_INTERDITE_DPE,
  messageRefusRevisionPlusRecente,
  messageRefusDemandeAvantDebutBail,
  messageRefusLoyerAuDelaDuMaximum,
  messageRefusPeriodeDejaTraitee,
  messageRefusRevisionTardive,
  montantEnCentimes,
  revisionInterditeParDpe,
  type ResultatClassification
} from "core";
import {
  appartements,
  baux,
  contact,
  locataires,
  mettreAJourAvecAudit,
  revisionLoyer,
  sinistre,
  tache,
  type Database
} from "db";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { traitementPeriodeRevision } from "../baux/periode-revision";
import { dateDuJourParis } from "../common/date-paris";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import type { PieceJointeEmail } from "../messagerie/smtp-envoi.service";
import { SmtpEnvoiService } from "../messagerie/smtp-envoi.service";
import { ModelesCourrierService } from "../modeles-courrier/modeles-courrier.service";
import { QuittanceDocumentDocxService } from "../quittance-document-docx/quittance-document-docx.service";
import { CODE_MODELE_REVISION_LOYER, preparerCourrierRevision } from "./courrier-revision";

const MIME_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface FindAllTachesFiltres {
  statut?: "a_faire" | "en_cours" | "fait" | "annulee";
  type?:
    | "impaye"
    | "entretien_equipement"
    | "document_expire"
    | "quittance_mensuelle"
    | "revision_loyer"
    | "sinistre_stagnation"
    | "regularisation_charges"
    | "autre";
  bailId?: string;
  appartementId?: string;
}

type TacheRow = typeof tache.$inferSelect;

// Décision 20 : suivi d'un envoi de notification entre la transaction et
// son catch. `envoi` : instant ISO de l'envoi réussi, ou null s'il a échoué.
interface SuiviEnvoi {
  envoi: Promise<string | null> | null;
  transactionAbandonnee: boolean;
}

@Injectable()
export class TachesService {
  private readonly logger = new Logger(TachesService.name);

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly requestContext: RequestContextService,
    private readonly modelesCourrierService: ModelesCourrierService,
    private readonly smtpEnvoiService: SmtpEnvoiService,
    private readonly quittanceDocumentDocxService: QuittanceDocumentDocxService
  ) {}

  async findAll(filtres: FindAllTachesFiltres) {
    const conditions = [];
    // Scoping multi-tenant : toute requête HTTP réelle passe par le
    // JwtAuthGuard global (apps/backend/src/auth/auth.module.ts), donc
    // getOrganisationId() y est toujours résolvable — c'est le seul cas
    // qui compte pour l'isolation entre organisations. En dehors d'un
    // contexte HTTP (scripts, tests appelant le service directement), il
    // n'y a pas d'organisation à filtrer : on ne restreint pas. Lu
    // directement depuis le JWT décodé (Commit 2, docs/data-dictionary.md)
    // — jamais un lookup UsersService, contrairement à l'ancien pattern.
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      conditions.push(eq(tache.organisationId, organisationId));
    }
    if (filtres.statut) {
      conditions.push(eq(tache.statut, filtres.statut));
    }
    if (filtres.type) {
      conditions.push(eq(tache.type, filtres.type));
    }
    if (filtres.bailId) {
      conditions.push(eq(tache.bailId, filtres.bailId));
    }
    if (filtres.appartementId) {
      conditions.push(eq(tache.appartementId, filtres.appartementId));
    }
    const lignes = await this.db
      .select()
      .from(tache)
      .where(conditions.length > 0 ? and(...conditions) : undefined);
    return lignes.map((ligne) => this.versDto(ligne));
  }

  // Contrôle d'appartenance (Sous-commit 5a, chantier scoping
  // multi-organisation, 2026-09-18) : même message que "n'existe pas",
  // aucune différence observable — même principe que B1-B6. Skip si
  // organisationId absent (hors contexte HTTP). Réutilise désormais
  // resoudreTacheAvecAppartenance() (Priorité 1, Catégorie C,
  // 2026-09-18), partagée avec appliquerRevision()/envoyerNotification()
  // ci-dessous — jamais une deuxième implémentation du même contrôle.
  async findById(id: string) {
    const ligne = await this.resoudreTacheAvecAppartenance(id);
    return this.versDto(ligne);
  }

  // Action explicite plutôt qu'un update() générique sur `statut` : la
  // logique de dateCompletion (posée automatiquement) reste centralisée
  // ici, jamais répétée côté frontend.
  async marquerFait(id: string) {
    return this.changerStatut(id, "fait", new Date());
  }

  async marquerAnnulee(id: string) {
    return this.changerStatut(id, "annulee", null);
  }

  /**
   * Contexte de la carte Tâches pour une révision (lot B3) : date convenue,
   * limite d'un an, classe DPE du logement (null = inconnue →
   * avertissement « renseignez le DPE », sans blocage).
   */
  async contexteRevision(id: string): Promise<{
    dateConvenue: string;
    dateLimite: string;
    dateDebutBail: string;
    classeDpe: string | null;
    loyerActuel: string | null;
    loyerPropose: string | null;
  }> {
    const tacheRow = await this.resoudreTacheAvecAppartenance(id);
    if (tacheRow.type !== "revision_loyer" || !tacheRow.bailId || !tacheRow.dateEcheance) {
      throw new BadRequestException("Cette action n'est disponible que pour une tâche de type 'revision_loyer'.");
    }
    const { indiceReferenceValeur, indicePrecedentValeur } = this.extraireMetadataRevision(tacheRow.metadata);
    const [ligne] = await this.db
      .select({ classeDpe: appartements.classeDpe, dateDebut: baux.dateDebut, loyerMensuel: baux.loyerMensuel })
      .from(baux)
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .where(eq(baux.id, tacheRow.bailId))
      .limit(1);
    if (!ligne) {
      throw new NotFoundException("Bail introuvable");
    }
    return {
      dateConvenue: tacheRow.dateEcheance,
      dateLimite: dateLimiteRevision(ligne.dateDebut, tacheRow.dateEcheance),
      dateDebutBail: ligne.dateDebut,
      classeDpe: ligne.classeDpe,
      // Décision 1 de 16 h 40 : loyer lu sur le bail (une correction faite
      // après la création de la tâche y est visible) et proposition
      // recalculée sur ce loyer avec les indices de la tâche.
      loyerActuel: ligne.loyerMensuel,
      loyerPropose:
        ligne.loyerMensuel === null
          ? null
          : calculerRevisionLoyer(ligne.loyerMensuel, indiceReferenceValeur, indicePrecedentValeur)
    };
  }

  /**
   * Action dédiée, pas `marquerFait` seul : le montant proposé par le job
   * doit pouvoir être ajusté avant application, jamais appliqué
   * automatiquement (Module Tâches, Étape 5, docs/backlog.md). Crée
   * l'historique (revision_loyer), met à jour le loyer courant du bail,
   * résout la notification à partir du vrai modèle de courrier, et passe
   * la tâche à `en_cours` — jamais `fait` directement, l'envoi Gmail restant
   * hors périmètre de cette étape. Lot B3 : date de la demande, refus et
   * date d'effet, voir docs/data-dictionary.md, « Révision de loyer ».
   */
  async appliquerRevision(id: string, nouveauLoyerValide: string, dateDemande: string = dateDuJourParis()) {
    // Contrôle d'appartenance AVANT toute résolution de bail/notification
    // (Priorité 1, Catégorie C, chantier scoping multi-organisation,
    // 2026-09-18) : sans lui, cette méthode réécrivait le loyer réel d'un
    // bail étranger et fabriquait un historique de révision falsifié pour
    // n'importe quel id de tâche fourni.
    const tacheRow = await this.resoudreTacheAvecAppartenance(id);
    if (tacheRow.type !== "revision_loyer") {
      throw new BadRequestException("Cette action n'est disponible que pour une tâche de type 'revision_loyer'.");
    }
    if (tacheRow.statut !== "a_faire") {
      throw new BadRequestException(`Cette révision ne peut plus être appliquée (statut actuel : '${tacheRow.statut}').`);
    }
    if (!tacheRow.bailId || !tacheRow.dateEcheance) {
      throw new BadRequestException("Tâche de révision incomplète (bailId ou dateEcheance manquant).");
    }
    const metadataRevision = this.extraireMetadataRevision(tacheRow.metadata);
    const tacheRevision = { ...tacheRow, bailId: tacheRow.bailId, dateEcheance: tacheRow.dateEcheance };

    // Décision 1 de 16 h 40 : le maximum est recalculé sur le loyer
    // ACTUEL du bail, lu puis réécrit dans une même transaction qui
    // verrouille le bail et la tâche (une correction ou une seconde
    // application concurrentes attendent). Un refus ou un modèle de
    // courrier absent n'écrit plus rien.
    return this.db.transaction((transaction) =>
      this.appliquerRevisionVerrouillee(
        transaction as unknown as Database,
        tacheRevision,
        metadataRevision,
        nouveauLoyerValide,
        dateDemande
      )
    );
  }

  private async appliquerRevisionVerrouillee(
    tx: Database,
    tacheRow: TacheRow & { bailId: string; dateEcheance: string },
    metadataRevision: ReturnType<TachesService["extraireMetadataRevision"]>,
    nouveauLoyerValide: string,
    dateDemande: string
  ) {
    const id = tacheRow.id;
    const bailId = tacheRow.bailId;
    const dateConvenue = tacheRow.dateEcheance;
    const { trimestreReference, anneeReference, indiceReferenceValeur, indicePrecedentValeur } = metadataRevision;
    const [tacheVerrouillee] = await tx.select({ statut: tache.statut }).from(tache).where(eq(tache.id, id)).limit(1).for("update");
    if (tacheVerrouillee?.statut !== "a_faire") {
      throw new BadRequestException(
        `Cette révision ne peut plus être appliquée (statut actuel : '${tacheVerrouillee?.statut ?? "inconnu"}').`
      );
    }
    const [bail] = await tx.select().from(baux).where(eq(baux.id, bailId)).limit(1).for("update");
    if (!bail || !bail.loyerMensuel) {
      throw new NotFoundException("Bail introuvable ou sans loyer mensuel renseigné.");
    }
    const [appartement] = await tx
      .select()
      .from(appartements)
      .where(eq(appartements.id, bail.appartementId))
      .limit(1);
    if (!appartement) {
      throw new NotFoundException("Appartement introuvable");
    }

    // Lot B3 (décisions de Jimmy du 2026-12-11 10 h 47). La date convenue
    // (anniversaire) reste la date d'échéance de la tâche.
    if (dateDemande > dateDuJourParis()) {
      throw new BadRequestException(MESSAGE_DEMANDE_REVISION_FUTURE);
    }
    // Décision 2 de 11 h 42 : borne basse, la date de début du bail.
    const refusAvantDebut = messageRefusDemandeAvantDebutBail(bail.dateDebut, dateDemande);
    if (refusAvantDebut) {
      throw new BadRequestException(refusAvantDebut);
    }
    // Décision 6 (art. 17-1 III) : logement classé F ou G → refus.
    if (revisionInterditeParDpe(appartement.classeDpe)) {
      throw new ConflictException(MESSAGE_REVISION_INTERDITE_DPE);
    }
    // Décision 3 (art. 17-1 I al. 3, art. 7-1 al. 2) : refus si la demande
    // est postérieure à la limite d'un an.
    const refusTardif = messageRefusRevisionTardive(bail.dateDebut, dateConvenue, dateDemande);
    if (refusTardif) {
      throw new ConflictException(refusTardif);
    }
    // Lot B4, décision 2 de 16 h 40 : une seule indexation par période
    // (révision faite hors Briky, autre tâche appliquée ou faite).
    const traitement = await traitementPeriodeRevision(tx, {
      bailId: bail.id,
      dateDebutBail: bail.dateDebut,
      dateConvenue,
      tacheExclueId: tacheRow.id
    });
    if (traitement) {
      throw new ConflictException(messageRefusPeriodeDejaTraitee(dateConvenue, traitement.dateEffet));
    }
    // Décision 5 : refus si une révision plus récente est déjà appliquée
    // (effet après la date convenue de cette tâche). Une révision de
    // l'année précédente demandée tard a un effet au plus tard à cette
    // date convenue (limite d'un an), donc ne bloque jamais. Lot B4 :
    // seules les indexations comptent, jamais une correction de loyer.
    const [plusRecente] = await tx
      .select({ dateEffet: revisionLoyer.dateEffet })
      .from(revisionLoyer)
      .where(
        and(
          eq(revisionLoyer.bailId, bail.id),
          eq(revisionLoyer.nature, "indexation"),
          // Mineur 5 de la seconde relecture B4 (défaut R3) : une ligne
          // archivée ne compte plus.
          isNull(revisionLoyer.archivedAt),
          gt(revisionLoyer.dateEffet, dateConvenue)
        )
      )
      .orderBy(desc(revisionLoyer.dateEffet))
      .limit(1);
    if (plusRecente) {
      throw new ConflictException(messageRefusRevisionPlusRecente(plusRecente.dateEffet));
    }

    // Décision 2 (art. 17-1 I al. 4, « prend effet à compter de sa
    // demande ») : pas d'effet rétroactif.
    const dateEffet = dateEffetRevision(dateConvenue, dateDemande);
    const loyerAvant = bail.loyerMensuel;

    // Décision 1 de 16 h 40 : maximum recalculé sur le loyer actuel du
    // bail et les indices de la tâche (art. 17-1 I, al. 2) ; un montant
    // inférieur reste permis.
    const maximum = calculerRevisionLoyer(loyerAvant, indiceReferenceValeur, indicePrecedentValeur);
    if (montantEnCentimes(nouveauLoyerValide) > montantEnCentimes(maximum)) {
      throw new ConflictException(messageRefusLoyerAuDelaDuMaximum(nouveauLoyerValide, maximum, loyerAvant));
    }

    // Historique complet : jamais de update() prévu sur revision_loyer,
    // une révision appliquée est un fait historique (docs/data-dictionary.md).
    await tx.insert(revisionLoyer).values({
      updatedBy: this.requestContext.getUtilisateurId(),
      bailId: bail.id,
      tacheId: tacheRow.id,
      nature: "indexation",
      dateEffet,
      loyerAvant,
      loyerApres: nouveauLoyerValide,
      trimestreReference,
      anneeReference,
      indiceReferenceValeur,
      indicePrecedentValeur,
      organisationId: tacheRow.organisationId
    });

    await mettreAJourAvecAudit(
      tx,
      baux,
      bail.id,
      { loyerMensuel: nouveauLoyerValide },
      this.requestContext.getUtilisateurId()
    );

    // Même fonction que la régénération après « Corriger le loyer »
    // (décision de 17 h 40) : un seul gabarit, un seul jeu de variables.
    const courrier = await preparerCourrierRevision(tx, {
      bailId: bail.id,
      appartementId: appartement.id,
      loyerAvant,
      loyerApres: nouveauLoyerValide,
      dateEffet
    });
    if (!courrier) {
      throw new NotFoundException(
        `Modèle de courrier '${CODE_MODELE_REVISION_LOYER}' introuvable — lancer seed:modele-revision-loyer.`
      );
    }
    const { objet, corps } = courrier;

    const metadataExistant = (tacheRow.metadata ?? {}) as Record<string, unknown>;
    // 'en_cours' signifie "appliqué financièrement, notification en
    // attente" — c'est envoyerNotification() qui fait passer la tâche à
    // 'fait', une fois l'email réellement envoyé (Module Tâches, Étape 3,
    // 2026-09-01 : ce n'est plus bloqué sur la vérification Google OAuth).
    const [tacheMiseAJour] = await mettreAJourAvecAudit(
      tx,
      tache,
      id,
      {
        statut: "en_cours",
        // notificationLoyerApres : montant annoncé par le courrier, mis à
        // jour avec lui par corrigerLoyer (avertissement « déjà envoyé avec
        // X € » une fois la tâche faite).
        metadata: {
          ...metadataExistant,
          notificationObjet: objet,
          notificationCorps: corps,
          notificationLoyerApres: nouveauLoyerValide
        }
      },
      this.requestContext.getUtilisateurId()
    );
    if (!tacheMiseAJour) {
      throw new NotFoundException("Tâche introuvable");
    }
    return this.versDto(tacheMiseAJour as TacheRow);
  }

  /**
   * Action générique (Module Tâches, Étape 3 — intégration Gmail,
   * 2026-09-01 ; unifiée vers la boîte mail dédiée — Module Messagerie,
   * 2026-09-16, décision actée avec Jimmy) : envoie la notification déjà
   * résolue en amont (`metadata.notificationObjet`/`notificationCorps` —
   * impaye, entretien_equipement, document_expire, quittance_mensuelle à
   * la génération ; revision_loyer une fois `appliquerRevision` passée ;
   * sinistre_stagnation vers le contact assureur) via SmtpEnvoiService,
   * puis marque la tâche `fait`. Ne tente jamais rien si le destinataire
   * ne peut pas être résolu (locataireId/sinistreId absent, ou email
   * manquant) — message clair, jamais un envoi à une adresse devinée. Si
   * l'envoi échoue (boîte mail dédiée non configurée, erreur SMTP),
   * l'exception de SmtpEnvoiService remonte telle quelle et la tâche
   * reste dans son statut actuel — jamais `fait` sur un envoi qui a
   * échoué (l'update de statut n'est atteint qu'après un envoi réussi).
   */
  async envoyerNotification(id: string) {
    // Contrôle d'appartenance AVANT toute résolution de destinataire,
    // toute génération de document et tout envoi réel (Priorité 1,
    // Catégorie C, chantier scoping multi-organisation, 2026-09-18) :
    // sans lui, un id de tâche d'une autre organisation menait à un envoi
    // d'email réel (visible du destinataire, journalisé chez le
    // fournisseur SMTP), pièce jointe financière étrangère comprise.
    const tacheLue = await this.resoudreTacheAvecAppartenance(id);
    exigerTacheEnvoyable(tacheLue.statut);
    exigerPasDejaEnvoye(tacheLue.metadata);

    // Défaut R2 de l'audit du 2026-12-14 : la tâche est verrouillée (FOR
    // UPDATE) pendant tout l'envoi ; statut et courrier sont relus sous ce
    // verrou, l'e-mail part, puis la tâche passe à « fait » dans la même
    // transaction. « Corriger le loyer » (BauxService.corrigerLoyer)
    // verrouille les mêmes tâches avant de réécrire le courrier : une
    // correction pendant un envoi attend sa fin et voit la tâche « fait »
    // (avertissement « déjà envoyé ») ; un envoi pendant une correction
    // attend et envoie le courrier corrigé. Deux envois simultanés : le
    // second attend, relit « fait » et est refusé — un seul e-mail.
    //
    // Décision 20 du 2026-12-17 : si l'e-mail est parti et que la
    // transaction échoue ensuite (base coupée avant la validation), la
    // tâche reste dans son statut ; `metadata.envoyeLe` est alors écrit
    // HORS de la transaction et l'erreur journalisée. Tout nouvel envoi de
    // cette tâche est ensuite refusé (409, exigerPasDejaEnvoye) : un
    // second clic ne renvoie jamais l'e-mail.
    //
    // La transaction peut échouer PENDANT l'appel SMTP (connexion coupée :
    // la promesse de la transaction est rejetée sans attendre la fin du
    // traitement). Le catch attend donc l'issue réelle de l'envoi avant de
    // décider, et marque la transaction abandonnée : le traitement en
    // cours ne touche plus à la base après l'envoi.
    const suivi: SuiviEnvoi = { envoi: null, transactionAbandonnee: false };
    try {
      return await this.db.transaction(async (tx) => {
        const [tacheRow] = await tx.select().from(tache).where(eq(tache.id, id)).limit(1).for("update");
        if (!tacheRow) {
          throw new NotFoundException("Tâche introuvable");
        }
        exigerTacheEnvoyable(tacheRow.statut);
        exigerPasDejaEnvoye(tacheRow.metadata);
        return this.envoyerNotificationVerrouillee(tx as unknown as Database, tacheRow, suivi);
      });
    } catch (erreur) {
      suivi.transactionAbandonnee = true;
      const envoyeLe = suivi.envoi ? await suivi.envoi : null;
      if (envoyeLe !== null) {
        await this.noterEnvoiApresEchec(id, envoyeLe, erreur);
      }
      throw erreur;
    }
  }

  /**
   * Décision 20 : l'e-mail est parti, la transaction a échoué. Écrit
   * `metadata.envoyeLe` hors de la transaction (fusion JSONB : le reste
   * des métadonnées, courrier compris, est gardé). Si cette écriture
   * échoue aussi, les deux erreurs sont journalisées ; l'erreur d'origine
   * est relancée par l'appelant dans tous les cas.
   */
  private async noterEnvoiApresEchec(id: string, envoyeLe: string, erreurTransaction: unknown): Promise<void> {
    this.logger.error(
      `Tâche ${id} : e-mail envoyé le ${envoyeLe}, mais la transaction a échoué ensuite ; la tâche n'est pas passée à « fait ». ${decrireErreur(erreurTransaction)}`
    );
    try {
      await mettreAJourAvecAudit(
        this.db,
        tache,
        id,
        { metadata: sql`coalesce(${tache.metadata}, '{}'::jsonb) || jsonb_build_object('envoyeLe', ${envoyeLe}::text)` },
        this.requestContext.getUtilisateurId()
      );
    } catch (erreurEcriture) {
      this.logger.error(
        `Tâche ${id} : la date d'envoi (${envoyeLe}) n'a pas pu être enregistrée non plus ; un nouvel envoi ne sera pas bloqué. Erreur de la transaction : ${decrireErreur(erreurTransaction)} Erreur de l'écriture de envoyeLe : ${decrireErreur(erreurEcriture)}`
      );
    }
  }

  // Toutes les lectures passent par `tx` (décision 32) : une seconde
  // connexion attendrait indéfiniment si elles étaient toutes prises par
  // des envois en cours. Seules les traces (audit, message envoyé) restent
  // écrites hors de la transaction, pour survivre à son annulation.
  private async envoyerNotificationVerrouillee(tx: Database, tacheRow: TacheRow, suivi: SuiviEnvoi) {
    const id = tacheRow.id;
    const { notificationObjet, notificationCorps } = this.extraireMetadataNotificationEnvoi(tacheRow.metadata);

    // sinistre_stagnation : le destinataire est le contact assureur du
    // sinistre, jamais un locataire — résolution séparée (Module Suivi
    // sinistre et assurance, 2026-09-16). Tous les autres types restent
    // tenant-centric (locataireId -> locataires.email), inchangé.
    const { email: destinataireEmail, classification } =
      tacheRow.type === "sinistre_stagnation"
        ? await this.resoudreEmailAssureur(tacheRow.sinistreId, tx)
        : await this.resoudreEmailLocataire(tacheRow.locataireId, tx);

    let pieceJointe: PieceJointeEmail | undefined;
    if (tacheRow.type === "quittance_mensuelle") {
      if (!tacheRow.paiementId) {
        throw new BadRequestException("Tâche de quittance incomplète (paiementId manquant).");
      }
      const contenu = await this.quittanceDocumentDocxService.genererDocumentQuittanceDocx(tacheRow.paiementId, tx);
      pieceJointe = { nomFichier: `quittance-${tacheRow.paiementId}.docx`, contenu, mimeType: MIME_DOCX };
    }

    // classification transmise explicitement (identité déjà résolue
    // ci-dessus par locataireId/contactAssureurId) — jamais laissée à une
    // résolution a posteriori par adresse email, qui n'offre aucune
    // garantie de classer correctement (bug découvert en usage réel,
    // 2026-09-16 : un envoi resté 'non_classe' malgré un email correct sur
    // le profil du locataire). Même discipline que le sélecteur manuel de
    // destinataire du Carnet de contacts.
    const envoi = this.smtpEnvoiService.envoyerEmail(
      tacheRow.organisationId,
      destinataireEmail,
      notificationObjet,
      notificationCorps,
      pieceJointe,
      classification,
      tx
    );
    // Décision 20 : instant de l'envoi réussi (null si l'envoi échoue),
    // lu par envoyerNotification si la transaction échoue.
    suivi.envoi = envoi.then(
      () => new Date().toISOString(),
      () => null
    );
    await envoi;
    if (suivi.transactionAbandonnee) {
      // Transaction déjà rejetée (connexion perdue pendant l'envoi) :
      // aucune requête de plus sur sa connexion.
      throw new Error("Transaction interrompue pendant l'envoi de l'e-mail.");
    }

    // Même transaction que la relecture sous verrou. Si elle échoue APRÈS
    // l'envoi (cas rare : coupure de la base entre les deux), l'e-mail est
    // parti mais la tâche reste dans son statut : `metadata.envoyeLe` est
    // alors écrit hors transaction (décision 20, noterEnvoiApresEchec).
    const [tacheMiseAJour] = await mettreAJourAvecAudit(
      tx,
      tache,
      id,
      { statut: "fait", dateCompletion: new Date() },
      this.requestContext.getUtilisateurId()
    );
    if (!tacheMiseAJour) {
      throw new NotFoundException("Tâche introuvable");
    }
    return this.versDto(tacheMiseAJour as TacheRow);
  }

  private async resoudreEmailLocataire(
    locataireId: string | null,
    tx: Database
  ): Promise<{ email: string; classification: ResultatClassification }> {
    if (!locataireId) {
      throw new BadRequestException("Aucun destinataire résolu pour cette tâche (aucun titulaire actif sur le bail).");
    }
    const [locataireDestinataire] = await tx
      .select({ email: locataires.email })
      .from(locataires)
      .where(eq(locataires.id, locataireId))
      .limit(1);
    if (!locataireDestinataire || !locataireDestinataire.email) {
      throw new BadRequestException("Le locataire destinataire n'a pas d'adresse email renseignée.");
    }
    return { email: locataireDestinataire.email, classification: { type: "locataire", id: locataireId } };
  }

  private async resoudreEmailAssureur(
    sinistreId: string | null,
    tx: Database
  ): Promise<{ email: string; classification: ResultatClassification }> {
    if (!sinistreId) {
      throw new BadRequestException("Aucun destinataire résolu pour cette tâche (sinistreId manquant).");
    }
    const [sinistreRow] = await tx
      .select({ contactAssureurId: sinistre.contactAssureurId })
      .from(sinistre)
      .where(eq(sinistre.id, sinistreId))
      .limit(1);
    if (!sinistreRow?.contactAssureurId) {
      throw new BadRequestException("Aucun contact assureur renseigné sur ce sinistre.");
    }
    const [contactDestinataire] = await tx
      .select({ email: contact.email })
      .from(contact)
      .where(eq(contact.id, sinistreRow.contactAssureurId))
      .limit(1);
    if (!contactDestinataire || !contactDestinataire.email) {
      throw new BadRequestException("Le contact assureur n'a pas d'adresse email renseignée.");
    }
    return { email: contactDestinataire.email, classification: { type: "contact", id: sinistreRow.contactAssureurId } };
  }

  private extraireMetadataNotificationEnvoi(metadata: unknown): { notificationObjet: string; notificationCorps: string } {
    if (typeof metadata !== "object" || metadata === null) {
      throw new BadRequestException("Aucune notification résolue pour cette tâche.");
    }
    const m = metadata as Record<string, unknown>;
    if (typeof m.notificationObjet !== "string" || typeof m.notificationCorps !== "string") {
      throw new BadRequestException(
        m.notificationIndisponible
          ? `Notification indisponible : ${typeof m.motifNotificationIndisponible === "string" ? m.motifNotificationIndisponible : "raison inconnue"}.`
          : "Aucune notification résolue pour cette tâche."
      );
    }
    return { notificationObjet: m.notificationObjet, notificationCorps: m.notificationCorps };
  }

  private extraireMetadataRevision(metadata: unknown): {
    trimestreReference: number;
    anneeReference: number;
    indiceReferenceValeur: string;
    indicePrecedentValeur: string;
  } {
    if (typeof metadata !== "object" || metadata === null) {
      throw new BadRequestException("Métadonnées de la tâche de révision manquantes ou invalides.");
    }
    const m = metadata as Record<string, unknown>;
    if (
      typeof m.trimestreReference !== "number" ||
      typeof m.anneeReference !== "number" ||
      typeof m.indiceReferenceValeur !== "string" ||
      typeof m.indicePrecedentValeur !== "string"
    ) {
      throw new BadRequestException("Métadonnées de la tâche de révision incomplètes.");
    }
    return {
      trimestreReference: m.trimestreReference,
      anneeReference: m.anneeReference,
      indiceReferenceValeur: m.indiceReferenceValeur,
      indicePrecedentValeur: m.indicePrecedentValeur
    };
  }

  // Contrôle d'appartenance partagé (Sous-commit 5a pour findById(),
  // étendu en Priorité 1/Catégorie C à appliquerRevision()/
  // envoyerNotification() — 2026-09-18 ; puis en Priorité 3a à
  // changerStatut(), donc marquerFait()/marquerAnnulee() — 2026-09-19) :
  // même message que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP). Renvoie la ligne brute (pas
  // le DTO) : les appelants ci-dessus ont besoin des colonnes internes
  // (metadata, bailId, sinistreId, paiementId, locataireId), pas de la
  // projection publique.
  private async resoudreTacheAvecAppartenance(id: string): Promise<TacheRow> {
    const [ligne] = await this.db.select().from(tache).where(eq(tache.id, id)).limit(1);
    const organisationId = this.requestContext.getOrganisationId();
    if (!ligne || (organisationId && ligne.organisationId !== organisationId)) {
      throw new NotFoundException("Tâche introuvable");
    }
    return ligne;
  }

  private async changerStatut(id: string, statut: "fait" | "annulee", dateCompletion: Date | null) {
    // Contrôle d'appartenance AVANT toute écriture (Priorité 3a, Catégorie C,
    // chantier scoping multi-organisation, 2026-09-19) : partagé avec
    // findById()/appliquerRevision()/envoyerNotification() ci-dessus.
    await this.resoudreTacheAvecAppartenance(id);

    const [ligne] = await mettreAJourAvecAudit(
      this.db,
      tache,
      id,
      { statut, dateCompletion },
      this.requestContext.getUtilisateurId()
    );
    if (!ligne) {
      throw new NotFoundException("Tâche introuvable");
    }
    return this.versDto(ligne as TacheRow);
  }

  private versDto(ligne: TacheRow) {
    return {
      id: ligne.id,
      createdAt: ligne.createdAt,
      updatedAt: ligne.updatedAt,
      updatedBy: ligne.updatedBy,
      version: ligne.version,
      archivedAt: ligne.archivedAt,
      type: ligne.type,
      statut: ligne.statut,
      origine: ligne.origine,
      alerteSourceId: ligne.alerteSourceId,
      bailId: ligne.bailId,
      appartementId: ligne.appartementId,
      bienId: ligne.bienId,
      locataireId: ligne.locataireId,
      paiementId: ligne.paiementId,
      sinistreId: ligne.sinistreId,
      dateEcheance: ligne.dateEcheance,
      dateCompletion: ligne.dateCompletion,
      periodeRecurrence: ligne.periodeRecurrence,
      notes: ligne.notes,
      metadata: ligne.metadata,
      organisationId: ligne.organisationId
    };
  }
}

// Seule une tâche « à faire » ou « en cours » s'envoie ; contrôlé avant le
// verrou (réponse rapide) puis relu sous le verrou (défaut R2).
/** Décision 20 : e-mail déjà parti (transaction échouée ensuite) → 409. */
function exigerPasDejaEnvoye(metadata: unknown): void {
  const envoyeLe = (metadata as Record<string, unknown> | null)?.["envoyeLe"];
  if (typeof envoyeLe === "string" && envoyeLe !== "") {
    throw new ConflictException(messageCourrierDejaEnvoyeVerifierBoite(envoyeLe));
  }
}

function decrireErreur(erreur: unknown): string {
  return erreur instanceof Error ? `${erreur.name} : ${erreur.message}` : String(erreur);
}

function exigerTacheEnvoyable(statut: TacheRow["statut"]): void {
  if (statut !== "a_faire" && statut !== "en_cours") {
    throw new BadRequestException(`Cette tâche ne peut plus être envoyée (statut actuel : '${statut}').`);
  }
}
