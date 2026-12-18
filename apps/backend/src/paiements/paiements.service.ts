import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  calculerMontantRecuTotal,
  calculerStatutPaiement,
  candidatsAvecVersementSimilaire,
  candidatsAvecVersementSurAutreEcheance,
  centimesVersMontant,
  datesRapprochementAnterieur,
  detaillerLoyerCharges,
  echeanceLoyerPrevue,
  provisionsEnVigueur,
  montantEnCentimes,
  parserReleveCsv,
  proposerRapprochements,
  RefusDetailLoyer,
  type DecompositionEcheanceEntree,
  type DetailLoyerCharges,
  type LigneReleveCsvAvecId,
  type PaiementARapprocher
} from "core";
import {
  appartements,
  bailLocataires,
  baux,
  bien,
  locataires,
  paiements,
  remboursements,
  revisionLoyer,
  correctionProvisions,
  versements,
  type Database
} from "db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service";
import { dateDuJourParis } from "../common/date-paris";
import { archiverFiche, exigerNonArchiveePourArchiver, exigerNonArchiveePourModifier, modifierFiche } from "../common/fiche-archivee";
import { exigerRembourseBailCouvert } from "../common/plafond-rembourse-bail";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import type { CompleterDetailDto } from "./dto/completer-detail.dto";
import type { CreatePaiementDto } from "./dto/create-paiement.dto";
import type { RapprocherCsvDto } from "./dto/rapprocher-csv.dto";
import type { UpdatePaiementDto } from "./dto/update-paiement.dto";

type PaiementRow = typeof paiements.$inferSelect;

