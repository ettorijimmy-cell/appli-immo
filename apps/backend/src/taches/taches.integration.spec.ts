import { randomUUID } from "crypto";
import path from "path";
import { BadRequestException, ConflictException, Logger, NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  alertes,
  appartements,
  bailLocataires,
  baux,
  bilanRegularisationCharges,
  contact,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  depense,
  documents,
  equipements,
  indicesIrl,
  locataires,
  modeleCourrier,
  organisations,
  paiements,
  revisionLoyer,
  sinistre,
  tache,
  utilisateurs,
  versements,
  type Database
} from "db";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertesJobService } from "../alertes/alertes-job.service";
import { AlertesModule } from "../alertes/alertes.module";
import { AlertesService } from "../alertes/alertes.service";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BauxModule } from "../baux/baux.module";
import { BauxService } from "../baux/baux.service";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CommonModule } from "../common/common.module";
import { RequestContextService } from "../common/request-context";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { DocumentsModule } from "../documents/documents.module";
import { EquipementsModule } from "../equipements/equipements.module";
import { SmtpEnvoiService } from "../messagerie/smtp-envoi.service";
import { IndicesIrlModule } from "../indices-irl/indices-irl.module";
import { ModelesCourrierModule } from "../modeles-courrier/modeles-courrier.module";
import { ModelesCourrierService } from "../modeles-courrier/modeles-courrier.service";
import { PaiementsModule } from "../paiements/paiements.module";
import { RegularisationChargesService } from "../regularisation-charges/regularisation-charges.service";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";
import { messageRefusRevisionTardive } from "core";
import { dateDuJourParis } from "../common/date-paris";
import { TachesJobService } from "./taches-job.service";
import { TachesController } from "./taches.controller";
import { TachesModule } from "./taches.module";
import { TachesService } from "./taches.service";

// Même fixture committée que quittance-document-docx.integration.spec.ts
// (jamais le vrai modèle du propriétaire) — nécessaire ici car
// envoyerNotification() appelle réellement genererDocumentQuittanceDocx()
// pour le type quittance_mensuelle (voir describe "envoyerNotification"
// plus bas).
process.env["QUITTANCE_DOCUMENT_DOCX_TEMPLATE_PATH"] = path.join(
  __dirname,
  "..",
  "quittance-document-docx",
  "__fixtures__",
  "modele-quittance-test.docx"
);

