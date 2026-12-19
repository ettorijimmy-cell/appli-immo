import { randomUUID } from "crypto";
import path from "path";
import { ConfigModule } from "@nestjs/config";
import { BadRequestException } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  appartements,
  bailLocataires,
  baux,
  bien as bienTable,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  documents,
  garants as garantsTable,
  indicesIrl,
  journalAudit,
  organisations,
  paiements,
  proprietaire,
  utilisateurs,
  type Database
} from "db";
import { and, eq } from "drizzle-orm";
import PizZip from "pizzip";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BailLocatairesModule } from "../bail-locataires/bail-locataires.module";
import { BailLocatairesService } from "../bail-locataires/bail-locataires.service";
import { BauxModule } from "../baux/baux.module";
import { BauxService } from "../baux/baux.service";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CommonModule } from "../common/common.module";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { GarantsModule } from "../garants/garants.module";
import { GarantsService } from "../garants/garants.service";
import { LocatairesModule } from "../locataires/locataires.module";
import { LocatairesService } from "../locataires/locataires.service";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";
import { BailDocumentDocxModule } from "./bail-document-docx.module";
import { BailDocumentDocxService, MESSAGE_CONTRAT_VISALE_MANQUANT } from "./bail-document-docx.service";

// Fixture committée, délibérément distincte du modèle réel
// (apps/backend/src/bail-document-docx/assets/modele-bail.docx, utilisé
// en production) — historiquement une copie corrigée pendant que le
// fichier réel accumulait encore des balises cassées ("]" au lieu de
// "}") et des blocs conditionnels manquants ; les deux fichiers sont
// alignés depuis, mais restent deux fichiers séparés à mettre à jour
// ensemble (jamais un lien symbolique ni une copie automatique) — voir
// aGarant qui masque le paragraphe "caution solidaire" (GARANTS
// SOLIDAIRES) et la ligne "Acte de caution solidaire" des pièces
// annexées quand aucun garant n'est rattaché ; meuble qui masque la
// ligne "Etat descriptif et inventaire du mobilier" pour un bail vide.
const FIXTURE_TEMPLATE = path.join(__dirname, "__fixtures__", "modele-bail-test.docx");
process.env["BAIL_DOCUMENT_DOCX_TEMPLATE_PATH"] = FIXTURE_TEMPLATE;

// Même motif que etat-des-lieux-document-docx.integration.spec.ts (voir
// son commentaire) : chaque test rend un bail docx complet. Seuls, les plus
// longs prennent jusqu'à 1,2 s sur le poste de dev, jusqu'à 3 s sous la
// charge de la suite complète, et l'un d'eux a dépassé le défaut Vitest
// (5000ms) une fois en suite complète locale (chantier garants, commit 3),
// vert seul et en CI — audit du 2026-11-11 (tmp/).
vi.setConfig({ testTimeout: 20000 });