@Injectable()
export class PaiementsService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly requestContext: RequestContextService,
    private readonly auditService: AuditService
  ) {}

  async create(dto: CreatePaiementDto) {
    await this.verifierAppartenanceBail(dto.bailId);
    if (dto.charges !== undefined && dto.type !== "loyer") {
      throw new BadRequestException("« dont charges » ne concerne qu'une échéance de loyer.");
    }
    // Détail loyer / charges (décision 41 du 2026-12-17), imprimé par la
    // quittance. Absent : les deux colonnes restent vides, comme avant.
    const detail = dto.charges !== undefined ? detaillerOuRefuser(dto.montant, dto.charges) : {};

    const [paiement] = await this.db
      .insert(paiements)
      .values({
        updatedBy: this.requestContext.getUtilisateurId(),
        bailId: dto.bailId,
        type: dto.type,
        montant: dto.montant,
        dateEcheance: dto.dateEcheance,
        ...detail
      })
      .returning();
    if (!paiement) {
      throw new Error("Échec de la création du paiement");
    }
    return this.versDto(paiement);
  }

  // Échéance de loyer que le bail prévoit pour le mois de `date` (règle
  // pure : echeanceLoyerPrevue, packages/core) ; `prevu` null quand le bail
  // n'en prévoit aucune. Lecture seule. Indexations seulement, comme la
  // sortie du locataire : une correction de loyer n'est pas un changement
  // daté.
  async loyerPrevu(bailId: string, date: string): Promise<{ prevu: DecompositionEcheanceEntree | null }> {
    await this.verifierAppartenanceBail(bailId);
    const [bail] = await this.db
      .select({
        statut: baux.statut,
        loyerMensuel: baux.loyerMensuel,
        provisionsCharges: baux.provisionsCharges,
        dateDebut: baux.dateDebut,
        dateFin: baux.dateFin
      })
      .from(baux)
      .where(eq(baux.id, bailId))
      .limit(1);
    if (!bail) {
      throw new NotFoundException("Bail introuvable");
    }
    const revisions = await this.db
      .select({
        dateEffet: revisionLoyer.dateEffet,
        loyerAvant: revisionLoyer.loyerAvant,
        archivedAt: revisionLoyer.archivedAt
      })
      .from(revisionLoyer)
      .where(and(eq(revisionLoyer.bailId, bailId), eq(revisionLoyer.nature, "indexation")));
    // Lot 5, D2 : provisions en vigueur à la date (historique de
    // « Corriger les provisions »), et non plus seulement les actuelles.
    const corrections = await this.db
      .select({
        dateEffet: correctionProvisions.dateEffet,
        provisionsAvant: correctionProvisions.provisionsAvant,
        archivedAt: correctionProvisions.archivedAt,
        id: correctionProvisions.id
      })
      .from(correctionProvisions)
      .where(eq(correctionProvisions.bailId, bailId));
    const provisionsCharges = provisionsEnVigueur(
      date,
      bail.provisionsCharges,
      corrections.map((c) => ({
        dateEffet: c.dateEffet,
        provisionsAvant: c.provisionsAvant,
        archivee: c.archivedAt !== null,
        id: c.id
      }))
    );
    return { prevu: echeanceLoyerPrevue({ ...bail, provisionsCharges }, date, revisions) };
  }

  // Contrôle d'appartenance sur dto.bailId (Priorité E3, chantier scoping
  // multi-organisation, Catégorie E, 2026-09-19) : create() ne vérifiait
  // jusqu'ici ni l'existence ni l'appartenance — sans colonne
  // organisationId propre sur paiements, un bailId d'une autre organisation
  // faisait apparaître le paiement créé (montant, échéance) directement
  // dans les finances de l'organisation propriétaire réelle du bail. Même
  // chaîne de jointure que findAll() ci-dessous. Skip si organisationId
  // absent (hors contexte HTTP). Même message "Bail introuvable" pour id
  // inexistant et id d'une autre organisation.
  private async verifierAppartenanceBail(bailId: string): Promise<void> {
    const organisationId = this.requestContext.getOrganisationId();
    if (!organisationId) {
      return;
    }
    const [ligne] = await this.db
      .select({ id: baux.id })
      .from(baux)
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(and(eq(baux.id, bailId), eq(bien.organisationId, organisationId)))
      .limit(1);
    if (!ligne) {
      throw new NotFoundException("Bail introuvable");
    }
  }

  // paiements n'a pas de colonne organisationId directe : le scoping passe
  // par une triple jointure paiements -> baux -> appartements -> bien
  // (bien.organisationId), même profondeur que BailLocatairesService.
  async findAll(bailId?: string) {
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const conditions = [
        eq(bien.organisationId, organisationId),
        ...(bailId ? [eq(paiements.bailId, bailId)] : [])
      ];
      const rows = await this.db
        .select({ paiement: paiements })
        .from(paiements)
        .innerJoin(baux, eq(baux.id, paiements.bailId))
        .innerJoin(appartements, eq(appartements.id, baux.appartementId))
        .innerJoin(bien, eq(bien.id, appartements.bienId))
        .where(and(...conditions));
      return rows.map((row) => this.versDto(row.paiement));
    }
    const lignes = bailId
      ? await this.db.select().from(paiements).where(eq(paiements.bailId, bailId))
      : await this.db.select().from(paiements);
    return lignes.map((paiement) => this.versDto(paiement));
  }

  // Contrôle d'appartenance (Sous-commit 5c, chantier scoping
  // multi-organisation, 2026-09-18) : paiements n'a pas de colonne
  // organisationId directe (voir findAll() ci-dessus), le contrôle passe
  // par une triple jointure baux -> appartements -> bien. Même message
  // que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP).
  async findById(id: string) {
    const paiement = await this.resoudrePaiementAvecAppartenance(id);
    return this.versDto(paiement);
  }

  // Ne touche jamais aux versements (voir VersementsService), mais si
  // `montant` (dû) change, le statut doit être recalculé contre le montant
  // déjà reçu — jamais laissé périmé.
  async update(id: string, dto: UpdatePaiementDto) {
    // Contrôle d'appartenance AVANT toute lecture/écriture (Priorité 3b,
    // Catégorie C, chantier scoping multi-organisation, 2026-09-19).
    const lu = await this.resoudrePaiementAvecAppartenance(id);
    // Échéance archivée : plus aucune modification (petites suites,
    // décision 4 du 2026-11-22) ; condition répétée dans l'UPDATE
    // (modifierFiche) contre un archivage concurrent.
    exigerNonArchiveePourModifier(lu);

    return this.db.transaction(async (tx) => {
      // Sous le verrou du bail (commit 3b des petites suites), que prennent
      // aussi la résiliation, le préavis, le job des échéances, l'ajout et
      // l'annulation d'un versement et la création d'un remboursement :
      // l'échéance et ses versements sont relus APRÈS que ces écritures ont
      // fini, jamais au milieu.
      const existant = await this.verrouillerBailEtRelireEcheance(tx, lu);
      exigerNonArchiveePourModifier(existant);

      const nouveauMontant = dto.montant ?? existant.montant;
      const versementsActifs = await tx
        .select()
        .from(versements)
        .where(and(eq(versements.paiementId, id), isNull(versements.archivedAt)));
      const montantRecu = calculerMontantRecuTotal(versementsActifs);
      const statutRecalcule = calculerStatutPaiement(nouveauMontant, montantRecu);

      // loyerHorsCharges/charges (Module Tâches, Étape 4 — quittance
      // mensuelle) sont FIGÉS à la génération de l'échéance et garantis égaux
      // à montant à ce moment-là (loyerHorsCharges + charges = montant, voir
      // AlertesJobService.genererEcheancesRecurrentes). Si montant change
      // ensuite, cet invariant casserait silencieusement — une quittance
      // générée après coup afficherait le montant figé PÉRIMÉ, pas le
      // montant corrigé (revue financial-logic-reviewer, 2026-08-31).
      // Invalidés explicitement plutôt que laissés périmés :
      // validerCompletudeGenerationQuittance (packages/core) bloque alors la
      // génération jusqu'à ce que l'échéance soit reconciliée, plutôt que de
      // deviner ou d'imprimer une valeur fausse.
      const montantModifie = dto.montant !== undefined && dto.montant !== existant.montant;
      const echeanceEtaitFigee = existant.loyerHorsCharges !== null || existant.charges !== null;

      const paiement = await modifierFiche(
        tx,
        paiements,
        id,
        {
          type: dto.type,
          montant: dto.montant,
          dateEcheance: dto.dateEcheance,
          statut: statutRecalcule,
          ...(montantModifie && echeanceEtaitFigee ? { loyerHorsCharges: null, charges: null } : {})
        },
        this.requestContext.getUtilisateurId(),
        "Paiement introuvable"
      );
      return this.versDto(paiement as PaiementRow);
    });
  }

  // « Compléter loyer / charges » (décision 41 du 2026-12-17) : renseigne le
  // détail d'une échéance de loyer qui ne l'a pas (saisie à la main avant
  // « dont charges », antérieure au 2026-08-31…). Le total, le statut et les
  // versements ne changent jamais ; un détail déjà renseigné ne se modifie
  // pas par ce chemin. Bail résilié ou archivé accepté : sa dernière
  // quittance peut rester à faire.
  async completerDetail(id: string, dto: CompleterDetailDto) {
    const lu = await this.resoudrePaiementAvecAppartenance(id);
    exigerDetailACompleter(lu);

    return this.db.transaction(async (tx) => {
      // Sous le verrou du bail, comme update() : deux compléments simultanés
      // ne réussissent pas tous les deux, et le total lu est le bon.
      const existant = await this.verrouillerBailEtRelireEcheance(tx, lu);
      exigerDetailACompleter(existant);
      const detail = detaillerOuRefuser(existant.montant, dto.charges);
      const utilisateurId = this.requestContext.getUtilisateurId();

      const paiement = await modifierFiche(tx, paiements, id, { ...detail }, utilisateurId, "Paiement introuvable");
      await this.auditService.logModification(
        {
          entiteType: "paiements",
          entiteId: id,
          utilisateurId,
          donneesAvant: { loyerHorsCharges: existant.loyerHorsCharges, charges: existant.charges },
          donneesApres: { action: "completer_detail_loyer", montant: existant.montant, ...detail }
        },
        tx
      );
      return this.versDto(paiement as PaiementRow);
    });
  }

  // Cascade vers les versements actifs (docs/data-dictionary.md) : un
  // paiement archivé ne doit jamais laisser des versements "actifs"
  // visibles ailleurs, sans jamais les supprimer physiquement.
  async archive(id: string) {
    // Contrôle d'appartenance AVANT l'ouverture de la transaction (Priorité
    // 3b, Catégorie C, chantier scoping multi-organisation, 2026-09-19) :
    // avant toute lecture, avant la cascade d'archivage des versements
    // actifs, avant l'archivage du paiement lui-même.
    const lu = await this.resoudrePaiementAvecAppartenance(id);
    exigerNonArchiveePourArchiver(lu);

    return this.db.transaction(async (tx) => {
      const utilisateurId = this.requestContext.getUtilisateurId();

      // Sous le verrou du bail, comme la résiliation et le préavis (commit
      // 3b des petites suites) : si une résiliation vient d'archiver cette
      // échéance, elle est relue archivée ici → 409 « Déjà archivé le … ».
      exigerNonArchiveePourArchiver(await this.verrouillerBailEtRelireEcheance(tx, lu));

      // Remboursements actifs liés à l'échéance (commit 5 des petites
      // suites, compléments du 2026-11-23) : la cascade ci-dessous archive
      // ses versements, ce qui laisserait « remboursé > reçu » — même règle
      // que VersementsService.annuler. Lus sous le verrou du bail, que
      // RemboursementsService.create prend aussi : un remboursement en
      // cours de création est vu. Une retenue totale (0 € remboursé) compte
      // aussi : elle disparaîtrait avec l'échéance.
      const remboursementsActifs = await tx
        .select({ montantRembourse: remboursements.montantRembourse })
        .from(remboursements)
        .where(and(eq(remboursements.paiementId, id), isNull(remboursements.archivedAt)));
      if (remboursementsActifs.length > 0) {
        throw new ConflictException(messageEcheanceRemboursee(remboursementsActifs.map((r) => r.montantRembourse)));
      }

      // Paiement d'abord, avec la condition `archived_at IS NULL` dans
      // l'UPDATE (petites suites, décision 4 du 2026-11-22) : si un autre
      // appel l'a archivé entre-temps, 409 « Déjà archivé le … » et la
      // transaction est annulée avant la cascade sur les versements.
      const paiement = await archiverFiche(tx, paiements, id, {}, utilisateurId, "Paiement introuvable");

      await tx
        .update(versements)
        .set({
          archivedAt: new Date(),
          updatedAt: new Date(),
          updatedBy: utilisateurId,
          version: sql`${versements.version} + 1`
        })
        .where(and(eq(versements.paiementId, id), isNull(versements.archivedAt)));

      // Total du bail après la cascade (décision 16 du 2026-12-17) : les
      // versements archivés ci-dessus ne comptent plus ; les remboursements
      // sans échéance liée, ou liés à une autre échéance, ne doivent pas
      // dépasser ce qui reste reçu. Refus → la transaction est annulée.
      await exigerRembourseBailCouvert(tx, lu.bailId, "Impossible d'archiver cette échéance");

      return this.versDto(paiement as PaiementRow);
    });
  }

  // Ne fait QUE proposer (packages/core, proposerRapprochements) — aucune
  // écriture. La confirmation d'un candidat ajoute un versement
  // (VersementsService.ajouter), un acte explicite distinct (voir
  // docs/data-dictionary.md, section paiements, pour la décision produit
  // sur ce point).
  async rapprocherCsv(dto: RapprocherCsvDto) {
    const lignesBrutes = parserReleveCsv(dto.contenuCsv);
    const lignes: LigneReleveCsvAvecId[] = lignesBrutes.map((ligne, index) => ({
      id: `ligne-${index}`,
      ...ligne
    }));

    // Scoping critique (chantier scoping multi-organisation, Commit 4b) :
    // sans ce filtre, une ligne de relevé bancaire d'une organisation
    // pouvait être proposée en rapprochement contre une échéance impayée
    // d'une AUTRE organisation — pas seulement une liste trop large
    // affichée, un vrai risque de mélange de données financières entre
    // organisations réelles (voir docs/data-dictionary.md pour le détail).
    const organisationId = this.requestContext.getOrganisationId();
    const conditionsCandidats = and(isNull(paiements.archivedAt), inArray(paiements.statut, ["impaye", "partiel"]));
    const paiementsCandidats: PaiementRow[] = organisationId
      ? (
          await this.db
            .select({ paiement: paiements })
            .from(paiements)
            .innerJoin(baux, eq(baux.id, paiements.bailId))
            .innerJoin(appartements, eq(appartements.id, baux.appartementId))
            .innerJoin(bien, eq(bien.id, appartements.bienId))
            .where(and(conditionsCandidats, eq(bien.organisationId, organisationId)))
        ).map((row) => row.paiement)
      : await this.db.select().from(paiements).where(conditionsCandidats);

    const bailIds = [...new Set(paiementsCandidats.map((paiement) => paiement.bailId))];
    const nomsParBail = await this.recupererNomsLocatairesParBail(bailIds);

    // Matche sur le SOLDE RESTANT (montant dû - versements actifs), pas le
    // montant total dû : un paiement déjà partiellement réglé redevient
    // proposable au rapprochement pour son solde (docs/data-dictionary.md,
    // section "versements & remboursements"). L'ambiguïté (une ligne CSV
    // correspond par coïncidence à plusieurs critères de paiements
    // différents) reste gérée par la règle déjà en place dans
    // proposerRapprochements, inchangée : tous les candidats sont
    // présentés, jamais de choix silencieux.
    const paiementIds = paiementsCandidats.map((paiement) => paiement.id);
    const versementsDesCandidats = paiementIds.length
      ? await this.db
          .select()
          .from(versements)
          .where(and(inArray(versements.paiementId, paiementIds), isNull(versements.archivedAt)))
      : [];
    const versementsParPaiement = new Map<string, typeof versementsDesCandidats>();
    for (const versement of versementsDesCandidats) {
      const liste = versementsParPaiement.get(versement.paiementId) ?? [];
      liste.push(versement);
      versementsParPaiement.set(versement.paiementId, liste);
    }

    const paiementsARapprocher: PaiementARapprocher[] = paiementsCandidats.map((paiement) => {
      const montantRecu = calculerMontantRecuTotal(versementsParPaiement.get(paiement.id) ?? []);
      const soldeRestant = centimesVersMontant(montantEnCentimes(paiement.montant) - montantEnCentimes(montantRecu));
      return {
        id: paiement.id,
        montant: soldeRestant,
        dateEcheance: paiement.dateEcheance,
        nomsLocataires: nomsParBail.get(paiement.bailId) ?? []
      };
    });

    const propositions = proposerRapprochements(lignes, paiementsARapprocher);

    // Avertissement 4.3 (décision de Jimmy du 2026-12-03, 16 h 42) : ligne
    // déjà rapprochée (versement ACTIF de l'organisation, même référence,
    // même date, même montant : datesRapprochementAnterieur, packages/core).
    // Comparaison faite ici : reference_rapprochement n'est ni exposée ni
    // synchronisée ; seule la date du rapprochement (date de Paris de sa
    // création) est renvoyée. Jamais un refus.
    const dejaRapprochees = datesRapprochementAnterieur(lignes, await this.versementsRapprochesDe(lignes, organisationId));
    // Second message de 4.3 (décisions du 2026-12-04, 08 h 40 et 09 h 15) :
    // versement ACTIF du même montant, daté à 5 jours près de la ligne
    // (fenêtre du rapprochement), déjà présent sur l'échéance candidate, sans
    // condition de libellé (versement saisi à la main compris) ; versements
    // actifs des candidats déjà lus ci-dessus.
    const versementsSimilaires = candidatsAvecVersementSimilaire(
      lignes,
      propositions,
      versementsDesCandidats.map((versement) => ({
        paiementId: versement.paiementId,
        dateVersement: versement.dateVersement,
        montant: versement.montant,
        // Décision 14 (défaut T4) : un versement venu d'une autre ligne du
        // relevé n'est pas signalé. Lue ici, jamais renvoyée.
        referenceRapprochement: versement.referenceRapprochement
      }))
    );

    // Défaut T5 de l'audit du 2026-12-14 : même contrôle sur les AUTRES
    // échéances actives du même bail (versement saisi sur le mauvais mois).
    const versementsDesBaux = bailIds.length
      ? await this.db
          .select({
            paiementId: versements.paiementId,
            bailId: paiements.bailId,
            dateEcheance: paiements.dateEcheance,
            dateVersement: versements.dateVersement,
            montant: versements.montant,
            referenceRapprochement: versements.referenceRapprochement
          })
          .from(versements)
          .innerJoin(paiements, eq(paiements.id, versements.paiementId))
          .where(and(inArray(paiements.bailId, bailIds), isNull(paiements.archivedAt), isNull(versements.archivedAt)))
      : [];
    const versementsAutresEcheances = candidatsAvecVersementSurAutreEcheance(
      lignes,
      propositions,
      new Map(paiementsCandidats.map((paiement) => [paiement.id, paiement.bailId])),
      versementsDesBaux
    );

    return {
      lignes: lignes.map((ligne) => ({ ...ligne, dejaRapprocheeLe: dejaRapprochees.get(ligne.id) ?? null })),
      propositions: propositions.map((proposition) => ({
        ...proposition,
        candidats: proposition.candidats.map((candidat) => ({
          ...candidat,
          versementSimilaireExistant: versementsSimilaires.has(`${proposition.ligneCsvId}|${candidat.paiementId}`),
          // Date d'échéance de l'autre échéance qui porte le versement, ou null.
          versementAutreEcheance: versementsAutresEcheances.get(`${proposition.ligneCsvId}|${candidat.paiementId}`) ?? null
        }))
      })),
      paiements: paiementsCandidats.map((paiement) => this.versDto(paiement))
    };
  }

  // Versements actifs portant l'un des libellés du relevé en référence,
  // limités à l'organisation courante (même jointure que les candidats ;
  // hors contexte HTTP, sans filtre, comme ci-dessus).
  private async versementsRapprochesDe(lignes: readonly LigneReleveCsvAvecId[], organisationId: string | null) {
    const libelles = [...new Set(lignes.map((ligne) => ligne.libelle.trim()).filter((libelle) => libelle !== ""))];
    if (libelles.length === 0) {
      return [];
    }
    const conditions = and(isNull(versements.archivedAt), inArray(versements.referenceRapprochement, libelles));
    const lignesLues = await this.db
      .select({
        referenceRapprochement: versements.referenceRapprochement,
        dateVersement: versements.dateVersement,
        montant: versements.montant,
        createdAt: versements.createdAt
      })
      .from(versements)
      .innerJoin(paiements, eq(paiements.id, versements.paiementId))
      .innerJoin(baux, eq(baux.id, paiements.bailId))
      .innerJoin(appartements, eq(appartements.id, baux.appartementId))
      .innerJoin(bien, eq(bien.id, appartements.bienId))
      .where(organisationId ? and(conditions, eq(bien.organisationId, organisationId)) : conditions);
    return lignesLues.map((ligne) => ({
      referenceRapprochement: ligne.referenceRapprochement ?? "",
      dateVersement: ligne.dateVersement,
      montant: ligne.montant,
      rapprocheLe: dateDuJourParis(ligne.createdAt)
    }));
  }

  private async recupererNomsLocatairesParBail(bailIds: string[]): Promise<Map<string, string[]>> {
    const resultat = new Map<string, string[]>();
    if (bailIds.length === 0) {
      return resultat;
    }

    const lignes = await this.db
      .select({
        bailId: bailLocataires.bailId,
        nom: locataires.nom,
        prenom: locataires.prenom
      })
      .from(bailLocataires)
      .innerJoin(locataires, eq(locataires.id, bailLocataires.locataireId))
      .where(and(inArray(bailLocataires.bailId, bailIds), isNull(bailLocataires.archivedAt)));

    for (const ligne of lignes) {
      const noms = resultat.get(ligne.bailId) ?? [];
      noms.push(ligne.nom, ligne.prenom);
      resultat.set(ligne.bailId, noms);
    }
    return resultat;
  }

  // Verrou de la ligne du bail (SELECT … FOR UPDATE), le même que prennent
  // la résiliation (BauxService.resilier), le préavis (PreavisService) et
  // le job des échéances, puis relecture de l'échéance sous ce verrou
  // (commit 3b des petites suites, compléments du 2026-11-22 soir). Ordre
  // des verrous identique partout (bail puis échéance) : pas d'interblocage.
  private async verrouillerBailEtRelireEcheance(
    tx: Pick<Database, "select">,
    paiement: Pick<PaiementRow, "id" | "bailId">
  ): Promise<PaiementRow> {
    await tx.select({ id: baux.id }).from(baux).where(eq(baux.id, paiement.bailId)).for("update");
    const [actuel] = await tx.select().from(paiements).where(eq(paiements.id, paiement.id)).limit(1);
    if (!actuel) {
      throw new NotFoundException("Paiement introuvable");
    }
    return actuel;
  }

  // Contrôle d'appartenance partagé (Sous-commit 5c pour findById(), étendu
  // en Priorité 3b/Catégorie C à update()/archive() — 2026-09-19) : même
  // message que "n'existe pas", aucune différence observable. Skip si
  // organisationId absent (hors contexte HTTP).
  private async resoudrePaiementAvecAppartenance(id: string): Promise<PaiementRow> {
    const [paiement] = await this.db.select().from(paiements).where(eq(paiements.id, id)).limit(1);
    if (!paiement) {
      throw new NotFoundException("Paiement introuvable");
    }
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId) {
      const [ligne] = await this.db
        .select({ id: paiements.id })
        .from(paiements)
        .innerJoin(baux, eq(baux.id, paiements.bailId))
        .innerJoin(appartements, eq(appartements.id, baux.appartementId))
        .innerJoin(bien, eq(bien.id, appartements.bienId))
        .where(and(eq(paiements.id, id), eq(bien.organisationId, organisationId)))
        .limit(1);
      if (!ligne) {
        throw new NotFoundException("Paiement introuvable");
      }
    }
    return paiement;
  }

  private versDto(paiement: PaiementRow) {
    return {
      id: paiement.id,
      createdAt: paiement.createdAt,
      updatedAt: paiement.updatedAt,
      updatedBy: paiement.updatedBy,
      version: paiement.version,
      archivedAt: paiement.archivedAt,
      bailId: paiement.bailId,
      type: paiement.type,
      statut: paiement.statut,
      montant: paiement.montant,
      dateEcheance: paiement.dateEcheance,
      loyerHorsCharges: paiement.loyerHorsCharges,
      charges: paiement.charges
    };
  }
}