// Vérifie le périmètre exact du Module Tâches, Étape 1 (docs/backlog.md,
// docs/data-dictionary.md section tache) : dérivation depuis les 3 types
// d'alerte en périmètre, exclusion explicite de bail_fin_proche/
// document_expire_proche, exclusion de document_expire hors
// appartement/bail/bien, idempotence, et les actions marquerFait/
// marquerAnnulee.
describe("Tâches — génération depuis alertes, idempotence, actions (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let bauxService: BauxService;
  let alertesJobService: AlertesJobService;
  let tachesJobService: TachesJobService;
  let tachesService: TachesService;
  let requestContextService: RequestContextService;
  let db: Database;
  let organisationId: string;
  let userId: string;
  let bienId: string;
  let appartementId: string;

  beforeEach(async () => {
    db = await begin();

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        DatabaseModule,
        EncryptionModule,
        AuditModule,
        UsersModule,
        AuthModule,
        ScisModule,
        BienModule,
        AppartementsModule,
        BauxModule,
        PaiementsModule,
        DocumentsModule,
        EquipementsModule,
        AlertesModule,
        TachesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    scisService = moduleRef.get(ScisService);
    bienService = moduleRef.get(BienService);
    appartementsService = moduleRef.get(AppartementsService);
    bauxService = moduleRef.get(BauxService);
    alertesJobService = moduleRef.get(AlertesJobService);
    tachesJobService = moduleRef.get(TachesJobService);
    tachesService = moduleRef.get(TachesService);
    requestContextService = moduleRef.get(RequestContextService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Tâches Intégration" })
      .returning();
    if (!organisation) {
      throw new Error("Échec de l'insertion de l'organisation de test");
    }
    organisationId = organisation.id;
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `taches-integration-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Tâches",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) {
      throw new Error("Échec de l'insertion de l'utilisateur de test");
    }
    userId = user.id;

    const sci = await scisService.create(user.id, {
      nom: "SCI Tâches Test",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await bienService.create(user.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Tâches Test",
      adresse: "1 rue des Tâches",
      codePostal: "75001",
      ville: "Paris",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    bienId = bien.id;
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

  it("impaye : résout bailId et appartementId depuis l'alerte", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "800.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    const [paiementEnRetard] = await db
      .insert(paiements)
      .values({ bailId: bail.id, type: "loyer", montant: "800.00", dateEcheance: "2026-06-05" })
      .returning();
    if (!paiementEnRetard) throw new Error("Échec de l'insertion du paiement de test");

    await alertesJobService.genererAlertes("2026-06-11"); // au-delà du délai de grâce (5j)
    await tachesJobService.genererTachesDepuisAlertes();

    const taches = await tachesService.findAll({ type: "impaye" });
    const tache = taches.find((t) => t.bailId === bail.id);
    expect(tache).toBeDefined();
    expect(tache?.statut).toBe("a_faire");
    expect(tache?.origine).toBe("alerte");
    expect(tache?.appartementId).toBe(appartementId);
    expect(tache?.organisationId).toBe(organisationId);
    expect(tache?.bienId).toBeNull();
  });

  it("entretien_equipement : résout appartementId depuis l'alerte", async () => {
    const [equipement] = await db
      .insert(equipements)
      .values({
        appartementId,
        type: "chaudiere",
        dateDernierEntretien: "2025-01-01",
        intervalleEntretienMois: 12
      })
      .returning();
    if (!equipement) throw new Error("Échec de l'insertion de l'équipement de test");

    await alertesJobService.genererAlertes("2026-07-01");
    await tachesJobService.genererTachesDepuisAlertes();

    const taches = await tachesService.findAll({ type: "entretien_equipement" });
    const tache = taches.find((t) => t.appartementId === appartementId);
    expect(tache).toBeDefined();
    expect(tache?.bailId).toBeNull();
    expect(tache?.organisationId).toBe(organisationId);
  });

  it("document_expire attaché à un appartement : résout appartementId", async () => {
    const [document] = await db
      .insert(documents)
      .values({
        entiteType: "appartement",
        entiteId: appartementId,
        categorie: "diagnostic",
        dateExpiration: "2026-06-01",
        nomFichier: "diagnostic-expire.pdf",
        mimeType: "application/pdf",
        tailleOctets: 100,
        cheminStockage: "x"
      })
      .returning();
    if (!document) throw new Error("Échec de l'insertion du document de test");

    await alertesJobService.genererAlertes("2026-07-01");
    await tachesJobService.genererTachesDepuisAlertes();

    const taches = await tachesService.findAll({ type: "document_expire" });
    const tache = taches.find((t) => t.appartementId === appartementId);
    expect(tache).toBeDefined();
    expect(tache?.bienId).toBeNull();
  });

  it("document_expire attaché à un bail : résout bailId et appartementId", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "800.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    const [document] = await db
      .insert(documents)
      .values({
        entiteType: "bail",
        entiteId: bail.id,
        categorie: "assurance",
        dateExpiration: "2026-06-01",
        nomFichier: "assurance-expiree.pdf",
        mimeType: "application/pdf",
        tailleOctets: 100,
        cheminStockage: "x"
      })
      .returning();
    if (!document) throw new Error("Échec de l'insertion du document de test");

    await alertesJobService.genererAlertes("2026-07-01");
    await tachesJobService.genererTachesDepuisAlertes();

    const taches = await tachesService.findAll({ type: "document_expire" });
    const tache = taches.find((t) => t.bailId === bail.id);
    expect(tache).toBeDefined();
    expect(tache?.appartementId).toBe(appartementId);
  });

  it("document_expire attaché à un bien : résout bienId, laisse appartementId/bailId à null", async () => {
    const [document] = await db
      .insert(documents)
      .values({
        entiteType: "bien",
        entiteId: bienId,
        categorie: "assurance",
        dateExpiration: "2026-06-01",
        nomFichier: "assurance-bien-expiree.pdf",
        mimeType: "application/pdf",
        tailleOctets: 100,
        cheminStockage: "x"
      })
      .returning();
    if (!document) throw new Error("Échec de l'insertion du document de test");

    await alertesJobService.genererAlertes("2026-07-01");
    await tachesJobService.genererTachesDepuisAlertes();

    const taches = await tachesService.findAll({ type: "document_expire" });
    const tache = taches.find((t) => t.bienId === bienId);
    expect(tache).toBeDefined();
    expect(tache?.appartementId).toBeNull();
    expect(tache?.bailId).toBeNull();
  });

  it("document_expire attaché à un locataire : aucune tâche générée (hors périmètre de cette étape)", async () => {
    const [locataire] = await db.insert(locataires).values({ nom: "Dupont", prenom: "Jean", organisationId }).returning();
    if (!locataire) throw new Error("Échec de l'insertion du locataire de test");
    const [document] = await db
      .insert(documents)
      .values({
        entiteType: "locataire",
        entiteId: locataire.id,
        categorie: "piece_identite",
        dateExpiration: "2026-06-01",
        nomFichier: "cni-expiree.pdf",
        mimeType: "application/pdf",
        tailleOctets: 100,
        cheminStockage: "x"
      })
      .returning();
    if (!document) throw new Error("Échec de l'insertion du document de test");

    await alertesJobService.genererAlertes("2026-07-01");
    const nombreCreees = await tachesJobService.genererTachesDepuisAlertes();

    expect(nombreCreees).toBe(0);
    const taches = await tachesService.findAll({ type: "document_expire" });
    expect(taches.some((t) => t.alerteSourceId !== null)).toBe(false);
  });

  it("bail_fin_proche et document_expire_proche : jamais de tâche générée, même actives", async () => {
    const alertesService = moduleRef.get(AlertesService);

    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "800.00",
      jourEcheance: 5,
      dateFin: "2026-07-20"
    });
    await bauxService.activer(bail.id);
    // Archive l'échéance d'entrée générée par activer() : sans cela, elle
    // serait aussi en retard au 2026-07-01 et déclencherait une alerte
    // impaye légitime, qui contaminerait ce test dont l'objet est
    // exclusivement bail_fin_proche/document_expire_proche.
    for (const echeance of await db.select().from(paiements).where(eq(paiements.bailId, bail.id))) {
      await db.update(paiements).set({ archivedAt: new Date() }).where(eq(paiements.id, echeance.id));
    }
    const [documentProche] = await db
      .insert(documents)
      .values({
        entiteType: "appartement",
        entiteId: appartementId,
        categorie: "dpe",
        dateExpiration: "2026-07-25",
        nomFichier: "dpe-proche.pdf",
        mimeType: "application/pdf",
        tailleOctets: 100,
        cheminStockage: "x"
      })
      .returning();
    if (!documentProche) throw new Error("Échec de l'insertion du document de test");

    await alertesJobService.genererAlertes("2026-07-01");
    const alerteBailFinProche = (await alertesService.findAll({ type: "bail_fin_proche" })).find(
      (a) => a.entiteId === bail.id
    );
    const alerteDocumentProche = (await alertesService.findAll({ type: "document_expire_proche" })).find(
      (a) => a.entiteId === documentProche.id
    );
    // Condition nécessaire au test : les deux alertes doivent bien être
    // actives, sinon l'absence de tâche ne prouverait rien.
    expect(alerteBailFinProche?.statut).toBe("active");
    expect(alerteDocumentProche?.statut).toBe("active");

    const nombreCreees = await tachesJobService.genererTachesDepuisAlertes();

    expect(nombreCreees).toBe(0);
    const toutesLesTaches = await tachesService.findAll({});
    expect(toutesLesTaches.some((t) => t.alerteSourceId === alerteBailFinProche?.id)).toBe(false);
    expect(toutesLesTaches.some((t) => t.alerteSourceId === alerteDocumentProche?.id)).toBe(false);
  });

  it("est idempotent : exécuté deux fois de suite, ne crée jamais de deuxième tâche active pour la même alerte", async () => {
    const [equipement] = await db
      .insert(equipements)
      .values({
        appartementId,
        type: "chaudiere",
        dateDernierEntretien: "2025-01-01",
        intervalleEntretienMois: 12
      })
      .returning();
    if (!equipement) throw new Error("Échec de l'insertion de l'équipement de test");

    await alertesJobService.genererAlertes("2026-07-01");
    await tachesJobService.genererTachesDepuisAlertes();
    const secondPassage = await tachesJobService.genererTachesDepuisAlertes();

    expect(secondPassage).toBe(0);
    const taches = await tachesService.findAll({ type: "entretien_equipement" });
    const pourCetEquipement = taches.filter((t) => t.appartementId === appartementId);
    expect(pourCetEquipement).toHaveLength(1);
  });

  it("marquerFait pose dateCompletion et passe statut à fait", async () => {
    const [equipement] = await db
      .insert(equipements)
      .values({
        appartementId,
        type: "chaudiere",
        dateDernierEntretien: "2025-01-01",
        intervalleEntretienMois: 12
      })
      .returning();
    if (!equipement) throw new Error("Échec de l'insertion de l'équipement de test");
    await alertesJobService.genererAlertes("2026-07-01");
    await tachesJobService.genererTachesDepuisAlertes();
    const [tacheCreee] = await tachesService.findAll({ type: "entretien_equipement", appartementId });
    if (!tacheCreee) throw new Error("Tâche entretien_equipement attendue introuvable");

    const misAJour = await tachesService.marquerFait(tacheCreee.id);

    expect(misAJour.statut).toBe("fait");
    expect(misAJour.dateCompletion).not.toBeNull();
  });

  it("marquerAnnulee passe statut à annulee et efface dateCompletion", async () => {
    const [equipement] = await db
      .insert(equipements)
      .values({
        appartementId,
        type: "chaudiere",
        dateDernierEntretien: "2025-01-01",
        intervalleEntretienMois: 12
      })
      .returning();
    if (!equipement) throw new Error("Échec de l'insertion de l'équipement de test");
    await alertesJobService.genererAlertes("2026-07-01");
    await tachesJobService.genererTachesDepuisAlertes();
    const [tacheCreee] = await tachesService.findAll({ type: "entretien_equipement", appartementId });
    if (!tacheCreee) throw new Error("Tâche entretien_equipement attendue introuvable");
    await tachesService.marquerFait(tacheCreee.id);

    const annulee = await tachesService.marquerAnnulee(tacheCreee.id);

    expect(annulee.statut).toBe("annulee");
    expect(annulee.dateCompletion).toBeNull();
  });

  it("une tâche marquée fait libère l'idempotence : le job insère une nouvelle ligne distincte, sans jamais rouvrir ni modifier l'ancienne (aucune state machine partagée avec alertes)", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "800.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    const [paiementEnRetard] = await db
      .insert(paiements)
      .values({ bailId: bail.id, type: "loyer", montant: "800.00", dateEcheance: "2026-06-05" })
      .returning();
    if (!paiementEnRetard) throw new Error("Échec de l'insertion du paiement de test");

    await alertesJobService.genererAlertes("2026-06-11");
    await tachesJobService.genererTachesDepuisAlertes();
    const [tacheInitiale] = await tachesService.findAll({ type: "impaye", bailId: bail.id });
    if (!tacheInitiale) throw new Error("Tâche impaye attendue introuvable");
    await tachesService.marquerFait(tacheInitiale.id);

    // La même alerte est toujours active (le job Alertes ne l'a jamais
    // refermée, le paiement n'a jamais été réglé) : le job Tâches doit
    // pouvoir créer une nouvelle tâche puisque l'ancienne n'est plus
    // a_faire/en_cours.
    const nombreCreees = await tachesJobService.genererTachesDepuisAlertes();

    expect(nombreCreees).toBe(1);
    const toutes = await tachesService.findAll({ type: "impaye" });
    const pourCePaiement = toutes.filter((t) => t.alerteSourceId === tacheInitiale.alerteSourceId);
    expect(pourCePaiement).toHaveLength(2);
    expect(pourCePaiement.find((t) => t.id === tacheInitiale.id)?.statut).toBe("fait");
    expect(pourCePaiement.find((t) => t.id !== tacheInitiale.id)?.statut).toBe("a_faire");
  });

  // Correctif scoping multi-tenant (2026-08-31) : findAll() doit filtrer
  // par l'organisation de l'utilisateur authentifié en contexte
  // (RequestContextService), pour ne jamais exposer les tâches d'une autre
  // organisation — trou de sécurité latent repéré pendant l'extension
  // notifications ci-dessous (voir docs/error-log.md).
  it("findAll() ne renvoie que les tâches de l'organisation de l'utilisateur authentifié en contexte", async () => {
    const [autreOrganisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Autre organisation Tâches Intégration" })
      .returning();
    if (!autreOrganisation) throw new Error("Échec de l'insertion de l'autre organisation de test");
    const [autreUser] = await db
      .insert(utilisateurs)
      .values({
        organisationId: autreOrganisation.id,
        email: `taches-integration-autre-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Autre",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!autreUser) throw new Error("Échec de l'insertion de l'autre utilisateur de test");

    const [tacheOrgA] = await db
      .insert(tache)
      .values({ type: "autre", origine: "manuelle", organisationId })
      .returning();
    const [tacheOrgB] = await db
      .insert(tache)
      .values({ type: "autre", origine: "manuelle", organisationId: autreOrganisation.id })
      .returning();
    if (!tacheOrgA || !tacheOrgB) throw new Error("Échec de l'insertion des tâches de test");

    const taches = await requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, () =>
      tachesService.findAll({})
    );
    const tachesAutre = await requestContextService.executerAvecContexte(
      { utilisateurId: autreUser.id, organisationId: autreOrganisation.id },
      () => tachesService.findAll({})
    );
    const tachesSansContexte = await tachesService.findAll({});

    expect(taches.some((t) => t.id === tacheOrgA.id)).toBe(true);
    expect(taches.some((t) => t.id === tacheOrgB.id)).toBe(false);
    expect(tachesAutre.some((t) => t.id === tacheOrgB.id)).toBe(true);
    expect(tachesAutre.some((t) => t.id === tacheOrgA.id)).toBe(false);
    // Hors contexte HTTP (aucun utilisateurId résolu, comme un script) :
    // aucune organisation à filtrer, comportement inchangé — voir
    // TachesService.findAll().
    expect(tachesSansContexte.some((t) => t.id === tacheOrgA.id)).toBe(true);
    expect(tachesSansContexte.some((t) => t.id === tacheOrgB.id)).toBe(true);
  });

  // Module Suivi sinistre et assurance (2026-09-16) : sinistre porte déjà
  // bienId/appartementId/organisationId directement (aucune traversée
  // bail/appartement, contrairement aux 3 types ci-dessus), et locataireId
  // reste toujours null (destinataire = contact assureur, jamais un
  // locataire) — voir TachesJobService.resoudreCible et
  // construireMetadataSinistreStagnation.
  describe("sinistre_stagnation", () => {
    it("attaché à un appartement (sans bail) : résout appartementId, sinistreId posé sur la tâche", async () => {
      const [sinistreLigne] = await db
        .insert(sinistre)
        .values({
          type: "degat_eaux",
          appartementId,
          dateDeclaration: "2026-06-01",
          dateChangementStatut: new Date("2026-06-01T00:00:00Z"),
          organisationId
        })
        .returning();
      if (!sinistreLigne) throw new Error("Échec de l'insertion du sinistre de test");

      await alertesJobService.genererAlertes("2026-06-20"); // au-delà du seuil (15 jours)
      await tachesJobService.genererTachesDepuisAlertes();

      const taches = await tachesService.findAll({ type: "sinistre_stagnation" });
      const tache = taches.find((t) => t.sinistreId === sinistreLigne.id);
      expect(tache).toBeDefined();
      expect(tache?.appartementId).toBe(appartementId);
      expect(tache?.bienId).toBeNull();
      expect(tache?.bailId).toBeNull();
      expect(tache?.locataireId).toBeNull();
      expect(tache?.organisationId).toBe(organisationId);
    });

    it("attaché à un bien seul (sans appartement précis) : résout bienId", async () => {
      const [sinistreLigne] = await db
        .insert(sinistre)
        .values({
          type: "incendie",
          bienId,
          dateDeclaration: "2026-06-01",
          dateChangementStatut: new Date("2026-06-01T00:00:00Z"),
          organisationId
        })
        .returning();
      if (!sinistreLigne) throw new Error("Échec de l'insertion du sinistre de test");

      await alertesJobService.genererAlertes("2026-06-20");
      await tachesJobService.genererTachesDepuisAlertes();

      const taches = await tachesService.findAll({ type: "sinistre_stagnation" });
      const tache = taches.find((t) => t.sinistreId === sinistreLigne.id);
      expect(tache).toBeDefined();
      expect(tache?.bienId).toBe(bienId);
      expect(tache?.appartementId).toBeNull();
    });

    it("est idempotent : exécuté deux fois de suite, jamais de deuxième tâche active pour la même alerte", async () => {
      const [sinistreLigne] = await db
        .insert(sinistre)
        .values({
          type: "vol",
          appartementId,
          dateDeclaration: "2026-06-01",
          dateChangementStatut: new Date("2026-06-01T00:00:00Z"),
          organisationId
        })
        .returning();
      if (!sinistreLigne) throw new Error("Échec de l'insertion du sinistre de test");

      await alertesJobService.genererAlertes("2026-06-20");
      await tachesJobService.genererTachesDepuisAlertes();
      const secondPassage = await tachesJobService.genererTachesDepuisAlertes();

      expect(secondPassage).toBe(0);
      const taches = (await tachesService.findAll({ type: "sinistre_stagnation" })).filter(
        (t) => t.sinistreId === sinistreLigne.id
      );
      expect(taches).toHaveLength(1);
    });

    it("contact assureur résolu — notification générée avec les bonnes variables", async () => {
      const modelesCourrierService = moduleRef.get(ModelesCourrierService);
      await modelesCourrierService.upsertModeleCourrier({
        code: "sinistre_stagnation",
        nom: "Relance sinistre (test)",
        canal: "email",
        objet: "Relance — {{libelleBien}}",
        corps:
          "Bonjour {{nomAssureur}}, sinistre {{typeSinistre}} déclaré le {{dateDeclaration}} pour {{libelleBien}} reste sans nouvelle.",
        variablesRequises: ["nomAssureur", "libelleBien", "typeSinistre", "dateDeclaration"],
        organisationId
      });
      const [contactAssureur] = await db
        .insert(contact)
        .values({ nom: "Assurup", typeEntite: "entreprise", role: "assureur", organisationId })
        .returning();
      if (!contactAssureur) throw new Error("Échec de l'insertion du contact de test");
      const [sinistreLigne] = await db
        .insert(sinistre)
        .values({
          type: "degat_eaux",
          appartementId,
          contactAssureurId: contactAssureur.id,
          dateDeclaration: "2026-06-01",
          dateChangementStatut: new Date("2026-06-01T00:00:00Z"),
          organisationId
        })
        .returning();
      if (!sinistreLigne) throw new Error("Échec de l'insertion du sinistre de test");

      await alertesJobService.genererAlertes("2026-06-20");
      await tachesJobService.genererTachesDepuisAlertes();

      const taches = await tachesService.findAll({ type: "sinistre_stagnation" });
      const tacheCreee = taches.find((t) => t.sinistreId === sinistreLigne.id);
      const metadata = tacheCreee?.metadata as Record<string, unknown> | null;
      expect(metadata?.notificationObjet).toBe("Relance — Immeuble Tâches Test — n°1");
      expect(metadata?.notificationCorps).toBe(
        "Bonjour Assurup, sinistre degat_eaux déclaré le 01/06/2026 pour Immeuble Tâches Test — n°1 reste sans nouvelle."
      );
      expect(metadata?.notificationIndisponible).toBeUndefined();
    });

    it("aucun contact assureur renseigné — signal explicite, jamais un envoi silencieux", async () => {
      const [sinistreLigne] = await db
        .insert(sinistre)
        .values({
          type: "vol",
          appartementId,
          dateDeclaration: "2026-06-01",
          dateChangementStatut: new Date("2026-06-01T00:00:00Z"),
          organisationId
        })
        .returning();
      if (!sinistreLigne) throw new Error("Échec de l'insertion du sinistre de test");

      await alertesJobService.genererAlertes("2026-06-20");
      await tachesJobService.genererTachesDepuisAlertes();

      const taches = await tachesService.findAll({ type: "sinistre_stagnation" });
      const tacheCreee = taches.find((t) => t.sinistreId === sinistreLigne.id);
      const metadata = tacheCreee?.metadata as Record<string, unknown> | null;
      expect(metadata?.notificationIndisponible).toBe(true);
      expect(metadata?.motifNotificationIndisponible).toBe("aucun contact assureur renseigné sur ce sinistre");
      expect(metadata?.notificationObjet).toBeUndefined();
    });
  });

  // Extension notifications (2026-08-31, docs/backlog.md) : résolution du
  // titulaire + construction de la notification à la génération de la
  // tâche, pour impaye/entretien_equipement/document_expire (appartement
  // et bail). Modèles seedés localement dans chaque test (hermétique,
  // indépendant du script de seed réel), textes simplifiés pour une
  // assertion exacte.
  describe("notifications résolues depuis les alertes", () => {
    it("impaye : titulaire résolu — notification générée avec les bonnes variables", async () => {
      const modelesCourrierService = moduleRef.get(ModelesCourrierService);
      await modelesCourrierService.upsertModeleCourrier({
        code: "impaye",
        nom: "Impayé (test)",
        canal: "email",
        objet: "Objet {{libelleBien}}",
        corps: "{{nomLocataire}} doit {{montant}} € ({{typePaiement}}) depuis le {{dateEcheance}}, bien {{libelleBien}}.",
        variablesRequises: ["nomLocataire", "libelleBien", "montant", "dateEcheance", "typePaiement"],
        organisationId
      });

      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-01-01",
        loyerMensuel: "800.00",
        jourEcheance: 5
      });
      await bauxService.activer(bail.id);
      // L'échéance d'entrée générée par activer() n'est pas l'objet de ce
      // test (elle génèrerait sa propre alerte impaye) — archivée pour
      // isoler le scénario, même principe qu'alertes.integration.spec.ts.
      for (const echeanceEntree of await db.select().from(paiements).where(eq(paiements.bailId, bail.id))) {
        await db.update(paiements).set({ archivedAt: new Date() }).where(eq(paiements.id, echeanceEntree.id));
      }
      const [locataire] = await db.insert(locataires).values({ nom: "Devos", prenom: "Ilan", organisationId }).returning();
      if (!locataire) throw new Error("Échec de l'insertion du locataire de test");
      await db.insert(bailLocataires).values({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
      const [paiementEnRetard] = await db
        .insert(paiements)
        .values({ bailId: bail.id, type: "loyer", montant: "800.00", dateEcheance: "2026-06-05" })
        .returning();
      if (!paiementEnRetard) throw new Error("Échec de l'insertion du paiement de test");

      await alertesJobService.genererAlertes("2026-06-11");
      await tachesJobService.genererTachesDepuisAlertes();

      const [tacheCreee] = await tachesService.findAll({ type: "impaye", bailId: bail.id });
      const metadata = tacheCreee?.metadata as Record<string, unknown> | null;
      expect(metadata?.notificationObjet).toBe(`Objet Immeuble Tâches Test — n°1`);
      expect(metadata?.notificationCorps).toBe(
        "Ilan Devos doit 800,00 € (loyer) depuis le 05/06/2026, bien Immeuble Tâches Test — n°1."
      );
      expect(metadata?.notificationIndisponible).toBeUndefined();
    });

    it("impaye : bail avec uniquement un colocataire (pas de titulaire) — signal explicite, jamais un envoi silencieux", async () => {
      const modelesCourrierService = moduleRef.get(ModelesCourrierService);
      await modelesCourrierService.upsertModeleCourrier({
        code: "impaye",
        nom: "Impayé (test)",
        canal: "email",
        objet: "Objet",
        corps: "{{nomLocataire}} {{libelleBien}} {{montant}} {{dateEcheance}} {{typePaiement}}",
        variablesRequises: ["nomLocataire", "libelleBien", "montant", "dateEcheance", "typePaiement"],
        organisationId
      });

      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-01-01",
        loyerMensuel: "800.00",
        jourEcheance: 5
      });
      await bauxService.activer(bail.id);
      for (const echeanceEntree of await db.select().from(paiements).where(eq(paiements.bailId, bail.id))) {
        await db.update(paiements).set({ archivedAt: new Date() }).where(eq(paiements.id, echeanceEntree.id));
      }
      const [locataire] = await db.insert(locataires).values({ nom: "Colocataire", prenom: "Seul", organisationId }).returning();
      if (!locataire) throw new Error("Échec de l'insertion du locataire de test");
      // role='colocataire' uniquement — aucun titulaire sur ce bail.
      await db.insert(bailLocataires).values({ bailId: bail.id, locataireId: locataire.id, role: "colocataire" });
      const [paiementEnRetard] = await db
        .insert(paiements)
        .values({ bailId: bail.id, type: "loyer", montant: "800.00", dateEcheance: "2026-06-05" })
        .returning();
      if (!paiementEnRetard) throw new Error("Échec de l'insertion du paiement de test");

      await alertesJobService.genererAlertes("2026-06-11");
      await tachesJobService.genererTachesDepuisAlertes();

      const [tacheCreee] = await tachesService.findAll({ type: "impaye", bailId: bail.id });
      const metadata = tacheCreee?.metadata as Record<string, unknown> | null;
      expect(metadata?.notificationIndisponible).toBe(true);
      expect(metadata?.motifNotificationIndisponible).toBe("aucun titulaire actif sur le bail");
      expect(metadata?.notificationObjet).toBeUndefined();
    });

    it("entretien_equipement : aucun bail actif sur l'appartement — signal explicite", async () => {
      const [equipement] = await db
        .insert(equipements)
        .values({
          appartementId,
          type: "chaudiere",
          dateDernierEntretien: "2025-01-01",
          intervalleEntretienMois: 12
        })
        .returning();
      if (!equipement) throw new Error("Échec de l'insertion de l'équipement de test");

      // Aucun bail sur cet appartement du tout — vacant.
      await alertesJobService.genererAlertes("2026-07-01");
      await tachesJobService.genererTachesDepuisAlertes();

      const [tacheCreee] = await tachesService.findAll({ type: "entretien_equipement", appartementId });
      const metadata = tacheCreee?.metadata as Record<string, unknown> | null;
      expect(metadata?.notificationIndisponible).toBe(true);
      expect(metadata?.motifNotificationIndisponible).toBe("aucun bail actif sur cet appartement");
    });

    it("entretien_equipement : titulaire résolu via le bail actif de l'appartement — notification générée", async () => {
      const modelesCourrierService = moduleRef.get(ModelesCourrierService);
      await modelesCourrierService.upsertModeleCourrier({
        code: "entretien_equipement",
        nom: "Entretien (test)",
        canal: "email",
        objet: null,
        corps: "{{nomLocataire}} {{libelleBien}} {{typeEquipement}} {{dateEcheance}}",
        variablesRequises: ["nomLocataire", "libelleBien", "typeEquipement", "dateEcheance"],
        organisationId
      });

      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-01-01",
        loyerMensuel: "800.00",
        jourEcheance: 5
      });
      await bauxService.activer(bail.id);
      const [locataire] = await db.insert(locataires).values({ nom: "Devos", prenom: "Ilan", organisationId }).returning();
      if (!locataire) throw new Error("Échec de l'insertion du locataire de test");
      await db.insert(bailLocataires).values({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
      const [equipement] = await db
        .insert(equipements)
        .values({
          appartementId,
          type: "ballon_eau_chaude",
          dateDernierEntretien: "2025-01-01",
          intervalleEntretienMois: 12
        })
        .returning();
      if (!equipement) throw new Error("Échec de l'insertion de l'équipement de test");

      await alertesJobService.genererAlertes("2026-07-01");
      await tachesJobService.genererTachesDepuisAlertes();

      const [tacheCreee] = await tachesService.findAll({ type: "entretien_equipement", appartementId });
      const metadata = tacheCreee?.metadata as Record<string, unknown> | null;
      expect(metadata?.notificationObjet).toBeNull();
      expect(metadata?.notificationCorps).toBe(
        "Ilan Devos Immeuble Tâches Test — n°1 ballon d'eau chaude 01/01/2026"
      );
    });

    it("document_expire (cas appartement) : titulaire résolu via le bail actif — notification générée", async () => {
      const modelesCourrierService = moduleRef.get(ModelesCourrierService);
      await modelesCourrierService.upsertModeleCourrier({
        code: "document_expire",
        nom: "Document expiré (test)",
        canal: "email",
        objet: "Objet",
        corps: "{{nomLocataire}} {{libelleBien}} {{nomDocument}} {{dateExpiration}}",
        variablesRequises: ["nomLocataire", "libelleBien", "nomDocument", "dateExpiration"],
        organisationId
      });

      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-01-01",
        loyerMensuel: "800.00",
        jourEcheance: 5
      });
      await bauxService.activer(bail.id);
      const [locataire] = await db.insert(locataires).values({ nom: "Devos", prenom: "Ilan", organisationId }).returning();
      if (!locataire) throw new Error("Échec de l'insertion du locataire de test");
      await db.insert(bailLocataires).values({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
      const [document] = await db
        .insert(documents)
        .values({
          entiteType: "appartement",
          entiteId: appartementId,
          categorie: "diagnostic",
          dateExpiration: "2026-06-01",
          nomFichier: "diagnostic-expire.pdf",
          mimeType: "application/pdf",
          tailleOctets: 100,
          cheminStockage: "x"
        })
        .returning();
      if (!document) throw new Error("Échec de l'insertion du document de test");

      await alertesJobService.genererAlertes("2026-07-01");
      await tachesJobService.genererTachesDepuisAlertes();

      const [tacheCreee] = await tachesService.findAll({ type: "document_expire", appartementId });
      const metadata = tacheCreee?.metadata as Record<string, unknown> | null;
      expect(metadata?.notificationCorps).toBe(
        "Ilan Devos Immeuble Tâches Test — n°1 diagnostic-expire.pdf 01/06/2026"
      );
    });

    it("document_expire (cas bail) : titulaire résolu directement via bailId — notification générée", async () => {
      const modelesCourrierService = moduleRef.get(ModelesCourrierService);
      await modelesCourrierService.upsertModeleCourrier({
        code: "document_expire",
        nom: "Document expiré (test)",
        canal: "email",
        objet: "Objet",
        corps: "{{nomLocataire}} {{libelleBien}} {{nomDocument}} {{dateExpiration}}",
        variablesRequises: ["nomLocataire", "libelleBien", "nomDocument", "dateExpiration"],
        organisationId
      });

      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-01-01",
        loyerMensuel: "800.00",
        jourEcheance: 5
      });
      await bauxService.activer(bail.id);
      const [locataire] = await db.insert(locataires).values({ nom: "Devos", prenom: "Ilan", organisationId }).returning();
      if (!locataire) throw new Error("Échec de l'insertion du locataire de test");
      await db.insert(bailLocataires).values({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
      const [document] = await db
        .insert(documents)
        .values({
          entiteType: "bail",
          entiteId: bail.id,
          categorie: "assurance",
          dateExpiration: "2026-06-01",
          nomFichier: "assurance-expiree.pdf",
          mimeType: "application/pdf",
          tailleOctets: 100,
          cheminStockage: "x"
        })
        .returning();
      if (!document) throw new Error("Échec de l'insertion du document de test");

      await alertesJobService.genererAlertes("2026-07-01");
      await tachesJobService.genererTachesDepuisAlertes();

      const [tacheCreee] = await tachesService.findAll({ type: "document_expire", bailId: bail.id });
      const metadata = tacheCreee?.metadata as Record<string, unknown> | null;
      expect(metadata?.notificationCorps).toBe(
        "Ilan Devos Immeuble Tâches Test — n°1 assurance-expiree.pdf 01/06/2026"
      );
    });

    it("document_expire (cas bien) : hors périmètre, aucune tentative de notification", async () => {
      const [document] = await db
        .insert(documents)
        .values({
          entiteType: "bien",
          entiteId: bienId,
          categorie: "assurance",
          dateExpiration: "2026-06-01",
          nomFichier: "assurance-bien-expiree.pdf",
          mimeType: "application/pdf",
          tailleOctets: 100,
          cheminStockage: "x"
        })
        .returning();
      if (!document) throw new Error("Échec de l'insertion du document de test");

      await alertesJobService.genererAlertes("2026-07-01");
      await tachesJobService.genererTachesDepuisAlertes();

      // findAll() n'a pas de filtre bienId (Étape 1) — scoping client-side.
      const toutes = await tachesService.findAll({ type: "document_expire" });
      const tacheCreee = toutes.find((t) => t.bienId === bienId);
      expect(tacheCreee?.metadata).toBeNull();
    });
  });
});

