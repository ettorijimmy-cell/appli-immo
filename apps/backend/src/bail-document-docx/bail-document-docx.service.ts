import { existsSync, readFileSync } from "fs";
import path from "path";
import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  adresseBailleurMentionRgpd,
  calculerDateFinBailInitial,
  calculerDureeBail,
  formaterValeurIrl,
  calculerStatutDocument,
  calculerLibelleDepotGarantie,
  calculerLoyerPrecedentLocataire,
  calculerMontantEcheanceLoyer,
  determinerRegimeClauseResolutoire,
  formaterDateCourteFr,
  formaterDureeBail,
  formaterFourchetteDepensesEnergie,
  formaterMontantChiffres,
  irlEstPerime,
  libelleMoisDepuisDate,
  libelleSciMentionRgpd,
  loyerALaSignature,
  montantEnCentimes,
  ordonnerGarantsDuBail,
  ordonnerLocatairesDuBail,
  situationLocataireCautionne,
  regimesDureeApplicables,
  validerCompletudeGenerationBail,
  verifierGarantiesBail,
  verifierPlafondDepotGarantie,
  type ChoixDureeBail,
  type ContexteGarantiesBail,
  type DonneesCompletudeGenerationBail,
  type ViolationGarantie
} from "core";
import {
  appartements,
  bailLocataires,
  baux,
  bien,
  documents,
  garants,
  indicesIrl,
  locataires,
  paiements,
  revisionLoyer,
  scis,
  versements,
  type Database
} from "db";
import Docxtemplater from "docxtemplater";
import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import PizZip from "pizzip";
import { AuditService } from "../audit/audit.service";
import { BienService } from "../bien/bien.service";
import { dateDuJourParis } from "../common/date-paris";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION } from "../database/database.module";
import type { GenererDocumentBailDocxDto } from "./dto/generer-document-bail-docx.dto";
import { nettoyerMiseEnFormeBail } from "./nettoyer-mise-en-forme-bail";

// Vide si non renseigné (colocataire absent, honoraires nuls...) — jamais
// "undefined" littéral dans le document final.
const VIDE = "";
const NEANT = "Néant";

// Format du bail aligné sur l'acte de cautionnement (décision 30 du
// 2026-12-17) : dates JJ/MM/AAAA et montants « 1 300,00 », avec les mêmes
// fonctions. Toute date et tout montant des balises passent par ces deux
// fonctions, jamais la valeur brute de la base.
function dateImprimee(date: string | null | undefined): string {
  return date ? formaterDateCourteFr(date) : VIDE;
}

function montantImprime(montant: string | null | undefined): string {
  return montant ? formaterMontantChiffres(montantEnCentimes(montant)) : VIDE;
}

export const MESSAGE_CONTRAT_VISALE_MANQUANT = "Garant Visale — contrat de cautionnement Visale (PDF) à joindre";

// Pièce à joindre avant la génération du bail (GET
// /baux/:id/verification-garanties) : distincte des violations des règles
// d'acceptation, pour que le desktop l'annonce avant la génération.
export interface PieceManquanteGarant {
  code: "contrat_visale_manquant";
  garantId: string;
  categorie: "contrat_cautionnement_visale";
  message: string;
}

export interface VerificationGarantiesBail {
  violations: ViolationGarantie[];
  piecesManquantes: PieceManquanteGarant[];
}

// Contexte des règles d'acceptation des garanties (packages/core,
// verifierGarantiesBail) : assurance loyers impayés, bailleur (SCI familiale
// ou non, ou personne physique), statut d'études des locataires au bail,
// tous les garants non archivés. Partagé par la génération du bail et la
// route de vérification.
export function contexteGarantiesDuBail(parties: {
  bail: typeof baux.$inferSelect;
  bienRow: typeof bien.$inferSelect;
  sci: typeof scis.$inferSelect | null;
  locatairesDuBail: readonly (typeof locataires.$inferSelect)[];
  garantsDuBail: readonly (typeof garants.$inferSelect)[];
}): ContexteGarantiesBail {
  const { bail, bienRow, sci, locatairesDuBail, garantsDuBail } = parties;
  return {
    assuranceLoyersImpayes: bail.assuranceLoyersImpayes,
    bailleur:
      bienRow.proprietaireType === "sci"
        ? { type: "sci", estFamiliale: sci?.estFamiliale ?? null }
        : { type: "personne_physique" },
    locataires: locatairesDuBail.map((l) => ({ id: l.id, statutEtudes: l.statutEtudes })),
    garants: garantsDuBail.map((g) => ({
      id: g.id,
      typeGarantie: g.typeGarantie,
      locataireId: g.locataireId,
      numeroContratVisale: g.numeroContratVisale
    }))
  };
}

// Durée légale du bail (calculerDureeBail, packages/core), partagée avec
// l'acte de cautionnement. Bail vide : automatique pour un bailleur en nom
// propre (regime 'personne_physique', aucun choix), sinon dérivée de
// scis.est_familiale — null tant que ce caractère familial n'est pas
// renseigné (la génération du bail le bloque avant, l'acte le signale).
// `sci` est non-null dès que proprietaireType='sci' (contrainte
// bien_sci_id_coherent). Bail meublé : rien dans le schéma ne distingue
// standard/étudiant — choix explicite (DTO), "standard" par défaut si omis.
export function choixDureeDuBail(parties: {
  bail: typeof baux.$inferSelect;
  bienRow: typeof bien.$inferSelect;
  sci: typeof scis.$inferSelect | null;
  regimeDureeMeuble: "standard" | "etudiant" | undefined;
}): ChoixDureeBail | null {
  const { bail, bienRow, sci, regimeDureeMeuble } = parties;
  if (bail.typeBail === "meuble") {
    return { typeBail: "meuble", regime: regimeDureeMeuble ?? (regimesDureeApplicables("meuble").parDefaut as "standard") };
  }
  if (bienRow.proprietaireType === "personne_physique") {
    return { typeBail: "vide", regime: "personne_physique" };
  }
  if (sci?.estFamiliale === null || sci?.estFamiliale === undefined) {
    return null;
  }
  return { typeBail: "vide", regime: sci.estFamiliale ? "sci_familiale" : "sci_non_familiale" };
}

