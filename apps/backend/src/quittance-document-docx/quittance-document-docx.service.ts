import { existsSync, readFileSync } from "fs";
import path from "path";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  decomposerDate,
  estEcheanceMoisNonDu,
  formaterAdresseUneLigne,
  formaterDateCourteFr,
  formaterListeNoms,
  formaterMontantChiffres,
  libelleMoisDepuisDate,
  montantEnCentimes,
  validerCompletudeGenerationQuittance,
  type DonneesCompletudeQuittance
} from "core";
import { appartements, bailLocataires, baux, bien, locataires, paiements, versements, type Database } from "db";
import Docxtemplater from "docxtemplater";
import { and, desc, eq, isNull } from "drizzle-orm";
import PizZip from "pizzip";
import { AuditService } from "../audit/audit.service";
import { BienService } from "../bien/bien.service";
import { dateDuJourParis } from "../common/date-paris";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import { BALISE_ADRESSE, BALISE_LIGNE_ADRESSE, placerAdresseBailleur } from "./adresse-bailleur-quittance";

// Vide jamais utilisé ici, contrairement à bail-document-docx : chaque
// balise de la quittance est bloquante (validerCompletudeGenerationQuittance)
// — aucun champ optionnel dans ce document (sauf l'adresse du bailleur,
// voir genererDocumentQuittanceDocx), jamais un "Néant" ou un blanc
// silencieux sur un document à valeur probante (Module Tâches, Étape 4,
// docs/backlog.md).
@Injectable()
export class QuittanceDocumentDocxService {
  private readonly logger = new Logger(QuittanceDocumentDocxService.name);
  private readonly templatePath: string;

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly auditService: AuditService,
    private readonly requestContext: RequestContextService,
    private readonly bienService: BienService,
    config: ConfigService
  ) {
    // Relatif au fichier compilé, comme bail-document-docx : assets/ est
    // copié dans dist/ au build (nest-cli.json), donc présent dans l'image
    // (décision 35 du 2026-12-17 ; avant, le modèle était cherché dans tmp/,
    // absent de l'image). La variable reste une surcharge facultative.
    this.templatePath =
      config.get<string>("QUITTANCE_DOCUMENT_DOCX_TEMPLATE_PATH") ??
      path.join(__dirname, "assets", "modele-quittance.docx");
  }

  // executeur : la transaction de l'appelant (envoi de la quittance par
  // e-mail, TachesService), pour toutes les lectures (décision 32). La
  // trace d'audit reste écrite à part, comme avant.
  async genererDocumentQuittanceDocx(
    paiementId: string,
    executeur: Pick<Database, "select"> = this.db
  ): Promise<Buffer> {
    const [paiement] = await executeur.select().from(paiements).where(eq(paiements.id, paiementId)).limit(1);
    if (!paiement) {
      throw new NotFoundException("Paiement introuvable");
    }

    const [bail] = await executeur.select().from(baux).where(eq(baux.id, paiement.bailId)).limit(1);
    if (!bail) {
      throw new NotFoundException("Bail introuvable");
    }
    const [appartement] = await executeur
      .select()
      .from(appartements)
      .where(eq(appartements.id, bail.appartementId))
      .limit(1);
    if (!appartement) {
      throw new NotFoundException("Appartement introuvable");
    }
    const [bienRow] = await executeur.select().from(bien).where(eq(bien.id, appartement.bienId)).limit(1);
    if (!bienRow) {
      throw new NotFoundException("Bien introuvable");
    }

    // Contrôle d'appartenance (Commit B2, chantier scoping multi-organisation,
    // 2026-09-18) : même message que le paiement inexistant ci-dessus —
    // jamais de distinction observable entre "paiement introuvable" et
    // "paiement d'une autre organisation". Placé avant toute donnée
    // supplémentaire et avant le rendu du docx.
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId && bienRow.organisationId !== organisationId) {
      throw new NotFoundException("Paiement introuvable");
    }

    // Une quittance atteste un paiement REÇU, jamais une échéance à venir
    // (docs/backlog.md, Module Tâches, Étape 4) — même garde que
    // TachesJobService.genererTachesQuittanceMensuelle, revérifiée ici
    // (l'appelant pourrait être direct, pas nécessairement passé par la
    // tâche). Après le contrôle d'appartenance (audit des petites suites,
    // 2026-11-22) : placé avant, ce 400 révélait à une autre organisation
    // que le paiement existait, et son type ou son statut.
    if (paiement.type !== "loyer" || paiement.statut !== "paye") {
      throw new BadRequestException(
        "La génération de quittance n'est disponible que pour un paiement de loyer réglé (statut 'paye')."
      );
    }

    // Mois non dû (chantier financier de la résiliation, décision 7 du
    // 2026-11-14) : une échéance d'un mois après la date de fin d'un bail
    // résilié n'est pas un loyer dû — même payée, elle n'est qu'un
    // trop-perçu à rembourser, jamais un loyer à quittancer. Après le
    // contrôle d'appartenance : rien n'est révélé à une autre organisation.
    if (estEcheanceMoisNonDu(paiement.dateEcheance, { statut: bail.statut, dateFin: bail.dateFin })) {
      throw new ConflictException(
        `Ce loyer porte sur un mois postérieur à la fin du bail (${formaterDateCourteFr(bail.dateFin!)}) : il n'est pas dû, aucune quittance ne peut être établie. Une somme reçue pour ce mois est un trop-perçu à rembourser.`
      );
    }

    // Bailleur : même service partagé que bail-document-docx (corrige le
    // même bug SCI-only à la source, docs/backlog.md, 2026-08-31).
    const bailleur = await this.bienService.resoudreBailleur(bienRow.id, executeur);
    const nomBailleur = bailleur?.nom ?? null;

    const liensLocataires = await executeur
      .select()
      .from(bailLocataires)
      .where(and(eq(bailLocataires.bailId, bail.id), isNull(bailLocataires.archivedAt)));
    const locatairesDuBail = (
      await Promise.all(
        liensLocataires.map(async (lien) => {
          const [locataire] = await executeur.select().from(locataires).where(eq(locataires.id, lien.locataireId)).limit(1);
          return locataire;
        })
      )
    ).filter((l): l is NonNullable<typeof l> => l !== undefined);
    const nomLocataire =
      locatairesDuBail.length > 0 ? formaterListeNoms(locatairesDuBail.map((l) => `${l.prenom} ${l.nom}`)) : null;

    const libelleBien = `${bienRow.nom ?? bienRow.adresse} — n°${appartement.numero}`;
    const dateReglement = await this.resoudreDateReglement(paiement.id, executeur);
    const { annee } = decomposerDate(paiement.dateEcheance);
    const periode = `${libelleMoisDepuisDate(paiement.dateEcheance)} ${annee}`;

    // Étape obligatoire AVANT toute génération : liste complète des champs
    // manquants en un seul appel, même discipline que
    // bail-document-docx.service.ts (packages/core,
    // validerCompletudeGenerationQuittance). loyerHorsCharges/charges
    // viennent des colonnes FIGÉES de paiements (jamais recalculées).
    const donneesCompletude: DonneesCompletudeQuittance = {
      nomBailleur,
      nomLocataire,
      libelleBien,
      periode,
      loyerHorsCharges: paiement.loyerHorsCharges,
      charges: paiement.charges,
      dateReglement,
      villeEmission: bienRow.ville
    };
    const champsManquants = validerCompletudeGenerationQuittance(donneesCompletude);
    if (champsManquants.length > 0) {
      throw new BadRequestException({
        message: "Génération impossible : champs obligatoires manquants",
        champsManquants
      });
    }

    // Non-null : validerCompletudeGenerationQuittance vient de garantir
    // qu'aucun de ces champs n'est null (throw sinon, ci-dessus).
    // Format aligné sur le bail (décision 33 du 2026-12-17) : mêmes
    // fonctions, jamais la valeur brute de la base dans une balise.
    const loyerCentimes = montantEnCentimes(donneesCompletude.loyerHorsCharges!);
    const chargesCentimes = montantEnCentimes(donneesCompletude.charges!);

    const donneesBalises: Record<string, string> = {
      "Nom du bailleur": nomBailleur!,
      "Nom du locataire": nomLocataire!,
      "Adresse du logement": libelleBien,
      Periode: periode,
      "Montant loyer": formaterMontantChiffres(loyerCentimes),
      "Montant charges": formaterMontantChiffres(chargesCentimes),
      "Montant total": formaterMontantChiffres(loyerCentimes + chargesCentimes),
      "Date de paiement": formaterDateCourteFr(dateReglement!),
      "Ville emission": donneesCompletude.villeEmission!,
      "Date d'emission": formaterDateCourteFr(dateDuJourParis())
    };

    // Adresse du bailleur (C6, décision 29) : fiche propriétaire ou siège de
    // la SCI. Seule mention facultative : absente, la quittance porte le nom
    // seul, jamais un blocage.
    const buffer = this.rendreDocument(donneesBalises, formaterAdresseUneLigne(bailleur!.adresse));

    const utilisateurId = this.requestContext.getUtilisateurId();
    if (utilisateurId) {
      await this.auditService.logAccesDonneeSensible({
        entiteType: "quittance_document_genere",
        entiteId: paiementId,
        utilisateurId
      });
    }

    return buffer;
  }

  // Aucune colonne de date de règlement sur paiements — la seule source est
  // versements.dateVersement. Le dernier versement actif fait foi (même
  // précédent que bail-document-docx.service.ts pour "date de versement
  // loyer précédent locataire") : quand un paiement a été réglé en
  // plusieurs fois, c'est le dernier versement qui fait effectivement
  // passer statut à 'paye'.
  private async resoudreDateReglement(paiementId: string, executeur: Pick<Database, "select">): Promise<string | null> {
    const [dernierVersement] = await executeur
      .select({ dateVersement: versements.dateVersement })
      .from(versements)
      .where(and(eq(versements.paiementId, paiementId), isNull(versements.archivedAt)))
      .orderBy(desc(versements.dateVersement))
      .limit(1);
    return dernierVersement?.dateVersement ?? null;
  }

  private rendreDocument(donneesBalises: Record<string, string>, adresseBailleur: string | null): Buffer {
    if (!existsSync(this.templatePath)) {
      // Le chemin va dans le journal du serveur, jamais au client (même
      // règle que bail-document-docx).
      this.logger.error(`Modèle de quittance introuvable au chemin résolu : ${this.templatePath}`);
      throw new InternalServerErrorException(
        "Le modèle de quittance est introuvable sur le serveur. Contactez l'administrateur."
      );
    }
    const contenu = readFileSync(this.templatePath, "binary");
    const zip = new PizZip(contenu);
    const documentXml = placerAdresseBailleur(zip.file("word/document.xml")!.asText());
    if (documentXml === null) {
      this.logger.warn("Modèle de quittance sans ligne « Bailleur : {Nom du bailleur} » : adresse du bailleur non imprimée.");
    } else {
      zip.file("word/document.xml", documentXml);
    }
    const document = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true });
    document.render({
      ...donneesBalises,
      [BALISE_ADRESSE]: adresseBailleur ?? "",
      [BALISE_LIGNE_ADRESSE]: adresseBailleur === null ? "" : `\n${adresseBailleur}`
    });
    return document.getZip().generate({ type: "nodebuffer" }) as Buffer;
  }
}