// Vérifie le périmètre exact du Module Tâches, Étape 5 (docs/backlog.md,
// docs/data-dictionary.md section "Révision de loyer") : détection de
// l'anniversaire, absence de garde-fou quand un indice manque encore,
// idempotence par année, et appliquerRevision (historique + loyerMensuel +
// notification + statut en_cours, jamais fait directement).
describe("Tâches — révision de loyer (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let bauxService: BauxService;
  let tachesJobService: TachesJobService;
  let tachesService: TachesService;
  let modelesCourrierService: ModelesCourrierService;
  let alertesJobService: AlertesJobService;
  let db: Database;
  let organisationId: string;
  let appartementId: string;

  beforeEach(async () => {
    db = await begin();

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        DatabaseModule,
        EncryptionModule,
        AuditModule,
        UsersModule,
        AuthModule,
        ScisModule,
        BienModule,
        AppartementsModule,
        BauxModule,
        PaiementsModule,
        AlertesModule,
        IndicesIrlModule,
        ModelesCourrierModule,
        TachesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    scisService = moduleRef.get(ScisService);
    bienService = moduleRef.get(BienService);
    appartementsService = moduleRef.get(AppartementsService);
    bauxService = moduleRef.get(BauxService);
    tachesJobService = moduleRef.get(TachesJobService);
    tachesService = moduleRef.get(TachesService);
    modelesCourrierService = moduleRef.get(ModelesCourrierService);
    alertesJobService = moduleRef.get(AlertesJobService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Révision Loyer Intégration" })
      .returning();
    if (!organisation) throw new Error("Échec de l'insertion de l'organisation de test");
    organisationId = organisation.id;
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `revision-loyer-integration-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Révision",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) throw new Error("Échec de l'insertion de l'utilisateur de test");

    const sci = await scisService.create(user.id, {
      nom: "SCI Révision Loyer Test",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await bienService.create(user.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Révision Loyer Test",
      adresse: "1 rue de la Révision",
      codePostal: "75001",
      ville: "Paris",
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

    // Modèle réel upserté directement ici (hermétique, indépendant de
    // l'exécution préalable de seed-modele-revision-loyer.ts).
    await modelesCourrierService.upsertModeleCourrier({
      code: "revision_loyer",
      nom: "Révision annuelle du loyer",
      canal: "email",
      objet: "Révision de votre loyer — {{libelleBien}}",
      corps:
        "Bonjour {{nomLocataire}}, nouveau loyer pour {{libelleBien}} : {{loyerApres}} € (au lieu de {{loyerAvant}} €) à compter du {{dateEffet}}.",
      variablesRequises: ["nomLocataire", "libelleBien", "loyerAvant", "loyerApres", "dateEffet"],
      organisationId
    });
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  async function creerBailAvecClauseIndexation(dateDebut: string, trimestre: number) {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut,
      loyerMensuel: "800.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    await bauxService.update(bail.id, { trimestreReferenceRevision: trimestre });
    return bail;
  }

  // Second bail actif, sur un autre logement du même immeuble (lot B4) ;
  // trimestre null = bail sans clause d'indexation.
  async function nouveauBailIndexeSurAutreLogement(dateDebut: string, trimestre: number | null = 1) {
    const [logement] = await db.select({ bienId: appartements.bienId }).from(appartements).where(eq(appartements.id, appartementId));
    const autreLogement = await appartementsService.create({
      bienId: logement!.bienId,
      numero: `B4-${randomUUID().slice(0, 6)}`,
      type: "T2",
      nombrePiecesPrincipales: 2,
      modeChauffage: "individuel",
      modeEauChaude: "individuel",
      loyerReference: "800.00"
    });
    const bail = await bauxService.create({ appartementId: autreLogement.id, typeBail: "vide", dateDebut, loyerMensuel: "800.00", jourEcheance: 5 });
    await bauxService.activer(bail.id);
    if (trimestre !== null) {
      await bauxService.update(bail.id, { trimestreReferenceRevision: trimestre });
    }
    return bail;
  }

  // Indices avec date de publication au JO et vérification INSEE
  // postérieure aux anniversaires testés (décision 1 du 2026-12-11
  // 10 h 47, choisirIndicesRevision). Trimestre 1 (paru mi-avril) : la base
  // de dev n'a pas de ligne T1 sans date de publication qui bloquerait le
  // choix ; ses éventuelles lignes T1 réelles, datées après 1999, sont
  // ignorées pour un anniversaire de 1999.
  const VERIFICATION_INSEE = new Date("2001-01-01T12:00:00Z");
  const INDICES_T1 = [
    { annee: 1999, trimestre: 1, valeur: "145.50", datePublication: "1999-04-15" },
    { annee: 1998, trimestre: 1, valeur: "143.00", datePublication: "1998-04-15" }
  ];
  async function insererIndices(
    lignes: { annee: number; trimestre: number; valeur: string; datePublication: string | null }[],
    verification: Date | null = VERIFICATION_INSEE
  ) {
    await db.insert(indicesIrl).values(lignes.map((l) => ({ ...l, dateDerniereVerification: verification })));
  }

  it("crée une tâche à la date anniversaire quand les deux indices sont disponibles", async () => {
    const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
    await insererIndices(INDICES_T1);

    const nombreCreees = await tachesJobService.genererTachesRevisionLoyer("1999-06-15");

    expect(nombreCreees).toBe(1);
    const [tacheCreee] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
    expect(tacheCreee).toBeDefined();
    expect(tacheCreee?.origine).toBe("planifiee");
    expect(tacheCreee?.statut).toBe("a_faire");
    expect(tacheCreee?.dateEcheance).toBe("1999-06-15");
    expect(tacheCreee?.periodeRecurrence).toBe("1999");
    expect(tacheCreee?.appartementId).toBe(appartementId);
    const metadata = tacheCreee?.metadata as Record<string, unknown>;
    expect(metadata.loyerActuel).toBe("800.00");
    expect(metadata.loyerPropose).toBe("813.98"); // 800 * 145.50 / 143.00, tronqué
    expect(metadata.trimestreReference).toBe(1);
    expect(metadata.anneeReference).toBe(1999);
  });

  it("ne crée rien si l'indice de l'année précédente manque (le job réessaiera le lendemain)", async () => {
    await creerBailAvecClauseIndexation("1998-06-15", 1);
    await insererIndices([{ annee: 1999, trimestre: 1, valeur: "145.50", datePublication: "1999-04-15" }]);

    const nombreCreees = await tachesJobService.genererTachesRevisionLoyer("1999-06-15");

    expect(nombreCreees).toBe(0);
    expect(await tachesService.findAll({ type: "revision_loyer" })).toHaveLength(0);
  });

  // Défaut R4 de l'audit du 2026-12-14 : un bail en attente des indices
  // (ici DATE_JO absente) ne passe plus en silence.
  it("DATE_JO absente : rien n'est créé, un avertissement par bail, le total en attente dans le message du job", async () => {
    const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
    await insererIndices([
      { annee: 1999, trimestre: 1, valeur: "145.50", datePublication: null },
      { annee: 1998, trimestre: 1, valeur: "143.00", datePublication: "1998-04-15" }
    ]);
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    try {
      const resultat = await tachesJobService.genererTachesRevisionLoyerAvecAttente("1999-06-15");

      expect(resultat).toEqual({ creees: 0, enAttente: 1 });
      expect(await tachesService.findAll({ type: "revision_loyer" })).toHaveLength(0);
      expect(warn).toHaveBeenCalledWith(
        `Révision du bail ${bail.id} (date de révision 1999-06-15, trimestre 1) en attente des indices IRL : un indice récent n'a pas de date de publication au JO (DATE_JO absente). Le job repassera demain.`
      );
    } finally {
      warn.mockRestore();
    }
  });

  // Décision 1 du 2026-12-11 10 h 47 (art. 17-1 I) : le dernier indice du
  // trimestre de référence PUBLIÉ à la date anniversaire, jamais celui de
  // l'année de l'anniversaire paru après.
  describe("choix de l'indice publié à la date anniversaire", () => {
    it("indice du trimestre paru après l'anniversaire : celui de l'année d'avant est retenu", async () => {
      // Anniversaire au 01/02/1999, trimestre 4 : le T4 1998 paraît mi-janvier
      // 1999 (retenu), le T4 1999 en janvier 2000 (jamais retenu ici).
      const bail = await creerBailAvecClauseIndexation("1998-02-01", 4);
      await insererIndices([
        { annee: 1999, trimestre: 4, valeur: "150.00", datePublication: "2000-01-14" },
        { annee: 1998, trimestre: 4, valeur: "146.00", datePublication: "1999-01-14" },
        { annee: 1997, trimestre: 4, valeur: "144.00", datePublication: "1998-01-14" }
      ]);

      expect(await tachesJobService.genererTachesRevisionLoyer("1999-03-01")).toBe(1);
      const [tache] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
      expect(tache).toMatchObject({ dateEcheance: "1999-02-01", periodeRecurrence: "1999" });
      expect(tache?.metadata).toMatchObject({
        anneeReference: 1998,
        indiceReferenceValeur: "146.00",
        indicePrecedentValeur: "144.00",
        datePublicationIndiceReference: "1999-01-14",
        loyerPropose: "811.11" // 800 × 146 / 144, tronqué
      });
    });

    it("aucune vérification INSEE après l'anniversaire : aucune tâche (un indice paru peut manquer en base)", async () => {
      // Années 99xx : aucune ligne réelle de la base de dev n'a une
      // vérification postérieure à ces anniversaires.
      await creerBailAvecClauseIndexation("9988-06-15", 1);
      await insererIndices(
        [
          { annee: 9989, trimestre: 1, valeur: "145.50", datePublication: "9989-04-15" },
          { annee: 9988, trimestre: 1, valeur: "143.00", datePublication: "9988-04-15" }
        ],
        null
      );
      expect(await tachesJobService.genererTachesRevisionLoyer("9989-06-20")).toBe(0);
    });

    it("indice plus récent sans date de publication : aucune tâche, jamais l'indice d'avant à sa place", async () => {
      await creerBailAvecClauseIndexation("1998-06-15", 3);
      await insererIndices([
        { annee: 1998, trimestre: 3, valeur: "146.00", datePublication: null },
        { annee: 1997, trimestre: 3, valeur: "144.00", datePublication: "1997-10-15" },
        { annee: 1996, trimestre: 3, valeur: "142.00", datePublication: "1996-10-15" }
      ]);
      expect(await tachesJobService.genererTachesRevisionLoyer("1999-06-20")).toBe(0);
    });
  });

  // Art. 17-1 III : aucune révision pour un logement classé F ou G
  // (décision 6 du 2026-12-11 10 h 47).
  describe("DPE", () => {
    it.each(["F", "G"] as const)("logement classé %s : aucune tâche ni proposition", async (classe) => {
      await appartementsService.update(appartementId, { classeDpe: classe });
      await creerBailAvecClauseIndexation("1998-06-15", 1);
      await insererIndices(INDICES_T1);
      expect(await tachesJobService.genererTachesRevisionLoyer("1999-06-16")).toBe(0);
    });

    it("classe E ou inconnue : tâche créée (l'avertissement « DPE inconnu » vient à l'application)", async () => {
      await appartementsService.update(appartementId, { classeDpe: "E" });
      await creerBailAvecClauseIndexation("1998-06-15", 1);
      await insererIndices(INDICES_T1);
      expect(await tachesJobService.genererTachesRevisionLoyer("1999-06-16")).toBe(1);
    });
  });

  // Rattrapage (lot B2 du 2026-12-11) : la tâche porte sur la DERNIÈRE
  // date anniversaire passée (packages/core, derniereDateAnniversairePassee),
  // plus seulement le jour exact. Remplace « ne crée rien en dehors de la
  // date anniversaire », qui décrivait le comportement corrigé.
  describe("rattrapage des révisions manquées", () => {
    async function indices1999() {
      await insererIndices(INDICES_T1);
    }

    it("le lendemain de l'anniversaire : tâche créée, datée de l'anniversaire, période = année de l'anniversaire", async () => {
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      await indices1999();

      expect(await tachesJobService.genererTachesRevisionLoyer("1999-06-16")).toBe(1);
      const [tache] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
      expect(tache).toMatchObject({ statut: "a_faire", dateEcheance: "1999-06-15", periodeRecurrence: "1999" });
      expect(tache?.metadata).toMatchObject({ loyerPropose: "813.98", anneeReference: 1999, trimestreReference: 1 });
    });

    it("base complétée après l'anniversaire : tâche créée au premier passage où elle est à jour, avec l'indice publié avant l'anniversaire", async () => {
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      // Base en retard : le T1 1999 (paru le 15/04/1999) n'y est pas encore.
      await insererIndices([{ annee: 1998, trimestre: 1, valeur: "143.00", datePublication: "1998-04-15" }]);
      expect(await tachesJobService.genererTachesRevisionLoyer("1999-06-15")).toBe(0);

      await insererIndices([{ annee: 1999, trimestre: 1, valeur: "145.50", datePublication: "1999-04-15" }]);
      expect(await tachesJobService.genererTachesRevisionLoyer("1999-07-20")).toBe(1);
      const [tache] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
      expect(tache?.dateEcheance).toBe("1999-06-15");
      expect(tache?.metadata).toMatchObject({ anneeReference: 1999, indiceReferenceValeur: "145.50" });
    });

    it("anniversaire dans l'année civile précédente : indices publiés à la date de cet anniversaire", async () => {
      const bail = await creerBailAvecClauseIndexation("1998-11-20", 1);
      await indices1999();

      expect(await tachesJobService.genererTachesRevisionLoyer("2000-01-05")).toBe(1);
      const [tache] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
      expect(tache).toMatchObject({ dateEcheance: "1999-11-20", periodeRecurrence: "1999" });
      expect(tache?.metadata).toMatchObject({ anneeReference: 1999, indiceReferenceValeur: "145.50", indicePrecedentValeur: "143.00" });
    });

    it("avant le premier anniversaire : aucune tâche", async () => {
      await creerBailAvecClauseIndexation("1998-06-15", 1);
      await indices1999();
      expect(await tachesJobService.genererTachesRevisionLoyer("1999-06-14")).toBe(0);
    });

    it("anniversaire manqué depuis plus d'un an : aucune tâche (seul l'anniversaire de l'année est proposé)", async () => {
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      // L'anniversaire du 15/06/1999 a plus d'un an au 20/06/2000 : jamais
      // de tâche pour lui (décision 1 du lot B) ; seul celui du 15/06/2000
      // est proposé.
      await indices1999();
      await insererIndices([{ annee: 2000, trimestre: 1, valeur: "147.00", datePublication: "2000-04-14" }]);
      expect(await tachesJobService.genererTachesRevisionLoyer("2000-06-20")).toBe(1);
      const taches = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
      expect(taches.map((t) => [t.periodeRecurrence, t.dateEcheance])).toEqual([["2000", "2000-06-15"]]);
    });

    it.each(["annulee", "en_cours", "fait"] as const)(
      "tâche %s pour cette période : jamais recréée",
      async (statut) => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await indices1999();
        await tachesJobService.genererTachesRevisionLoyer("1999-06-15");
        const [tache] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
        if (statut === "annulee") {
          await tachesService.marquerAnnulee(tache!.id);
        } else {
          // en_cours : révision appliquée (chemin réel) ; fait : puis notifiée.
          await tachesService.appliquerRevision(tache!.id, "810.00", "1999-06-15");
          if (statut === "fait") {
            await tachesService.marquerFait(tache!.id);
          }
        }
        const [apres] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
        expect(apres?.statut).toBe(statut);

        expect(await tachesJobService.genererTachesRevisionLoyer("1999-06-16")).toBe(0);
        expect(await tachesService.findAll({ type: "revision_loyer", bailId: bail.id })).toHaveLength(1);
      }
    );

    it("révision déjà enregistrée à cette date (sans tâche) : aucune tâche", async () => {
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      await indices1999();
      await db.insert(revisionLoyer).values({
        bailId: bail.id,
        dateEffet: "1999-06-15",
        loyerAvant: "800.00",
        loyerApres: "813.98",
        trimestreReference: 1,
        anneeReference: 1999,
        indiceReferenceValeur: "145.50",
        indicePrecedentValeur: "143.00",
        motif: "Historique antérieur aux tâches (test)",
        organisationId
      });
      expect(await tachesJobService.genererTachesRevisionLoyer("1999-07-01")).toBe(0);
    });

    it("bail activé après l'anniversaire : tâche créée au passage suivant", async () => {
      const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "1998-06-15", loyerMensuel: "800.00", jourEcheance: 5 });
      await bauxService.update(bail.id, { trimestreReferenceRevision: 1 });
      await indices1999();
      // Brouillon le jour de l'anniversaire : rien.
      expect(await tachesJobService.genererTachesRevisionLoyer("1999-06-15")).toBe(0);
      await bauxService.activer(bail.id);
      expect(await tachesJobService.genererTachesRevisionLoyer("1999-08-01")).toBe(1);
    });
  });

  it("est idempotent : exécuté deux fois pour la même année, ne crée jamais de deuxième tâche", async () => {
    await creerBailAvecClauseIndexation("1998-06-15", 1);
    await insererIndices(INDICES_T1);

    await tachesJobService.genererTachesRevisionLoyer("1999-06-15");
    const secondPassage = await tachesJobService.genererTachesRevisionLoyer("1999-06-15");

    expect(secondPassage).toBe(0);
    expect(await tachesService.findAll({ type: "revision_loyer" })).toHaveLength(1);
  });

  it("appliquerRevision : historique créé, loyerMensuel mis à jour, notification résolue, statut en_cours (jamais fait)", async () => {
    const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
    const [locataire] = await db.insert(locataires).values({ nom: "Devos", prenom: "Ilan", organisationId }).returning();
    if (!locataire) throw new Error("Échec de l'insertion du locataire de test");
    await db.insert(bailLocataires).values({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
    await insererIndices(INDICES_T1);
    await tachesJobService.genererTachesRevisionLoyer("1999-06-15");
    const [tacheCreee] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
    if (!tacheCreee) throw new Error("Tâche revision_loyer attendue introuvable");

    // Montant ajusté manuellement, différent du montant proposé par le job
    // (813.98) — vérifie que l'ajustement avant application est réellement
    // pris en compte, pas seulement le montant calculé automatiquement.
    const tacheAppliquee = await tachesService.appliquerRevision(tacheCreee.id, "810.00", "1999-06-15");

    expect(tacheAppliquee.statut).toBe("en_cours");
    const metadata = tacheAppliquee.metadata as Record<string, unknown>;
    expect(metadata.notificationObjet).toBe("Révision de votre loyer — Immeuble Révision Loyer Test — n°1");
    expect(metadata.notificationCorps).toBe(
      "Bonjour Ilan Devos, nouveau loyer pour Immeuble Révision Loyer Test — n°1 : 810,00 € (au lieu de 800,00 €) à compter du 15/06/1999."
    );

    const [ligneHistorique] = await db.select().from(revisionLoyer).where(eq(revisionLoyer.bailId, bail.id));
    expect(ligneHistorique).toBeDefined();
    expect(ligneHistorique?.loyerAvant).toBe("800.00");
    expect(ligneHistorique?.loyerApres).toBe("810.00");
    expect(ligneHistorique?.trimestreReference).toBe(1);
    expect(ligneHistorique?.anneeReference).toBe(1999);
    expect(ligneHistorique?.indiceReferenceValeur).toBe("145.50");
    expect(ligneHistorique?.indicePrecedentValeur).toBe("143.00");

    const [bailMisAJour] = await db.select().from(baux).where(eq(baux.id, bail.id));
    expect(bailMisAJour?.loyerMensuel).toBe("810.00");
  });

  it("appliquerRevision rejette une tâche déjà appliquée (statut != a_faire)", async () => {
    const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
    await insererIndices(INDICES_T1);
    await tachesJobService.genererTachesRevisionLoyer("1999-06-15");
    const [tacheCreee] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
    if (!tacheCreee) throw new Error("Tâche revision_loyer attendue introuvable");
    await tachesService.appliquerRevision(tacheCreee.id, "810.00", "1999-06-15");

    await expect(tachesService.appliquerRevision(tacheCreee.id, "820.00", "1999-06-15")).rejects.toThrow();
  });

  // Lot B3 (décisions de Jimmy du 2026-12-11 10 h 47) : date de la demande
  // au locataire, date d'effet, refus après la limite d'un an, refus si une
  // révision plus récente est appliquée, DPE.
  describe("application : date de la demande, limite d'un an, DPE", () => {
    async function tacheRevision1999(): Promise<{ bailId: string; tacheId: string }> {
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      await insererIndices(INDICES_T1);
      await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
      const [creee] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
      if (!creee) throw new Error("Tâche revision_loyer attendue introuvable");
      return { bailId: bail.id, tacheId: creee.id };
    }

    async function historique(bailId: string) {
      return db.select().from(revisionLoyer).where(eq(revisionLoyer.bailId, bailId));
    }

    it("demande après la date convenue : effet à la demande (pas d'effet rétroactif) ; la tâche garde l'anniversaire", async () => {
      const { bailId, tacheId } = await tacheRevision1999();
      const appliquee = await tachesService.appliquerRevision(tacheId, "813.98", "1999-09-01");
      expect(appliquee.dateEcheance).toBe("1999-06-15");
      const [ligne] = await historique(bailId);
      expect(ligne?.dateEffet).toBe("1999-09-01");
      expect((appliquee.metadata as Record<string, unknown>).notificationCorps).toContain("à compter du 01/09/1999");
    });

    it("demande avant la date convenue : effet à la date convenue", async () => {
      const { bailId, tacheId } = await tacheRevision1999();
      await tachesService.appliquerRevision(tacheId, "813.98", "1999-05-20");
      const [ligne] = await historique(bailId);
      expect(ligne?.dateEffet).toBe("1999-06-15");
    });

    // Décision 19 du 2026-12-17 : dernier jour accepté = veille de la date
    // convenue + 1 an (ici le 14/06/2000).
    it("demande la veille de l'anniversaire suivant (dernier jour) : acceptée", async () => {
      const { bailId, tacheId } = await tacheRevision1999();
      await tachesService.appliquerRevision(tacheId, "813.98", "2000-06-14");
      const [ligne] = await historique(bailId);
      expect(ligne?.dateEffet).toBe("2000-06-14");
    });

    it("demande le jour de l'anniversaire suivant : 409, la veille donnée comme dernier jour ; rien n'est écrit", async () => {
      const { bailId, tacheId } = await tacheRevision1999();
      await expect(tachesService.appliquerRevision(tacheId, "813.98", "2000-06-15")).rejects.toThrow(
        new ConflictException(
          "Révision impossible : la demande au locataire du 15/06/2000 est postérieure au 14/06/2000, dernier jour du délai d'un an suivant la date de révision du 15/06/1999. Faute d'avoir manifesté sa volonté d'appliquer la révision dans ce délai, le bailleur est réputé y avoir renoncé pour l'année écoulée (loi n° 89-462, art. 17-1, I, et art. 7-1, al. 2)."
        )
      );
      expect(await historique(bailId)).toHaveLength(0);
      const [tacheApres] = await tachesService.findAll({ type: "revision_loyer", bailId });
      expect(tacheApres?.statut).toBe("a_faire");
    });

    it("demande postérieure au dernier jour : 409, message exact ; rien n'est écrit", async () => {
      const { bailId, tacheId } = await tacheRevision1999();
      const appel = tachesService.appliquerRevision(tacheId, "813.98", "2000-06-16");
      await expect(appel).rejects.toThrow(ConflictException);
      await expect(tachesService.appliquerRevision(tacheId, "813.98", "2000-06-16")).rejects.toThrow(
        "Révision impossible : la demande au locataire du 16/06/2000 est postérieure au 14/06/2000, dernier jour du délai d'un an suivant la date de révision du 15/06/1999. Faute d'avoir manifesté sa volonté d'appliquer la révision dans ce délai, le bailleur est réputé y avoir renoncé pour l'année écoulée (loi n° 89-462, art. 17-1, I, et art. 7-1, al. 2)."
      );
      expect(await historique(bailId)).toHaveLength(0);
      const [bailApres] = await db.select().from(baux).where(eq(baux.id, bailId));
      expect(bailApres?.loyerMensuel).toBe("800.00");
      const [tacheApres] = await tachesService.findAll({ type: "revision_loyer", bailId });
      expect(tacheApres?.statut).toBe("a_faire");
    });

    it("demande datée dans le futur : 400", async () => {
      const { tacheId } = await tacheRevision1999();
      await expect(tachesService.appliquerRevision(tacheId, "813.98", "2999-01-01")).rejects.toThrow(
        new BadRequestException("La date de la demande au locataire ne peut pas être postérieure à aujourd'hui.")
      );
    });

    it("sans date de la demande : aujourd'hui par défaut (ici, après la limite : refus)", async () => {
      const { tacheId } = await tacheRevision1999();
      await expect(tachesService.appliquerRevision(tacheId, "813.98")).rejects.toThrow(ConflictException);
    });

    it("demande antérieure à la date de début du bail : 400, message exact ; la veille refusée, le jour même accepté (décision 2 de 11 h 42)", async () => {
      const { bailId, tacheId } = await tacheRevision1999();
      await expect(tachesService.appliquerRevision(tacheId, "813.98", "1998-06-14")).rejects.toThrow(
        new BadRequestException(
          "La date de la demande au locataire ne peut pas être antérieure à la date de début du bail (15/06/1998)."
        )
      );
      expect(await historique(bailId)).toHaveLength(0);
      await tachesService.appliquerRevision(tacheId, "813.98", "1998-06-15");
      const [ligne] = await historique(bailId);
      expect(ligne?.dateEffet).toBe("1999-06-15");
    });

    it("{ dateDemande: null } reçu par le contrôleur : aujourd'hui par défaut, jamais une erreur 500 (décision 3 de 11 h 42)", async () => {
      const { tacheId } = await tacheRevision1999();
      const controleur = moduleRef.get(TachesController);
      // Aujourd'hui est postérieur à la limite du 15/06/2000 : le refus
      // « tardif » daté d'aujourd'hui prouve que null a été lu comme
      // « aujourd'hui » (et non comme une erreur de format ou un plantage).
      const appel = controleur.appliquerRevision(tacheId, {
        nouveauLoyerValide: "813.98",
        dateDemande: null as unknown as string // JSON `null` tel que reçu, hors typage
      });
      await expect(appel).rejects.toThrow(
        new ConflictException(messageRefusRevisionTardive("1998-06-15", "1999-06-15", dateDuJourParis()) as string)
      );
    });

    it.each(["F", "G"] as const)("logement classé %s au moment de l'application : 409, message citant l'art. 17-1 III", async (classe) => {
      const { bailId, tacheId } = await tacheRevision1999();
      await appartementsService.update(appartementId, { classeDpe: classe });
      await expect(tachesService.appliquerRevision(tacheId, "813.98", "1999-06-20")).rejects.toThrow(
        new ConflictException(
          "Révision impossible : le logement est classé F ou G au DPE. La révision du loyer ne peut pas être appliquée dans les logements de la classe F ou de la classe G (loi n° 89-462, art. 17-1, III)."
        )
      );
      expect(await historique(bailId)).toHaveLength(0);
    });

    it("révision plus récente déjà appliquée : 409 (décision 5)", async () => {
      const { bailId, tacheId } = await tacheRevision1999();
      await db.insert(revisionLoyer).values({
        bailId,
        dateEffet: "2000-06-15",
        loyerAvant: "800.00",
        loyerApres: "820.00",
        trimestreReference: 1,
        anneeReference: 2000,
        indiceReferenceValeur: "147.00",
        indicePrecedentValeur: "145.50",
        motif: "Révision faite hors Briky (test)",
        organisationId
      });
      await expect(tachesService.appliquerRevision(tacheId, "813.98", "1999-06-20")).rejects.toThrow(
        new ConflictException(
          "Révision impossible : une révision plus récente, avec effet au 15/06/2000, est déjà appliquée sur ce bail."
        )
      );
    });

    it("contexte de la carte : date convenue, limite, date de début du bail, classe DPE (inconnue)", async () => {
      const { tacheId } = await tacheRevision1999();
      expect(await tachesService.contexteRevision(tacheId)).toEqual({
        dateConvenue: "1999-06-15",
        // Décision 19 : dernier jour accepté (veille de l'anniversaire suivant).
        dateLimite: "2000-06-14",
        dateDebutBail: "1998-06-15",
        classeDpe: null,
        // Décision 1 de 16 h 40 : loyer lu sur le bail, proposition recalculée.
        loyerActuel: "800.00",
        loyerPropose: "813.98"
      });
    });
  });

  // Lot B3 : alertes « limite proche » (60 jours) et « révision prescrite »
  // (décision 4), indépendantes des indices, jamais de tâche dérivée.
  describe("alertes de la limite d'un an", () => {
    async function alertesDuBail(bailId: string) {
      return db
        .select()
        .from(alertes)
        .where(and(eq(alertes.entiteId, bailId), inArray(alertes.type, ["revision_loyer_limite_proche", "revision_loyer_prescrite"])));
    }

    // Décision 19 : dernier jour accepté le 14/06/2000, fenêtre de 60 jours
    // dès le 15/04/2000.
    it("60 jours avant le dernier jour : alerte active, message exact ; la veille de la fenêtre : rien", async () => {
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      await alertesJobService.genererAlertes("2000-04-14");
      expect(await alertesDuBail(bail.id)).toHaveLength(0);

      await alertesJobService.genererAlertes("2000-04-15");
      const [alerte] = await alertesDuBail(bail.id);
      expect(alerte).toMatchObject({
        type: "revision_loyer_limite_proche",
        statut: "active",
        dateReference: "2000-06-14",
        message:
          "Révision du loyer prévue le 15/06/1999 non appliquée : la demande au locataire doit être faite au plus tard le 14/06/2000 (loi n° 89-462, art. 7-1, al. 2, et art. 17-1, I)."
      });
      // Jamais de tâche dérivée de cette alerte (le job d'alertes crée aussi
      // des échéances et des impayés pour ce bail de test : seules les
      // tâches issues de l'alerte de révision sont regardées).
      await tachesJobService.genererTachesDepuisAlertes();
      const tachesDeLAlerte = await db.select().from(tache).where(eq(tache.alerteSourceId, alerte!.id));
      expect(tachesDeLAlerte).toHaveLength(0);
    });

    it("révision appliquée : l'alerte « limite proche » se ferme", async () => {
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      await insererIndices(INDICES_T1);
      await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
      await alertesJobService.genererAlertes("2000-05-01");
      expect((await alertesDuBail(bail.id))[0]?.statut).toBe("active");

      const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
      await tachesService.appliquerRevision(t!.id, "813.98", "2000-05-01");
      await alertesJobService.genererAlertes("2000-05-02");
      expect((await alertesDuBail(bail.id))[0]?.statut).toBe("resolue");
    });

    // Bail « saisi dans Briky » à la date donnée (Paris) : les baux de test
    // naissent aujourd'hui, avec des dates de 1998 à 2000. Ligne visée par
    // son id exact, dans la transaction annulée en fin de test.
    async function reculerSaisieBail(bailId: string, instant: string) {
      const lignes = await db
        .update(baux)
        .set({ createdAt: new Date(instant) })
        .where(eq(baux.id, bailId))
        .returning({ id: baux.id });
      expect(lignes).toEqual([{ id: bailId }]);
    }

    it("lendemain de l'anniversaire suivant : « révision prescrite », la veille de cet anniversaire comme dernier jour", async () => {
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      // Saisi le jour de la date convenue, à 23 h 30 heure de Paris (déjà
      // le 15/06 à Paris, encore le 15/06 en UTC à 21 h 30) : signalée.
      await reculerSaisieBail(bail.id, "1999-06-15T21:30:00Z");
      // Le jour de l'anniversaire suivant : plus de « limite proche » (la
      // période 1999 n'est plus révisable), pas encore « prescrite » (jour
      // de séparation des occurrences).
      await alertesJobService.genererAlertes("2000-06-14");
      await alertesJobService.genererAlertes("2000-06-15");
      expect((await alertesDuBail(bail.id)).map((a) => [a.type, a.statut])).toEqual([
        ["revision_loyer_limite_proche", "resolue"]
      ]);
      await alertesJobService.genererAlertes("2000-06-16");
      const prescrite = (await alertesDuBail(bail.id)).find((a) => a.type === "revision_loyer_prescrite");
      expect(prescrite).toMatchObject({
        statut: "active",
        dateReference: "2000-06-14",
        message:
          "Révision prescrite : la révision du loyer prévue le 15/06/1999 n'a pas été demandée au plus tard le 14/06/2000, dernier jour du délai d'un an (loi n° 89-462, art. 7-1, al. 2)."
      });
    });

    it("bail saisi dans Briky après la date convenue : pas de « prescrite », « limite proche » gardée (décision 1 de 11 h 42)", async () => {
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      // Saisi le 16/06/1999 à 0 h 30 heure de Paris (encore le 15/06 en
      // UTC) : la date convenue du 15/06/1999 est antérieure à la saisie.
      await reculerSaisieBail(bail.id, "1999-06-15T22:30:00Z");
      await alertesJobService.genererAlertes("2000-05-01");
      expect((await alertesDuBail(bail.id)).map((a) => [a.type, a.statut])).toEqual([
        ["revision_loyer_limite_proche", "active"]
      ]);
      await alertesJobService.genererAlertes("2000-06-16");
      expect((await alertesDuBail(bail.id)).map((a) => [a.type, a.statut])).toEqual([
        ["revision_loyer_limite_proche", "resolue"]
      ]);
    });

    it("logement classé F ou G : aucune alerte de révision", async () => {
      await appartementsService.update(appartementId, { classeDpe: "G" });
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      await alertesJobService.genererAlertes("2000-06-16");
      await alertesJobService.genererAlertes("2000-05-01");
      expect(await alertesDuBail(bail.id)).toHaveLength(0);
    });
  });

  // Lot B4 (décisions de Jimmy du 2026-12-11 16 h 04) : « Révision faite
  // hors Briky » (indexation sans tâche, comptée comme traitée pour sa
  // période [date convenue, limite[) et « Corriger le loyer » (correction,
  // ignorée par les règles de révision).
  describe("lot B4 : révision faite hors Briky et correction du loyer", () => {
    const MESSAGE_DPE =
      "Révision impossible : le logement est classé F ou G au DPE. La révision du loyer ne peut pas être appliquée dans les logements de la classe F ou de la classe G (loi n° 89-462, art. 17-1, III).";

    async function historique(bailId: string) {
      return db.select().from(revisionLoyer).where(eq(revisionLoyer.bailId, bailId));
    }

    async function loyerDuBail(bailId: string) {
      const [ligne] = await db.select({ loyerMensuel: baux.loyerMensuel }).from(baux).where(eq(baux.id, bailId));
      return ligne?.loyerMensuel;
    }

    describe("révision faite hors Briky", () => {
      it("enregistrée : indexation sans tâche ni indices, motif, loyer du bail mis à jour", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await bauxService.enregistrerRevisionHorsBriky(bail.id, {
          dateEffet: "1999-09-01",
          nouveauLoyer: "813.98",
          motif: "  Courrier papier du 20/08/1999  "
        });
        const [ligne] = await historique(bail.id);
        expect(ligne).toMatchObject({
          nature: "indexation",
          tacheId: null,
          motif: "Courrier papier du 20/08/1999",
          dateEffet: "1999-09-01",
          loyerAvant: "800.00",
          loyerApres: "813.98",
          trimestreReference: null,
          anneeReference: null,
          indiceReferenceValeur: null,
          indicePrecedentValeur: null
        });
        expect(await loyerDuBail(bail.id)).toBe("813.98");
      });

      // Décision 19 du 2026-12-17 (défaut R5) : contrôle de doublon du job
      // par période.
      describe("jour de l'anniversaire suivant (décision 19)", () => {
        const INDICES_T1_2000 = [
          ...INDICES_T1,
          { annee: 2000, trimestre: 1, valeur: "147.00", datePublication: "2000-04-15" }
        ];

        it("tâche 1999 appliquée avec effet au jour de l'anniversaire 2000 (accepté avant la décision 19) : la tâche 2000 est créée ce jour-là", async () => {
          const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
          await insererIndices(INDICES_T1_2000);
          await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
          const [t1999] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
          // Données d'avant la décision 19 : indexation de la tâche 1999 avec
          // effet le 15/06/2000 (n'est plus acceptée aujourd'hui). Lignes
          // visées par leurs ids exacts, transaction annulée en fin de test.
          await db.insert(revisionLoyer).values({
            bailId: bail.id,
            tacheId: t1999!.id,
            dateEffet: "2000-06-15",
            loyerAvant: "800.00",
            loyerApres: "813.98",
            trimestreReference: 1,
            anneeReference: 1999,
            indiceReferenceValeur: "145.50",
            indicePrecedentValeur: "143.00",
            organisationId
          });
          const faites = await db.update(tache).set({ statut: "fait" }).where(eq(tache.id, t1999!.id)).returning({ id: tache.id });
          expect(faites).toEqual([{ id: t1999!.id }]);

          expect(await tachesJobService.genererTachesRevisionLoyer("2000-06-15")).toBe(1);
          const taches2000 = (await tachesService.findAll({ type: "revision_loyer", bailId: bail.id })).filter(
            (t) => t.periodeRecurrence === "2000"
          );
          expect(taches2000).toHaveLength(1);
          expect(taches2000[0]).toMatchObject({ statut: "a_faire", dateEcheance: "2000-06-15" });
        });

        it("tâche 1999 encore « à faire » le jour de l'anniversaire 2000 : tâche 2000 créée, application de 1999 refusée", async () => {
          const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
          await insererIndices(INDICES_T1_2000);
          await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
          const [t1999] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });

          expect(await tachesJobService.genererTachesRevisionLoyer("2000-06-15")).toBe(1);
          await expect(tachesService.appliquerRevision(t1999!.id, "813.98", "2000-06-15")).rejects.toThrow(
            "est postérieure au 14/06/2000, dernier jour du délai d'un an"
          );
          const [toujours] = await db.select().from(tache).where(eq(tache.id, t1999!.id));
          expect(toujours?.statut).toBe("a_faire");
        });

        it("révision hors Briky datée du jour de l'anniversaire 2000 : rattachée à 2000, aucune tâche 2000", async () => {
          const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
          await insererIndices(INDICES_T1_2000);
          await bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "2000-06-15", nouveauLoyer: "813.98", motif: "Hors Briky" });
          expect(await tachesJobService.genererTachesRevisionLoyer("2000-06-15")).toBe(0);
          expect(await tachesService.findAll({ type: "revision_loyer", bailId: bail.id })).toHaveLength(0);
        });
      });

      it("rattachée à sa période : le job ne propose pas de tâche pour cet anniversaire", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await insererIndices(INDICES_T1);
        await bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-09-01", nouveauLoyer: "813.98", motif: "Hors Briky" });
        expect(await tachesJobService.genererTachesRevisionLoyer("1999-09-02")).toBe(0);
      });

      it("rattachée à sa période : pas d'alerte « limite proche » pour cet anniversaire", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "2000-05-01", nouveauLoyer: "813.98", motif: "Hors Briky" });
        await alertesJobService.genererAlertes("2000-05-02");
        const actives = await db
          .select()
          .from(alertes)
          .where(and(eq(alertes.entiteId, bail.id), eq(alertes.type, "revision_loyer_limite_proche"), eq(alertes.statut, "active")));
        expect(actives).toHaveLength(0);
      });

      // Défaut R3 (décision 6 du 2026-12-14) : la tâche « à faire » de la
      // même date convenue est annulée dans la même transaction, avec un
      // motif ; elle ne s'applique donc plus (avant : 409 « période déjà
      // traitée » à l'application, tâche restée ouverte).
      it("même date d'effet que la date convenue : tâche « à faire » annulée avec son motif, plus applicable", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await insererIndices(INDICES_T1);
        await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
        const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
        const resultat = await bauxService.enregistrerRevisionHorsBriky(bail.id, {
          dateEffet: "1999-06-15",
          nouveauLoyer: "813.98",
          motif: "Hors Briky"
        });

        expect(resultat.messageTacheAnnulee).toBe(
          "La tâche de révision du 15/06/1999 a été annulée : cette révision est maintenant enregistrée."
        );
        const [annulee] = await db.select().from(tache).where(eq(tache.id, t!.id));
        expect(annulee?.statut).toBe("annulee");
        expect((annulee?.metadata as Record<string, unknown>).motifAnnulation).toMatch(
          /^Révision enregistrée hors Briky le \d{2}\/\d{2}\/\d{4} \(effet au 15\/06\/1999\) : tâche annulée automatiquement\.$/
        );
        // Métadonnées d'origine conservées.
        expect((annulee?.metadata as Record<string, unknown>).loyerPropose).toBe("813.98");
        await expect(tachesService.appliquerRevision(t!.id, "813.98", "1999-06-20")).rejects.toThrow(
          "Cette révision ne peut plus être appliquée (statut actuel : 'annulee')."
        );
        expect(await historique(bail.id)).toHaveLength(1);
      });

      it("révision hors Briky en milieu de période : la tâche de cette période est annulée aussi", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await insererIndices(INDICES_T1);
        await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
        const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
        await bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-09-01", nouveauLoyer: "813.98", motif: "Hors Briky" });
        const [annulee] = await db.select().from(tache).where(eq(tache.id, t!.id));
        expect(annulee?.statut).toBe("annulee");
      });

      it("révision hors Briky d'une autre période : la tâche « à faire » reste ouverte, aucun message", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await insererIndices(INDICES_T1);
        await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
        const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
        // Période 2000 (anniversaire du 15/06/2000) : la tâche de 1999 n'est pas concernée.
        const resultat = await bauxService.enregistrerRevisionHorsBriky(bail.id, {
          dateEffet: "2000-06-20",
          nouveauLoyer: "813.98",
          motif: "Hors Briky"
        });
        expect(resultat.messageTacheAnnulee).toBeNull();
        const [ouverte] = await db.select().from(tache).where(eq(tache.id, t!.id));
        expect(ouverte?.statut).toBe("a_faire");
      });

      it("refus de la révision hors Briky (période déjà traitée) : la tâche n'est pas annulée (même transaction)", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await insererIndices(INDICES_T1);
        await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
        const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
        // Autre tâche de la même période, faite sans historique : la période est traitée.
        await db.insert(tache).values({
          type: "revision_loyer",
          statut: "fait",
          origine: "manuelle",
          bailId: bail.id,
          dateEcheance: "1999-06-15",
          organisationId
        });
        await expect(
          bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-09-01", nouveauLoyer: "813.98", motif: "Hors Briky" })
        ).rejects.toThrow(ConflictException);
        const [toujours] = await db.select().from(tache).where(eq(tache.id, t!.id));
        expect(toujours?.statut).toBe("a_faire");
      });

      it("une tâche faite puis archivée ne compte plus pour la période (filtre archived_at)", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await db.insert(tache).values({
          type: "revision_loyer",
          statut: "fait",
          origine: "manuelle",
          bailId: bail.id,
          dateEcheance: "1999-06-15",
          organisationId,
          archivedAt: new Date()
        });
        const resultat = await bauxService.enregistrerRevisionHorsBriky(bail.id, {
          dateEffet: "1999-09-01",
          nouveauLoyer: "813.98",
          motif: "Hors Briky"
        });
        expect(resultat.bail.loyerMensuel).toBe("813.98");
      });

      it("seconde indexation dans la même période refusée (décision 2 de 16 h 40) : deux hors Briky, ou tâche appliquée puis hors Briky", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-07-01", nouveauLoyer: "813.98", motif: "Hors Briky" });
        await expect(
          bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-09-01", nouveauLoyer: "830.00", motif: "Double saisie" })
        ).rejects.toThrow(
          new ConflictException(
            "Révision impossible : la révision prévue le 15/06/1999 est déjà enregistrée (effet au 01/07/1999). Une seule révision par année de révision du bail."
          )
        );

        const autre = await nouveauBailIndexeSurAutreLogement("1998-06-15");
        await insererIndices(INDICES_T1);
        await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
        const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: autre.id });
        await tachesService.appliquerRevision(t!.id, "813.98", "1999-06-15");
        await expect(
          bauxService.enregistrerRevisionHorsBriky(autre.id, { dateEffet: "1999-09-01", nouveauLoyer: "830.00", motif: "Hors Briky" })
        ).rejects.toThrow(
          new ConflictException(
            "Révision impossible : la révision prévue le 15/06/1999 est déjà enregistrée (effet au 15/06/1999). Une seule révision par année de révision du bail."
          )
        );
        expect(await historique(bail.id)).toHaveLength(1);
        expect(await historique(autre.id)).toHaveLength(1);
      });

      it("tâche de la période marquée faite sans historique : hors Briky refusée", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await insererIndices(INDICES_T1);
        await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
        const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
        await tachesService.marquerFait(t!.id);
        await expect(
          bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-09-01", nouveauLoyer: "813.98", motif: "Hors Briky" })
        ).rejects.toThrow(
          new ConflictException(
            "Révision impossible : la révision prévue le 15/06/1999 est déjà traitée (tâche de révision faite). Une seule révision par année de révision du bail."
          )
        );
      });

      it("avant le premier anniversaire : 400 ; bail sans trimestre de référence : 409 (décision 4 de 16 h 40)", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await expect(
          bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-06-14", nouveauLoyer: "810.00", motif: "Hors Briky" })
        ).rejects.toThrow(
          new BadRequestException(
            "Révision impossible : la date d'effet du 14/06/1999 précède le premier anniversaire du bail (15/06/1999) ; aucune révision n'est prévue avant cette date."
          )
        );
        const sansClause = await nouveauBailIndexeSurAutreLogement("1998-06-15", null);
        await expect(
          bauxService.enregistrerRevisionHorsBriky(sansClause.id, { dateEffet: "1999-09-01", nouveauLoyer: "810.00", motif: "Hors Briky" })
        ).rejects.toThrow(
          new ConflictException(
            "Révision impossible : le trimestre IRL de référence du bail n'est pas renseigné. Renseignez-le depuis « Modifier » (fiche du bail)."
          )
        );
        expect(await historique(bail.id)).toHaveLength(0);
        expect(await historique(sansClause.id)).toHaveLength(0);
      });

      it("liste des échéances à revoir depuis la date d'effet (décision 3 de 16 h 40)", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await db.insert(paiements).values([
          { bailId: bail.id, type: "loyer", montant: "800.00", dateEcheance: "1999-08-05", loyerHorsCharges: "800.00", charges: "0.00" },
          { bailId: bail.id, type: "loyer", montant: "800.00", dateEcheance: "1999-09-05", loyerHorsCharges: "800.00", charges: "0.00" }
        ]);
        const resultat = await bauxService.enregistrerRevisionHorsBriky(bail.id, {
          dateEffet: "1999-09-01",
          nouveauLoyer: "813.98",
          motif: "Hors Briky"
        });
        expect(resultat.bail.loyerMensuel).toBe("813.98");
        expect(resultat.echeancesACorriger.map((e) => e.dateEcheance)).toEqual(["1999-09-05"]);
        expect(resultat.messageEcheances).toBe(
          "Pensez à corriger les échéances déjà émises dont le loyer diffère du loyer révisé (813,98 €) : échéance du 05/09/1999 (loyer 800,00 €). Aucune échéance n'a été modifiée ; les prochaines seront générées au loyer révisé."
        );
      });

      it.each(["F", "G"] as const)("logement classé %s : 409, même message que la révision", async (classe) => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await appartementsService.update(appartementId, { classeDpe: classe });
        await expect(
          bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-09-01", nouveauLoyer: "813.98", motif: "Hors Briky" })
        ).rejects.toThrow(new ConflictException(MESSAGE_DPE));
        expect(await historique(bail.id)).toHaveLength(0);
      });

      it("indexation plus récente déjà enregistrée : 409 ; même date : 409", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "2000-06-15", nouveauLoyer: "820.00", motif: "Hors Briky" });
        await expect(
          bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-06-15", nouveauLoyer: "810.00", motif: "Hors Briky" })
        ).rejects.toThrow(
          new ConflictException("Révision impossible : une révision plus récente, avec effet au 15/06/2000, est déjà appliquée sur ce bail.")
        );
        await expect(
          bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "2000-06-15", nouveauLoyer: "830.00", motif: "Hors Briky" })
        ).rejects.toThrow(
          new ConflictException(
            "Révision impossible : la révision prévue le 15/06/2000 est déjà enregistrée (effet au 15/06/2000). Une seule révision par année de révision du bail."
          )
        );
        expect(await historique(bail.id)).toHaveLength(1);
      });

      it("une correction plus récente ne bloque pas (seules les indexations comptent)", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "790.00", motif: "Erreur de saisie" });
        await bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-09-01", nouveauLoyer: "803.85", motif: "Hors Briky" });
        expect(await loyerDuBail(bail.id)).toBe("803.85");
      });

      it("date d'effet hors bornes (avant le début du bail, dans le futur) : 400", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await expect(
          bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1998-06-14", nouveauLoyer: "810.00", motif: "Hors Briky" })
        ).rejects.toThrow(
          new BadRequestException("La date d'effet de la révision ne peut pas être antérieure à la date de début du bail (15/06/1998).")
        );
        await expect(
          bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "2999-01-01", nouveauLoyer: "810.00", motif: "Hors Briky" })
        ).rejects.toThrow(new BadRequestException("La date d'effet de la révision ne peut pas être postérieure à aujourd'hui."));
        expect(await historique(bail.id)).toHaveLength(0);
      });

      it("motif vide : 400 ; bail en brouillon : 409", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await expect(
          bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "1999-09-01", nouveauLoyer: "810.00", motif: "   " })
        ).rejects.toThrow(new BadRequestException("Indiquez le motif (obligatoire)."));
        const brouillon = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "1998-06-15", loyerMensuel: "800.00", jourEcheance: 5 });
        await expect(
          bauxService.enregistrerRevisionHorsBriky(brouillon.id, { dateEffet: "1999-09-01", nouveauLoyer: "810.00", motif: "Hors Briky" })
        ).rejects.toThrow(new ConflictException("Ce bail est en brouillon : modifiez le loyer depuis « Modifier »."));
        expect(await historique(bail.id)).toHaveLength(0);
      });
    });

    describe("corriger le loyer", () => {
      it("correction datée du jour (Paris), motif, loyer du bail mis à jour", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        const resultat = await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "850.00", motif: "Erreur de saisie à la création" });
        const [ligne] = await historique(bail.id);
        expect(ligne).toMatchObject({
          nature: "correction",
          tacheId: null,
          motif: "Erreur de saisie à la création",
          dateEffet: dateDuJourParis(),
          loyerAvant: "800.00",
          loyerApres: "850.00",
          trimestreReference: null
        });
        expect(resultat.bail.loyerMensuel).toBe("850.00");
        expect(await loyerDuBail(bail.id)).toBe("850.00");
        // Aucune tâche de révision sur ce bail : aucun message de courrier.
        expect(resultat.messageCourrier).toBeNull();
      });

      it("liste des échéances à corriger (décision 2) : depuis la dernière indexation, message exact, aucune échéance modifiée", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "2000-06-15", nouveauLoyer: "820.00", motif: "Hors Briky" });
        const echeance = (dateEcheance: string, loyerHorsCharges: string | null, archivedAt: Date | null = null) => ({
          bailId: bail.id,
          type: "loyer" as const,
          montant: loyerHorsCharges ?? "870.00",
          dateEcheance,
          loyerHorsCharges,
          charges: loyerHorsCharges === null ? null : "0.00",
          archivedAt
        });
        await db
          .insert(paiements)
          .values([
            echeance("2000-06-05", "800.00"),
            echeance("2000-07-05", "820.00"),
            echeance("2000-08-05", "850.00"),
            echeance("2000-09-05", "820.00", new Date("2000-09-10T10:00:00Z")),
            echeance("2000-10-05", null)
          ]);
        const avant = await db.select().from(paiements).where(eq(paiements.bailId, bail.id));

        const resultat = await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "850.00", motif: "Erreur de saisie" });

        expect(resultat.echeancesACorriger.map((e) => e.dateEcheance)).toEqual(["2000-07-05", "2000-10-05"]);
        expect(resultat.messageEcheances).toBe(
          "Pensez à corriger les échéances déjà émises dont le loyer diffère du loyer corrigé (850,00 €) : échéance du 05/07/2000 (loyer 820,00 €), échéance du 05/10/2000 (loyer non détaillé). Aucune échéance n'a été modifiée ; les prochaines seront générées au loyer corrigé."
        );
        expect(await db.select().from(paiements).where(eq(paiements.bailId, bail.id))).toEqual(avant);
      });

      it("motif vide : 400 ; loyer identique : 400 ; brouillon : 409 ; rien n'est écrit", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await expect(bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "850.00", motif: "" })).rejects.toThrow(
          new BadRequestException("Indiquez le motif (obligatoire).")
        );
        await expect(bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "800.0", motif: "Erreur" })).rejects.toThrow(
          new BadRequestException("Le loyer corrigé est identique au loyer actuel.")
        );
        const brouillon = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "1998-06-15", loyerMensuel: "800.00", jourEcheance: 5 });
        await expect(bauxService.corrigerLoyer(brouillon.id, { nouveauLoyer: "850.00", motif: "Erreur" })).rejects.toThrow(
          new ConflictException("Ce bail est en brouillon : modifiez le loyer depuis « Modifier ».")
        );
        expect(await historique(bail.id)).toHaveLength(0);
        expect(await loyerDuBail(bail.id)).toBe("800.00");
      });

      it("bloquant de la relecture (décision 1 de 16 h 40) : 800 → tâche 816,19 → correction 850 → proposition recalculée 867,20, loyer_avant 850", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await insererIndices([
          { annee: 1999, trimestre: 1, valeur: "145.17", datePublication: "1999-04-15" },
          { annee: 1998, trimestre: 1, valeur: "142.29", datePublication: "1998-04-15" }
        ]);
        await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
        const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
        expect(t?.metadata).toMatchObject({ loyerActuel: "800.00", loyerPropose: "816.19" });

        await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "850.00", motif: "Loyer saisi à 800 au lieu de 850" });

        // La carte lit le loyer actuel du bail et la proposition recalculée
        // (850 × 145,17 / 142,29 = 867,204…, tronqué au centime).
        expect(await tachesService.contexteRevision(t!.id)).toMatchObject({ loyerActuel: "850.00", loyerPropose: "867.20" });

        // Au-delà du maximum recalculé : refus, rien n'est écrit.
        await expect(tachesService.appliquerRevision(t!.id, "867.21", "1999-06-20")).rejects.toThrow(
          new ConflictException(
            "Révision impossible : le nouveau loyer (867,21 €) dépasse le maximum de la révision, 867,20 €, calculé sur le loyer actuel du bail (850,00 €) et les indices IRL de la tâche. La variation ne peut excéder, à la hausse, celle de l'indice de référence des loyers (loi n° 89-462, art. 17-1, I)."
          )
        );
        expect(await loyerDuBail(bail.id)).toBe("850.00");

        // L'ancienne proposition (816,19) reste acceptée : c'est une baisse
        // volontaire, sous le maximum. Ici, la proposition recalculée.
        await tachesService.appliquerRevision(t!.id, "867.20", "1999-06-20");
        const indexation = (await historique(bail.id)).find((l) => l.nature === "indexation");
        expect(indexation).toMatchObject({ loyerAvant: "850.00", loyerApres: "867.20", tacheId: t!.id });
        expect(await loyerDuBail(bail.id)).toBe("867.20");
      });

      describe("courrier de révision (décisions de 17 h 40)", () => {
        // 800 → tâche 816,19, appliquée par erreur à 186,19 (sous le maximum,
        // donc acceptée) : la tâche passe en_cours avec un courrier à 186,19.
        async function revisionAppliqueeA18619() {
          const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
          await insererIndices([
            { annee: 1999, trimestre: 1, valeur: "145.17", datePublication: "1999-04-15" },
            { annee: 1998, trimestre: 1, valeur: "142.29", datePublication: "1998-04-15" }
          ]);
          await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
          const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
          await tachesService.appliquerRevision(t!.id, "186.19", "1999-06-20");
          const [appliquee] = await db.select().from(tache).where(eq(tache.id, t!.id));
          const metadata = appliquee!.metadata as Record<string, unknown>;
          expect(metadata.notificationCorps).toContain("186,19 €");
          expect(metadata.notificationLoyerApres).toBe("186.19");
          return { bail, tacheId: t!.id, metadata };
        }

        async function metadataTache(tacheId: string) {
          const [ligne] = await db.select().from(tache).where(eq(tache.id, tacheId));
          return { statut: ligne!.statut, metadata: ligne!.metadata as Record<string, unknown> };
        }

        it("186,19 → correction 816,19 : courrier de la tâche en_cours régénéré à 816,19, message exact, historique conservé", async () => {
          const { bail, tacheId, metadata } = await revisionAppliqueeA18619();

          const resultat = await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "816.19", motif: "Faute de frappe : 186,19 au lieu de 816,19" });

          expect(resultat.messageCourrier).toBe("Le courrier de révision en attente a été mis à jour : 816,19 €.");
          // 816,19 = maximum exact (800 × 145,17 / 142,29) : rien à signaler.
          expect(resultat.avertissementCourrier).toBeNull();
          const apres = await metadataTache(tacheId);
          expect(apres.statut).toBe("en_cours");
          // Même gabarit, mêmes variables : seul le nouveau loyer change
          // (loyer avant la révision et date d'effet inchangés).
          expect(apres.metadata.notificationCorps).toBe(String(metadata.notificationCorps).replace("186,19", "816,19"));
          expect(apres.metadata.notificationObjet).toBe(metadata.notificationObjet);
          expect(apres.metadata.notificationLoyerApres).toBe("816.19");
          expect(apres.metadata.loyerPropose).toBe("816.19");
          // Historique : l'indexation au montant saisi, puis la correction.
          const lignes = await historique(bail.id);
          expect(lignes.find((l) => l.nature === "indexation")).toMatchObject({ loyerAvant: "800.00", loyerApres: "186.19", tacheId });
          expect(lignes.find((l) => l.nature === "correction")).toMatchObject({ loyerAvant: "186.19", loyerApres: "816.19", tacheId: null });
          expect(await loyerDuBail(bail.id)).toBe("816.19");
        });

        // Décision 5 du 2026-12-14 (défaut R1) : avertissement non bloquant
        // quand le courrier régénéré annonce un loyer égal à celui d'avant
        // la révision (800 €), plus bas, ou au-delà du maximum (816,19 €).
        it.each([
          [
            "800.00",
            "Attention : le courrier de révision annonce maintenant un loyer inchangé (800,00 €, comme avant la révision). Vérifiez le courrier avant de l'envoyer."
          ],
          [
            "790.00",
            "Attention : le courrier de révision annonce maintenant une baisse du loyer (de 800,00 € à 790,00 €). Vérifiez le courrier avant de l'envoyer."
          ],
          [
            "816.20",
            "Attention : le loyer annoncé par le courrier de révision (816,20 €) dépasse le maximum de la révision (816,19 €, calculé sur 800,00 € et les indices IRL de la révision ; loi n° 89-462, art. 17-1, I). Vérifiez le courrier avant de l'envoyer."
          ]
        ])("correction à %s : courrier régénéré quand même, avertissement non bloquant", async (montant, avertissement) => {
          const { bail, tacheId } = await revisionAppliqueeA18619();

          const resultat = await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: montant, motif: "Erreur de saisie" });

          expect(resultat.avertissementCourrier).toBe(avertissement);
          expect(resultat.messageCourrier).toMatch(/^Le courrier de révision en attente a été mis à jour/);
          expect((await metadataTache(tacheId)).metadata.notificationLoyerApres).toBe(montant);
          expect(await loyerDuBail(bail.id)).toBe(montant);
        });

        it("tâche faite (courrier envoyé) : correction acceptée avec l'avertissement exact, courrier inchangé", async () => {
          const { bail, tacheId, metadata } = await revisionAppliqueeA18619();
          // État posé directement : l'envoi réel passe par la boîte mail.
          await db.update(tache).set({ statut: "fait" }).where(eq(tache.id, tacheId));

          const resultat = await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "816.19", motif: "Faute de frappe" });

          expect(resultat.messageCourrier).toBe(
            "Un courrier de révision a déjà été envoyé avec 186,19 € : pensez à informer le locataire du bon montant."
          );
          const apres = await metadataTache(tacheId);
          expect(apres.statut).toBe("fait");
          expect(apres.metadata.notificationCorps).toBe(metadata.notificationCorps);
          expect(await loyerDuBail(bail.id)).toBe("816.19");
        });

        it("courrier déjà régénéré puis envoyé : l'avertissement cite le montant du courrier envoyé", async () => {
          const { bail, tacheId } = await revisionAppliqueeA18619();
          await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "816.19", motif: "Faute de frappe" });
          await db.update(tache).set({ statut: "fait" }).where(eq(tache.id, tacheId));

          const resultat = await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "816.00", motif: "Arrondi convenu" });

          expect(resultat.messageCourrier).toBe(
            "Un courrier de révision a déjà été envoyé avec 816,19 € : pensez à informer le locataire du bon montant."
          );
        });

        it("modèle de courrier absent : correction entière refusée, rien n'est écrit", async () => {
          const { bail, tacheId, metadata } = await revisionAppliqueeA18619();
          // Dans la transaction du test, annulée à la fin.
          await db.update(modeleCourrier).set({ code: "revision_loyer_absent_test" }).where(eq(modeleCourrier.code, "revision_loyer"));

          await expect(bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "816.19", motif: "Faute de frappe" })).rejects.toThrow(
            new NotFoundException(
              "Correction impossible : le courrier de révision en attente doit être mis à jour, mais le modèle de courrier « revision_loyer » est introuvable (lancer seed:modele-revision-loyer). Rien n'a été enregistré."
            )
          );
          expect(await loyerDuBail(bail.id)).toBe("186.19");
          expect((await historique(bail.id)).filter((l) => l.nature === "correction")).toHaveLength(0);
          expect((await metadataTache(tacheId)).metadata.notificationCorps).toBe(metadata.notificationCorps);

          // Sans tâche de révision en attente, le modèle n'est pas nécessaire.
          const autre = await nouveauBailIndexeSurAutreLogement("1998-06-15");
          const sansTache = await bauxService.corrigerLoyer(autre.id, { nouveauLoyer: "850.00", motif: "Erreur de saisie" });
          expect(sansTache.messageCourrier).toBeNull();
        });

        it("tâche en_cours d'une révision plus ancienne que la dernière indexation : courrier jamais régénéré", async () => {
          const { bail, tacheId, metadata } = await revisionAppliqueeA18619();
          // Révision suivante faite hors Briky : la correction porte sur elle.
          await bauxService.enregistrerRevisionHorsBriky(bail.id, { dateEffet: "2000-06-15", nouveauLoyer: "830.00", motif: "Courrier papier" });

          const resultat = await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "835.00", motif: "Erreur de saisie" });

          expect(resultat.messageCourrier).toBeNull();
          expect((await metadataTache(tacheId)).metadata.notificationCorps).toBe(metadata.notificationCorps);
        });
      });

      it("une correction ne bloque pas l'application d'une révision (filtre nature = indexation)", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await insererIndices(INDICES_T1);
        await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
        const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
        // Correction datée d'aujourd'hui, donc après la date convenue de 1999.
        await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "790.00", motif: "Erreur de saisie" });
        // 790 × 145,50 / 143,00 = 803,81 : maximum recalculé sur le loyer corrigé.
        await tachesService.appliquerRevision(t!.id, "803.81", "1999-06-20");
        expect(await loyerDuBail(bail.id)).toBe("803.81");
      });

      it("une correction ne compte pas comme révision traitée : le job propose quand même la tâche", async () => {
        const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
        await insererIndices(INDICES_T1);
        // Ligne posée à la date anniversaire, sur l'id du bail de test.
        await db.insert(revisionLoyer).values({
          bailId: bail.id,
          nature: "correction",
          motif: "Erreur de saisie",
          dateEffet: "1999-06-15",
          loyerAvant: "900.00",
          loyerApres: "800.00",
          organisationId
        });
        expect(await tachesJobService.genererTachesRevisionLoyer("1999-06-16")).toBe(1);
      });
    });

    it("CHECK en base : une correction liée à une tâche ou une ligne sans tâche ni motif sont refusées", async () => {
      const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
      await insererIndices(INDICES_T1);
      await tachesJobService.genererTachesRevisionLoyer("1999-06-16");
      const [t] = await tachesService.findAll({ type: "revision_loyer", bailId: bail.id });
      const base = { bailId: bail.id, dateEffet: "1999-06-15", loyerAvant: "800.00", loyerApres: "810.00", organisationId };
      await expect(
        db.transaction((tx) => tx.insert(revisionLoyer).values({ ...base, nature: "correction", motif: "x", tacheId: t!.id }))
      ).rejects.toThrow();
      await expect(db.transaction((tx) => tx.insert(revisionLoyer).values({ ...base, motif: "  " }))).rejects.toThrow();
      await expect(
        db.transaction((tx) => tx.insert(revisionLoyer).values({ ...base, tacheId: t!.id }))
      ).rejects.toThrow();
      expect(await historique(bail.id)).toHaveLength(0);
    });
  });

  it("appliquerRevision rejette une tâche qui n'est pas de type revision_loyer", async () => {
    const bail = await creerBailAvecClauseIndexation("1998-06-15", 1);
    const [paiementEnRetard] = await db
      .insert(paiements)
      .values({ bailId: bail.id, type: "loyer", montant: "800.00", dateEcheance: "2020-06-05" })
      .returning();
    if (!paiementEnRetard) throw new Error("Échec de l'insertion du paiement de test");
    // Réutilise le mécanisme alertes -> tâche pour obtenir une vraie tâche
    // d'un autre type, plutôt que de fabriquer une ligne tache hors du
    // chemin applicatif réel.
    await alertesJobService.genererAlertes("2020-06-20");
    await tachesJobService.genererTachesDepuisAlertes();
    const [tacheImpaye] = await tachesService.findAll({ type: "impaye", bailId: bail.id });
    if (!tacheImpaye) throw new Error("Tâche impaye attendue introuvable");

    await expect(tachesService.appliquerRevision(tacheImpaye.id, "999.00")).rejects.toThrow();
  });
});