// Mentions de performance énergétique (décret n° 2015-587) — décision
// Jimmy (2026-10-04) : jamais de blocage de la génération pour ces champs
// (contrairement à validerCompletudeGenerationBail), mais jamais un blanc
// silencieux non plus — une marque explicite à la place, sur le même
// principe que les autres mentions à compléter du modèle. Clés alignées
// sur l'en-tête HTTP X-Champs-Energie-Manquants (voir plus bas et
// locataires/api.ts côté desktop, qui porte la correspondance clé -> libellé).
const CHAMP_ENERGIE_MANQUANT = {
  classeDpe: "[À COMPLÉTER : classe DPE]",
  depensesEnergie: "[À COMPLÉTER : dépenses énergétiques]",
  anneeReferencePrixEnergie: "[À COMPLÉTER : année de référence des prix énergétiques]"
} as const;

// Même mécanisme ("[À COMPLÉTER]", jamais de blocage de génération) que
// CHAMP_ENERGIE_MANQUANT ci-dessus — chantier bail — corrections
// juridiques, commit C. Ne s'applique qu'à un bailleur SCI (voir
// representantSci) : un bailleur personne physique n'a jamais de mention
// de gérant, le paragraphe du modèle disparaît alors entièrement.
const CHAMP_GERANT_MANQUANT = "[À COMPLÉTER : gérant de la SCI]";