function texteDuDocx(buffer: Buffer): string {
  const zip = new PizZip(buffer);
  const documentXml = zip.files["word/document.xml"];
  if (!documentXml) {
    throw new Error("word/document.xml introuvable dans le .docx généré");
  }
  const xml = documentXml.asText();
  return [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(" ");
}

// Texte du bail sans l'article « PROTECTION DES DONNEES PERSONNELLES »
// (décisions du 2026-12-12) : sa phrase « puis 3 ans après la clôture de
// ses comptes » ne doit pas être confondue avec une durée de contrat.
function sansArticleRgpd(texte: string): string {
  const debut = texte.indexOf("PROTECTION DES DONNEES PERSONNELLES");
  const fin = texte.indexOf("PIECES ANNEXEES AU CONTRAT, CLES");
  if (debut === -1 || fin <= debut) {
    throw new Error("Article RGPD introuvable ou mal placé dans le bail généré");
  }
  return texte.slice(0, debut) + texte.slice(fin);
}

describe("Génération docx du bail (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let locatairesService: LocatairesService;
  let garantsService: GarantsService;
  let bauxService: BauxService;
  let bailLocatairesService: BailLocatairesService;
  let versementsService: VersementsService;
  let bailDocumentDocxService: BailDocumentDocxService;
  let requestContextService: RequestContextService;
  let db: Database;
  let userId: string;
  let organisationId: string;

  beforeEach(async () => {
    db = await begin();

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        DatabaseModule,
        AuditModule,
        UsersModule,
        AuthModule,
        ScisModule,
        BienModule,
        AppartementsModule,
        LocatairesModule,
        GarantsModule,
        BauxModule,
        BailLocatairesModule,
        VersementsModule,
        BailDocumentDocxModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    scisService = moduleRef.get(ScisService);
    bienService = moduleRef.get(BienService);
    appartementsService = moduleRef.get(AppartementsService);
    locatairesService = moduleRef.get(LocatairesService);
    garantsService = moduleRef.get(GarantsService);
    bauxService = moduleRef.get(BauxService);
    bailLocatairesService = moduleRef.get(BailLocatairesService);
    versementsService = moduleRef.get(VersementsService);
    bailDocumentDocxService = moduleRef.get(BailDocumentDocxService);
    requestContextService = moduleRef.get(RequestContextService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Bail Docx Intégration" })
      .returning();
    if (!organisation) {
      throw new Error("Échec de l'insertion de l'organisation de test");
    }

    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `bail-docx-integration-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "BailDocx",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) {
      throw new Error("Échec de l'insertion de l'utilisateur de test");
    }
    userId = user.id;
    organisationId = organisation.id;
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  // Fiche du bailleur en nom propre, adresse complète par défaut.
  async function creerProprietaire(
    valeurs: Partial<Pick<typeof proprietaire.$inferInsert, "adresse" | "codePostal" | "ville">> = {}
  ): Promise<string> {
    const [fiche] = await db
      .insert(proprietaire)
      .values({
        organisationId,
        prenom: "Bernard",
        nom: "Martin",
        adresse: "3 place du Bailleur",
        codePostal: "19100",
        ville: "Brive",
        telephone: "0555000000",
        ...valeurs
      })
      .returning();
    return fiche!.id;
  }

  // Assemble uniquement SCI/immeuble/appartement (partie commune à tous
  // les dossiers de test), pour permettre à un même appartement de porter
  // plusieurs baux successifs (bail précédent + nouveau bail) sans dupliquer
  // ce montage.
  async function creerAppartementDeBase(estFamiliale = true) {
    const sci = await scisService.create(userId, { nom: "SCI Docx Test", regimeFiscal: "IR", adresse: "1 rue de Test", codePostal: "75001", ville: "Paris" });
    await scisService.update(sci.id, { telephone: "0555555555", estFamiliale });

    const bien = await bienService.create(userId, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Docx Test",
      adresse: "17 avenue du Test",
      codePostal: "19100",
      ville: "Brive",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    // annee_construction n'est exposée par aucun DTO à ce jour (gap
    // pré-existant, voir le rapport de ce chantier) — écriture directe en
    // base pour ce test, en attendant que le formulaire bien l'expose.
    await db.update(bienTable).set({ anneeConstruction: 1998 }).where(eq(bienTable.id, bien.id));

    const appartement = await appartementsService.create({
      bienId: bien.id,
      numero: "rdc",
      type: "T3",
      surface: "60.00",
      loyerReference: "650.00",
      nombrePiecesPrincipales: 3,
      modeChauffage: "individuel",
      modeEauChaude: "individuel"
    });
    await appartementsService.update(appartement.id, {
      equipementCuisine: "Plaques, four, réfrigérateur",
      dependancesAnnexes: "Cave"
    });

    return { sci, bien, appartement };
  }

  // Assemble un dossier complet (SCI, immeuble, appartement, locataire,
  // bail, garant) avec TOUS les champs requis par validerCompletudeGenerationBail
  // renseignés — `surcharges` permet à un test de rendre un champ précis
  // manquant ou de changer le régime, sans dupliquer tout le montage.
  async function creerDossierComplet(
    options: {
      dateDebut?: string;
      avecGarant?: boolean;
      avecIrl?: boolean;
      typeBail?: "vide" | "meuble";
      estFamiliale?: boolean;
      garantSansAdresse?: boolean;
    } = {}
  ) {
    const dateDebut = options.dateDebut ?? "2026-07-01";
    const avecGarant = options.avecGarant ?? true;
    const avecIrl = options.avecIrl ?? true;
    const typeBail = options.typeBail ?? "vide";
    const estFamiliale = options.estFamiliale ?? true;

    if (avecIrl) {
      // annee 9999 : valeur délibérément hors de toute plage réaliste,
      // pour ne jamais entrer en collision avec une vraie ligne publiée
      // par l'INSEE et déjà présente en base dev (contrainte d'unicité
      // (annee, trimestre) partagée avec les données réelles, pas
      // seulement entre transactions de test isolées — un vrai bug
      // constaté : ce test entrait en conflit avec la ligne 2026-Q2
      // réellement synchronisée pendant ce chantier). date_recuperation
      // = maintenant, jamais périmée par défaut.
      await db.insert(indicesIrl).values({ annee: 9999, trimestre: 2, valeur: "148.37" });
    }

    const { sci, bien, appartement } = await creerAppartementDeBase(estFamiliale);

    const locataire = await locatairesService.create(userId, { nom: "Devos", prenom: "Ilan" });
    await locatairesService.update(locataire.id, {
      adresse: "1 rue du Locataire",
      codePostal: "19100",
      ville: "Brive",
      dateNaissance: "1990-05-12",
      telephone: "0611111111",
      email: "ilan.devos@example.com"
    });

    const bail = await bauxService.create({
      appartementId: appartement.id,
      typeBail,
      dateDebut,
      loyerMensuel: "650.00",
      depotGarantie: "650.00",
      provisionsCharges: "30.00",
      jourEcheance: 5
    });

    await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });

    if (avecGarant) {
      await garantsService.create({
        bailId: bail.id,
        nom: "Durand",
        prenom: "Claire",
        typeGarantie: "personne_physique",
        dateNaissance: "1965-03-20",
        lieuNaissance: "Lyon",
        nationalite: "Française",
        ...(options.garantSansAdresse ? {} : { adresse: "8 rue de la Caution", codePostal: "69002", ville: "Lyon" })
      });
    }

    return { sci, bien, appartement, locataire, bail };
  }

  it("génère un .docx complet quand toutes les données requises sont présentes (régime avant le 1er octobre 2026)", async () => {
    const { bail, sci, locataire } = await creerDossierComplet({ dateDebut: "2026-07-01" });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    expect(buffer.length).toBeGreaterThan(0);
    // Signature d'un fichier zip (tout .docx en est un) : "PK".
    expect(buffer.subarray(0, 2).toString("ascii")).toBe("PK");

    const texte = texteDuDocx(buffer);
    expect(texte).toContain(sci.nom);
    expect(texte).toContain(`${locataire.prenom} ${locataire.nom}`);
    expect(texte).toContain("650,00");

    // Régime avant le 1er octobre 2026 : "deux mois", jamais "six semaines".
    expect(texte).toContain("deux mois");
    expect(texte).not.toContain("six semaines");
    expect(texte).not.toContain("Servitude de résidence principale");

    // Durée légale dérivée de est_familiale=true (SCI familiale, 3 ans) :
    // date de fin = dernier jour inclus de 36 mois depuis le 2026-07-01
    // (décision 8, comme l'acte de cautionnement) = 2029-06-30.
    expect(texte).toMatch(/Date de fin de bail\s*:\s*30\/06\/2029/);
    expect(texte).not.toContain("01/07/2029");

    // Vraie valeur IRL insérée, jamais un texte à compléter ; virgule
    // décimale aux deux endroits du bail (décision 9, comme l'acte).
    expect(texte).toMatch(/Valeur IRL\s*:\s*148,37/);
    expect(texte).toMatch(/au jour des présentes est\s*148,37/);
    expect(texte).not.toContain("148.37");
    expect(texte).not.toContain("non disponible");

    // Locataire seul (pas de colocation) : jamais la clause d'extinction de
    // solidarité (art. 8-1, réservée aux baux à plusieurs locataires).
    expect(texte).not.toContain("article 8-1");
    // Aucun bail précédent sur cet appartement : jamais la mention du loyer
    // du précédent locataire (art. 3, loi n° 89-462).
    expect(texte).not.toContain("le précédent locataire ayant quitté");

    // Aucun document diagnostic rattaché : les 4 lignes de la section
    // PIECES ANNEXEES restent absentes.
    expect(texte).not.toContain("Diagnostic de performance énergétique");
    expect(texte).not.toContain("Constat de risque d'exposition au plomb");
    expect(texte).not.toContain("installation intérieure d'électricité et de gaz");
    expect(texte).not.toContain("risques naturels et technologiques");

    // Mention obligatoire et inconditionnelle (item 3, liste officielle
    // décret n° 2015-587, annexe 1, section XI) : toujours présente, quel
    // que soit le bail.
    expect(texte).toContain(
      "Une notice d'information relative aux droits et obligations des locataires et des bailleurs."
    );

    // Garant présent (avecGarant par défaut) : le paragraphe d'engagement
    // de caution solidaire doit apparaître (phrase précise, distincte de
    // la mention "caution solidaire" du bloc signature qui reste toujours
    // imprimée, garant ou non).
    expect(texte).toContain("caution solidaire du locataire");
    // Adresse du garant saisissable depuis le 2026-11-07 : imprimée.
    expect(texte).toContain("8 rue de la Caution");
    expect(texte).toContain("69002");

    // Bail vide (typeBail par défaut) : jamais la mention réservée au
    // meublé (inventaire de mobilier, docs/backlog.md).
    expect(texte).not.toContain("inventaire du mobilier");
  });

  // Corrige le bug bailleur découvert pendant l'audit Étape 4 quittance
  // (docs/backlog.md, 2026-08-31) : avant le correctif, genererDocumentBailDocx
  // levait NotFoundException("SCI introuvable") dès que bien.sciId était NULL
  // — cas réel et valide depuis la migration Bien (proprietaireType=
  // 'personne_physique'), pas théorique.
  it("génère un .docx complet pour un bailleur en nom propre (proprietaireType='personne_physique'), sans SCI", async () => {
    await db.insert(indicesIrl).values({ annee: 9998, trimestre: 2, valeur: "148.37" });

    const bien = await bienService.create(userId, {
      type: "maison",
      proprietaireType: "personne_physique",
      proprietaireId: await creerProprietaire(),
      adresse: "5 chemin de la Maison",
      codePostal: "19100",
      ville: "Brive"
    });
    await db.update(bienTable).set({ anneeConstruction: 1998 }).where(eq(bienTable.id, bien.id));
    const appartement = await appartementsService.create({
      bienId: bien.id,
      numero: "unique",
      type: "T3",
      surface: "60.00",
      loyerReference: "650.00",
      nombrePiecesPrincipales: 3,
      modeChauffage: "individuel",
      modeEauChaude: "individuel"
    });
    await appartementsService.update(appartement.id, {
      equipementCuisine: "Plaques, four, réfrigérateur",
      dependancesAnnexes: "Cave"
    });

    const locataire = await locatairesService.create(userId, { nom: "Devos", prenom: "Ilan" });
    await locatairesService.update(locataire.id, {
      adresse: "1 rue du Locataire",
      codePostal: "19100",
      ville: "Brive",
      dateNaissance: "1990-05-12",
      telephone: "0611111111",
      email: "ilan.devos@example.com"
    });

    const bail = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2026-07-01",
      loyerMensuel: "650.00",
      depotGarantie: "650.00",
      provisionsCharges: "30.00",
      jourEcheance: 5
    });
    await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    expect(buffer.length).toBeGreaterThan(0);
    const texte = texteDuDocx(buffer);
    // Balise "Nom de la SCI" (nom figé côté fichier Word) porte désormais
    // le nom du bailleur en nom propre.
    expect(texte).toContain("Bernard Martin");
    // De même pour l'adresse et le téléphone : ceux de la fiche propriétaire.
    const enTete = texte.slice(0, texte.indexOf("5 chemin de la Maison"));
    expect(enTete).toContain("3 place du Bailleur");
    expect(enTete).toContain("0555000000");
    // Durée légale automatique (3 ans, aucun choix humain) : date de fin =
    // dernier jour inclus de 36 mois depuis le 2026-07-01 = 2029-06-30
    // (décision 8), comme le régime SCI familiale.
    expect(texte).toMatch(/Date de fin de bail\s*:\s*30\/06\/2029/);
  });

  it("bloque si aucune valeur IRL n'existe en base", async () => {
    const { bail } = await creerDossierComplet({ avecIrl: false });
    // Vide la table dans cette transaction (annulé au rollback) : la base
    // de dev partagée peut déjà contenir de vraies lignes synchronisées
    // par le job réel, indépendamment de ce test — ne jamais supposer la
    // table vide sans le garantir explicitement.
    await db.delete(indicesIrl);

    let erreur: unknown;
    try {
      await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );
    } catch (err) {
      erreur = err;
    }

    expect(erreur).toBeInstanceOf(BadRequestException);
    const reponse = (erreur as BadRequestException).getResponse() as { champsManquants: string[] };
    expect(reponse.champsManquants).toContain(
      "Indice de référence des loyers (IRL) — aucune valeur récente disponible"
    );
  });

  it("bloque si la dernière valeur IRL connue est périmée (plus de 4 mois)", async () => {
    const { bail } = await creerDossierComplet({ avecIrl: false });
    // Même précaution que le test précédent : ne jamais supposer la table
    // vide, la base de dev partagée peut déjà contenir de vraies lignes.
    await db.delete(indicesIrl);
    const dateRecuperationPerimee = new Date();
    dateRecuperationPerimee.setMonth(dateRecuperationPerimee.getMonth() - 5);
    await db.insert(indicesIrl).values({ annee: 2025, trimestre: 1, valeur: "145.00", dateRecuperation: dateRecuperationPerimee });

    let erreur: unknown;
    try {
      await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );
    } catch (err) {
      erreur = err;
    }

    expect(erreur).toBeInstanceOf(BadRequestException);
    const reponse = (erreur as BadRequestException).getResponse() as { champsManquants: string[] };
    expect(reponse.champsManquants).toContain(
      "Indice de référence des loyers (IRL) — aucune valeur récente disponible"
    );
  });

  it("régime à partir du 1er octobre 2026 avec servitude explicitement demandée", async () => {
    const { bail } = await creerDossierComplet({ dateDebut: "2026-10-01" });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, { servitudeResidencePrincipale: true })
    );

    const texte = texteDuDocx(buffer);
    expect(texte).toContain("six semaines");
    expect(texte).not.toContain("deux mois après la date d'un commandement");
    // Section II.B (DESTINATION EXCLUSIVE DES LOCAUX).
    expect(texte).toContain("Servitude de résidence principale");
    // Section VIII (CLAUSE RESOLUTOIRE) : motif ajouté par le décret
    // n° 2026-596 lui-même (art. L. 151-14-1 du code de l'urbanisme, délai
    // de mise en demeure du maire selon l'art. L. 481-4, II du même code) —
    // même flag servitude, deuxième mention distincte dans le document.
    expect(texte).toContain(
      "Il en est de même, lorsque le logement est soumis à l'obligation prévue à l'article L. 151-14-1 du code de l'urbanisme, pour le non-respect de l'obligation de l'occuper exclusivement à titre de résidence principale. Dans ce dernier cas, la clause ne peut produire effet qu'à l'expiration d'un délai de mise en demeure fixé par le maire conformément au II de l'article L. 481-4 du code de l'urbanisme."
    );
  });

  it("ne mentionne jamais la servitude si le paramètre n'est pas explicitement fourni, même après le 1er octobre 2026", async () => {
    const { bail } = await creerDossierComplet({ dateDebut: "2026-10-01" });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const texte = texteDuDocx(buffer);
    expect(texte).not.toContain("Servitude de résidence principale");
    expect(texte).not.toContain("L. 481-4");
  });

  it("bloque avec la liste COMPLÈTE des champs manquants, pas seulement le premier trouvé", async () => {
    const { bien, appartement, bail } = await creerDossierComplet();

    // Rend PLUSIEURS champs manquants à la fois, sur des entités
    // différentes. equipementCuisine/anneeConstruction ne peuvent pas être
    // remis à null via l'API (un DTO optionnel omis signifie "ne pas
    // modifier", pas "effacer") : écriture directe en base pour simuler
    // une donnée jamais renseignée.
    await db.update(bienTable).set({ anneeConstruction: null }).where(eq(bienTable.id, bien.id));
    await db.update(appartements).set({ equipementCuisine: null }).where(eq(appartements.id, appartement.id));

    let erreur: unknown;
    try {
      await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );
    } catch (err) {
      erreur = err;
    }

    expect(erreur).toBeInstanceOf(BadRequestException);
    const reponse = (erreur as BadRequestException).getResponse() as { champsManquants: string[] };
    expect(reponse.champsManquants).toContain("Année de construction de l'immeuble");
    expect(reponse.champsManquants).toContain("Équipement de la cuisine");
    // La génération ne doit produire AUCUN document partiel.
  });

  it("un bail sans garant génère normalement, sans jamais signaler de champ garant manquant", async () => {
    const { bail } = await creerDossierComplet({ avecGarant: false });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    expect(buffer.length).toBeGreaterThan(0);

    // Sans garant, le paragraphe d'engagement de caution solidaire ne
    // doit jamais être imprimé avec des champs vides — masqué (gap réel
    // constaté sur le bail Ilan Devos, aucun garant rattaché). La mention
    // "caution solidaire" du bloc signature (toujours présente, garant ou
    // non) n'est pas concernée par ce test.
    const texte = texteDuDocx(buffer);
    expect(texte).not.toContain("caution solidaire du locataire");
  });

  it("un bail meublé mentionne l'inventaire de mobilier, jamais un bail vide", async () => {
    const { bail: bailVide } = await creerDossierComplet({ typeBail: "vide" });
    const { buffer: bufferVide } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bailVide.id, {})
    );
    expect(texteDuDocx(bufferVide)).not.toContain("inventaire du mobilier");

    const { bail: bailMeuble } = await creerDossierComplet({ typeBail: "meuble", avecIrl: false });
    const { buffer: bufferMeuble } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bailMeuble.id, {})
    );
    expect(texteDuDocx(bufferMeuble)).toContain("inventaire du mobilier");
  });

  // Point 25 (décision 2 du 2026-12-19) : provisions sur charges seulement,
  // régularisation annuelle (art. 23, art. 25-10 1°) ; jamais « forfait ».
  it("charges : provisions mensuelles avec régularisation annuelle, jamais « ou forfait » (vide et meublé)", async () => {
    for (const typeBail of ["vide", "meuble"] as const) {
      const { bail } = await creerDossierComplet({ typeBail, avecIrl: typeBail === "vide" });
      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );
      const texte = texteDuDocx(buffer);
      expect(texte).toContain(
        "Le paiement de ces charges donnera lieu au paiement de provisions mensuelles justifiées par les résultats constatés par l’année précédente ou par l’état prévisionnel des dépenses pour l’année en cours. Ces provisions font l’objet d’une régularisation annuelle."
      );
      expect(texte).not.toContain("forfait");
    }
  });

  // Option A (décision du 2026-11-07) : l'adresse du garant est imprimée si
  // elle est saisie, jamais exigée par le contrôle de complétude.
  it("génère normalement un bail dont le garant n'a pas d'adresse, sans signaler de champ manquant", async () => {
    const { bail } = await creerDossierComplet({ garantSansAdresse: true });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const texte = texteDuDocx(buffer);
    expect(texte).toContain("caution solidaire du locataire");
    expect(texte).not.toContain("8 rue de la Caution");
  });

  // Commit 3 du chantier garants (2026-11-07) : tous les garants imprimés,
  // dans l'ordre de saisie (created_at, puis id). Dans une même transaction
  // de test, created_at vaut now() pour toutes les lignes : il est fixé
  // explicitement ici, à l'inverse de l'ordre d'insertion, pour prouver que
  // l'ordre vient bien de created_at et pas de l'ordre de retour de la base.
  it("imprime tous les garants dans l'ordre de saisie, engagement au pluriel une seule fois, une ligne d'annexe par caution", async () => {
    const { bail } = await creerDossierComplet();
    const [claire] = await db.select().from(garantsTable).where(eq(garantsTable.bailId, bail.id));
    const paul = await garantsService.create({
      bailId: bail.id,
      nom: "Martin",
      prenom: "Paul",
      typeGarantie: "personne_physique",
      dateNaissance: "1960-01-15",
      lieuNaissance: "Tulle",
      nationalite: "Française",
      adresse: "4 place du Second Garant",
      codePostal: "19000",
      ville: "Tulle"
    });
    await db.update(garantsTable).set({ createdAt: new Date("2026-01-02T10:00:00Z") }).where(eq(garantsTable.id, claire!.id));
    await db.update(garantsTable).set({ createdAt: new Date("2026-01-01T10:00:00Z") }).where(eq(garantsTable.id, paul.id));

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );
    const texte = texteDuDocx(buffer);

    // Identité : Paul (saisi le premier) puis Claire, chacun avec son adresse.
    expect(texte.indexOf("Paul Martin")).toBeGreaterThan(-1);
    expect(texte.indexOf("Paul Martin")).toBeLessThan(texte.indexOf("Claire Durand"));
    expect(texte).toContain("4 place du Second Garant");
    expect(texte).toContain("8 rue de la Caution");
    // Introduction au pluriel ; intitulé « Caution n » devant chaque bloc.
    expect(texte).toContain("garantie par les personnes désignées ci-dessous en qualité de cautions:");
    expect(texte.indexOf("Caution 1")).toBeGreaterThan(-1);
    expect(texte.indexOf("Caution 1")).toBeLessThan(texte.indexOf("Paul Martin"));
    expect(texte.indexOf("Caution 2")).toBeGreaterThan(texte.indexOf("Paul Martin"));
    expect(texte.indexOf("Caution 2")).toBeLessThan(texte.indexOf("Claire Durand"));

    // Engagement : une seule fois, au pluriel, après la liste.
    expect(texte.split("aux bénéfices de discussion et de division").length - 1).toBe(1);
    expect(texte).toContain("Les cautions se portent cautions solidaires du locataire et renoncent");
    expect(texte).not.toContain("La caution se porte caution solidaire");
    expect(texte.indexOf("Les cautions se portent")).toBeGreaterThan(texte.indexOf("Claire Durand"));
    expect(texte).toContain("Un exemplaire de l’engagement de chaque caution est annexé au présent bail.");

    // Pièces annexées : une ligne par caution, même ordre.
    const ligneAnnexePaul = texte.indexOf("Acte de caution solidaire. Nom de la caution : Paul Martin");
    const ligneAnnexeClaire = texte.indexOf("Acte de caution solidaire. Nom de la caution : Claire Durand");
    expect(ligneAnnexePaul).toBeGreaterThan(-1);
    expect(ligneAnnexeClaire).toBeGreaterThan(ligneAnnexePaul);
  });

  it("un seul garant : engagement au singulier, une seule ligne d'annexe portant son nom", async () => {
    const { bail } = await creerDossierComplet();

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );
    const texte = texteDuDocx(buffer);

    expect(texte).toContain("La caution se porte caution solidaire du locataire et renonce");
    expect(texte).not.toContain("Les cautions se portent");
    // Introduction au singulier, aucun intitulé « Caution n ».
    expect(texte).toContain("garantie par la personne désignée ci-dessous en qualité de caution:");
    expect(texte).not.toContain("les personnes désignées");
    expect(texte).not.toMatch(/Caution \d/);
    expect(texte).toContain("Un exemplaire de l’engagement de la caution est annexé au présent bail.");
    expect(texte.split("Acte de caution solidaire. Nom de la caution :").length - 1).toBe(1);
    expect(texte).toContain("Acte de caution solidaire. Nom de la caution : Claire Durand");
  });

  it("un garant archivé n'est ni imprimé ni compté dans l'accord", async () => {
    const { bail } = await creerDossierComplet();
    const archive = await garantsService.create({
      bailId: bail.id,
      nom: "Archive",
      prenom: "Garant",
      typeGarantie: "personne_physique",
      dateNaissance: "1960-01-15",
      lieuNaissance: "Tulle",
      nationalite: "Française"
    });
    await db.update(garantsTable).set({ archivedAt: new Date() }).where(eq(garantsTable.id, archive.id));

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );
    const texte = texteDuDocx(buffer);

    expect(texte).not.toContain("Garant Archive");
    expect(texte).toContain("La caution se porte caution solidaire du locataire");
  });

  // Ordre des locataires (décision du 2026-11-07) : le titulaire occupe
  // toujours le premier emplacement du modèle, même rattaché après le
  // colocataire.
  it("imprime le titulaire en premier même s'il a été rattaché au bail après le colocataire", async () => {
    // Sans garant (chantier garants, 2026-11-08) : une caution sur un bail
    // en colocation doit préciser « Caution de », hors sujet ici.
    const { bail, locataire } = await creerDossierComplet({ avecGarant: false });
    // Le lien titulaire créé par creerDossierComplet est archivé puis
    // recréé APRÈS le lien colocataire : sans tri, la base renverrait le
    // colocataire en premier (ordre d'insertion) et l'imprimerait à la
    // place du titulaire. Dans la transaction de test, created_at est le
    // même pour tous les liens : c'est bien le rôle qui décide ici.
    const [lienTitulaireInitial] = await db
      .select()
      .from(bailLocataires)
      .where(and(eq(bailLocataires.bailId, bail.id), eq(bailLocataires.role, "titulaire")));
    await bailLocatairesService.archive(lienTitulaireInitial!.id);
    const colocataire = await locatairesService.create(userId, { nom: "Antérieur", prenom: "Colocataire" });
    await locatairesService.update(colocataire.id, { adresse: "2 rue du Colocataire", codePostal: "19100", ville: "Brive" });
    await bailLocatairesService.create({ bailId: bail.id, locataireId: colocataire.id, role: "colocataire" });
    await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );
    const texte = texteDuDocx(buffer);

    // Emplacement titulaire (« Nom : … », adresse, e-mail du titulaire)
    // avant l'emplacement colocataire.
    const indexTitulaire = texte.indexOf(`${locataire.prenom} ${locataire.nom}`);
    const indexColocataire = texte.indexOf("Colocataire Antérieur");
    expect(indexTitulaire).toBeGreaterThan(-1);
    expect(indexColocataire).toBeGreaterThan(indexTitulaire);
    expect(texte.indexOf("1 rue du Locataire")).toBeLessThan(texte.indexOf("2 rue du Colocataire"));
  });

  // « Caution de » (commit 4 garants, 2026-11-08) : « , caution de [Prénom
  // Nom] » après le nom de la caution, dans le bloc identité et dans sa
  // ligne d'annexe, quand le garant est rattaché à un locataire du bail.
  async function creerColocationAvecGarantsRattaches() {
    const { bail, locataire } = await creerDossierComplet();
    const colocataire = await locatairesService.create(userId, { nom: "Petit", prenom: "Hugo" });
    await locatairesService.update(colocataire.id, { adresse: "2 rue du Colocataire", codePostal: "19100", ville: "Brive" });
    const lienColocataire = await bailLocatairesService.create({
      bailId: bail.id,
      locataireId: colocataire.id,
      role: "colocataire"
    });
    const [claire] = await db.select().from(garantsTable).where(eq(garantsTable.bailId, bail.id));
    await garantsService.update(claire!.id, { locataireId: locataire.id });
    await garantsService.create({
      bailId: bail.id,
      nom: "Martin",
      prenom: "Paul",
      typeGarantie: "personne_physique",
      dateNaissance: "1960-01-15",
      lieuNaissance: "Tulle",
      nationalite: "Française",
      locataireId: colocataire.id
    });
    return { bail, locataire, colocataire, lienColocataire };
  }

  it("imprime « caution de [Prénom Nom] » après le nom de chaque caution rattachée, dans l'identité et dans sa ligne d'annexe", async () => {
    const { bail } = await creerColocationAvecGarantsRattaches();

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );
    const texte = texteDuDocx(buffer);

    expect(texte).toContain("Claire Durand, caution de Ilan Devos");
    expect(texte).toContain("Paul Martin, caution de Hugo Petit");
    expect(texte.split(", caution de Ilan Devos").length - 1).toBe(2);
    expect(texte.split(", caution de Hugo Petit").length - 1).toBe(2);
    expect(texte).toContain("Acte de caution solidaire. Nom de la caution : Claire Durand, caution de Ilan Devos");
    expect(texte).toContain("Acte de caution solidaire. Nom de la caution : Paul Martin, caution de Hugo Petit");
  });

  it("omet la mention pour un garant non rattaché et pour un garant dont le locataire a quitté le bail, le garant restant listé", async () => {
    const { bail, lienColocataire } = await creerColocationAvecGarantsRattaches();
    await garantsService.create({
      bailId: bail.id,
      nom: "Sans",
      prenom: "Rattachement",
      typeGarantie: "personne_physique",
      dateNaissance: "1970-06-01",
      lieuNaissance: "Brive",
      nationalite: "Française"
    });
    await bailLocatairesService.archive(lienColocataire.id);

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );
    const texte = texteDuDocx(buffer);

    expect(texte).toContain("Claire Durand, caution de Ilan Devos");
    expect(texte).not.toContain("Hugo Petit");
    expect(texte).toContain("Acte de caution solidaire. Nom de la caution : Paul Martin ");
    expect(texte).toContain("Acte de caution solidaire. Nom de la caution : Rattachement Sans ");
    expect(texte.split(", caution de").length - 1).toBe(2);
    expect(texte.split("Acte de caution solidaire. Nom de la caution :").length - 1).toBe(3);
  });

  // Nationalité plus demandée ni imprimée (point 10, décision 2 du
  // 2026-12-19).
  it("bloque si un garant rattaché a des champs manquants (date/lieu de naissance), jamais la nationalité", async () => {
    const { bail } = await creerDossierComplet({ avecGarant: false });
    await garantsService.create({
      bailId: bail.id,
      nom: "Incomplet",
      prenom: "Garant",
      typeGarantie: "personne_physique"
      // dateNaissance/lieuNaissance/nationalite volontairement absents
    });

    let erreur: unknown;
    try {
      await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );
    } catch (err) {
      erreur = err;
    }

    expect(erreur).toBeInstanceOf(BadRequestException);
    const reponse = (erreur as BadRequestException).getResponse() as { champsManquants: string[] };
    expect(reponse.champsManquants).toContain("Garant — date de naissance");
    expect(reponse.champsManquants).toContain("Garant — lieu de naissance");
    expect(reponse.champsManquants).not.toContain("Garant — nationalité");
  });

  it("caution avec une nationalité déjà en base : jamais imprimée (point 10)", async () => {
    const { bail } = await creerDossierComplet();
    const texte = texteDuDocx(
      (
        await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
          bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
        )
      ).buffer
    );
    expect(texte).toContain("Acte de caution solidaire");
    expect(texte).not.toContain("Nationalité");
    expect(texte).not.toContain("Française");
  });

  it("consigne un accès dans journal_audit à chaque génération réussie", async () => {
    const { bail } = await creerDossierComplet();

    await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const entrees = await db.select().from(journalAudit).where(eq(journalAudit.entiteId, bail.id));
    expect(entrees).toHaveLength(1);
    expect(entrees[0]).toMatchObject({
      entiteType: "bail_document_genere",
      entiteId: bail.id,
      action: "acces",
      utilisateurId: userId
    });
  });

  it("ne consigne rien dans journal_audit si la génération échoue (champs manquants)", async () => {
    const { appartement, bail } = await creerDossierComplet();
    await db.update(appartements).set({ equipementCuisine: null }).where(eq(appartements.id, appartement.id));

    await requestContextService
      .executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      )
      .catch(() => undefined);

    const entrees = await db.select().from(journalAudit).where(eq(journalAudit.entiteId, bail.id));
    expect(entrees).toHaveLength(0);
  });

  // Plafond légal du dépôt de garantie (lot A du 2026-12-11 ; loi
  // n° 89-462, art. 22, al. 1 et art. 25-6) : un bail Word n'imprime
  // jamais, à côté du libellé « un mois » / « deux mois », un dépôt
  // au-delà du plafond. Bail saisi avant le contrôle : dépôt écrit
  // directement en base, sur l'id exact (état inatteignable par l'API).
  it("bloque un dépôt au-delà du plafond légal (bail vide : un mois), sans journal d'accès", async () => {
    const { bail } = await creerDossierComplet();
    await db.update(baux).set({ depotGarantie: "650.01" }).where(eq(baux.id, bail.id));

    let erreur: unknown;
    try {
      await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );
    } catch (err) {
      erreur = err;
    }

    expect(erreur).toBeInstanceOf(BadRequestException);
    expect((erreur as BadRequestException).message).toBe(
      "Génération impossible. Le dépôt de garantie (650,01 €) dépasse le plafond légal pour un bail vide : un mois de loyer en principal, soit 650,00 € au plus (loi n° 89-462, art. 22)."
    );
    const entrees = await db.select().from(journalAudit).where(eq(journalAudit.entiteId, bail.id));
    expect(entrees).toHaveLength(0);
  });

  // Point 39 (décision 2 du 2026-12-19) : plafond comparé au loyer hors
  // charges à la signature. Décision 13 : une correction (erreur de saisie)
  // faite avant toute indexation remplace le loyer à la signature ; après
  // une indexation, une correction ne le change plus.
  async function genererBail(bailId: string) {
    return requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bailId, {})
    );
  }

  async function corrigerLeLoyer(bailId: string, nouveauLoyer: string) {
    await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bauxService.corrigerLoyer(bailId, { nouveauLoyer, motif: "Test : erreur de saisie du loyer" })
    );
  }

  it("indexation puis correction à la baisse (650 → 670 → 600) : plafond sur 650 €, dépôt de 650 € accepté", async () => {
    const { bail } = await creerDossierComplet({ dateDebut: "2025-07-01" });
    await bauxService.update(bail.id, { trimestreReferenceRevision: 2 });
    await bauxService.activer(bail.id);
    await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "2026-07-01", nouveauLoyer: "670.00", motif: "Test : révision" })
    );
    await corrigerLeLoyer(bail.id, "600.00");
    const [apres] = await db.select().from(baux).where(eq(baux.id, bail.id));
    expect(apres?.loyerMensuel).toBe("600.00");
    expect((await bauxService.findById(bail.id)).loyerSignature).toBe("650.00");

    await genererBail(bail.id);
  });

  it("correction avant toute indexation (erreur de saisie 650 → 600) : le loyer corrigé est le loyer à la signature, dépôt de 650 € refusé", async () => {
    const { bail } = await creerDossierComplet();
    await bauxService.activer(bail.id);
    await corrigerLeLoyer(bail.id, "600.00");
    expect((await bauxService.findById(bail.id)).loyerSignature).toBe("600.00");

    await expect(genererBail(bail.id)).rejects.toThrow("soit 600,00 € au plus");
  });

  it("correction avant toute indexation (650 → 700) : un dépôt de 700 € est accepté (plafond 700 €)", async () => {
    const { bail } = await creerDossierComplet();
    await bauxService.activer(bail.id);
    await corrigerLeLoyer(bail.id, "700.00");
    // Dépôt porté à 700 € : écrit en base sur l'id exact (verrouillé hors
    // brouillon, état inatteignable par l'API).
    await db.update(baux).set({ depotGarantie: "700.00" }).where(eq(baux.id, bail.id));

    await genererBail(bail.id);
  });

  it("bail meublé : un dépôt de deux mois de loyer se génère (art. 25-6)", async () => {
    const { bail } = await creerDossierComplet({ typeBail: "meuble" });
    await bauxService.update(bail.id, { depotGarantie: "1300.00" });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );
    // Milliers séparés par une espace insécable, comme dans l'acte.
    expect(texteDuDocx(buffer)).toContain("1\u00a0300,00");
  });

  it("ne référence jamais bailLocataires archivés (colocataire retiré) dans le document", async () => {
    const { bail, locataire } = await creerDossierComplet();
    const colocataire = await locatairesService.create(userId, { nom: "Retiré", prenom: "Ancien" });
    await locatairesService.update(colocataire.id, { adresse: "X", codePostal: "X", ville: "X" });
    const lien = await bailLocatairesService.create({
      bailId: bail.id,
      locataireId: colocataire.id,
      role: "colocataire"
    });
    await bailLocatairesService.archive(lien.id);

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const texte = texteDuDocx(buffer);
    expect(texte).not.toContain("Retiré");
    expect(texte).toContain(locataire.nom);

    const liensEnBase = await db.select().from(bailLocataires).where(eq(bailLocataires.bailId, bail.id));
    expect(liensEnBase).toHaveLength(2);
  });

  it("mentionne la clause d'extinction de solidarité (art. 8-1) en cas de colocation réelle", async () => {
    // Sans garant (chantier garants, 2026-11-08) : une caution sur un bail
    // en colocation doit préciser « Caution de », hors sujet ici.
    const { bail, locataire } = await creerDossierComplet({ avecGarant: false });
    const colocataire = await locatairesService.create(userId, { nom: "Colocataire", prenom: "Second" });
    await locatairesService.update(colocataire.id, { adresse: "X", codePostal: "X", ville: "X" });
    await bailLocatairesService.create({
      bailId: bail.id,
      locataireId: colocataire.id,
      role: "colocataire"
    });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const texte = texteDuDocx(buffer);
    expect(texte).toContain(locataire.nom);
    expect(texte).toContain(
      "Conformément à l'article 8-1, VI, alinéa 1er, de la loi n° 89-462 du 6 juillet 1989, la solidarité d'un des colocataires et celle de la personne qui s'est portée caution pour lui prennent fin à la date d'effet du congé régulièrement délivré et lorsqu'un nouveau colocataire figure au bail. A défaut, elles s'éteignent au plus tard à l'expiration d'un délai de six mois après la date d'effet du congé."
    );
  });

  it("mentionne le loyer du précédent locataire (montant et date de versement) quand celui-ci est parti moins de 18 mois avant la signature", async () => {
    const { appartement } = await creerAppartementDeBase();
    await db.insert(indicesIrl).values({ annee: 9999, trimestre: 2, valeur: "148.37" });

    // Bail précédent, activé puis résilié moins de 18 mois avant la
    // signature du nouveau bail — avec un versement de loyer enregistré,
    // seule source possible de la "date de versement" exigée par l'article
    // 3 de la loi n° 89-462.
    const bailPrecedent = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2024-01-01",
      loyerMensuel: "600.00",
      jourEcheance: 5
    });
    await bauxService.activer(bailPrecedent.id);
    const [paiementLoyerPrecedent] = await db
      .select()
      .from(paiements)
      .where(and(eq(paiements.bailId, bailPrecedent.id), eq(paiements.type, "loyer")));
    if (!paiementLoyerPrecedent) {
      throw new Error("Échéance de loyer introuvable pour le bail précédent");
    }
    await versementsService.ajouter({
      paiementId: paiementLoyerPrecedent.id,
      montant: "600.00",
      mode: "virement",
      dateVersement: "2024-01-05"
    });
    await bauxService.resilier(bailPrecedent.id, { dateFin: "2026-01-15" });

    const locataire = await locatairesService.create(userId, { nom: "Devos", prenom: "Ilan" });
    await locatairesService.update(locataire.id, {
      adresse: "1 rue du Locataire",
      codePostal: "19100",
      ville: "Brive",
      dateNaissance: "1990-05-12",
      telephone: "0611111111",
      email: "ilan.devos@example.com"
    });
    const bail = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2026-06-01",
      loyerMensuel: "650.00",
      depotGarantie: "650.00",
      provisionsCharges: "30.00",
      jourEcheance: 5
    });
    await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
    await garantsService.create({
      bailId: bail.id,
      nom: "Durand",
      prenom: "Claire",
      typeGarantie: "personne_physique",
      dateNaissance: "1965-03-20",
      lieuNaissance: "Lyon",
      nationalite: "Française"
    });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const texte = texteDuDocx(buffer);
    expect(texte).toContain(
      "Conformément à l'article 3 de la loi n° 89-462 du 6 juillet 1989, le précédent locataire ayant quitté le logement moins de dix-huit mois avant la signature du présent bail, il est précisé que le montant du dernier loyer qui lui a été appliqué s'élevait à 600,00 € et que ce loyer a été versé le 05/01/2024."
    );
  });

  it("mentionne le montant seul du loyer précédent quand aucun versement n'est retrouvé pour le bail précédent", async () => {
    const { appartement } = await creerAppartementDeBase();
    await db.insert(indicesIrl).values({ annee: 9999, trimestre: 2, valeur: "148.37" });

    // Bail précédent activé (échéance de loyer générée) mais SANS versement
    // enregistré dessus — données antérieures au suivi strict des
    // versements, ou paiement jamais tracé.
    const bailPrecedent = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2024-01-01",
      loyerMensuel: "600.00",
      jourEcheance: 5
    });
    await bauxService.activer(bailPrecedent.id);
    await bauxService.resilier(bailPrecedent.id, { dateFin: "2026-01-15" });

    const locataire = await locatairesService.create(userId, { nom: "Devos", prenom: "Ilan" });
    await locatairesService.update(locataire.id, {
      adresse: "1 rue du Locataire",
      codePostal: "19100",
      ville: "Brive",
      dateNaissance: "1990-05-12",
      telephone: "0611111111",
      email: "ilan.devos@example.com"
    });
    const bail = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2026-06-01",
      loyerMensuel: "650.00",
      depotGarantie: "650.00",
      provisionsCharges: "30.00",
      jourEcheance: 5
    });
    await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
    await garantsService.create({
      bailId: bail.id,
      nom: "Durand",
      prenom: "Claire",
      typeGarantie: "personne_physique",
      dateNaissance: "1965-03-20",
      lieuNaissance: "Lyon",
      nationalite: "Française"
    });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const texte = texteDuDocx(buffer);
    expect(texte).toContain(
      "Conformément à l'article 3 de la loi n° 89-462 du 6 juillet 1989, le précédent locataire ayant quitté le logement moins de dix-huit mois avant la signature du présent bail, il est précisé que le montant du dernier loyer qui lui a été appliqué s'élevait à 600,00 €."
    );
    expect(texte).not.toContain("et que ce loyer a été versé le");
  });

  it("ne mentionne jamais le loyer du précédent locataire si celui-ci est parti il y a plus de 18 mois", async () => {
    const { appartement } = await creerAppartementDeBase();
    await db.insert(indicesIrl).values({ annee: 9999, trimestre: 2, valeur: "148.37" });

    const bailPrecedent = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2020-01-01",
      loyerMensuel: "600.00",
      jourEcheance: 5
    });
    await bauxService.activer(bailPrecedent.id);
    // Largement plus de 18 mois avant le nouveau bail (2026-06-01).
    await bauxService.resilier(bailPrecedent.id, { dateFin: "2022-01-15" });

    const locataire = await locatairesService.create(userId, { nom: "Devos", prenom: "Ilan" });
    await locatairesService.update(locataire.id, {
      adresse: "1 rue du Locataire",
      codePostal: "19100",
      ville: "Brive",
      dateNaissance: "1990-05-12",
      telephone: "0611111111",
      email: "ilan.devos@example.com"
    });
    const bail = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2026-06-01",
      loyerMensuel: "650.00",
      depotGarantie: "650.00",
      provisionsCharges: "30.00",
      jourEcheance: 5
    });
    await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
    await garantsService.create({
      bailId: bail.id,
      nom: "Durand",
      prenom: "Claire",
      typeGarantie: "personne_physique",
      dateNaissance: "1965-03-20",
      lieuNaissance: "Lyon",
      nationalite: "Française"
    });

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const texte = texteDuDocx(buffer);
    expect(texte).not.toContain("le précédent locataire ayant quitté");
  });

  // Commit 5 des petites suites (compléments du 2026-11-23) : un bail
  // brouillon archivé passe au statut « archive », comme un bail résilié
  // puis archivé. Il n'a jamais été activé (date_activation nulle) : il ne
  // doit jamais être pris pour le bail du précédent locataire, même s'il
  // porte une date de fin plus récente que celle du vrai bail précédent.
  async function genererNouveauBailSur(appartementId: string) {
    const locataire = await locatairesService.create(userId, { nom: "Devos", prenom: "Ilan" });
    await locatairesService.update(locataire.id, {
      adresse: "1 rue du Locataire",
      codePostal: "19100",
      ville: "Brive",
      dateNaissance: "1990-05-12",
      telephone: "0611111111",
      email: "ilan.devos@example.com"
    });
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-06-01",
      loyerMensuel: "650.00",
      depotGarantie: "650.00",
      provisionsCharges: "30.00",
      jourEcheance: 5
    });
    await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
    await garantsService.create({
      bailId: bail.id,
      nom: "Durand",
      prenom: "Claire",
      typeGarantie: "personne_physique",
      dateNaissance: "1965-03-20",
      lieuNaissance: "Lyon",
      nationalite: "Française"
    });
    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );
    return texteDuDocx(buffer);
  }

  async function archiverBrouillonAvecDateFin(appartementId: string) {
    const brouillon = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-02-01",
      dateFin: "2026-04-30",
      loyerMensuel: "999.00",
      jourEcheance: 5
    });
    const archive = await bauxService.archive(brouillon.id);
    expect(archive.statut).toBe("archive");
    expect(archive.dateActivation).toBeNull();
    return archive;
  }

  it("bail brouillon archivé avec une date de fin plus récente : jamais pris pour le bail du précédent locataire", async () => {
    const { appartement } = await creerAppartementDeBase();
    await db.insert(indicesIrl).values({ annee: 9999, trimestre: 2, valeur: "148.37" });

    // Vrai bail précédent : activé, un loyer versé, résilié le 2026-01-15.
    const bailPrecedent = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2024-01-01",
      loyerMensuel: "600.00",
      jourEcheance: 5
    });
    await bauxService.activer(bailPrecedent.id);
    const [paiementLoyerPrecedent] = await db
      .select()
      .from(paiements)
      .where(and(eq(paiements.bailId, bailPrecedent.id), eq(paiements.type, "loyer")));
    if (!paiementLoyerPrecedent) {
      throw new Error("Échéance de loyer introuvable pour le bail précédent");
    }
    await versementsService.ajouter({
      paiementId: paiementLoyerPrecedent.id,
      montant: "600.00",
      mode: "virement",
      dateVersement: "2024-01-05"
    });
    await bauxService.resilier(bailPrecedent.id, { dateFin: "2026-01-15" });

    // Brouillon jamais activé, date de fin 2026-04-30 (plus récente), archivé.
    await archiverBrouillonAvecDateFin(appartement.id);

    const texte = await genererNouveauBailSur(appartement.id);
    expect(texte).toContain(
      "Conformément à l'article 3 de la loi n° 89-462 du 6 juillet 1989, le précédent locataire ayant quitté le logement moins de dix-huit mois avant la signature du présent bail, il est précisé que le montant du dernier loyer qui lui a été appliqué s'élevait à 600,00 € et que ce loyer a été versé le 05/01/2024."
    );
    expect(texte).not.toContain("999,00");
  });

  it("seul un bail brouillon archivé avec une date de fin sur l'appartement : aucune mention du précédent locataire", async () => {
    const { appartement } = await creerAppartementDeBase();
    await db.insert(indicesIrl).values({ annee: 9999, trimestre: 2, valeur: "148.37" });

    await archiverBrouillonAvecDateFin(appartement.id);

    const texte = await genererNouveauBailSur(appartement.id);
    expect(texte).not.toContain("le précédent locataire ayant quitté");
    expect(texte).not.toContain("999,00");
  });

  // Compléments du 2026-11-23 soir, option (a) de la relecture : un bail
  // activé avant la migration 0007 n'a pas de date_activation (colonne
  // ajoutée sans rétro-remplissage) ; sa résiliation, elle, a posé
  // date_resiliation (que seul resilier() écrit, sur un bail actif ou en
  // préavis). Il reste le bail du précédent locataire.
  async function bailResilie(appartementId: string, loyerMensuel: string, dateDebut: string, dateFin: string) {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut, loyerMensuel, jourEcheance: 5 });
    await bauxService.activer(bail.id);
    await bauxService.resilier(bail.id, { dateFin });
    return bail.id;
  }

  // Cas le plus courant d'un statut « archive » légitime (relecture du
  // 2026-11-23 soir) : archive() ne touche ni date_activation ni
  // date_resiliation, le bail reste celui du précédent locataire.
  it("bail résilié puis archivé : mention présente (montant et date de versement)", async () => {
    const { appartement } = await creerAppartementDeBase();
    await db.insert(indicesIrl).values({ annee: 9999, trimestre: 2, valeur: "148.37" });

    const bailPrecedent = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2024-01-01",
      loyerMensuel: "600.00",
      jourEcheance: 5
    });
    await bauxService.activer(bailPrecedent.id);
    const [paiementLoyerPrecedent] = await db
      .select()
      .from(paiements)
      .where(and(eq(paiements.bailId, bailPrecedent.id), eq(paiements.type, "loyer")));
    if (!paiementLoyerPrecedent) {
      throw new Error("Échéance de loyer introuvable pour le bail précédent");
    }
    await versementsService.ajouter({
      paiementId: paiementLoyerPrecedent.id,
      montant: "600.00",
      mode: "virement",
      dateVersement: "2024-01-05"
    });
    await bauxService.resilier(bailPrecedent.id, { dateFin: "2026-01-15" });
    const archive = await bauxService.archive(bailPrecedent.id);
    expect(archive.statut).toBe("archive");

    const texte = await genererNouveauBailSur(appartement.id);
    expect(texte).toContain(
      "Conformément à l'article 3 de la loi n° 89-462 du 6 juillet 1989, le précédent locataire ayant quitté le logement moins de dix-huit mois avant la signature du présent bail, il est précisé que le montant du dernier loyer qui lui a été appliqué s'élevait à 600,00 € et que ce loyer a été versé le 05/01/2024."
    );
  });

  it("bail résilié ancien sans date d'activation (avant la migration 0007) : mention présente", async () => {
    const { appartement } = await creerAppartementDeBase();
    await db.insert(indicesIrl).values({ annee: 9999, trimestre: 2, valeur: "148.37" });

    const ancienId = await bailResilie(appartement.id, "600.00", "2024-01-01", "2026-01-15");
    // Donnée héritée : date_activation jamais remplie.
    await db.update(baux).set({ dateActivation: null }).where(eq(baux.id, ancienId));
    const [ancien] = await db.select().from(baux).where(eq(baux.id, ancienId));
    expect(ancien?.dateActivation).toBeNull();
    expect(ancien?.dateResiliation).not.toBeNull();

    const texte = await genererNouveauBailSur(appartement.id);
    expect(texte).toContain(
      "Conformément à l'article 3 de la loi n° 89-462 du 6 juillet 1989, le précédent locataire ayant quitté le logement moins de dix-huit mois avant la signature du présent bail, il est précisé que le montant du dernier loyer qui lui a été appliqué s'élevait à 600,00 €."
    );
  });

  // Décision 30 du 2026-12-17 : contrôle sur le texte COMPLET du document,
  // avec toutes les balises de date et de montant remplies (colocataire,
  // garant, honoraires, dépenses d'énergie, loyer du précédent locataire).
  it.each([
    ["modèle de test", FIXTURE_TEMPLATE],
    ["modèle réel", path.join(__dirname, "assets", "modele-bail.docx")]
  ])("toutes les dates en JJ/MM/AAAA et tous les montants avec une virgule (%s)", async (_nom, modele) => {
    const { appartement, bail, locataire } = await creerDossierComplet();
    // Colocation : la caution doit être rattachée à un locataire.
    const [claire] = await db.select().from(garantsTable).where(eq(garantsTable.bailId, bail.id));
    await garantsService.update(claire!.id, { locataireId: locataire.id });
    await bailResilie(appartement.id, "1234.50", "2024-01-01", "2026-01-15");
    const [precedent] = await db
      .select({ id: paiements.id })
      .from(paiements)
      .innerJoin(baux, eq(paiements.bailId, baux.id))
      .where(and(eq(baux.appartementId, appartement.id), eq(baux.statut, "resilie"), eq(paiements.type, "loyer")))
      .limit(1);
    await versementsService.ajouter({
      paiementId: precedent!.id,
      montant: "10.00",
      mode: "virement",
      dateVersement: "2024-01-05"
    });
    const colocataire = await locatairesService.create(userId, { nom: "Petit", prenom: "Anna" });
    await locatairesService.update(colocataire.id, {
      adresse: "2 rue du Colocataire",
      codePostal: "19100",
      ville: "Brive",
      dateNaissance: "1992-11-03"
    });
    await bailLocatairesService.create({ bailId: bail.id, locataireId: colocataire.id, role: "colocataire" });
    await appartementsService.update(appartement.id, {
      classeDpe: "C",
      depensesEnergieMin: "1150.00",
      depensesEnergieMax: "1200.50",
      anneeReferencePrixEnergie: 2024
    });
    await db
      .update(baux)
      .set({
        loyerMensuel: "1650.00",
        depotGarantie: "1650.00",
        provisionsCharges: "30.50",
        honorairesLocataire: "210.40",
        dateSignature: "2026-06-20"
      })
      .where(eq(baux.id, bail.id));

    const service = bailDocumentDocxService as unknown as { templatePath: string };
    service.templatePath = modele;
    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );
    const texte = texteDuDocx(buffer);

    expect(texte.match(/\d{4}-\d{2}-\d{2}/g)).toBeNull();
    expect(texte.match(/\d\.\d/g)).toBeNull();

    // Chaque date et chaque montant, au bon format.
    for (const attendu of [
      "12/05/1990", // naissance du titulaire
      "03/11/1992", // naissance du colocataire
      "20/03/1965", // naissance du garant
      "01/07/2026", // début
      "30/06/2029", // fin
      "20/06/2026", // signature (« Fait le »)
      "05/01/2024", // versement du précédent locataire
      "1\u00a0650,00", // loyer, dépôt
      "30,50", // charges
      "1\u00a0680,50", // total mensuel
      "210,40", // honoraires
      "1\u00a0234,50", // loyer du précédent locataire
      "entre 1\u00a0150,00 et 1\u00a0200,50",
      "60,00" // surface
    ]) {
      expect(texte).toContain(attendu);
    }
  });

  it("égalité de date de fin : un bail avec date de résiliation passe devant un bail sans (NULLS LAST)", async () => {
    const { appartement } = await creerAppartementDeBase();
    await db.insert(indicesIrl).values({ annee: 9999, trimestre: 2, valeur: "148.37" });

    // Bail A, hérité d'avant la migration 0013 : activé, sans
    // date_resiliation, même date de fin que le bail B.
    const ancienId = await bailResilie(appartement.id, "600.00", "2024-01-01", "2025-01-15");
    // Bail B, résilié par resilier() : date_resiliation renseignée.
    await bailResilie(appartement.id, "620.00", "2025-02-01", "2026-01-15");
    await db.update(baux).set({ dateFin: "2026-01-15", dateResiliation: null }).where(eq(baux.id, ancienId));

    const texte = await genererNouveauBailSur(appartement.id);
    expect(texte).toContain("s'élevait à 620,00 €");
    expect(texte).not.toContain("s'élevait à 600,00 €");
  });

  // Écriture directe en base : seule la présence d'un document catégorisé
  // compte ici, pas le cycle d'upload chiffré complet (hors sujet pour ce
  // test — voir documents.integration.spec.ts pour l'upload réel).
  async function creerDocumentTest(
    entiteType: "appartement" | "bien",
    entiteId: string,
    categorie: "dpe" | "crep_plomb" | "elec_gaz" | "erp" | "diagnostic",
    archive = false
  ) {
    await db.insert(documents).values({
      entiteType,
      entiteId,
      categorie,
      nomFichier: "test.pdf",
      mimeType: "application/pdf",
      tailleOctets: 1,
      cheminStockage: `test/${randomUUID()}.enc`,
      archivedAt: archive ? new Date() : null
    });
  }

  it("mentionne les diagnostics présents en pièce annexée, rattachés au bien ou à l'appartement indifféremment", async () => {
    const { bail, appartement, bien } = await creerDossierComplet();
    await creerDocumentTest("appartement", appartement.id, "dpe");
    await creerDocumentTest("appartement", appartement.id, "crep_plomb");
    await creerDocumentTest("bien", bien.id, "elec_gaz");
    await creerDocumentTest("bien", bien.id, "erp");

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const texte = texteDuDocx(buffer);
    expect(texte).toContain("Diagnostic de performance énergétique (DPE).");
    expect(texte).toContain("Constat de risque d'exposition au plomb (CREP).");
    expect(texte).toContain("État de l'installation intérieure d'électricité et de gaz.");
    expect(texte).toContain("État des risques naturels et technologiques (ERP).");
  });

  it("ignore un document diagnostic archivé (ne le compte pas comme présent)", async () => {
    const { bail, appartement } = await creerDossierComplet();
    await creerDocumentTest("appartement", appartement.id, "dpe", true);

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const texte = texteDuDocx(buffer);
    expect(texte).not.toContain("Diagnostic de performance énergétique");
  });

  it("ne confond jamais la catégorie générique 'diagnostic' avec une des 4 valeurs dédiées", async () => {
    const { bail, appartement } = await creerDossierComplet();
    await creerDocumentTest("appartement", appartement.id, "diagnostic");

    const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
    );

    const texte = texteDuDocx(buffer);
    expect(texte).not.toContain("Diagnostic de performance énergétique");
    expect(texte).not.toContain("Constat de risque d'exposition au plomb");
    expect(texte).not.toContain("installation intérieure d'électricité et de gaz");
    expect(texte).not.toContain("risques naturels et technologiques");
  });

  // Mentions de performance énergétique (décret n° 2015-587, annexes 1/2 —
  // texte identique vide/meublé, aucun bloc conditionnel) : jamais
  // bloquantes (décision Jimmy, 2026-10-04) — générées avec les vraies
  // valeurs si renseignées, sinon une marque "[À COMPLÉTER]" par champ.
  // L'en-tête X-Champs-Energie-Manquants n'est testé qu'au niveau HTTP
  // (contrôleur) — hors périmètre de ces tests service.
  describe("mentions de performance énergétique", () => {
    it.each([["vide"], ["meuble"]] as const)(
      "bail %s : insère les vraies valeurs quand classe DPE/dépenses/année sont renseignées",
      async (typeBail) => {
        // avecIrl toujours true, quel que soit typeBail : validerCompletudeGenerationBail
        // exige l'IRL inconditionnellement (vide ou meublé) — bug CI corrigé le
        // 2026-10-09 (voir run 37980581646) : le défaut avecIrl=false pour "meuble"
        // passait en local par accident (donnée IRL réelle déjà présente dans la
        // base de dev partagée), jamais en CI (Postgres éphémère vide, chaque test
        // dans sa propre transaction isolée).
        const { bail, appartement } = await creerDossierComplet({ typeBail });
        await appartementsService.update(appartement.id, {
          classeDpe: "C",
          depensesEnergieMin: "150.00",
          depensesEnergieMax: "200.00",
          anneeReferencePrixEnergie: 2024
        });

        const { buffer, champsManquantsEnergie } = await requestContextService.executerAvecContexte(
          { utilisateurId: userId },
          () => bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
        );

        expect(champsManquantsEnergie).toEqual([]);
        const texte = texteDuDocx(buffer);
        expect(texte).toContain("niveau de performance du logement : C.");
        expect(texte).toContain("entre 150,00 et 200,00 €");
        expect(texte).toContain("l’année : 2024");
        // Scopé aux 3 placeholders énergie (pas une absence générique de
        // "[À COMPLÉTER" sur tout le document) : depuis le chantier bail —
        // corrections juridiques, commit C, le même mécanisme s'applique
        // aussi au gérant de la SCI (non renseigné par creerDossierComplet
        // dans ce test, donc attendu ici — voir describe "commit C"
        // ci-dessous pour les assertions dédiées).
        expect(texte).not.toContain("[À COMPLÉTER : classe DPE]");
        expect(texte).not.toContain("[À COMPLÉTER : dépenses énergétiques]");
        expect(texte).not.toContain("[À COMPLÉTER : année de référence des prix énergétiques]");
        // Le calendrier de décence énergétique (texte fixe, inconditionnel)
        // doit toujours être présent, quel que soit le type de bail.
        expect(texte).toContain("classe F du DPE");
        expect(texte).toContain("classe E du DPE");
        expect(texte).toContain("classe D du DPE");
      }
    );

    it.each([["vide"], ["meuble"]] as const)(
      "bail %s : insère une marque '[À COMPLÉTER]' par champ manquant, jamais un blanc, et signale les champs manquants",
      async (typeBail) => {
        // avecIrl toujours true (voir commentaire du test précédent).
        const { bail } = await creerDossierComplet({ typeBail });
        // classeDpe/depensesEnergieMin/Max/anneeReferencePrixEnergie
        // volontairement non renseignés (aucun update).

        const { buffer, champsManquantsEnergie } = await requestContextService.executerAvecContexte(
          { utilisateurId: userId },
          () => bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
        );

        expect(champsManquantsEnergie.sort()).toEqual(
          ["anneeReferencePrixEnergie", "classeDpe", "depensesEnergie"].sort()
        );
        const texte = texteDuDocx(buffer);
        expect(texte).toContain("[À COMPLÉTER : classe DPE]");
        expect(texte).toContain("[À COMPLÉTER : dépenses énergétiques]");
        expect(texte).toContain("[À COMPLÉTER : année de référence des prix énergétiques]");
        // Aucune balise brute ({classe DPE}, {dépenses énergétiques}...)
        // ne doit jamais subsister dans le document final.
        expect(texte).not.toMatch(/\{classe DPE\}|\{dépenses énergétiques\}|\{année de référence/);
      }
    );

    it("affiche un montant unique (jamais une fourchette dégénérée) quand min et max sont égaux", async () => {
      const { bail, appartement } = await creerDossierComplet();
      await appartementsService.update(appartement.id, {
        classeDpe: "D",
        depensesEnergieMin: "180.00",
        depensesEnergieMax: "180.00",
        anneeReferencePrixEnergie: 2025
      });

      const { buffer, champsManquantsEnergie } = await requestContextService.executerAvecContexte(
        { utilisateurId: userId },
        () => bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      expect(champsManquantsEnergie).toEqual([]);
      const texte = texteDuDocx(buffer);
      expect(texte).toContain("180,00 €");
      expect(texte).not.toContain("entre 180,00");
    });
  });

  // Variante meublée de la section RÉSILIATION DU CONTRAT (article 25-8,
  // loi n° 89-462), ajoutée le 2026-10-09 : jusqu'ici le modèle n'imprimait
  // que les clauses du bail vide (article 15), même pour un bail meublé.
  describe("résiliation du contrat (clause meublée/vide)", () => {
    it("bail vide : imprime les motifs de congé locataire propres au vide (article 15), jamais les clauses de l'article 25-8", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "vide" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).toContain("délai de trois mois sans motif");
      expect(texte).toContain("zones tendues");
      expect(texte).toContain("le congé vaut offre de vente");
      expect(texte).toContain("délai de préavis de six mois");
      expect(texte).not.toContain("article 25-8");
      expect(texte).not.toContain("sans condition de motif");
      expect(texte).not.toContain("réduite à neuf mois");
    });

    it("bail meublé : applique l'article 25-8 (préavis locataire 1 mois sans motif, bailleur 3 mois), jamais les clauses du vide", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "meuble" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).toContain("sans condition de motif");
      expect(texte).toContain("réduite à neuf mois");
      expect(texte).toContain("sur la vente du logement ;");
      expect(texte).not.toContain("délai de trois mois sans motif");
      expect(texte).not.toContain("zones tendues");
      expect(texte).not.toContain("le congé vaut offre de vente");
      expect(texte).not.toContain("délai de préavis de six mois");
    });
  });

  // Durées légales (article 10, bail vide ; article 25-7, bail meublé) —
  // les deux phrases de la section III ("Durée de contrat : ..." et "La
  // présente location est consentie ...") étaient figées à "3 ans" pour
  // les 5 régimes, ajouté le 2026-10-09. Les valeurs viennent de
  // calculerDureeBail/formaterDureeBail (packages/core), jamais écrites
  // en dur ici.
  // Chantier garants complet (2026-11-08), commit 3 : seules les cautions
  // personne physique sont imprimées ; règles d'acceptation appliquées à la
  // génération (packages/core, verifierGarantiesBail).
  describe("garants selon leur type (chantier garants, commit 3)", () => {
    async function generer(bailId: string) {
      return requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bailId, {})
      );
    }

    async function champsManquantsDe(bailId: string): Promise<string[]> {
      let erreur: unknown;
      try {
        await generer(bailId);
      } catch (err) {
        erreur = err;
      }
      expect(erreur).toBeInstanceOf(BadRequestException);
      return ((erreur as BadRequestException).getResponse() as { champsManquants: string[] }).champsManquants;
    }

    // Texte de la section GARANTS SOLIDAIRES, jusqu'au titre suivant.
    function sectionGarants(texte: string): string {
      const debut = texte.indexOf("GARANTS SOLIDAIRES");
      const fin = texte.indexOf("LA DUREE", debut);
      return texte.slice(debut, fin);
    }

    async function ajouterVisale(bailId: string, numeroContratVisale?: string) {
      return garantsService.create({
        bailId,
        typeGarantie: "garantie_visale",
        ...(numeroContratVisale !== undefined && { numeroContratVisale })
      });
    }

    // Contrat de cautionnement Visale (PDF) joint au garant : exigé à la
    // génération (décision du 2026-11-10).
    async function joindreContratVisale(
      garantId: string,
      options: { archive?: boolean; dateExpiration?: string } = {}
    ) {
      await db.insert(documents).values({
        entiteType: "garant",
        entiteId: garantId,
        categorie: "contrat_cautionnement_visale",
        nomFichier: "contrat-visale.pdf",
        mimeType: "application/pdf",
        tailleOctets: 1,
        cheminStockage: `test/${randomUUID()}.enc`,
        archivedAt: options.archive ? new Date() : null,
        dateExpiration: options.dateExpiration ?? null
      });
    }

    async function ajouterColocataire(bailId: string) {
      const colocataire = await locatairesService.create(userId, { nom: "Petit", prenom: "Hugo" });
      await locatairesService.update(colocataire.id, { adresse: "2 rue Test", codePostal: "19100", ville: "Brive" });
      await bailLocatairesService.create({ bailId, locataireId: colocataire.id, role: "colocataire" });
      return colocataire;
    }

    // Point 9 (décision 2 du 2026-12-19) : « Garantie Visale – n° … » au
    // lieu de « Néant » ; toujours aucune caution ni ligne d'annexe.
    it("Visale seul : « Garantie Visale – n° … » dans la rubrique des garants, aucune caution, aucune ligne d'annexe", async () => {
      const { bail } = await creerDossierComplet({ avecGarant: false });
      const visale = await ajouterVisale(bail.id, "V123456789");
      await joindreContratVisale(visale.id);

      const texte = texteDuDocx((await generer(bail.id)).buffer);

      expect(sectionGarants(texte)).toContain("Garantie Visale – n° V123456789");
      expect(sectionGarants(texte)).not.toContain("Néant");
      expect(sectionGarants(texte)).not.toContain("garantie par");
      expect(texte.split("V123456789").length - 1).toBe(1);
      expect(texte).not.toContain("caution solidaire du locataire");
      expect(texte).not.toContain("Acte de caution solidaire");
      expect(texte).not.toContain("Action Logement");
    });

    it("sans aucun garant : « Néant », rien de Visale imprimé", async () => {
      const { bail } = await creerDossierComplet({ avecGarant: false });
      const texte = texteDuDocx((await generer(bail.id)).buffer);
      expect(sectionGarants(texte)).toContain("Néant");
      expect(texte).not.toContain("Visale");
    });

    it("Visale sans numéro de contrat : génération bloquée", async () => {
      const { bail } = await creerDossierComplet({ avecGarant: false });
      const visale = await ajouterVisale(bail.id);
      await joindreContratVisale(visale.id);
      expect(await champsManquantsDe(bail.id)).toEqual(["Garant — numéro de contrat Visale"]);
    });

    it("Visale sans contrat de cautionnement (PDF) valide : bloqué ; archivé ou expiré ne compte pas", async () => {
      const { bail } = await creerDossierComplet({ avecGarant: false });
      const visale = await ajouterVisale(bail.id, "V0001");
      expect(await champsManquantsDe(bail.id)).toEqual([MESSAGE_CONTRAT_VISALE_MANQUANT]);
      expect(MESSAGE_CONTRAT_VISALE_MANQUANT).toBe("Garant Visale — contrat de cautionnement Visale (PDF) à joindre");

      await joindreContratVisale(visale.id, { archive: true });
      await joindreContratVisale(visale.id, { dateExpiration: "2020-01-01" });
      expect(await champsManquantsDe(bail.id)).toEqual([MESSAGE_CONTRAT_VISALE_MANQUANT]);

      await joindreContratVisale(visale.id);
      expect(sectionGarants(texteDuDocx((await generer(bail.id)).buffer))).toContain("Garantie Visale – n° V0001");
    });

    it("Visale sans numéro ni contrat : les deux manques listés en un seul appel", async () => {
      const { bail } = await creerDossierComplet({ avecGarant: false });
      await ajouterVisale(bail.id);
      expect(await champsManquantsDe(bail.id)).toEqual([
        "Garant — numéro de contrat Visale",
        MESSAGE_CONTRAT_VISALE_MANQUANT
      ]);
    });

    it("Visale avec une caution personne physique : bloqué (Visale doit être le seul garant)", async () => {
      const { bail } = await creerDossierComplet();
      await ajouterVisale(bail.id, "V0001");
      const manquants = await champsManquantsDe(bail.id);
      expect(manquants.some((m) => m.includes("la garantie Visale doit être le seul garant du bail"))).toBe(true);
    });

    it("Visale sur un bail à plusieurs locataires : bloqué", async () => {
      const { bail } = await creerDossierComplet({ avecGarant: false });
      await ajouterColocataire(bail.id);
      await ajouterVisale(bail.id, "V0001");
      const manquants = await champsManquantsDe(bail.id);
      expect(manquants.some((m) => m.includes("garantie Visale impossible sur un bail à plusieurs locataires"))).toBe(
        true
      );
    });

    // Commit 5 : colonne de signature des cautions seulement s'il y a au
    // moins une caution personne physique (tableau à deux colonnes sinon).
    it("signatures : colonne « LA OU LES CAUTION(S) » absente sans caution, même avec une garantie Visale", async () => {
      const { bail } = await creerDossierComplet({ avecGarant: false });
      const texteSansGarant = texteDuDocx((await generer(bail.id)).buffer);
      expect(texteSansGarant).not.toContain("LA OU LES CAUTION(S)");
      expect(texteSansGarant).not.toContain("je me porte caution solidaire");
      expect(texteSansGarant.split("LE(S) PRENEUR(S)").length - 1).toBe(1);
      expect(texteSansGarant.split("LE(S) BAILLEUR(S)").length - 1).toBe(1);

      const visale = await ajouterVisale(bail.id, "V0001");
      await joindreContratVisale(visale.id);
      expect(texteDuDocx((await generer(bail.id)).buffer)).not.toContain("LA OU LES CAUTION(S)");
    });

    it("signatures : colonne « LA OU LES CAUTION(S) » présente avec une caution, une seule fois", async () => {
      const { bail } = await creerDossierComplet();
      const texte = texteDuDocx((await generer(bail.id)).buffer);
      expect(texte.split("LA OU LES CAUTION(S)").length - 1).toBe(1);
      expect(texte).toContain("reconnais avoir pris connaissance du présent contrat pour lequel je me porte caution solidaire");
      expect(texte.split("LE(S) PRENEUR(S)").length - 1).toBe(1);
    });

    it("une caution personne physique : imprimée seule, au singulier", async () => {
      const { bail } = await creerDossierComplet();
      const texte = texteDuDocx((await generer(bail.id)).buffer);
      expect(sectionGarants(texte)).toContain("Claire Durand");
      expect(texte).toContain("La caution se porte caution solidaire du locataire");
      expect(texte.split("Acte de caution solidaire. Nom de la caution :").length - 1).toBe(1);
    });

    it("colocation : caution sans « Caution de » bloquée, avec « Caution de » imprimée", async () => {
      const { bail, locataire } = await creerDossierComplet();
      await ajouterColocataire(bail.id);

      expect(await champsManquantsDe(bail.id)).toEqual([
        "Garant — colocation : préciser le locataire garanti (« Caution de »)"
      ]);

      const [claire] = await db.select().from(garantsTable).where(eq(garantsTable.bailId, bail.id));
      await garantsService.update(claire!.id, { locataireId: locataire.id });
      expect(texteDuDocx((await generer(bail.id)).buffer)).toContain("Claire Durand, caution de Ilan Devos");
    });

    it("assurance loyers impayés : caution bloquée, sauf locataire garanti apprenti", async () => {
      const { bail, locataire } = await creerDossierComplet();
      await bauxService.update(bail.id, { assuranceLoyersImpayes: true });

      const manquants = await champsManquantsDe(bail.id);
      expect(manquants).toHaveLength(1);
      expect(manquants[0]).toMatch(
        /^Garant — caution personne physique impossible : le bail est couvert par une assurance loyers impayés/
      );
      // Statut d'études non renseigné : le message invite à le renseigner.
      expect(manquants[0]).toContain("à renseigner s'il est étudiant ou apprenti");

      await locatairesService.update(locataire.id, { statutEtudes: "apprenti" });
      expect(texteDuDocx((await generer(bail.id)).buffer)).toContain("Claire Durand");
    });

    it("bailleur SCI non familiale : caution bloquée, sauf locataire garanti étudiant non boursier", async () => {
      const { bail, locataire } = await creerDossierComplet({ estFamiliale: false });

      await locatairesService.update(locataire.id, { statutEtudes: "etudiant_boursier" });
      const manquants = await champsManquantsDe(bail.id);
      expect(manquants).toHaveLength(1);
      expect(manquants[0]).toMatch(/^Garant — caution personne physique impossible : le bailleur est une SCI non familiale/);

      await locatairesService.update(locataire.id, { statutEtudes: "etudiant_non_boursier" });
      expect(texteDuDocx((await generer(bail.id)).buffer)).toContain("Claire Durand");
    });

    it("ligne « autre » existante : génération bloquée, jamais imprimée", async () => {
      const { bail } = await creerDossierComplet({ avecGarant: false });
      const visale = await ajouterVisale(bail.id, "V0001");
      await db
        .update(garantsTable)
        .set({ typeGarantie: "autre", nom: "Garantie bancaire" })
        .where(eq(garantsTable.id, visale.id));
      expect(await champsManquantsDe(bail.id)).toEqual([
        "Garant — type « autre » non accepté : choisir caution personne physique ou garantie Visale"
      ]);
    });
  });

  describe("durée du contrat et reconduction tacite (section III)", () => {
    it("SCI familiale (vide) : 3 ans, reconductible par périodes de 3 ans", async () => {
      const { bail } = await creerDossierComplet({ estFamiliale: true });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).toContain("Durée de contrat : 3 ans reconductible par tacite reconduction par période de : 3 ans");
      expect(texte).toContain(
        "La présente location est consentie et acceptée pour une durée de 3 ans renouvelable ensuite par tacite reconduction et par périodes de 3 ans (voir conditions particulières en page 2) faute de congé préalable."
      );
      expect(texte).not.toContain("6 ans");
      expect(texte).not.toContain("1 an ");
      expect(texte).not.toContain("9 mois");
    });

    it("SCI non familiale (vide) : 6 ans, reconductible par périodes de 6 ans", async () => {
      // Sans garant (chantier garants, 2026-11-08) : une caution personne
      // physique est refusée avec un bailleur SCI non familiale, hors sujet
      // ici (durée du bail).
      const { bail } = await creerDossierComplet({ estFamiliale: false, avecGarant: false });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).toContain("Durée de contrat : 6 ans reconductible par tacite reconduction par période de : 6 ans");
      expect(texte).toContain(
        "La présente location est consentie et acceptée pour une durée de 6 ans renouvelable ensuite par tacite reconduction et par périodes de 6 ans (voir conditions particulières en page 2) faute de congé préalable."
      );
      expect(sansArticleRgpd(texte)).not.toContain("3 ans");
      expect(texte).not.toContain("1 an ");
      expect(texte).not.toContain("9 mois");
    });

    it("Personne physique (vide, sans SCI) : 3 ans, reconductible par périodes de 3 ans, automatique sans choix humain", async () => {
      await db.insert(indicesIrl).values({ annee: 9997, trimestre: 2, valeur: "148.37" });

      const bien = await bienService.create(userId, {
        type: "maison",
        proprietaireType: "personne_physique",
        proprietaireId: await creerProprietaire(),
        adresse: "5 chemin de la Maison",
        codePostal: "19100",
        ville: "Brive"
      });
      await db.update(bienTable).set({ anneeConstruction: 1998 }).where(eq(bienTable.id, bien.id));
      const appartement = await appartementsService.create({
        bienId: bien.id,
        numero: "unique-duree",
        type: "T3",
        surface: "60.00",
        loyerReference: "650.00",
        nombrePiecesPrincipales: 3,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      await appartementsService.update(appartement.id, {
        equipementCuisine: "Plaques, four, réfrigérateur",
        dependancesAnnexes: "Cave"
      });

      const locataire = await locatairesService.create(userId, { nom: "Devos", prenom: "Ilan" });
      await locatairesService.update(locataire.id, {
        adresse: "1 rue du Locataire",
        codePostal: "19100",
        ville: "Brive",
        dateNaissance: "1990-05-12",
        telephone: "0611111111",
        email: "ilan.devos@example.com"
      });

      const bail = await bauxService.create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut: "2026-07-01",
        loyerMensuel: "650.00",
        depotGarantie: "650.00",
        provisionsCharges: "30.00",
        jourEcheance: 5
      });
      await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).toContain("Durée de contrat : 3 ans reconductible par tacite reconduction par période de : 3 ans");
      expect(texte).toContain(
        "La présente location est consentie et acceptée pour une durée de 3 ans renouvelable ensuite par tacite reconduction et par périodes de 3 ans (voir conditions particulières en page 2) faute de congé préalable."
      );
      expect(texte).not.toContain("6 ans");
      expect(texte).not.toContain("1 an ");
      expect(texte).not.toContain("9 mois");
    });

    it("Meublé standard : 1 an, reconductible par périodes de 1 an", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "meuble" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).toContain("Durée de contrat : 1 an reconductible par tacite reconduction par période de : 1 an");
      expect(texte).toContain(
        "La présente location est consentie et acceptée pour une durée de 1 an renouvelable ensuite par tacite reconduction et par périodes de 1 an (voir conditions particulières en page 2) faute de congé préalable."
      );
      expect(sansArticleRgpd(texte)).not.toContain("3 ans");
      expect(texte).not.toContain("6 ans");
      expect(texte).not.toContain("9 mois");
    });

    it("Meublé étudiant : 9 mois, sans reconduction tacite (article 25-7, alinéa 4)", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "meuble" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, { regimeDureeMeuble: "etudiant" })
      );

      const texte = texteDuDocx(buffer);
      expect(texte).toContain("Durée de contrat : 9 mois, non reconductible par tacite reconduction");
      expect(texte).toContain(
        "La présente location est consentie et acceptée pour une durée de 9 mois (voir conditions particulières en page 2). Conformément à l’article 25-7 de la loi du 6 juillet 1989, cette durée n’est pas renouvelable par tacite reconduction."
      );
      expect(sansArticleRgpd(texte)).not.toContain("3 ans");
      expect(texte).not.toContain("6 ans");
      expect(texte).not.toContain("1 an");
      expect(texte).not.toContain("renouvelable ensuite par tacite reconduction et par périodes");
      expect(texte).not.toContain("faute de congé préalable");
    });
  });

  describe("chantier bail — corrections juridiques, commit A (taxe d’habitation, coquilles congé)", () => {
    it("bail vide : la mention de la taxe d'habitation est retirée, la phrase se termine par un point", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "vide" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).not.toContain("taxe d’habitation");
      expect(texte).not.toContain("1686");
      expect(texte).toContain(
        "Ne pas déménager sans s’être conformé à ses obligations (paiement des loyers, des charges et des contributions diverses lui incombant personnellement, relevé des différents compteurs, exécution des réparations locatives, etc…)."
      );
    });

    it("bail meublé : la mention de la taxe d'habitation est retirée (clause commune aux deux régimes)", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "meuble" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).not.toContain("taxe d’habitation");
      expect(texte).not.toContain("1686");
    });

    it("bail vide : les 3 coquilles du bloc de motifs de congé sont corrigées", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "vide" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).toContain("l’allocation adulte handicapé ; s’il s’est vu attribuer");
      expect(texte).not.toContain("handicapé ;, s’il");
      expect(texte).toContain("concubin notoire) ;");
      expect(texte).not.toContain("notoire). ;");
      expect(texte).toContain("pendant les deux premiers mois du délai de préavis");
      expect(texte).not.toContain("pendant deux premiers mois");
    });
  });

  describe("chantier bail — corrections juridiques, commit B (propreté, indemnité d’occupation, frais et manquements, congé)", () => {
    it("bail vide : B.1 propreté, B.2 indemnité d’occupation, B.3 frais et manquements, B.4 congé", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "vide" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);

      expect(texte).not.toContain("100 euros");
      expect(texte).not.toContain("frais de ménage");
      expect(texte).toContain(
        "Le locataire devra restituer le logement dans un état de propreté conforme à celui constaté lors de l’entrée dans les lieux"
      );

      expect(texte).not.toContain("double du loyer");
      expect(texte).toContain("il sera redevable d’une indemnité d’occupation jusqu’à la libération effective des lieux");

      expect(texte).not.toContain("Le coût des commandements");
      expect(texte).not.toContain("De plus, le BAILLEUR se réserve");
      expect(texte).not.toContain("CLAUSE RESOLUTOIRE ET CLAUSE PENALE");
      expect(texte).toContain("CLAUSE RESOLUTOIRE ET CONSEQUENCES DES MANQUEMENTS CONTRACTUELS");
      expect(texte).toContain("En cas de manquement du locataire à ses obligations");

      expect(texte).not.toContain("ne recourir à aucune formalité");
      expect(texte).not.toContain("clause pénale incluse");
      expect(texte).toContain("Le congé est délivré par la partie qui en prend l’initiative");
    });

    it("bail meublé : B.1 à B.4 s’appliquent aussi (clauses communes aux deux régimes)", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "meuble" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).not.toContain("100 euros");
      expect(texte).not.toContain("double du loyer");
      expect(texte).not.toContain("Le coût des commandements");
      expect(texte).not.toContain("ne recourir à aucune formalité");
    });
  });

  describe("chantier bail — corrections juridiques, commit C (représentant de la SCI)", () => {
    it("SCI avec gérant renseigné : le bail mentionne le représentant", async () => {
      const { sci, bail } = await creerDossierComplet({ typeBail: "vide" });
      await scisService.update(sci.id, { nomGerant: "Dupont", prenomGerant: "Jean" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).toContain(
        "représentée par Jean Dupont, agissant en qualité de gérant, dûment habilité aux fins des présentes"
      );
    });

    it("SCI sans gérant renseigné : le bail affiche [À COMPLÉTER], jamais de blocage", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "vide" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).toContain("représentée par [À COMPLÉTER : gérant de la SCI], agissant en qualité de gérant");
    });

    it("Bailleur personne physique : aucune mention de représentant, paragraphe entièrement absent", async () => {
      // Construit manuellement (pas via creerDossierComplet, qui ne couvre
      // que le cas SCI) : l'IRL doit donc être inséré explicitement ici,
      // sous peine d'un 400 validerCompletudeGenerationBail (irlIndisponible)
      // — même piège que la section "durée du contrat" plus bas, qui
      // utilise l'année 9997 pour la même raison.
      await db.insert(indicesIrl).values({ annee: 9996, trimestre: 2, valeur: "148.37" });

      const bien = await bienService.create(userId, {
        type: "maison",
        proprietaireType: "personne_physique",
        proprietaireId: await creerProprietaire(),
        adresse: "5 chemin de la Maison",
        codePostal: "19100",
        ville: "Brive"
      });
      await db.update(bienTable).set({ anneeConstruction: 1998 }).where(eq(bienTable.id, bien.id));
      const appartement = await appartementsService.create({
        bienId: bien.id,
        numero: "unique-representant",
        type: "T3",
        surface: "60.00",
        loyerReference: "650.00",
        nombrePiecesPrincipales: 3,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      await appartementsService.update(appartement.id, {
        equipementCuisine: "Plaques, four, réfrigérateur",
        dependancesAnnexes: "Cave"
      });

      const locataire = await locatairesService.create(userId, { nom: "Devos", prenom: "Ilan" });
      await locatairesService.update(locataire.id, {
        adresse: "1 rue du Locataire",
        codePostal: "19100",
        ville: "Brive",
        dateNaissance: "1990-05-12",
        telephone: "0611111111",
        email: "ilan.devos@example.com"
      });

      const bail = await bauxService.create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut: "2026-07-01",
        loyerMensuel: "650.00",
        depotGarantie: "650.00",
        provisionsCharges: "30.00",
        jourEcheance: 5
      });
      await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });

      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bail.id, {})
      );

      const texte = texteDuDocx(buffer);
      expect(texte).not.toContain("agissant en qualité de gérant");
      expect(texte).not.toContain("représentée par");
    });
  });

  // Mention d'information RGPD (décisions de Jimmy du 2026-12-12,
  // tmp/decisions-rgpd.md) : article « PROTECTION DES DONNEES
  // PERSONNELLES », vide ET meublé ; « SCI » ajouté devant le nom seulement
  // s'il n'y figure pas (décision 2) ; bailleur en nom propre : « {nom},
  // {adresse} » sans « La SCI » ni gérant (décision 3).
  describe("mention d'information RGPD", () => {
    const SUITE_TEXTE_RGPD =
      ", traite vos données personnelles pour étudier votre candidature, conclure et exécuter le bail, encaisser les loyers, établir les états des lieux et respecter ses obligations légales, comptables et fiscales. Ces traitements reposent sur l’exécution du contrat ou de mesures précontractuelles, sur des obligations légales et, pour la conservation des échanges, sur l’intérêt légitime du bailleur. Seul le bailleur y a accès ; elles sont hébergées par ses prestataires techniques et ne sont ni vendues ni cédées. Les justificatifs d’un candidat non retenu sont détruits dans les 3 mois. Les données du locataire sont conservées pendant le bail, puis 3 ans après la clôture de ses comptes, et plus longtemps lorsque la loi l’impose ou en cas de litige. Vous pouvez accéder à vos données, les faire rectifier ou effacer, en limiter l’usage ou vous y opposer, en écrivant à gestion.gemora@gmail.com. Vous pouvez aussi saisir la CNIL (www.cnil.fr).";

    async function generer(bailId: string): Promise<string> {
      const { buffer } = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bailDocumentDocxService.genererDocumentBailDocx(bailId, {})
      );
      return texteDuDocx(buffer);
    }

    // Texte entre le titre de l'article et l'article suivant.
    function articleRgpd(texte: string): string {
      const debut = texte.indexOf("PROTECTION DES DONNEES PERSONNELLES");
      const fin = texte.indexOf("PIECES ANNEXEES AU CONTRAT, CLES");
      expect(debut).toBeGreaterThan(texte.indexOf("ELECTION DE DOMICILE"));
      expect(fin).toBeGreaterThan(debut);
      return texte.slice(debut + "PROTECTION DES DONNEES PERSONNELLES".length, fin).trim();
    }

    function aucuneBaliseNonResolue(texte: string) {
      expect(texte).not.toMatch(/[{}]/);
      expect(texte).not.toContain("undefined");
    }

    it("bail vide, SCI nommée « GME » : « La SCI GME, adresse, représentée par son gérant » ; en-tête inchangé", async () => {
      const { bail, sci } = await creerDossierComplet({ typeBail: "vide" });
      await scisService.update(sci.id, { nom: "GME" });

      const texte = await generer(bail.id);
      expect(articleRgpd(texte)).toBe(`La SCI GME, 1 rue de Test, 75001 Paris, représentée par son gérant${SUITE_TEXTE_RGPD}`);
      // En-tête LE BAILLEUR : nom tel que saisi, jamais « SCI GME »
      // (le seul « SCI GME » du document est celui de la mention).
      expect(texte.split("SCI GME")).toHaveLength(2);
      expect(texte).toMatch(/Nom :\s+GME/);
      aucuneBaliseNonResolue(texte);
    });

    it("bail meublé : même article, mot pour mot ; nom déjà préfixé « SCI » inchangé", async () => {
      const { bail } = await creerDossierComplet({ typeBail: "meuble" });

      const texte = await generer(bail.id);
      expect(texte).toContain("inventaire du mobilier");
      expect(articleRgpd(texte)).toBe(
        `La SCI Docx Test, 1 rue de Test, 75001 Paris, représentée par son gérant${SUITE_TEXTE_RGPD}`
      );
      expect(texte).not.toContain("SCI SCI");
      aucuneBaliseNonResolue(texte);
    });

    async function creerBailNomPropre(adresse?: Parameters<typeof creerProprietaire>[0]): Promise<string> {
      await db.insert(indicesIrl).values({ annee: 9997, trimestre: 2, valeur: "148.37" });
      const bien = await bienService.create(userId, {
        type: "maison",
        proprietaireType: "personne_physique",
        proprietaireId: await creerProprietaire(adresse),
        adresse: "5 chemin de la Maison",
        codePostal: "19100",
        ville: "Brive"
      });
      await db.update(bienTable).set({ anneeConstruction: 1998 }).where(eq(bienTable.id, bien.id));
      const appartement = await appartementsService.create({
        bienId: bien.id,
        numero: "unique",
        type: "T3",
        surface: "60.00",
        loyerReference: "650.00",
        nombrePiecesPrincipales: 3,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      await appartementsService.update(appartement.id, {
        equipementCuisine: "Plaques, four, réfrigérateur",
        dependancesAnnexes: "Cave"
      });
      const locataire = await locatairesService.create(userId, { nom: "Devos", prenom: "Ilan" });
      await locatairesService.update(locataire.id, {
        adresse: "1 rue du Locataire",
        codePostal: "19100",
        ville: "Brive",
        dateNaissance: "1990-05-12",
        telephone: "0611111111"
      });
      const bail = await bauxService.create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut: "2026-07-01",
        loyerMensuel: "650.00",
        depotGarantie: "650.00",
        provisionsCharges: "30.00",
        jourEcheance: 5
      });
      await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
      return bail.id;
    }

    it("bailleur en nom propre : « {nom}, {adresse de sa fiche} », sans « La SCI » ni gérant", async () => {
      const bailId = await creerBailNomPropre();
      // Adresse de l'organisation : plus jamais lue (décision 29).
      await db
        .update(organisations)
        .set({ adresse: "99 rue de l'Organisation", codePostal: "33000", ville: "Bordeaux" })
        .where(eq(organisations.id, organisationId));

      const texte = await generer(bailId);
      expect(texte).not.toContain("99 rue de l'Organisation");
      expect(articleRgpd(texte)).toBe(`Bernard Martin, 3 place du Bailleur, 19100 Brive${SUITE_TEXTE_RGPD}`);
      expect(texte).not.toContain("La SCI");
      expect(texte).not.toContain("représentée par");
      aucuneBaliseNonResolue(texte);
    });

    it("bailleur en nom propre sans adresse : génération refusée, champs manquants listés", async () => {
      const bailId = await creerBailNomPropre({ adresse: null, codePostal: null, ville: " " });

      const erreur = await generer(bailId).then(
        () => null,
        (e: unknown) => e
      );
      expect(erreur).toBeInstanceOf(BadRequestException);
      expect((erreur as BadRequestException).getResponse()).toEqual({
        message: "Génération impossible : champs obligatoires manquants",
        champsManquants: ["Adresse du propriétaire", "Code postal du propriétaire", "Ville du propriétaire"]
      });
    });
  });
});