// Vérifie le périmètre exact du Module Tâches, Étape 4 (docs/backlog.md,
// docs/data-dictionary.md section "Quittance mensuelle") : génération
// uniquement pour un paiement de loyer effectivement RÉGLÉ (jamais anticipée
// sur une échéance à venir), idempotence par paiement (paiementId), résolution
// du titulaire (locataireId) et de la notification.
describe("Tâches — quittance mensuelle (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let bauxService: BauxService;
  let versementsService: VersementsService;
  let tachesJobService: TachesJobService;
  let tachesService: TachesService;
  let modelesCourrierService: ModelesCourrierService;
  let db: Database;
  let organisationId: string;
  let appartementId: string;

  beforeEach(async () => {
    db = await begin();

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        DatabaseModule,
        EncryptionModule,
        AuditModule,
        UsersModule,
        AuthModule,
        ScisModule,
        BienModule,
        AppartementsModule,
        BauxModule,
        PaiementsModule,
        VersementsModule,
        ModelesCourrierModule,
        TachesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    scisService = moduleRef.get(ScisService);
    bienService = moduleRef.get(BienService);
    appartementsService = moduleRef.get(AppartementsService);
    bauxService = moduleRef.get(BauxService);
    versementsService = moduleRef.get(VersementsService);
    tachesJobService = moduleRef.get(TachesJobService);
    tachesService = moduleRef.get(TachesService);
    modelesCourrierService = moduleRef.get(ModelesCourrierService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Quittance Intégration" })
      .returning();
    if (!organisation) throw new Error("Échec de l'insertion de l'organisation de test");
    organisationId = organisation.id;
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `quittance-integration-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Quittance",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) throw new Error("Échec de l'insertion de l'utilisateur de test");

    const sci = await scisService.create(user.id, {
      nom: "SCI Quittance Test",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await bienService.create(user.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Quittance Test",
      adresse: "1 rue de la Quittance",
      codePostal: "75001",
      ville: "Paris",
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

    await modelesCourrierService.upsertModeleCourrier({
      code: "quittance_mensuelle",
      nom: "Quittance de loyer mensuelle",
      canal: "email",
      objet: "Quittance de loyer — {{periode}} — {{libelleBien}}",
      corps: "Bonjour {{nomLocataire}}, quittance {{libelleBien}}, période {{periode}}, montant {{montant}} €.",
      variablesRequises: ["nomLocataire", "libelleBien", "periode", "montant"],
      organisationId
    });
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  // dateDebut = 1er du mois : l'échéance d'entrée générée par activer() est
  // un mois plein, sans prorata (voir calculerMontantEcheanceEntree,
  // packages/core) — simplifie le calcul du versement de règlement.
  async function creerBailAvecEcheancePayee(): Promise<{ bailId: string; echeanceId: string }> {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "700.00",
      provisionsCharges: "100.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    const [echeance] = await db.select().from(paiements).where(eq(paiements.bailId, bail.id)).limit(1);
    if (!echeance) throw new Error("Échéance d'entrée attendue introuvable");
    await versementsService.ajouter({
      paiementId: echeance.id,
      montant: "800.00",
      mode: "virement",
      dateVersement: "2026-01-05"
    });
    return { bailId: bail.id, echeanceId: echeance.id };
  }

  it("crée une tâche pour un paiement de loyer réglé, résout le titulaire et la notification", async () => {
    const { bailId, echeanceId } = await creerBailAvecEcheancePayee();
    const [locataire] = await db.insert(locataires).values({ nom: "Devos", prenom: "Ilan", organisationId }).returning();
    if (!locataire) throw new Error("Échec de l'insertion du locataire de test");
    await db.insert(bailLocataires).values({ bailId, locataireId: locataire.id, role: "titulaire" });

    // Compte global non vérifié ici : ce job est volontairement non scopé
    // (il tourne sur tous les paiements réglés, toutes organisations
    // confondues) et la base de dev locale contient une vraie échéance
    // réglée d'une session antérieure — seule la tâche du bail de CE test
    // fait foi.
    await tachesJobService.genererTachesQuittanceMensuelle();
    const [tacheCreee] = await tachesService.findAll({ type: "quittance_mensuelle", bailId });
    expect(tacheCreee).toBeDefined();
    expect(tacheCreee?.origine).toBe("planifiee");
    expect(tacheCreee?.statut).toBe("a_faire");
    expect(tacheCreee?.bailId).toBe(bailId);
    expect(tacheCreee?.appartementId).toBe(appartementId);
    expect(tacheCreee?.paiementId).toBe(echeanceId);
    expect(tacheCreee?.locataireId).toBe(locataire.id);
    const metadata = tacheCreee?.metadata as Record<string, unknown>;
    expect(metadata.notificationObjet).toBe("Quittance de loyer — janvier 2026 — Immeuble Quittance Test — n°1");
    expect(metadata.notificationCorps).toBe(
      "Bonjour Ilan Devos, quittance Immeuble Quittance Test — n°1, période janvier 2026, montant 800,00 €."
    );
  });

  it("ne crée rien pour une échéance payée d'un mois après la fin d'un bail résilié (mois non dû)", async () => {
    // Chantier financier de la résiliation (décision 7 du 2026-11-14).
    const { bailId } = await creerBailAvecEcheancePayee();
    // Échéance de février insérée comme le ferait le job (même décomposition).
    const [fevrier] = await db
      .insert(paiements)
      .values({ bailId, type: "loyer", montant: "800.00", dateEcheance: "2026-02-05", loyerHorsCharges: "700.00", charges: "100.00" })
      .returning();
    if (!fevrier) throw new Error("Échec de l'insertion de l'échéance de février");
    await versementsService.ajouter({ paiementId: fevrier.id, montant: "800.00", mode: "virement", dateVersement: "2026-02-05" });
    await bauxService.resilier(bailId, { dateFin: "2026-01-31" });

    await tachesJobService.genererTachesQuittanceMensuelle();

    const taches = await tachesService.findAll({ type: "quittance_mensuelle", bailId });
    // Janvier (mois de fin, dû) : une tâche ; février (après la fin) : aucune.
    expect(taches.map((t) => t.paiementId)).not.toContain(fevrier.id);
    expect(taches).toHaveLength(1);
  });

  it("ne crée rien pour une échéance encore impayée ou partielle", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "700.00",
      provisionsCharges: "100.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    // Ni versement (reste impaye), ni tâche.

    await tachesJobService.genererTachesQuittanceMensuelle();

    expect(await tachesService.findAll({ type: "quittance_mensuelle", bailId: bail.id })).toHaveLength(0);
  });

  it("ne crée rien pour un paiement type='charges' ou 'depot_garantie', même réglé", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "700.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    // Insertion directe (hors chemin applicatif normal, aucun service ne
    // crée aujourd'hui de paiement type='charges'/'depot_garantie' — voir
    // l'audit du 2026-08-31, docs/backlog.md) : statut='paye' posé
    // directement ici, uniquement pour isoler le filtre `type` du job,
    // pas pour tester calculerStatutPaiement.
    await db.insert(paiements).values({
      bailId: bail.id,
      type: "depot_garantie",
      statut: "paye",
      montant: "700.00",
      dateEcheance: "2026-01-01"
    });

    await tachesJobService.genererTachesQuittanceMensuelle();

    expect(await tachesService.findAll({ type: "quittance_mensuelle", bailId: bail.id })).toHaveLength(0);
  });

  it("est idempotent : deux passages successifs ne créent jamais de deuxième tâche pour le même paiement", async () => {
    const { bailId } = await creerBailAvecEcheancePayee();

    await tachesJobService.genererTachesQuittanceMensuelle();
    await tachesJobService.genererTachesQuittanceMensuelle();

    expect(await tachesService.findAll({ type: "quittance_mensuelle", bailId })).toHaveLength(1);
  });

  it("aucun titulaire actif sur le bail : la tâche se crée quand même, locataireId null, signal notificationIndisponible", async () => {
    const { bailId } = await creerBailAvecEcheancePayee();
    // Aucun bail_locataires inséré : ni titulaire, ni colocataire.

    await tachesJobService.genererTachesQuittanceMensuelle();

    const [tacheCreee] = await tachesService.findAll({ type: "quittance_mensuelle", bailId });
    expect(tacheCreee).toBeDefined();
    expect(tacheCreee?.locataireId).toBeNull();
    const metadata = tacheCreee?.metadata as Record<string, unknown>;
    expect(metadata.notificationIndisponible).toBe(true);
    expect(metadata.motifNotificationIndisponible).toBe("aucun titulaire actif sur le bail");
  });
});

// Vérifie TachesService.envoyerNotification (Module Tâches, Étape 3 —
// intégration Gmail, 2026-09-01 ; unifiée vers la boîte mail dédiée —
// Module Messagerie, 2026-09-16). SmtpEnvoiService est remplacé par un
// double de test (jamais un vrai envoi SMTP dans les tests automatisés —
// consigne explicite, même journalisation dans message_communication
// testée séparément côté messagerie.integration.spec.ts) ;
// QuittanceDocumentDocxService reste le vrai service (génération locale,
// aucun appel externe) pour vérifier réellement la pièce jointe. Les
// tâches sont insérées directement avec une notification déjà résolue en
// metadata, pour isoler la logique d'envoyerNotification de celle des
// générateurs de tâches (déjà couverte par les describe ci-dessus).
describe("Tâches — envoyerNotification (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let bauxService: BauxService;
  let versementsService: VersementsService;
  let alertesJobService: AlertesJobService;
  let tachesService: TachesService;
  let db: Database;
  let organisationId: string;
  let appartementId: string;
  let smtpEnvoiServiceDouble: { envoyerEmail: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    db = await begin();
    smtpEnvoiServiceDouble = { envoyerEmail: vi.fn(async () => undefined) };

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        DatabaseModule,
        EncryptionModule,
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
        ModelesCourrierModule,
        TachesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .overrideProvider(SmtpEnvoiService)
      .useValue(smtpEnvoiServiceDouble)
      .compile();

    scisService = moduleRef.get(ScisService);
    bienService = moduleRef.get(BienService);
    appartementsService = moduleRef.get(AppartementsService);
    bauxService = moduleRef.get(BauxService);
    versementsService = moduleRef.get(VersementsService);
    alertesJobService = moduleRef.get(AlertesJobService);
    tachesService = moduleRef.get(TachesService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation EnvoyerNotification Intégration" })
      .returning();
    if (!organisation) throw new Error("Échec de l'insertion de l'organisation de test");
    organisationId = organisation.id;
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `envoyer-notification-integration-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Notification",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) throw new Error("Échec de l'insertion de l'utilisateur de test");

    const sci = await scisService.create(user.id, {
      nom: "SCI EnvoyerNotification Test",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await bienService.create(user.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble EnvoyerNotification Test",
      adresse: "1 rue de la Notification",
      codePostal: "75001",
      ville: "Paris",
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

  async function creerLocataire(email: string | null): Promise<string> {
    const [locataire] = await db.insert(locataires).values({ nom: "Devos", prenom: "Ilan", email, organisationId }).returning();
    if (!locataire) throw new Error("Échec de l'insertion du locataire de test");
    return locataire.id;
  }

  async function creerTache(
    overrides: Partial<typeof tache.$inferInsert> & { type: (typeof tache.$inferInsert)["type"] }
  ): Promise<string> {
    const [tacheCreee] = await db
      .insert(tache)
      .values({ origine: "manuelle", organisationId, ...overrides })
      .returning();
    if (!tacheCreee) throw new Error("Échec de l'insertion de la tâche de test");
    return tacheCreee.id;
  }

  it("envoie la notification via Gmail et marque la tâche fait", async () => {
    const locataireId = await creerLocataire("ilan.devos@example.com");
    const id = await creerTache({
      type: "impaye",
      locataireId,
      metadata: { notificationObjet: "Rappel impayé", notificationCorps: "Bonjour Ilan, votre loyer est en retard." }
    });

    const resultat = await tachesService.envoyerNotification(id);

    expect(smtpEnvoiServiceDouble.envoyerEmail).toHaveBeenCalledWith(
      organisationId,
      "ilan.devos@example.com",
      "Rappel impayé",
      "Bonjour Ilan, votre loyer est en retard.",
      undefined,
      { type: "locataire", id: locataireId },
      // Transaction de l'envoi, pour lire la boîte mail (décision 32).
      expect.anything()
    );
    expect(resultat.statut).toBe("fait");
    expect(resultat.dateCompletion).not.toBeNull();
  });

  // Module Suivi sinistre et assurance (2026-09-16) : destinataire = contact
  // assureur du sinistre, jamais le mécanisme tenant-centric ci-dessus
  // (voir TachesService.resoudreEmailAssureur).
  it("sinistre_stagnation : envoie la notification au contact assureur résolu", async () => {
    const [contactAssureur] = await db
      .insert(contact)
      .values({
        nom: "Assurup",
        typeEntite: "entreprise",
        role: "assureur",
        email: "contact@assurup.example.com",
        organisationId
      })
      .returning();
    if (!contactAssureur) throw new Error("Échec de l'insertion du contact de test");
    const [sinistreLigne] = await db
      .insert(sinistre)
      .values({
        type: "degat_eaux",
        appartementId,
        contactAssureurId: contactAssureur.id,
        dateDeclaration: "2026-06-01",
        organisationId
      })
      .returning();
    if (!sinistreLigne) throw new Error("Échec de l'insertion du sinistre de test");
    const id = await creerTache({
      type: "sinistre_stagnation",
      sinistreId: sinistreLigne.id,
      appartementId,
      metadata: { notificationObjet: "Relance sinistre", notificationCorps: "Bonjour Assurup, relance." }
    });

    const resultat = await tachesService.envoyerNotification(id);

    expect(smtpEnvoiServiceDouble.envoyerEmail).toHaveBeenCalledWith(
      organisationId,
      "contact@assurup.example.com",
      "Relance sinistre",
      "Bonjour Assurup, relance.",
      undefined,
      { type: "contact", id: contactAssureur.id },
      expect.anything()
    );
    expect(resultat.statut).toBe("fait");
  });

  it("sinistre_stagnation : rejette si le sinistre n'a pas de contact assureur renseigné", async () => {
    const [sinistreLigne] = await db
      .insert(sinistre)
      .values({ type: "vol", appartementId, dateDeclaration: "2026-06-01", organisationId })
      .returning();
    if (!sinistreLigne) throw new Error("Échec de l'insertion du sinistre de test");
    const id = await creerTache({
      type: "sinistre_stagnation",
      sinistreId: sinistreLigne.id,
      appartementId,
      metadata: { notificationObjet: "Relance sinistre", notificationCorps: "Bonjour, relance." }
    });

    await expect(tachesService.envoyerNotification(id)).rejects.toThrow(/aucun contact assureur renseigné/i);
    expect(smtpEnvoiServiceDouble.envoyerEmail).not.toHaveBeenCalled();
  });

  it("quittance_mensuelle : joint le document docx généré à la volée", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "700.00",
      provisionsCharges: "100.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    // Échéance récurrente de février, générée avec loyerHorsCharges/charges
    // figés — contrairement à l'échéance d'entrée de janvier créée par
    // activer() (voir quittance-document-docx.integration.spec.ts, même
    // contrainte : validerCompletudeGenerationQuittance rejette une
    // échéance antérieure au 2026-08-31 sans ces deux champs figés).
    await alertesJobService.genererEcheancesRecurrentes("2026-02-10");
    const [echeance] = await db
      .select()
      .from(paiements)
      .where(and(eq(paiements.bailId, bail.id), eq(paiements.dateEcheance, "2026-02-05")));
    if (!echeance) throw new Error("Échéance de février attendue introuvable");
    await versementsService.ajouter({
      paiementId: echeance.id,
      montant: "800.00",
      mode: "virement",
      dateVersement: "2026-02-05"
    });
    const locataireId = await creerLocataire("ilan.devos@example.com");
    await db.insert(bailLocataires).values({ bailId: bail.id, locataireId, role: "titulaire" });
    const id = await creerTache({
      type: "quittance_mensuelle",
      bailId: bail.id,
      appartementId,
      paiementId: echeance.id,
      locataireId,
      metadata: { notificationObjet: "Quittance de loyer", notificationCorps: "Bonjour Ilan, voici votre quittance." }
    });

    await tachesService.envoyerNotification(id);

    expect(smtpEnvoiServiceDouble.envoyerEmail).toHaveBeenCalledTimes(1);
    const appelPieceJointe = smtpEnvoiServiceDouble.envoyerEmail.mock.calls[0]?.[4] as
      | { nomFichier: string; contenu: Buffer; mimeType: string }
      | undefined;
    expect(appelPieceJointe).toBeDefined();
    expect(appelPieceJointe?.nomFichier).toBe(`quittance-${echeance.id}.docx`);
    expect(appelPieceJointe?.mimeType).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );
    expect(Buffer.isBuffer(appelPieceJointe?.contenu)).toBe(true);
    expect(appelPieceJointe?.contenu.byteLength).toBeGreaterThan(0);
  });

  it("rejette si aucun destinataire résolu (locataireId absent)", async () => {
    const id = await creerTache({
      type: "impaye",
      metadata: { notificationObjet: "Rappel impayé", notificationCorps: "Bonjour, votre loyer est en retard." }
    });

    await expect(tachesService.envoyerNotification(id)).rejects.toThrow(BadRequestException);
    expect(smtpEnvoiServiceDouble.envoyerEmail).not.toHaveBeenCalled();
  });

  it("rejette si le locataire destinataire n'a pas d'adresse email", async () => {
    const locataireId = await creerLocataire(null);
    const id = await creerTache({
      type: "impaye",
      locataireId,
      metadata: { notificationObjet: "Rappel impayé", notificationCorps: "Bonjour, votre loyer est en retard." }
    });

    await expect(tachesService.envoyerNotification(id)).rejects.toThrow(BadRequestException);
    expect(smtpEnvoiServiceDouble.envoyerEmail).not.toHaveBeenCalled();
  });

  it("rejette avec le motif explicite quand la notification a été marquée indisponible en amont", async () => {
    const locataireId = await creerLocataire("ilan.devos@example.com");
    const id = await creerTache({
      type: "impaye",
      locataireId,
      metadata: { notificationIndisponible: true, motifNotificationIndisponible: "aucun titulaire actif sur le bail" }
    });

    await expect(tachesService.envoyerNotification(id)).rejects.toThrow(/aucun titulaire actif sur le bail/);
    expect(smtpEnvoiServiceDouble.envoyerEmail).not.toHaveBeenCalled();
  });

  it("jamais fait sur un échec d'envoi : le statut reste inchangé", async () => {
    smtpEnvoiServiceDouble.envoyerEmail.mockRejectedValueOnce(new Error("Boîte mail dédiée non configurée"));
    const locataireId = await creerLocataire("ilan.devos@example.com");
    const id = await creerTache({
      type: "impaye",
      locataireId,
      metadata: { notificationObjet: "Rappel impayé", notificationCorps: "Bonjour, votre loyer est en retard." }
    });

    await expect(tachesService.envoyerNotification(id)).rejects.toThrow("Boîte mail dédiée non configurée");

    const tacheApresEchec = await tachesService.findById(id);
    if (!tacheApresEchec) throw new Error("Tâche attendue introuvable après l'échec d'envoi");
    expect(tacheApresEchec.statut).toBe("a_faire");
    expect(tacheApresEchec.dateCompletion).toBeNull();
  });

  it("rejette une tâche déjà fait ou annulée", async () => {
    const locataireId = await creerLocataire("ilan.devos@example.com");
    const id = await creerTache({
      type: "impaye",
      statut: "annulee",
      locataireId,
      metadata: { notificationObjet: "Rappel impayé", notificationCorps: "Bonjour, votre loyer est en retard." }
    });

    await expect(tachesService.envoyerNotification(id)).rejects.toThrow(BadRequestException);
    expect(smtpEnvoiServiceDouble.envoyerEmail).not.toHaveBeenCalled();
  });
});

// Vérifie le périmètre exact du Module Régularisation des charges,
// Sous-commit C (docs/backlog.md, docs/data-dictionary.md section
// "Régularisation des charges") : calcul du bilan à partir des montants
// figés (jamais ré-estimé depuis le bail courant), déclenchement
// automatique à la date anniversaire (faveur_proprietaire uniquement) et
// déclenchement manuel partageant la même protection anti-doublon
// (periode_recurrence = période exacte, pas une année civile).
describe("Tâches — régularisation des charges (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let bauxService: BauxService;
  let tachesJobService: TachesJobService;
  let tachesService: TachesService;
  let regularisationChargesService: RegularisationChargesService;
  let modelesCourrierService: ModelesCourrierService;
  let db: Database;
  let organisationId: string;
  let bienId: string;
  let appartementId: string;

  beforeEach(async () => {
    db = await begin();

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        DatabaseModule,
        EncryptionModule,
        AuditModule,
        UsersModule,
        AuthModule,
        ScisModule,
        BienModule,
        AppartementsModule,
        BauxModule,
        PaiementsModule,
        ModelesCourrierModule,
        TachesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    scisService = moduleRef.get(ScisService);
    bienService = moduleRef.get(BienService);
    appartementsService = moduleRef.get(AppartementsService);
    bauxService = moduleRef.get(BauxService);
    tachesJobService = moduleRef.get(TachesJobService);
    tachesService = moduleRef.get(TachesService);
    regularisationChargesService = moduleRef.get(RegularisationChargesService);
    modelesCourrierService = moduleRef.get(ModelesCourrierService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Régularisation Charges Intégration" })
      .returning();
    if (!organisation) throw new Error("Échec de l'insertion de l'organisation de test");
    organisationId = organisation.id;
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `regularisation-charges-integration-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Régularisation",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) throw new Error("Échec de l'insertion de l'utilisateur de test");

    const sci = await scisService.create(user.id, {
      nom: "SCI Régularisation Charges Test",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await bienService.create(user.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Régularisation Charges Test",
      adresse: "1 rue de la Régularisation",
      codePostal: "75001",
      ville: "Paris",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    bienId = bien.id;
    const appartement = await appartementsService.create({
      bienId: bien.id,
      numero: "1",
      type: "T2",
      nombrePiecesPrincipales: 3,
      modeChauffage: "individuel",
      modeEauChaude: "individuel"
    });
    appartementId = appartement.id;

    await modelesCourrierService.upsertModeleCourrier({
      code: "regularisation_charges",
      nom: "Régularisation des charges",
      canal: "email",
      objet: "Régularisation des charges — {{libelleBien}}",
      corps: "Bonjour {{nomLocataire}}, solde de {{montant}} € pour {{libelleBien}} sur la période {{periodeDebut}} à {{periodeFin}}.",
      variablesRequises: ["nomLocataire", "libelleBien", "montant", "periodeDebut", "periodeFin"],
      organisationId
    });
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  async function creerBailActif(dateDebut: string) {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut,
      loyerMensuel: "700.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    return bail;
  }

  // Provisions figées (780.00 reçu, loyerHorsCharges=700.00/charges=80.00 figés
  // à l'échéance) + 50.00 reçu sur une échéance type='charges' autonome = 130.00
  // de provisions. Charges réelles 100.00 + 80.00 = 180.00. Bilan :
  // 130 - 180 = -50 => faveur_proprietaire, solde "50.00".
  async function creerMouvementsFaveurProprietaire(bailId: string, periodeDebut: string, periodeFin: string) {
    const dateMilieu1 = decaleDeJours(periodeDebut, 60);
    const dateMilieu2 = decaleDeJours(periodeDebut, 180);

    const [paiementLoyer] = await db
      .insert(paiements)
      .values({
        bailId,
        type: "loyer",
        statut: "paye",
        montant: "780.00",
        dateEcheance: dateMilieu1,
        loyerHorsCharges: "700.00",
        charges: "80.00"
      })
      .returning();
    if (!paiementLoyer) throw new Error("Échec de l'insertion du paiement de test");
    await db.insert(versements).values({ paiementId: paiementLoyer.id, montant: "780.00", dateVersement: dateMilieu1, mode: "virement" });

    const [paiementCharges] = await db
      .insert(paiements)
      .values({ bailId, type: "charges", statut: "paye", montant: "50.00", dateEcheance: dateMilieu2 })
      .returning();
    if (!paiementCharges) throw new Error("Échec de l'insertion du paiement de test");
    await db.insert(versements).values({ paiementId: paiementCharges.id, montant: "50.00", dateVersement: dateMilieu2, mode: "virement" });

    await db.insert(depense).values({
      categorie: "charges_copropriete",
      montant: "100.00",
      dateDepense: dateMilieu1,
      libelle: "Charges copropriété test",
      appartementId,
      bienId,
      organisationId,
      recuperable: true
    });
    await db.insert(depense).values({
      categorie: "reparation_entretien",
      montant: "80.00",
      dateDepense: dateMilieu2,
      libelle: "Réparation test",
      appartementId,
      bienId,
      organisationId,
      recuperable: true
    });

    void periodeFin;
  }

  function decaleDeJours(date: string, jours: number): string {
    const [annee, mois, jour] = date.split("-").map(Number);
    const resultat = new Date(Date.UTC(annee!, mois! - 1, jour! + jours));
    return resultat.toISOString().slice(0, 10);
  }

  describe("RegularisationChargesService.calculerBilanPourBail", () => {
    it("ne ré-estime jamais les provisions depuis le loyer courant du bail — utilise les montants figés à l'échéance", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");

      const bilanAvant = await regularisationChargesService.calculerBilanPourBail(bail.id, "2025-03-15", "2026-03-15");
      expect(bilanAvant.provisionsRecues).toBe("130.00");
      expect(bilanAvant.chargesReelles).toBe("180.00");
      expect(bilanAvant.sens).toBe("faveur_proprietaire");
      expect(bilanAvant.solde).toBe("50.00");

      // Le bail est révisé APRÈS les versements : si le calcul se basait sur
      // le loyer courant plutôt que sur paiements.loyerHorsCharges/charges
      // figés, le résultat changerait ici — il ne doit pas bouger.
      // Lot B4 : hors brouillon, le loyer change par « Corriger le loyer ».
      await bauxService.corrigerLoyer(bail.id, { nouveauLoyer: "1200.00", motif: "Test : loyer modifié après les versements" });
      const bilanApres = await regularisationChargesService.calculerBilanPourBail(bail.id, "2025-03-15", "2026-03-15");
      expect(bilanApres.provisionsRecues).toBe("130.00");
      expect(bilanApres.solde).toBe("50.00");
    });

    it("exclut les versements hors période", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");

      const bilan = await regularisationChargesService.calculerBilanPourBail(bail.id, "2025-03-15", "2025-04-01");
      expect(bilan.provisionsRecues).toBe("0.00");
      expect(bilan.chargesReelles).toBe("0.00");
      expect(bilan.sens).toBe("equilibre");
    });

    it("rejette une période dont la fin précède le début", async () => {
      const bail = await creerBailActif("2024-03-15");
      await expect(regularisationChargesService.calculerBilanPourBail(bail.id, "2026-03-15", "2025-03-15")).rejects.toThrow();
    });

    // Module Régularisation des charges, Sous-commit E (2026-10-03) : la
    // récupérabilité dépend de la nature précise de la dépense (décret
    // n° 87-713), jamais de sa catégorie comptable — une dépense non cochée
    // "récupérable" (défaut) ne doit jamais alimenter le bilan de
    // régularisation, même si sa catégorie est habituellement récupérable.
    it("exclut une dépense non récupérable du calcul des charges réelles", async () => {
      const bail = await creerBailActif("2024-03-15");
      const dateMilieu = decaleDeJours("2025-03-15", 60);
      await db.insert(depense).values({
        categorie: "charges_copropriete",
        montant: "100.00",
        dateDepense: dateMilieu,
        libelle: "Charge récupérable test",
        appartementId,
        bienId,
        organisationId,
        recuperable: true
      });
      await db.insert(depense).values({
        categorie: "reparation_entretien",
        montant: "500.00",
        dateDepense: dateMilieu,
        libelle: "Grosse réparation non récupérable test",
        appartementId,
        bienId,
        organisationId,
        recuperable: false
      });

      const bilan = await regularisationChargesService.calculerBilanPourBail(bail.id, "2025-03-15", "2026-03-15");
      expect(bilan.chargesReelles).toBe("100.00");
    });
  });

  describe("TachesJobService.genererTachesRegularisationCharges (déclenchement automatique)", () => {
    it("crée une tâche de rappel à la date anniversaire quand le solde est en faveur du propriétaire", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");

      const nombreCreees = await tachesJobService.genererTachesRegularisationCharges("2026-03-15");

      expect(nombreCreees).toBe(1);
      const [tacheCreee] = await tachesService.findAll({ type: "regularisation_charges", bailId: bail.id });
      expect(tacheCreee).toBeDefined();
      expect(tacheCreee?.origine).toBe("planifiee");
      expect(tacheCreee?.statut).toBe("a_faire");
      expect(tacheCreee?.bailId).toBe(bail.id);
      // Commit 7 des petites suites : fin la veille de l'anniversaire (jour frontière).
      expect(tacheCreee?.periodeRecurrence).toBe("2025-03-15_2026-03-14");
      const metadata = tacheCreee?.metadata as Record<string, unknown>;
      expect(metadata.solde).toBe("50.00");
      expect(metadata.provisionsRecues).toBe("130.00");
      expect(metadata.chargesReelles).toBe("180.00");
    });

    it("ne crée rien en dehors de la date anniversaire", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");

      const nombreCreees = await tachesJobService.genererTachesRegularisationCharges("2026-03-16");

      expect(nombreCreees).toBe(0);
    });

    it("ne crée aucune tâche quand le solde est en faveur du locataire (affichage seul)", async () => {
      await creerBailActif("2024-03-15");
      // Aucun mouvement : provisions 0, charges 0 => équilibre, jamais faveur_proprietaire.
      const nombreCreees = await tachesJobService.genererTachesRegularisationCharges("2026-03-15");

      expect(nombreCreees).toBe(0);
      expect(await tachesService.findAll({ type: "regularisation_charges" })).toHaveLength(0);
    });

    it("est idempotent : un second passage à la même date ne crée jamais de deuxième tâche", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");

      await tachesJobService.genererTachesRegularisationCharges("2026-03-15");
      const secondPassage = await tachesJobService.genererTachesRegularisationCharges("2026-03-15");

      expect(secondPassage).toBe(0);
      expect(await tachesService.findAll({ type: "regularisation_charges" })).toHaveLength(1);
    });

    // Régression : anneeActuelle - 1 n'est jamais bissextile quand
    // anneeActuelle l'est (deux années bissextiles consécutives n'existent
    // pas) — "<anneeActuelle - 1>-02-29" n'est alors jamais une date
    // calendaire valide. Doit se replier sur le 28 pour periodeDebut, sans
    // jamais planter ni interrompre le traitement des autres baux du job.
    it("bail avec anniversaire le 29 février : periodeDebut se replie sur le 28, fin la veille, ne plante jamais", async () => {
      const bail = await creerBailActif("2024-02-29");
      await creerMouvementsFaveurProprietaire(bail.id, "2027-02-28", "2028-02-29");

      const nombreCreees = await tachesJobService.genererTachesRegularisationCharges("2028-02-29");

      expect(nombreCreees).toBe(1);
      const [tacheCreee] = await tachesService.findAll({ type: "regularisation_charges", bailId: bail.id });
      expect(tacheCreee?.periodeRecurrence).toBe("2027-02-28_2028-02-28");
    });
  });

  describe("TachesJobService.genererTacheRegularisationSiNecessaire (déclenchement manuel)", () => {
    it("crée une tâche quand le solde est en faveur du propriétaire et retourne le bilan", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");

      const resultat = await tachesJobService.genererTacheRegularisationSiNecessaire(
        bail.id,
        "2025-03-15",
        "2026-03-15",
        "2026-04-01"
      );

      expect(resultat.sens).toBe("faveur_proprietaire");
      expect(resultat.solde).toBe("50.00");
      expect(resultat.tacheCreee).toBe(true);
      expect(resultat.tacheId).not.toBeNull();
      expect(await tachesService.findAll({ type: "regularisation_charges" })).toHaveLength(1);
    });

    it("ne crée rien et retourne le bilan quand le solde est en faveur du locataire", async () => {
      const bail = await creerBailActif("2024-03-15");

      const resultat = await tachesJobService.genererTacheRegularisationSiNecessaire(
        bail.id,
        "2025-03-15",
        "2026-03-15",
        "2026-04-01"
      );

      expect(resultat.sens).toBe("equilibre");
      expect(resultat.tacheCreee).toBe(false);
      expect(resultat.tacheId).toBeNull();
    });

    // Règle « pas de trou » (décision du 2026-12-02), contrôlée ici, au
    // point d'enregistrement : la même période recalculée chevauche le
    // bilan existant et est refusée (409) ; avant, un second bilan identique
    // était enregistré et seule la tâche n'était pas dupliquée.
    it("même période exacte une seconde fois : 409, ni deuxième tâche ni deuxième bilan", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");

      await tachesJobService.genererTacheRegularisationSiNecessaire(bail.id, "2025-03-15", "2026-03-15", "2026-04-01");
      await expect(
        tachesJobService.genererTacheRegularisationSiNecessaire(bail.id, "2025-03-15", "2026-03-15", "2026-04-01")
      ).rejects.toBeInstanceOf(ConflictException);

      expect(await tachesService.findAll({ type: "regularisation_charges" })).toHaveLength(1);
      expect(await db.select().from(bilanRegularisationCharges).where(eq(bilanRegularisationCharges.bailId, bail.id))).toHaveLength(1);
    });

    it("une période différente, contiguë au bilan du déclenchement automatique, génère une tâche distincte", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2026-03-15", "2026-12-31");

      // Automatique : 15/03/2025 → 14/03/2026.
      await tachesJobService.genererTachesRegularisationCharges("2026-03-15");
      // Puis un bilan manuel (départ anticipé) à partir du lendemain.
      const manuel = await tachesJobService.genererTacheRegularisationSiNecessaire(
        bail.id,
        "2026-03-15",
        "2026-12-31",
        "2027-01-01"
      );

      expect(manuel.tacheCreee).toBe(true);
      expect(await tachesService.findAll({ type: "regularisation_charges" })).toHaveLength(2);
    });

    // Module Régularisation des charges, Sous-commit F (2026-10-05) :
    // comble le trou où un bilan faveur_locataire/equilibre ne laissait
    // auparavant aucune trace — persisté désormais quel que soit le sens,
    // retrouvable ensuite via RegularisationChargesService.
    // obtenirHistoriquePourBail, pas seulement ceux en faveur du
    // propriétaire (qui bénéficiaient déjà d'une trace via la tâche).
    it("persiste le bilan même quand le solde est en faveur du locataire (tacheId null)", async () => {
      const bail = await creerBailActif("2024-03-15");

      const resultat = await tachesJobService.genererTacheRegularisationSiNecessaire(
        bail.id,
        "2025-03-15",
        "2026-03-15",
        "2026-04-01"
      );

      const [bilanPersiste] = await db.select().from(bilanRegularisationCharges).where(eq(bilanRegularisationCharges.bailId, bail.id));
      expect(bilanPersiste?.sens).toBe(resultat.sens);
      expect(bilanPersiste?.solde).toBe(resultat.solde);
      expect(bilanPersiste?.tacheId).toBeNull();
    });

    it("persiste le bilan quand le solde est en faveur du propriétaire, avec le tacheId de la tâche créée", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");

      const resultat = await tachesJobService.genererTacheRegularisationSiNecessaire(
        bail.id,
        "2025-03-15",
        "2026-03-15",
        "2026-04-01"
      );

      const [bilanPersiste] = await db.select().from(bilanRegularisationCharges).where(eq(bilanRegularisationCharges.bailId, bail.id));
      expect(bilanPersiste?.sens).toBe("faveur_proprietaire");
      expect(bilanPersiste?.tacheId).toBe(resultat.tacheId);
    });

    it("un bilan qui laisserait un trou après le dernier : 409, rien n'est enregistré (règle « pas de trou »)", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");

      const premier = await tachesJobService.genererTacheRegularisationSiNecessaire(bail.id, "2024-03-15", "2025-03-14", "2025-04-01");
      const erreur = await tachesJobService
        .genererTacheRegularisationSiNecessaire(bail.id, "2025-04-15", "2026-03-15", "2026-04-01")
        .catch((e: unknown) => e);

      expect(erreur).toBeInstanceOf(ConflictException);
      expect((erreur as Error).message).toBe(
        "Cette période laisse un trou après le dernier bilan calculé (du 15/03/2024 au 14/03/2025) : un nouveau bilan doit commencer le 15/03/2025, lendemain du dernier bilan calculé."
      );
      const bilansPersistes = await db.select().from(bilanRegularisationCharges).where(eq(bilanRegularisationCharges.bailId, bail.id));
      expect(bilansPersistes.map((b) => [b.periodeDebut, b.periodeFin])).toEqual([["2024-03-15", "2025-03-14"]]);
      expect(premier.tacheCreee).toBe(false);
      expect(await tachesService.findAll({ type: "regularisation_charges" })).toHaveLength(0);
    });

    // Relecture financial-logic-reviewer (2026-12-02) : la branche « tâche
    // active déjà existante » n'avait plus de test direct (la même période
    // recalculée est désormais refusée avant d'y arriver). Une tâche active
    // pour la période existe sans bilan (tâche créée avant le Sous-commit F,
    // ou bilan non enregistré) : elle est reprise, jamais dupliquée.
    it("tâche active déjà existante pour la période, sans bilan : reprise (ni seconde tâche), bilan rattaché à elle", async () => {
      const bail = await creerBailActif("2024-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");
      const [existante] = await db
        .insert(tache)
        .values({
          type: "regularisation_charges",
          statut: "a_faire",
          origine: "planifiee",
          bailId: bail.id,
          appartementId,
          dateEcheance: "2026-03-15",
          periodeRecurrence: "2025-03-15_2026-03-15",
          organisationId
        })
        .returning({ id: tache.id });
      // Sans la branche « tâche existante », l'INSERT buterait sur l'index
      // unique et le catch relirait la même tâche : même résultat visible.
      // La métadonnée n'est construite qu'en dehors de cette branche
      // (relecture du 2026-12-02) : son absence d'appel départage les deux.
      const construireMetadata = vi.spyOn(
        tachesJobService as unknown as { construireMetadataRegularisation: (...args: unknown[]) => Promise<unknown> },
        "construireMetadataRegularisation"
      );

      const resultat = await tachesJobService.genererTacheRegularisationSiNecessaire(bail.id, "2025-03-15", "2026-03-15", "2026-04-01");

      expect(construireMetadata).not.toHaveBeenCalled();
      expect(resultat.sens).toBe("faveur_proprietaire");
      expect(resultat.tacheCreee).toBe(false);
      expect(resultat.tacheId).toBe(existante!.id);
      expect(await tachesService.findAll({ type: "regularisation_charges" })).toHaveLength(1);
      const bilansPersistes = await db.select().from(bilanRegularisationCharges).where(eq(bilanRegularisationCharges.bailId, bail.id));
      expect(bilansPersistes.map((b) => b.tacheId)).toEqual([existante!.id]);
    });
  });

  describe("RegularisationChargesService.obtenirHistoriquePourBail", () => {
    it("retourne un tableau vide pour un bail sans aucun bilan calculé", async () => {
      const bail = await creerBailActif("2024-03-15");

      expect(await regularisationChargesService.obtenirHistoriquePourBail(bail.id)).toEqual([]);
    });

    it("retrouve un bilan en équilibre, un en faveur du locataire et un en faveur du propriétaire, triés du plus récent au plus ancien par periodeFin", async () => {
      const bail = await creerBailActif("2020-03-15");
      await creerMouvementsFaveurProprietaire(bail.id, "2025-03-15", "2026-03-15");

      // Équilibre (aucun mouvement sur cette période antérieure ; elle va
      // jusqu'à la veille du bilan suivant : règle « pas de trou »).
      await tachesJobService.genererTacheRegularisationSiNecessaire(bail.id, "2021-03-15", "2022-03-15", "2022-03-15");
      await tachesJobService.genererTacheRegularisationSiNecessaire(bail.id, "2022-03-16", "2025-03-14", "2025-03-14");
      // Faveur propriétaire (mouvements créés ci-dessus).
      await tachesJobService.genererTacheRegularisationSiNecessaire(bail.id, "2025-03-15", "2026-03-15", "2026-03-15");
      // Bilan ancien inséré directement en base APRÈS les autres (comme un
      // bilan antérieur à la règle « pas de trou ») : le tri se fait sur
      // periodeFin, jamais sur l'ordre d'enregistrement (relecture du
      // 2026-12-02 : l'application ne peut plus produire cet ordre seule).
      await db.insert(bilanRegularisationCharges).values({
        bailId: bail.id,
        periodeDebut: "2020-03-15",
        periodeFin: "2021-03-14",
        provisionsRecues: "0.00",
        chargesReelles: "0.00",
        solde: "0.00",
        sens: "equilibre",
        organisationId
      });

      const historique = await regularisationChargesService.obtenirHistoriquePourBail(bail.id);

      // Du plus récent au plus ancien par periodeFin.
      expect(historique.map((b) => b.periodeFin)).toEqual(["2026-03-15", "2025-03-14", "2022-03-15", "2021-03-14"]);
      expect(historique[0]?.sens).toBe("faveur_proprietaire");
      expect(historique[0]?.tacheId).not.toBeNull();
      expect(historique[1]?.sens).toBe("equilibre");
      expect(historique[2]?.sens).toBe("equilibre");
      expect(historique[2]?.tacheId).toBeNull();
    });

    it("ne retourne jamais les bilans d'un autre bail", async () => {
      const bailA = await creerBailActif("2024-03-15");
      // bailB ne peut pas être activé sur le même appartement (un seul bail
      // actif à la fois) — un brouillon suffit, seul bailA.id doit scoper
      // obtenirHistoriquePourBail.
      const bailB = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2024-03-15",
        loyerMensuel: "700.00",
        jourEcheance: 5
      });
      await tachesJobService.genererTacheRegularisationSiNecessaire(bailA.id, "2025-03-15", "2026-03-15", "2026-03-15");

      expect(await regularisationChargesService.obtenirHistoriquePourBail(bailB.id)).toEqual([]);
    });

    it("rejette un bail introuvable", async () => {
      await expect(regularisationChargesService.obtenirHistoriquePourBail(randomUUID())).rejects.toThrow();
    });
  });
});