@Injectable()
export class BailDocumentDocxService {
  private readonly logger = new Logger(BailDocumentDocxService.name);
  private readonly templatePath: string;

  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly auditService: AuditService,
    private readonly requestContext: RequestContextService,
    private readonly bienService: BienService,
    config: ConfigService
  ) {
    // Résolu relativement au fichier compilé (__dirname), jamais à
    // process.cwd() : ce dernier diffère entre dev (apps/backend) et le
    // conteneur (WORKDIR /app), alors que __dirname pointe toujours vers
    // le dossier du module courant (src/bail-document-docx en dev,
    // dist/bail-document-docx en production) — le .docx vit dans
    // assets/ juste à côté dans les deux cas (copié dans dist/ au build,
    // voir nest-cli.json compilerOptions.assets). BAIL_DOCUMENT_DOCX_TEMPLATE_PATH
    // reste une surcharge optionnelle (tests, cas exceptionnel).
    this.templatePath =
      config.get<string>("BAIL_DOCUMENT_DOCX_TEMPLATE_PATH") ??
      path.join(__dirname, "assets", "modele-bail.docx");
  }

  // Règles d'acceptation des garanties (packages/core, verifierGarantiesBail)
  // pour l'écran du bail (GET /baux/:id/verification-garanties) : même
  // lecture et même contexte que la génération (chargerPartiesDuBail,
  // contexteGarantiesDuBail), donc jamais d'écart entre l'avertissement
  // affiché et le blocage à la génération. Le contrat Visale (PDF) manquant
  // est renvoyé à part (piecesManquantes) : c'est une pièce à joindre, pas
  // une règle d'acceptation, mais il bloque aussi la génération (même
  // calcul, garantsVisaleSansContrat).
  async verifierGarantiesDuBail(bailId: string): Promise<VerificationGarantiesBail> {
    const parties = await this.chargerPartiesDuBail(bailId);
    const sansContrat = await this.garantsVisaleSansContrat(parties.garantsDuBail);
    return {
      violations: verifierGarantiesBail(contexteGarantiesDuBail(parties)),
      piecesManquantes: sansContrat.map((garantId) => ({
        code: "contrat_visale_manquant",
        garantId,
        categorie: "contrat_cautionnement_visale",
        message: MESSAGE_CONTRAT_VISALE_MANQUANT
      }))
    };
  }

  // Dernière valeur de l'IRL et sa fraîcheur : même contrôle pour le bail et
  // l'acte de cautionnement (conditions de révision du loyer).
  async chargerIrl(): Promise<{ derniereValeurIrl: typeof indicesIrl.$inferSelect | null; irlIndisponible: boolean }> {
    const [derniereValeurIrl] = await this.db
      .select()
      .from(indicesIrl)
      .orderBy(desc(indicesIrl.annee), desc(indicesIrl.trimestre))
      .limit(1);
    const aujourdhui = dateDuJourParis();
    const irlIndisponible =
      !derniereValeurIrl || irlEstPerime(dateDuJourParis(derniereValeurIrl.dateRecuperation), aujourdhui);
    return { derniereValeurIrl: derniereValeurIrl ?? null, irlIndisponible };
  }

  // Lecture des parties du bail, contrôle d'organisation compris, partagée
  // par la génération du bail, la vérification des garanties et l'acte de
  // cautionnement (même contexte partout).
  async chargerPartiesDuBail(bailId: string) {
    const [bail] = await this.db.select().from(baux).where(eq(baux.id, bailId)).limit(1);
    if (!bail) {
      throw new NotFoundException("Bail introuvable");
    }

    const [appartement] = await this.db
      .select()
      .from(appartements)
      .where(eq(appartements.id, bail.appartementId))
      .limit(1);
    if (!appartement) {
      throw new NotFoundException("Appartement introuvable");
    }

    // typeHabitat/regimeJuridique vivent sur bien directement (déplacés
    // depuis bien_immeuble_detail le 2026-08-26) : dérivés automatiquement
    // pour type='maison' (jamais null), requis explicitement pour tout
    // autre type — validerCompletudeGenerationBail bloque la génération
    // plus bas avec un message clair si absents, plutôt que d'imprimer une
    // mention légale devinée.
    const [bienRow] = await this.db.select().from(bien).where(eq(bien.id, appartement.bienId)).limit(1);
    if (!bienRow) {
      throw new NotFoundException("Bien introuvable");
    }

    // Contrôle d'appartenance (Commit B1, chantier scoping multi-organisation,
    // 2026-09-18) : NotFoundException avec le même message que le bail
    // inexistant ci-dessus — jamais de distinction observable entre "bail
    // introuvable" et "bail d'une autre organisation", même principe qu'au
    // Sous-commit 4d. Placé avant toute donnée supplémentaire (SCI,
    // locataires, garants, IRL) et avant le rendu du docx.
    const organisationId = this.requestContext.getOrganisationId();
    if (organisationId && bienRow.organisationId !== organisationId) {
      throw new NotFoundException("Bail introuvable");
    }

    // `sci` (uniquement quand bienRow.sciId est renseigné) : balises de
    // siège social propres à une SCI (adresse/CP/ville/téléphone) et SCI
    // familiale ou non. Le nom du bailleur est résolu à part, dans
    // genererDocumentBailDocx.
    const sci = bienRow.sciId ? ((await this.db.select().from(scis).where(eq(scis.id, bienRow.sciId)).limit(1))[0] ?? null) : null;

    // Ordre d'impression (titulaire d'abord, puis ordre de saisie ; garants
    // dans l'ordre de saisie) : packages/core, ordonner-parties-bail.ts —
    // jamais l'ordre de retour de la base, non garanti sans ORDER BY.
    const liensLocataires = ordonnerLocatairesDuBail(
      await this.db
        .select()
        .from(bailLocataires)
        .where(and(eq(bailLocataires.bailId, bailId), isNull(bailLocataires.archivedAt)))
    );
    const locatairesDuBail = (
      await Promise.all(
        liensLocataires.map(async (lien) => {
          const [locataire] = await this.db
            .select()
            .from(locataires)
            .where(eq(locataires.id, lien.locataireId))
            .limit(1);
          return locataire;
        })
      )
    ).filter((l): l is NonNullable<typeof l> => l !== undefined);

    const garantsDuBail = ordonnerGarantsDuBail(
      await this.db
        .select()
        .from(garants)
        .where(and(eq(garants.bailId, bailId), isNull(garants.archivedAt)))
    );

    return { bail, appartement, bienRow, sci, liensLocataires, locatairesDuBail, garantsDuBail };
  }

  // Chantier garants (décision du 2026-11-10) : la génération est bloquée
  // tant qu'un garant Visale n'a pas de contrat de cautionnement Visale
  // (PDF) valide, c'est-à-dire ni archivé ni expiré (calculerStatutDocument,
  // même définition que la checklist du Tableau de bord). Renvoie les
  // garants Visale sans contrat valide ; la génération en fait un seul
  // message, Visale devant être le seul garant du bail.
  private async garantsVisaleSansContrat(garantsDuBail: readonly (typeof garants.$inferSelect)[]): Promise<string[]> {
    const visaleIds = garantsDuBail.filter((g) => g.typeGarantie === "garantie_visale").map((g) => g.id);
    if (visaleIds.length === 0) {
      return [];
    }
    const contrats = await this.db
      .select({ entiteId: documents.entiteId, dateExpiration: documents.dateExpiration, archivedAt: documents.archivedAt })
      .from(documents)
      .where(
        and(
          eq(documents.entiteType, "garant"),
          inArray(documents.entiteId, visaleIds),
          eq(documents.categorie, "contrat_cautionnement_visale")
        )
      );
    const aujourdhui = dateDuJourParis();
    const garantsCouverts = new Set(
      contrats
        .filter((c) => calculerStatutDocument(c.dateExpiration, c.archivedAt !== null, aujourdhui) === "valide")
        .map((c) => c.entiteId)
    );
    return visaleIds.filter((id) => !garantsCouverts.has(id));
  }

  async genererDocumentBailDocx(
    bailId: string,
    dto: GenererDocumentBailDocxDto
  ): Promise<{ buffer: Buffer; champsManquantsEnergie: string[] }> {
    const { bail, appartement, bienRow, sci, liensLocataires, locatairesDuBail, garantsDuBail } =
      await this.chargerPartiesDuBail(bailId);

    // Bailleur : la SCI, ou la fiche propriétaire d'un bien en nom propre
    // (C6) — résolu par le service partagé BienService.resoudreBailleur,
    // comme l'acte de cautionnement et la quittance.
    const bailleur = await this.bienService.resoudreBailleur(bienRow.id);
    if (!bailleur) {
      throw new NotFoundException("Bailleur introuvable (nom de la SCI ou du propriétaire manquant)");
    }
    const nomBailleur = bailleur.nom;

    // Mention d'information RGPD (décisions de Jimmy du 2026-12-12,
    // tmp/decisions-rgpd.md) : identité et adresse du bailleur en tête de
    // l'article « PROTECTION DES DONNEES PERSONNELLES ». SCI : « La SCI
    // {nom}, {siège}, représentée par son gérant » (« SCI » ajouté
    // seulement s'il manque, décision 2). Nom propre : « {nom},
    // {domicile} », adresse de la fiche propriétaire (décision 29 du
    // 2026-12-17, au lieu de celle de l'organisation). Adresse déjà exigée
    // par la complétude dans les deux cas.
    const adresseBailleurRgpd = adresseBailleurMentionRgpd(bailleur.adresse);

    // Seules les cautions personne physique sont imprimées dans le bail
    // (bloc GARANTS SOLIDAIRES, numérotation, accords, lignes d'annexe) :
    // une garantie Visale n'y figure pas (chantier garants, décisions du
    // 2026-11-08). Les règles d'acceptation portent, elles, sur tous les
    // garants (validerCompletudeGenerationBail, contexte garanties).
    const cautionsPersonnePhysique = garantsDuBail.filter((g) => g.typeGarantie === "personne_physique");
    // Point 9 (décision 2 du 2026-12-19) : sans caution, une garantie
    // Visale est imprimée dans la rubrique des garants (« Garantie Visale –
    // n° … ») au lieu de « Néant ». Visale est toujours le seul garant du
    // bail (règles d'acceptation), son numéro est exigé par la complétude.
    const garantVisale = garantsDuBail.find((g) => g.typeGarantie === "garantie_visale") ?? null;

    const { derniereValeurIrl, irlIndisponible } = await this.chargerIrl();

    // Étape obligatoire AVANT toute génération : liste complète des champs
    // manquants en un seul appel, jamais un blocage au premier trouvé
    // (packages/core, validerCompletudeGenerationBail).
    const donneesCompletude: DonneesCompletudeGenerationBail = {
      bienType: bienRow.type,
      // null pour un bailleur en nom propre : aucun champ sci.* à exiger
      // (voir DonneesCompletudeGenerationBail.sci, packages/core).
      sci: sci
        ? {
            telephone: sci.telephone,
            estFamiliale: sci.estFamiliale,
            adresse: sci.adresse,
            codePostal: sci.codePostal,
            ville: sci.ville
          }
        : null,
      adresseProprietaire: sci ? null : bailleur.adresse,
      immeuble: {
        anneeConstruction: bienRow.anneeConstruction,
        typeHabitat: bienRow.typeHabitat,
        regimeJuridique: bienRow.regimeJuridique
      },
      appartement: {
        equipementCuisine: appartement.equipementCuisine,
        dependancesAnnexes: appartement.dependancesAnnexes,
        nombrePiecesPrincipales: appartement.nombrePiecesPrincipales,
        modeChauffage: appartement.modeChauffage,
        modeEauChaude: appartement.modeEauChaude
      },
      locataires: locatairesDuBail.map((l) => ({
        adresse: l.adresse,
        codePostal: l.codePostal,
        ville: l.ville
      })),
      garants: garantsDuBail.map((g) => ({
        dateNaissance: g.dateNaissance,
        lieuNaissance: g.lieuNaissance,
        typeGarantie: g.typeGarantie,
        numeroContratVisale: g.numeroContratVisale
      })),
      irlIndisponible,
      // Règles d'acceptation (packages/core, verifierGarantiesBail) :
      // assurance loyers impayés, bailleur (SCI familiale ou non, ou
      // personne physique), statut d'études des locataires au bail.
      garanties: contexteGarantiesDuBail({ bail, bienRow, sci, locatairesDuBail, garantsDuBail })
    };
    const champsManquants = [
      ...validerCompletudeGenerationBail(donneesCompletude),
      ...((await this.garantsVisaleSansContrat(garantsDuBail)).length > 0 ? [MESSAGE_CONTRAT_VISALE_MANQUANT] : [])
    ];
    if (champsManquants.length > 0) {
      throw new BadRequestException({
        message: "Génération impossible : champs obligatoires manquants",
        champsManquants
      });
    }

    // Plafond légal du dépôt (lot A du 2026-12-11 ; loi n° 89-462, art. 22,
    // al. 1 et art. 25-6) : le document imprime le libellé « un mois » /
    // « deux mois » à côté du montant ; jamais un montant au-delà. Base : le
    // loyer hors charges à la signature (point 39, décision 2 du 2026-12-19 ;
    // décision 13 : une correction faite avant toute indexation le remplace ;
    // packages/core, loyerALaSignature) : un loyer baissé après une
    // indexation ne bloque plus.
    const revisionsDuBail = await this.db
      .select({
        id: revisionLoyer.id,
        createdAt: revisionLoyer.createdAt,
        nature: revisionLoyer.nature,
        loyerAvant: revisionLoyer.loyerAvant,
        loyerApres: revisionLoyer.loyerApres,
        archivedAt: revisionLoyer.archivedAt
      })
      .from(revisionLoyer)
      .where(eq(revisionLoyer.bailId, bail.id));
    const refusPlafondDepot = verifierPlafondDepotGarantie({
      typeBail: bail.typeBail,
      loyerMensuel: loyerALaSignature(bail.loyerMensuel, revisionsDuBail),
      depotGarantie: bail.depotGarantie
    });
    if (refusPlafondDepot !== null) {
      throw new BadRequestException(`Génération impossible. ${refusPlafondDepot}`);
    }

    // `dateReference` : la loi parle de contrats "conclus" à telle date —
    // date_signature quand elle est renseignée, repli documenté sur
    // dateDebut sinon (baux signés avant l'introduction de ce champ, ou
    // non encore renseigné — docs/data-dictionary.md).
    const dateReference = bail.dateSignature ?? bail.dateDebut;
    const regime = determinerRegimeClauseResolutoire(dateReference);
    const servitudeResidencePrincipale = dto.servitudeResidencePrincipale ?? false;
    const servitudeApplicable = servitudeResidencePrincipale && regime === "depuis_2026_10_01";

    // Mention obligatoire loi n° 89-462, art. 3 : montant et date de
    // versement du dernier loyer du précédent locataire, si celui-ci a
    // quitté le logement moins de 18 mois avant la signature du bail
    // (dateReference, pas dateDebut — le texte parle de la signature).
    // "Précédent locataire" = le bail le plus récemment terminé (résilié ou
    // archivé) sur ce même appartement, hors le bail en cours de génération,
    // et réellement occupé : date_activation OU date_resiliation renseignée
    // (commit 5 des petites suites, compléments du 2026-11-23 soir). Un
    // brouillon archivé passe lui aussi au statut « archive », même avec une
    // date_fin, mais n'a ni l'une ni l'autre : activer() pose la première,
    // et seul resilier() pose la seconde, sur un bail actif ou en préavis.
    // date_resiliation rattrape les baux activés avant la migration 0007
    // (date_activation jamais rétro-remplie). Tri : date_fin, puis la
    // résiliation la plus récente ; un bail sans date_resiliation (résilié
    // avant la migration 0013) passe en dernier à date_fin égale.
    const [bailPrecedent] = await this.db
      .select()
      .from(baux)
      .where(
        and(
          eq(baux.appartementId, appartement.id),
          ne(baux.id, bailId),
          inArray(baux.statut, ["resilie", "archive"]),
          isNotNull(baux.dateFin),
          or(isNotNull(baux.dateActivation), isNotNull(baux.dateResiliation))
        )
      )
      .orderBy(desc(baux.dateFin), sql`${baux.dateResiliation} desc nulls last`)
      .limit(1);
    const montantLoyerPrecedent = calculerLoyerPrecedentLocataire(
      bailPrecedent ? { loyerMensuel: bailPrecedent.loyerMensuel, dateFin: bailPrecedent.dateFin } : null,
      dateReference
    );
    let dateVersementLoyerPrecedent: string | null = null;
    if (montantLoyerPrecedent !== null && bailPrecedent) {
      const [dernierVersement] = await this.db
        .select({ dateVersement: versements.dateVersement })
        .from(versements)
        .innerJoin(paiements, eq(versements.paiementId, paiements.id))
        .where(
          and(
            eq(paiements.bailId, bailPrecedent.id),
            eq(paiements.type, "loyer"),
            isNull(versements.archivedAt)
          )
        )
        .orderBy(desc(versements.dateVersement))
        .limit(1);
      dateVersementLoyerPrecedent = dernierVersement?.dateVersement ?? null;
    }

    // Présence des diagnostics en pièce annexée (section XI du contrat-type,
    // décret n° 2015-587) : simple détection de présence, jamais un résultat
    // structuré (la table `diagnostics`, prévue pour ça, n'est reliée à
    // aucun module/UI à ce jour — docs/data-dictionary.md). Rien n'impose
    // qu'un diagnostic soit rattaché au bien ou à l'appartement : les deux
    // niveaux sont vérifiés pour chacune des 4 catégories.
    const documentsDiagnostics = await this.db
      .select({ categorie: documents.categorie })
      .from(documents)
      .where(
        and(
          or(
            and(eq(documents.entiteType, "appartement"), eq(documents.entiteId, appartement.id)),
            and(eq(documents.entiteType, "bien"), eq(documents.entiteId, bienRow.id))
          ),
          inArray(documents.categorie, ["dpe", "elec_gaz", "crep_plomb", "erp"]),
          isNull(documents.archivedAt)
        )
      );
    const categoriesDiagnosticsPresentes = new Set(documentsDiagnostics.map((d) => d.categorie));

    // Durée légale (choixDureeDuBail) : le caractère familial d'une SCI est
    // déjà validé non-null ci-dessus, aucun choix humain requis.
    const choixDuree = choixDureeDuBail({ bail, bienRow, sci, regimeDureeMeuble: dto.regimeDureeMeuble });
    if (choixDuree === null) {
      throw new InternalServerErrorException("Durée du bail indéterminable après validation");
    }
    const duree = calculerDureeBail(choixDuree);
    // Dernier jour inclus, comme l'acte de cautionnement (décision 8).
    const dateFin = calculerDateFinBailInitial(bail.dateDebut, choixDuree);

    const titulaire = locatairesDuBail[0] ?? null;
    const colocataire = locatairesDuBail[1] ?? null;

    // Une entrée par garant, dans l'ordre de saisie : boucle {#cautions}
    // du modèle (bloc identité de la section GARANTS SOLIDAIRES, une ligne
    // « Acte de caution solidaire » par caution dans les pièces annexées).
    // Clés identiques aux anciennes balises de la caution unique, résolues
    // dans le contexte de chaque itération.
    // « numero caution » : intitulé « Caution 1 », « Caution 2 »… imprimé
    // en tête de chaque bloc, seulement à partir de deux garants.
    // « locataire cautionne » : « , caution de [Prénom Nom] » imprimé après
    // le nom de la caution (bloc identité et ligne d'annexe) quand le garant
    // est rattaché à un locataire encore au bail ; null sinon (non précisé,
    // ou locataire retiré du bail : mention omise, le garant reste listé —
    // packages/core, situationLocataireCautionne).
    const locataireIdsAuBail = liensLocataires.map((lien) => lien.locataireId);
    const nomsLocatairesAuBail = new Map(locatairesDuBail.map((l) => [l.id, `${l.prenom} ${l.nom}`]));
    const cautions = cautionsPersonnePhysique.map((caution, index) => ({
      "numero caution": String(index + 1),
      "locataire cautionne":
        caution.locataireId !== null &&
        situationLocataireCautionne(caution.locataireId, locataireIdsAuBail) === "au_bail"
          ? (nomsLocatairesAuBail.get(caution.locataireId) ?? null)
          : null,
      // prénom toujours renseigné pour une caution personne physique
      // (CHECK garants_prenom_personne_physique).
      "Nom prénom de la personne caution": `${caution.prenom ?? ""} ${caution.nom}`.trim(),
      "adresse caution": caution.adresse ?? VIDE,
      "code postale caution": caution.codePostal ?? VIDE,
      "ville caution": caution.ville ?? VIDE,
      "téléphone caution": caution.telephone ?? VIDE,
      "date de naissance caution": dateImprimee(caution.dateNaissance),
      "ville de naissance caution ": caution.lieuNaissance ?? VIDE,
      "adresse mail caution": caution.email ?? VIDE
    }));

    // Mentions de performance énergétique (décret n° 2015-587, annexes 1/2
    // — texte identique vide/meublé, voir rendreDocument) : générées quand
    // même si absentes (décision Jimmy), jamais de blocage ici.
    const depensesEnergieFormatees = formaterFourchetteDepensesEnergie(
      appartement.depensesEnergieMin,
      appartement.depensesEnergieMax
    );
    const champsManquantsEnergie: string[] = [
      ...(appartement.classeDpe === null ? (["classeDpe"] as const) : []),
      ...(depensesEnergieFormatees === null ? (["depensesEnergie"] as const) : []),
      ...(appartement.anneeReferencePrixEnergie === null ? (["anneeReferencePrixEnergie"] as const) : [])
    ];

    const donneesBalises: Record<string, string> = {
      "Nom de l’appartement": `${appartement.type} - ${appartement.numero}`,

      // Balise nommée "Nom de la SCI" dans le fichier Word d'origine (figée
      // côté propriétaire, non renommable) mais porte désormais le nom du
      // bailleur quel que soit son mode de détention — voir nomBailleur
      // ci-dessus. De même pour les 4 balises suivantes : siège social de
      // la SCI, ou adresse et téléphone de la fiche propriétaire (C6 ;
      // téléphone facultatif en nom propre, VIDE s'il manque).
      "Nom de la SCI": nomBailleur,
      "Adresse de la SCI": bailleur.adresse.adresse ?? VIDE,
      "code postal SCI": bailleur.adresse.codePostal ?? VIDE,
      "Ville SCI": bailleur.adresse.ville ?? VIDE,
      "téléphone SCI": bailleur.telephone ?? VIDE,
      // Sans objet pour un bailleur en nom propre (sci === null) : la
      // valeur n'est jamais évaluée dans ce cas, le paragraphe entier
      // disparaît via le drapeau representantSci (voir rendreDocument).
      "prénom nom du gérant":
        sci && sci.prenomGerant && sci.nomGerant ? `${sci.prenomGerant} ${sci.nomGerant}` : CHAMP_GERANT_MANQUANT,

      // Article « PROTECTION DES DONNEES PERSONNELLES » (voir
      // adresseBailleurRgpd ci-dessus). Pour une SCI, « La » est écrit dans
      // le modèle, devant ce libellé.
      "libellé bailleur RGPD": sci ? libelleSciMentionRgpd(nomBailleur) : nomBailleur,
      "adresse bailleur RGPD": adresseBailleurRgpd,

      "Nom prénom du locataire": titulaire ? `${titulaire.prenom} ${titulaire.nom}` : VIDE,
      "Adresse locataire": titulaire?.adresse ?? VIDE,
      "CP locataire": titulaire?.codePostal ?? VIDE,
      "Ville locataire": titulaire?.ville ?? VIDE,
      "Date de naissance locataire": dateImprimee(titulaire?.dateNaissance),
      "Téléphone du locataire": titulaire?.telephone ?? VIDE,
      "adresse mail du locataire": titulaire?.email ?? VIDE,

      "Nom prénom du colocataire": colocataire ? `${colocataire.prenom} ${colocataire.nom}` : VIDE,
      "adresse colocataire": colocataire?.adresse ?? VIDE,
      "code postale colocataire": colocataire?.codePostal ?? VIDE,
      "ville colocataire": colocataire?.ville ?? VIDE,
      "téléphone colocataire": colocataire?.telephone ?? VIDE,
      "adresse mail colocataire": colocataire?.email ?? VIDE,
      "date de naissance collocataire": dateImprimee(colocataire?.dateNaissance),

      loyer: montantImprime(bail.loyerMensuel),
      charges: montantImprime(bail.provisionsCharges),
      "somme loyer + charges": montantImprime(
        calculerMontantEcheanceLoyer(bail.loyerMensuel ?? "0", bail.provisionsCharges)
      ),
      "dépôt de garantie": montantImprime(bail.depotGarantie),
      "numéro contrat Visale": garantVisale?.numeroContratVisale ?? VIDE,

      "nombre de pièce": appartement.nombrePiecesPrincipales?.toString() ?? VIDE,
      // Pas un montant, mais même séparateur décimal que le reste du bail.
      surface: appartement.surface?.replace(".", ",") ?? VIDE,
      "liste des dépendances": appartement.dependancesAnnexes ?? VIDE,
      "Equipement de la cuisine": appartement.equipementCuisine ?? VIDE,
      "adresse appartement": bienRow.adresse,
      "code postal appartement": bienRow.codePostal ?? VIDE,
      "ville appartement": bienRow.ville ?? VIDE,
      "Année construction immeuble": bienRow.anneeConstruction?.toString() ?? VIDE,

      "date début bail": dateImprimee(bail.dateDebut),
      // Nom de balise hérité du modèle ("+ 3ans" figé dans le libellé de la
      // balise elle-même côté propriétaire) — la VALEUR injectée est la
      // vraie date de fin calculée depuis la durée légale réelle (3 ou 6
      // ans selon scis.est_familiale, ou 1 an / 9 mois si meublé), jamais
      // 3 ans en dur. Dernier jour inclus (décision 8, défaut C4).
      "date début bail + 3ans": dateImprimee(dateFin),

      // `irlIndisponible` a déjà bloqué la génération plus haut si cette
      // valeur n'était pas disponible/fraîche — jamais un texte à
      // compléter inséré ici (docs/backlog.md, section "Édition d'un
      // bail").
      // Virgule décimale, comme l'acte de cautionnement (décision 9).
      "dernière valeur indice Insee IRL": derniereValeurIrl ? formaterValeurIrl(derniereValeurIrl.valeur) : VIDE,
      "dernier indice Insee IRL connu": derniereValeurIrl ? formaterValeurIrl(derniereValeurIrl.valeur) : VIDE,

      "mettre un champ à compléter le cas échéant": montantImprime(bail.honorairesLocataire) || NEANT,

      "montant loyer": montantImprime(bail.loyerMensuel),
      "mois de départ du bail": libelleMoisDepuisDate(bail.dateDebut),
      "montant des charges": montantImprime(bail.provisionsCharges),
      "un mois appartement vide ou deux mois appartement meublé": calculerLibelleDepotGarantie(bail.typeBail),
      "montant dépôt de garantie": montantImprime(bail.depotGarantie),

      "Ville de l’appartement": bienRow.ville ?? VIDE,
      // Balise du bloc signature ("Fait à ..., le ...") — malgré son nom
      // hérité du modèle, la valeur est date_signature (repli dateDebut),
      // jamais littéralement dateDebut (voir dateReference ci-dessus).
      "date de début du bail": dateImprimee(dateReference),

      "montant loyer précédent locataire": montantImprime(montantLoyerPrecedent),
      "date de versement loyer précédent locataire": dateImprimee(dateVersementLoyerPrecedent),

      "classe DPE": appartement.classeDpe ?? CHAMP_ENERGIE_MANQUANT.classeDpe,
      "dépenses énergétiques": depensesEnergieFormatees ?? CHAMP_ENERGIE_MANQUANT.depensesEnergie,
      "année de référence des prix énergétiques":
        appartement.anneeReferencePrixEnergie?.toString() ?? CHAMP_ENERGIE_MANQUANT.anneeReferencePrixEnergie,

      // Libellé chiffré ("3 ans", "1 an", "9 mois") des deux mentions de
      // durée du contrat (section III) — dérivé de duree.dureeMois, jamais
      // écrit en dur par régime (voir reconductionTacite ci-dessous pour
      // la présence/absence du segment de reconduction tacite).
      "duree bail": formaterDureeBail(duree.dureeMois)
    };

    const buffer = this.rendreDocument(donneesBalises, cautions, {
      clauseResolutoireAvant: regime === "avant_2026_10_01",
      clauseResolutoireApres: regime === "depuis_2026_10_01",
      servitude: servitudeApplicable,
      // false uniquement pour le bail étudiant (article 25-7, alinéa 4) —
      // voir calculerDureeBail, packages/core.
      reconductionTacite: duree.reconductionTacite,
      // Remplacent les 4 lignes à cases à cocher du modèle (type
      // d'habitat/régime juridique de l'immeuble, chauffage/eau chaude de
      // l'appartement) — noms de balises confirmés avec l'utilisateur,
      // à ne plus renommer sans le transmettre au propriétaire.
      collectif: bienRow.typeHabitat === "collectif",
      individuel: bienRow.typeHabitat === "individuel",
      copropriete: bienRow.regimeJuridique === "copropriete",
      monopropriete: bienRow.regimeJuridique === "mono_propriete",
      chauffageIndividuel: appartement.modeChauffage === "individuel",
      chauffageCollectif: appartement.modeChauffage === "collectif",
      eauChaudeIndividuelle: appartement.modeEauChaude === "individuel",
      eauChaudeCollective: appartement.modeEauChaude === "collectif",
      // Section GARANTS SOLIDAIRES + ligne "Acte de caution solidaire" des
      // pièces annexées : un bail sans garant reste valide (donnees-
      // completude.ts ne l'exige jamais) — sans ce drapeau, les deux
      // mentions "caution solidaire" restaient imprimées avec des champs
      // vides plutôt que masquées, un vrai gap constaté sur le bail
      // Ilan Devos (aucun garant).
      aGarant: cautionsPersonnePhysique.length > 0,
      garantieVisale: garantVisale !== null,
      // Accord de l'introduction (« la personne désignée… en qualité de
      // caution » / « les personnes désignées… en qualité de cautions »),
      // du paragraphe d'engagement, imprimé une seule fois après la liste
      // (« La caution se porte » / « Les cautions se portent »), et de la
      // phrase sur l'exemplaire annexé ; intitulés « Caution n » seulement
      // à partir de deux garants.
      plusieursCautions: cautionsPersonnePhysique.length > 1,
      // Mention "représentée par {gérant}" dans l'en-tête LE BAILLEUR
      // (chantier bail — corrections juridiques, commit C) : uniquement
      // pour un bailleur SCI, jamais pour un bailleur en nom propre — voir
      // sci ci-dessus (non-null uniquement quand bienRow.sciId est
      // renseigné). Indépendant du fait que le gérant soit lui-même
      // renseigné ou non (voir "[À COMPLÉTER]" ci-dessus) : le paragraphe
      // reste présent avec la mention à compléter, jamais masqué par
      // accident pour une SCI dont le gérant n'a pas encore été saisi.
      representantSci: sci !== null,
      // "Etat descriptif et inventaire du mobilier" (pièces annexées) :
      // mention meublé uniquement, décision arrêtée avant ce chantier
      // (docs/backlog.md, "Édition d'un bail") — l'inventaire lui-même
      // reste différé au futur module État des lieux, seule cette ligne
      // du bail vide/meublé est concernée ici.
      meuble: bail.typeBail === "meuble",
      // Clause d'extinction de solidarité (art. 8-1, VI, loi n° 89-462) :
      // n'a de sens qu'en cas de colocation réelle (plusieurs locataires
      // effectivement liés au bail), jamais pour un locataire seul.
      colocation: liensLocataires.length > 1,
      // Mention obligatoire loi n° 89-462, art. 3 (loyer du précédent
      // locataire) : deux variantes mutuellement exclusives selon que la
      // date de versement a pu être retrouvée ou non (aucun versement
      // enregistré pour le bail précédent — données antérieures au
      // rapprochement CSV, ou paiement jamais tracé).
      mentionLoyerPrecedentComplete: montantLoyerPrecedent !== null && dateVersementLoyerPrecedent !== null,
      mentionLoyerPrecedentMontantSeul: montantLoyerPrecedent !== null && dateVersementLoyerPrecedent === null,
      // Section XI (annexes) : simple présence, immeuble ou appartement
      // confondus (voir documentsDiagnostics ci-dessus).
      diagnosticDpePresent: categoriesDiagnosticsPresentes.has("dpe"),
      diagnosticElecGazPresent: categoriesDiagnosticsPresentes.has("elec_gaz"),
      diagnosticCrepPresent: categoriesDiagnosticsPresentes.has("crep_plomb"),
      diagnosticErpPresent: categoriesDiagnosticsPresentes.has("erp")
    });

    const utilisateurId = this.requestContext.getUtilisateurId();
    if (utilisateurId) {
      await this.auditService.logAccesDonneeSensible({
        entiteType: "bail_document_genere",
        entiteId: bailId,
        utilisateurId
      });
    }

    return { buffer, champsManquantsEnergie };
  }

  private rendreDocument(
    donneesBalises: Record<string, string>,
    cautions: Record<string, string | null>[],
    drapeaux: {
      clauseResolutoireAvant: boolean;
      clauseResolutoireApres: boolean;
      servitude: boolean;
      reconductionTacite: boolean;
      collectif: boolean;
      individuel: boolean;
      copropriete: boolean;
      monopropriete: boolean;
      chauffageIndividuel: boolean;
      chauffageCollectif: boolean;
      eauChaudeIndividuelle: boolean;
      eauChaudeCollective: boolean;
      aGarant: boolean;
      garantieVisale: boolean;
      plusieursCautions: boolean;
      representantSci: boolean;
      meuble: boolean;
      colocation: boolean;
      mentionLoyerPrecedentComplete: boolean;
      mentionLoyerPrecedentMontantSeul: boolean;
      diagnosticDpePresent: boolean;
      diagnosticElecGazPresent: boolean;
      diagnosticCrepPresent: boolean;
      diagnosticErpPresent: boolean;
    }
  ): Buffer {
    if (!existsSync(this.templatePath)) {
      // Jamais un "Internal Server Error" muet côté desktop (voir
      // docs/error-log.md) : le chemin résolu part dans les logs serveur
      // (utile pour diagnostiquer une image/déploiement mal configuré),
      // jamais dans le message renvoyé au client (pas d'information
      // d'infrastructure exposée à l'utilisateur final).
      this.logger.error(`Modèle de bail introuvable au chemin résolu : ${this.templatePath}`);
      throw new InternalServerErrorException(
        "Le modèle de bail est introuvable sur le serveur. Contactez l'administrateur."
      );
    }
    const contenu = readFileSync(this.templatePath, "binary");
    const zip = new PizZip(contenu);
    // Capturé AVANT le rendu : nécessaire à nettoyerMiseEnFormeBail pour
    // distinguer un paragraphe vide voulu (espacement du modèle) d'un
    // paragraphe vidé par une balise conditionnelle fausse.
    const xmlModele = zip.file("word/document.xml")!.asText();
    const document = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true });
    document.render({ ...donneesBalises, cautions, ...drapeaux });

    const zipRendu = document.getZip();
    const xmlRendu = zipRendu.file("word/document.xml")!.asText();
    zipRendu.file("word/document.xml", nettoyerMiseEnFormeBail(xmlModele, xmlRendu));
    return zipRendu.generate({ type: "nodebuffer" }) as Buffer;
  }
}
