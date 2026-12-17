import { randomUUID } from "crypto";
import path from "path";
import { BadRequestException, ConflictException, InternalServerErrorException, Logger, NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  bailLocataires,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  locataires,
  organisations,
  paiements,
  proprietaire,
  utilisateurs,
  type Database
} from "db";
import { formaterDateCourteFr } from "core";
import { and, eq } from "drizzle-orm";
import PizZip from "pizzip";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertesJobService } from "../alertes/alertes-job.service";
import { AlertesModule } from "../alertes/alertes.module";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BauxModule } from "../baux/baux.module";
import { BauxService } from "../baux/baux.service";
import { PreavisService } from "../baux/preavis.service";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CommonModule } from "../common/common.module";
import { dateDuJourParis } from "../common/date-paris";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { PaiementsModule } from "../paiements/paiements.module";
import { PaiementsService } from "../paiements/paiements.service";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";
import { QuittanceDocumentDocxModule } from "./quittance-document-docx.module";
import { QuittanceDocumentDocxService } from "./quittance-document-docx.service";

// Fixture minimale committée (générée par un script jetable, jamais le
// vrai modèle du propriétaire — voir bail-document-docx/__fixtures__ pour
// le même principe). Balises exactes attendues par
// QuittanceDocumentDocxService : {Nom du bailleur}, {Nom du locataire},
// {Adresse du logement}, {Periode}, {Montant loyer}, {Montant charges},
// {Montant total}, {Date de paiement}, {Ville emission}, {Date d'emission}.
const FIXTURE_TEMPLATE = path.join(__dirname, "__fixtures__", "modele-quittance-test.docx");
process.env["QUITTANCE_DOCUMENT_DOCX_TEMPLATE_PATH"] = FIXTURE_TEMPLATE;