// Refus de « Compléter loyer / charges » : échéance archivée (409), autre
// type qu'un loyer (400), détail déjà complet (409).
function exigerDetailACompleter(echeance: PaiementRow): void {
  exigerNonArchiveePourModifier(echeance);
  if (echeance.type !== "loyer") {
    throw new BadRequestException("Seule une échéance de loyer a un détail loyer / charges.");
  }
  if (echeance.loyerHorsCharges !== null && echeance.charges !== null) {
    throw new ConflictException("Le loyer et les charges de cette échéance sont déjà renseignés.");
  }
}

// Règle pure de packages/core, refus métier traduit en 400.
function detaillerOuRefuser(montant: string, charges: string): DetailLoyerCharges {
  try {
    return detaillerLoyerCharges(montant, charges);
  } catch (erreur) {
    if (erreur instanceof RefusDetailLoyer) {
      throw new BadRequestException(erreur.message);
    }
    throw erreur;
  }
}

// Refus d'archiver une échéance qui porte des remboursements actifs (commit
// 5 des petites suites, compléments du 2026-11-23).
function messageEcheanceRemboursee(montantsRembourses: readonly string[]): string {
  const total = centimesVersMontant(
    montantsRembourses.reduce((somme, montant) => somme + montantEnCentimes(montant), 0)
  );
  if (montantsRembourses.length === 1) {
    return `Impossible d'archiver cette échéance : elle porte 1 remboursement (${total} €). Archivez d'abord le remboursement.`;
  }
  return `Impossible d'archiver cette échéance : elle porte ${montantsRembourses.length} remboursements (${total} € au total). Archivez d'abord les remboursements.`;
}