function texteDuDocx(buffer: Buffer): string {
  const zip = new PizZip(buffer);
  const documentXml = zip.files["word/document.xml"];
  if (!documentXml) {
    throw new Error("word/document.xml introuvable dans le .docx généré");
  }
  const xml = documentXml.asText();
  return [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(" ");
}

describe("Génération docx de la quittance (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let bauxService: BauxService;
  let preavisService: PreavisService;
  let versementsService: VersementsService;
  let alertesJobService: AlertesJobService;
  let quittanceDocumentDocxService: QuittanceDocumentDocxService;
  let requestContextService: RequestContextService;
  let db: Database;
  let userId: string;
  let organisationId: string;
  let appartementId: string;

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
        BauxModule,
        PaiementsModule,
        VersementsModule,
        AlertesModule,
        QuittanceDocumentDocxModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    scisService = moduleRef.get(ScisService);
    bienService = moduleRef.get(BienService);
    appartementsService = moduleRef.get(AppartementsService);
    bauxService = moduleRef.get(BauxService);
    preavisService = moduleRef.get(PreavisService);
    versementsService = moduleRef.get(VersementsService);
    alertesJobService = moduleRef.get(AlertesJobService);
    quittanceDocumentDocxService = moduleRef.get(QuittanceDocumentDocxService);
    requestContextService = moduleRef.get(RequestContextService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Quittance Docx Intégration" })
      .returning();
    if (!organisation) throw new Error("Échec de l'insertion de l'organisation de test");

    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `quittance-docx-integration-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "QuittanceDocx",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) throw new Error("Échec de l'insertion de l'utilisateur de test");
    userId = user.id;
    organisationId = organisation.id;

    const sci = await scisService.create(user.id, {
      nom: "SCI Quittance Docx Test",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await bienService.create(user.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Quittance Docx Test",
      adresse: "1 rue de la Quittance",
      codePostal: "19100",
      ville: "Brive",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    const appartement = await appartementsService.create({
      bienId: bien.id,
      numero: "1",
      type: "T2",
      nombrePiecesPrincipales: 3,
      modeChauffage: "individuel",
      modeEauChaude: "individuel",
      loyerReference: "800.00"
    });
    appartementId = appartement.id;
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  async function creerBailAvecTitulaire(): Promise<{ bailId: string }> {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "700.00",
      provisionsCharges: "100.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    const [locataire] = await db.insert(locataires).values({ nom: "Devos", prenom: "Ilan", organisationId }).returning();
    if (!locataire) throw new Error("Échec de l'insertion du locataire de test");
    await db.insert(bailLocataires).values({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
    return { bailId: bail.id };
  }

  it("génère un .docx complet pour une échéance de loyer figée (loyerHorsCharges/charges) et réglée", async () => {
    const { bailId } = await creerBailAvecTitulaire();
    // Échéance récurrente de février, générée avec loyerHorsCharges/charges
    // figés (contrairement à l'échéance d'entrée de janvier créée par
    // activer(), voir docs/backlog.md — dette technique).
    await alertesJobService.genererEcheancesRecurrentes("2026-02-10");
    const [echeanceFevrier] = await db
      .select()
      .from(paiements)
      .where(and(eq(paiements.bailId, bailId), eq(paiements.dateEcheance, "2026-02-05")));
    if (!echeanceFevrier) throw new Error("Échéance de février attendue introuvable");
    await versementsService.ajouter({
      paiementId: echeanceFevrier.id,
      montant: "800.00",
      mode: "virement",
      dateVersement: "2026-02-05"
    });

    const buffer = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeanceFevrier.id)
    );

    expect(buffer.length).toBeGreaterThan(0);
    expect(buffer.subarray(0, 2).toString("ascii")).toBe("PK");

    const texte = texteDuDocx(buffer);
    // Nom et siège de la SCI (décision 29).
    expect(texte).toContain("SCI Quittance Docx Test 1 rue de Test, 75001 Paris");
    expect(texte).toContain("Ilan Devos");
    expect(texte).toContain("Immeuble Quittance Docx Test");
    expect(texte).toContain("700,00");
    expect(texte).toContain("100,00");
    expect(texte).toContain("800,00");
    expect(texte).toContain("février 2026");
    expect(texte).toContain("05/02/2026");
    expect(texte).toContain("Brive");
  });

  // Décision 35 du 2026-12-17 : modèle absent → message clair, jamais le
  // chemin du serveur (même règle que bail-document-docx).
  it("modèle introuvable : message exploitable, chemin dans le journal seulement", async () => {
    const { bailId } = await creerBailAvecTitulaire();
    const [echeance] = await db.select().from(paiements).where(eq(paiements.bailId, bailId)).limit(1);
    await versementsService.ajouter({
      paiementId: echeance!.id,
      montant: "800.00",
      mode: "virement",
      dateVersement: "2026-01-05"
    });
    const cheminInexistant = path.join(__dirname, "__fixtures__", "modele-qui-n-existe-pas.docx");
    (quittanceDocumentDocxService as unknown as { templatePath: string }).templatePath = cheminInexistant;
    const journal = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    try {
      const erreur = await requestContextService
        .executerAvecContexte({ utilisateurId: userId }, () =>
          quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeance!.id)
        )
        .catch((e: unknown) => e);
      expect(erreur).toBeInstanceOf(InternalServerErrorException);
      expect((erreur as Error).message).toBe(
        "Le modèle de quittance est introuvable sur le serveur. Contactez l'administrateur."
      );
      expect(journal).toHaveBeenCalledWith(`Modèle de quittance introuvable au chemin résolu : ${cheminInexistant}`);
    } finally {
      journal.mockRestore();
    }
  });

  // Décision 33 du 2026-12-17 : contrôle sur le texte COMPLET du document,
  // y compris avec le vrai modèle, embarqué dans l'image (décision 35).
  it.each([
    ["modèle de test", FIXTURE_TEMPLATE],
    ["modèle réel", path.join(__dirname, "assets", "modele-quittance.docx")]
  ])("toutes les dates en JJ/MM/AAAA et tous les montants avec une virgule (%s)", async (_nom, modele) => {
    (quittanceDocumentDocxService as unknown as { templatePath: string }).templatePath = modele;
    const { bailId } = await creerBailAvecTitulaire();
    const [echeance] = await db
      .update(paiements)
      .set({ montant: "1330.80", loyerHorsCharges: "1250.50", charges: "80.30" })
      .where(eq(paiements.bailId, bailId))
      .returning();
    await versementsService.ajouter({
      paiementId: echeance!.id,
      montant: "1330.80",
      mode: "virement",
      dateVersement: "2026-01-07"
    });

    const texte = texteDuDocx(
      await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeance!.id)
      )
    );

    expect(texte.match(/\d{4}-\d{2}-\d{2}/g)).toBeNull();
    expect(texte.match(/\d\.\d/g)).toBeNull();
    // Aucune balise oubliée, aucune valeur absente imprimée.
    expect(texte).not.toMatch(/[{}]|undefined|null/);
    for (const attendu of [
      "Bailleur :",
      "SCI Quittance Docx Test",
      "1 rue de Test, 75001 Paris", // adresse du bailleur (décision 29)
      "Ilan Devos",
      "janvier 2026",
      "1\u00a0250,50", // loyer (milliers : espace insécable, comme le bail)
      "80,30", // charges
      "1\u00a0330,80", // total
      "07/01/2026", // paiement
      formaterDateCourteFr(dateDuJourParis()) // émission
    ]) {
      expect(texte).toContain(attendu);
    }
  });

  it("génère un .docx complet pour l'échéance d'entrée (loyerHorsCharges/charges figés par activer(), premier mois)", async () => {
    const { bailId } = await creerBailAvecTitulaire();
    // Échéance de janvier créée par activer() elle-même (dateDebut = 1er du
    // mois, jamais par genererEcheancesRecurrentes) — correction du
    // 2026-09-17 (docs/backlog.md) : loyerHorsCharges/charges ne sont plus
    // jamais nuls ici, la quittance du premier mois n'est plus bloquée.
    const [echeanceJanvier] = await db.select().from(paiements).where(eq(paiements.bailId, bailId)).limit(1);
    if (!echeanceJanvier) throw new Error("Échéance de janvier attendue introuvable");
    expect(echeanceJanvier.loyerHorsCharges).toBe("700.00");
    expect(echeanceJanvier.charges).toBe("100.00");
    await versementsService.ajouter({
      paiementId: echeanceJanvier.id,
      montant: "800.00",
      mode: "virement",
      dateVersement: "2026-01-05"
    });

    const buffer = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeanceJanvier.id)
    );

    expect(buffer.length).toBeGreaterThan(0);
    const texte = texteDuDocx(buffer);
    expect(texte).toContain("700,00");
    expect(texte).toContain("100,00");
    expect(texte).toContain("800,00");
    expect(texte).toContain("janvier 2026");
  });

  it("bien en nom propre : nom et adresse de la fiche propriétaire ; sans adresse, le nom seul, jamais un blocage", async () => {
    const [fiche] = await db
      .insert(proprietaire)
      .values({
        organisationId,
        prenom: "Jean",
        nom: "Exemple",
        adresse: "3 place du Bailleur",
        codePostal: "19200",
        ville: "Ussel"
      })
      .returning();
    const maison = await bienService.create(userId, {
      type: "maison",
      proprietaireType: "personne_physique",
      proprietaireId: fiche!.id,
      adresse: "4 chemin de la Maison",
      codePostal: "19100",
      ville: "Brive"
    });
    const logement = await appartementsService.create({
      bienId: maison.id,
      numero: "unique",
      type: "T3",
      nombrePiecesPrincipales: 3,
      modeChauffage: "individuel",
      modeEauChaude: "individuel",
      loyerReference: "800.00"
    });
    appartementId = logement.id;
    const { bailId } = await creerBailAvecTitulaire();
    const [echeance] = await db.select().from(paiements).where(eq(paiements.bailId, bailId)).limit(1);
    await versementsService.ajouter({
      paiementId: echeance!.id,
      montant: "800.00",
      mode: "virement",
      dateVersement: "2026-01-05"
    });
    const generer = async () =>
      texteDuDocx(
        await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
          quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeance!.id)
        )
      );

    expect(await generer()).toContain("Bailleur : Jean Exemple 3 place du Bailleur, 19200 Ussel");

    await db
      .update(proprietaire)
      .set({ adresse: null, codePostal: null, ville: null })
      .where(eq(proprietaire.id, fiche!.id));
    const sansAdresse = await generer();
    expect(sansAdresse).toContain("Bailleur : Jean Exemple");
    expect(sansAdresse).not.toContain("place du Bailleur");
    expect(sansAdresse).not.toMatch(/[{}]|undefined|À COMPLÉTER/);
  });

  // Vrai préavis (commit 3b) : le mois de fin d'un bail en préavis est
  // généré au prorata par le job, décomposition comprise — sa quittance
  // porte le loyer et les charges du prorata, jamais le mois plein.
  it("bail en préavis : quittance du mois de fin générée au prorata par le job (338,71 + 48,38 = 387,09)", async () => {
    const { bailId } = await creerBailAvecTitulaire();
    await alertesJobService.genererEcheancesRecurrentes("2026-02-10");
    await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      preavisService.declarer(bailId, {
        auteur: "locataire",
        dateReception: "2026-01-15",
        modeRemise: "lrar",
        dureeMois: 2,
        motifReduit: null,
        dateFin: "2026-03-15"
      })
    );
    await alertesJobService.genererEcheancesRecurrentes("2026-03-10");
    const [echeanceMars] = await db
      .select()
      .from(paiements)
      .where(and(eq(paiements.bailId, bailId), eq(paiements.dateEcheance, "2026-03-05")));
    if (!echeanceMars) throw new Error("Échéance de mars attendue introuvable");
    // 800 × 15/31 = 387,09 ; charges 100 × 15/31 = 48,38 ; loyer 338,71.
    expect(echeanceMars).toMatchObject({ montant: "387.09", loyerHorsCharges: "338.71", charges: "48.38" });
    await versementsService.ajouter({
      paiementId: echeanceMars.id,
      montant: "387.09",
      mode: "virement",
      dateVersement: "2026-03-05"
    });

    const buffer = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeanceMars.id)
    );
    const texte = texteDuDocx(buffer);
    expect(texte).toContain("338,71");
    expect(texte).toContain("48,38");
    expect(texte).toContain("387,09");
    expect(texte).not.toContain("800,00");
  });

  // Chantier financier de la résiliation (décision 7 du 2026-11-14).
  describe("bail résilié", () => {
    it("refuse (409) la quittance d'un mois postérieur à la fin du bail, même payé", async () => {
      const { bailId } = await creerBailAvecTitulaire();
      await alertesJobService.genererEcheancesRecurrentes("2026-02-10");
      await alertesJobService.genererEcheancesRecurrentes("2026-03-10");
      const [echeanceMars] = await db
        .select()
        .from(paiements)
        .where(and(eq(paiements.bailId, bailId), eq(paiements.dateEcheance, "2026-03-05")));
      if (!echeanceMars) throw new Error("Échéance de mars attendue introuvable");
      await versementsService.ajouter({
        paiementId: echeanceMars.id,
        montant: "800.00",
        mode: "virement",
        dateVersement: "2026-03-05"
      });
      // Fin le 15/02 : mars est un mois après la fin, conservé (payé).
      await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bauxService.resilier(bailId, { dateFin: "2026-02-15" })
      );

      const generation = () =>
        requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
          quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeanceMars.id)
        );
      await expect(generation()).rejects.toThrow(ConflictException);
      await expect(generation()).rejects.toThrow(
        "Ce loyer porte sur un mois postérieur à la fin du bail (15/02/2026) : il n'est pas dû, aucune quittance ne peut être établie. Une somme reçue pour ce mois est un trop-perçu à rembourser."
      );
    });

    it("accepte la quittance du mois de fin, avec le montant et la décomposition au prorata", async () => {
      const { bailId } = await creerBailAvecTitulaire();
      await alertesJobService.genererEcheancesRecurrentes("2026-02-10");
      await alertesJobService.genererEcheancesRecurrentes("2026-03-10");
      const [echeanceMars] = await db
        .select()
        .from(paiements)
        .where(and(eq(paiements.bailId, bailId), eq(paiements.dateEcheance, "2026-03-05")));
      if (!echeanceMars) throw new Error("Échéance de mars attendue introuvable");
      // 400 € reçus sur 800 : partiel ; après une fin au 15/03 (prorata
      // 800 × 15/31 = 387,09 dont charges 48,38 et loyer 338,71), payé.
      await versementsService.ajouter({
        paiementId: echeanceMars.id,
        montant: "400.00",
        mode: "virement",
        dateVersement: "2026-03-05"
      });
      await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        bauxService.resilier(bailId, { dateFin: "2026-03-15" })
      );

      const buffer = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeanceMars.id)
      );
      const texte = texteDuDocx(buffer);
      expect(texte).toContain("338,71");
      expect(texte).toContain("48,38");
      expect(texte).toContain("387,09");
      expect(texte).not.toContain("800,00");
    });
  });

  it("bloque si le paiement n'est pas de type loyer ou n'est pas réglé (statut != paye)", async () => {
    const { bailId } = await creerBailAvecTitulaire();
    const [echeanceJanvier] = await db.select().from(paiements).where(eq(paiements.bailId, bailId)).limit(1);
    if (!echeanceJanvier) throw new Error("Échéance de janvier attendue introuvable");
    // Jamais réglée (aucun versement) : statut reste 'impaye'.

    await expect(
      requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeanceJanvier.id)
      )
    ).rejects.toThrow(BadRequestException);
  });

  // Les échéances créées par Briky (activation, job mensuel, préavis) ont
  // toujours ces deux colonnes ; « Nouveau paiement » ne demande qu'un
  // montant (constaté par Jimmy le 2026-12-17).
  it("bloque une échéance saisie à la main (loyerHorsCharges/charges absents) avec la liste exacte", async () => {
    const { bailId } = await creerBailAvecTitulaire();
    const echeance = await moduleRef
      .get(PaiementsService)
      .create({ bailId, type: "loyer", montant: "500.00", dateEcheance: "2026-03-05" });
    await versementsService.ajouter({
      paiementId: echeance.id,
      montant: "500.00",
      mode: "virement",
      dateVersement: "2026-03-05"
    });

    let erreur: unknown;
    try {
      await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeance.id)
      );
    } catch (err) {
      erreur = err;
    }
    expect(erreur).toBeInstanceOf(BadRequestException);
    expect((erreur as BadRequestException).getResponse()).toEqual({
      message: "Génération impossible : champs obligatoires manquants",
      champsManquants: [
        "Montant du loyer hors charges (échéance saisie à la main, ou antérieure au 31/08/2026)",
        "Montant des charges (échéance saisie à la main, ou antérieure au 31/08/2026)"
      ]
    });

    // « Compléter loyer / charges » (décision 41 du 2026-12-17) : la même
    // quittance se génère, avec le détail saisi et le total inchangé.
    const texte = await requestContextService.executerAvecContexte({ utilisateurId: userId }, async () => {
      await moduleRef.get(PaiementsService).completerDetail(echeance.id, { charges: "30.00" });
      return texteDuDocx(await quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeance.id));
    });
    expect(texte).toContain("470,00");
    expect(texte).toContain("30,00");
    expect(texte).toContain("500,00");
    expect(texte).toContain("mars 2026");
  });

  it("bloque si aucun titulaire actif n'est rattaché au bail", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "700.00",
      provisionsCharges: "100.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    await alertesJobService.genererEcheancesRecurrentes("2026-02-10");
    const [echeanceFevrier] = await db
      .select()
      .from(paiements)
      .where(and(eq(paiements.bailId, bail.id), eq(paiements.dateEcheance, "2026-02-05")));
    if (!echeanceFevrier) throw new Error("Échéance de février attendue introuvable");
    await versementsService.ajouter({
      paiementId: echeanceFevrier.id,
      montant: "800.00",
      mode: "virement",
      dateVersement: "2026-02-05"
    });
    // Aucun bail_locataires inséré.

    let erreur: unknown;
    try {
      await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        quittanceDocumentDocxService.genererDocumentQuittanceDocx(echeanceFevrier.id)
      );
    } catch (err) {
      erreur = err;
    }
    expect(erreur).toBeInstanceOf(BadRequestException);
    const reponse = (erreur as BadRequestException).getResponse() as { champsManquants: string[] };
    expect(reponse.champsManquants).toEqual(["Nom du locataire"]);
  });

  it("bloque avec NotFoundException si le paiement n'existe pas", async () => {
    await expect(
      requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
        quittanceDocumentDocxService.genererDocumentQuittanceDocx(randomUUID())
      )
    ).rejects.toThrow(NotFoundException);
  });
});
