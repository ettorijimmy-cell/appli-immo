import { randomUUID } from "crypto";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { calculerMontantEcheanceEntree, calculerProrataOccupationPartielle } from "core";
import {
  appartements,
  baux,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  garants,
  locataires,
  organisations,
  paiements,
  utilisateurs,
  versements,
  type Database
} from "db";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuthModule } from "../auth/auth.module";
import { BailLocatairesModule } from "../bail-locataires/bail-locataires.module";
import { BailLocatairesService } from "../bail-locataires/bail-locataires.service";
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
import { BauxModule } from "./baux.module";
import { BauxService } from "./baux.service";
import { CreateBailDto } from "./dto/create-bail.dto";

// Vérifie le critère de complétion du Module 3 (docs/backlog.md) : créer un
// bail avec deux colocataires, vérifier le passage automatique de
// l'appartement en statut loué, ainsi que la règle critique de transition
// (jamais contournable par inadvertance). Chaque test tourne dans sa propre
// transaction annulée dans afterEach — voir test-utils/transactional-test.ts.
describe("Locataires & Baux — cycle de vie complet (intégration Postgres réelle)", () => {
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
        UsersModule,
        AuthModule,
        ScisModule,
        BienModule,
        AppartementsModule,
        LocatairesModule,
        GarantsModule,
        BauxModule,
        BailLocatairesModule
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
    requestContextService = moduleRef.get(RequestContextService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Baux Intégration" })
      .returning();
    if (!organisation) {
      throw new Error("Échec de l'insertion de l'organisation de test");
    }

    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `baux-integration-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Baux",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) {
      throw new Error("Échec de l'insertion de l'utilisateur de test");
    }
    userId = user.id;
    organisationId = organisation.id;

    const sci = await scisService.create(userId, { nom: "SCI Baux Test", regimeFiscal: "IR", adresse: "1 rue de Test", codePostal: "75001", ville: "Paris" });
    const bien = await bienService.create(userId, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Baux Test",
      adresse: "1 rue du Bail",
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

  it("pré-remplit le loyer depuis loyer_reference, active le bail avec deux colocataires et fait passer l'appartement à loué", async () => {
    const locataire1 = await locatairesService.create(userId, { nom: "Dupont", prenom: "Alice" });
    const locataire2 = await locatairesService.create(userId, { nom: "Martin", prenom: "Bob" });

    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-08-01",
      jourEcheance: 5
    });
    expect(bail.statut).toBe("brouillon");
    expect(bail.loyerMensuel).toBe("800.00");

    await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire1.id, role: "titulaire" });
    await bailLocatairesService.create({ bailId: bail.id, locataireId: locataire2.id, role: "colocataire" });

    const liens = await bailLocatairesService.findAll(bail.id);
    expect(liens).toHaveLength(2);
    expect(liens.map((lien) => lien.role).sort()).toEqual(["colocataire", "titulaire"]);

    const bailActive = await bauxService.activer(bail.id);
    expect(bailActive.statut).toBe("actif");

    const [appartementApresActivation] = await db
      .select()
      .from(appartements)
      .where(eq(appartements.id, appartementId));
    expect(appartementApresActivation?.statut).toBe("loue");
  });

  it("refuse d'activer un bail si l'appartement n'est pas vacant (empêche deux baux actifs simultanés)", async () => {
    const bailA = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });
    await bauxService.activer(bailA.id);

    const bailB = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-09-01", jourEcheance: 5 });
    await expect(bauxService.activer(bailB.id)).rejects.toThrow(/déjà actif ou en préavis/i);

    const bailBApresEchec = await bauxService.findById(bailB.id);
    expect(bailBApresEchec?.statut).toBe("brouillon");
  });

  it("refuse d'activer un second bail même si le statut appartement a été remis à vacant manuellement pendant que le premier est actif", async () => {
    const bailA = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });
    await bauxService.activer(bailA.id);

    // Correction manuelle (Module 2) qui remet l'appartement à vacant alors
    // que bailA est toujours réellement actif dessus — ne doit jamais
    // permettre l'activation d'un second bail en s'appuyant uniquement sur
    // ce champ miroir.
    await appartementsService.update(appartementId, { statut: "vacant" });

    const bailB = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-09-01", jourEcheance: 5 });
    await expect(bauxService.activer(bailB.id)).rejects.toThrow(/déjà actif ou en préavis/i);

    const bailBApresEchec = await bauxService.findById(bailB.id);
    expect(bailBApresEchec?.statut).toBe("brouillon");
    const bailAInchange = await bauxService.findById(bailA.id);
    expect(bailAInchange?.statut).toBe("actif");
  });

  it("refuse d'activer un bail déjà actif (pas de double activation)", async () => {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });
    await bauxService.activer(bail.id);

    await expect(bauxService.activer(bail.id)).rejects.toThrow(/brouillon/i);
  });

  // Bornes des montants (petites suites, décision 3 : loyer > 0). Le DTO
  // refuse un loyer à 0, mais BauxService.create pré-remplit le loyer
  // depuis appartements.loyer_reference, qui peut valoir 0 : seule
  // l'activation peut fermer ce chemin (relecture financial-logic-reviewer,
  // 2026-11-22). Aucune échéance, appartement toujours vacant.
  it("refuse d'activer un bail dont le loyer pré-rempli vaut 0 €, sans rien écrire", async () => {
    await appartementsService.update(appartementId, { loyerReference: "0" });
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });
    expect(bail.loyerMensuel).toBe("0.00");

    await expect(bauxService.activer(bail.id)).rejects.toThrow(
      "Impossible d'activer ce bail : le loyer mensuel doit être supérieur à 0 €."
    );

    const bailApresEchec = await bauxService.findById(bail.id);
    expect(bailApresEchec?.statut).toBe("brouillon");
    const echeances = await db.select().from(paiements).where(eq(paiements.bailId, bail.id));
    expect(echeances).toHaveLength(0);
    const [appartementApresEchec] = await db.select().from(appartements).where(eq(appartements.id, appartementId));
    expect(appartementApresEchec?.statut).toBe("vacant");
  });

  // Gap 1 — concurrence Module 3 (docs/backlog.md, dette technique) :
  // preuve directe que l'index unique partiel garantit la cohérence au
  // niveau base, indépendamment de la pré-vérification applicative de
  // activer() (déjà couverte par les deux tests ci-dessus). Une vraie
  // course entre deux appels concurrents à activer() n'est pas testable
  // avec ce harnais (chaque test tourne dans une seule transaction
  // partagée, annulée par ROLLBACK — deux véritables connexions
  // concurrentes ne verraient de toute façon aucune des fixtures, jamais
  // committées) : ce test contourne donc le service et écrit directement
  // en base pour vérifier que Postgres, lui, rejette bien la situation que
  // le service ne pourra jamais laisser passer.
  it("index unique partiel baux_appartement_id_actif_unique : rejette une deuxième ligne actif/preavis sur le même appartement", async () => {
    await db.insert(baux).values({
      appartementId,
      typeBail: "vide",
      statut: "actif",
      dateDebut: "2026-08-01"
    });

    await expect(
      db.insert(baux).values({
        appartementId,
        typeBail: "vide",
        statut: "preavis",
        dateDebut: "2026-09-01"
      })
    ).rejects.toMatchObject({ code: "23505", constraint_name: "baux_appartement_id_actif_unique" });
  });

  // Gap 2 — concurrence Module 3 (docs/backlog.md, dette technique) :
  // empêche l'appartement "loué fantôme" (statut forcé manuellement sans
  // bail réel) tout en préservant la correction légitime d'une
  // désynchronisation existante. La transition normale via activer() (elle
  // écrit directement sur `appartements`, jamais via
  // AppartementsService.update()) reste couverte par le tout premier test
  // de ce fichier — non affectée par cette garde puisqu'elle n'y passe pas.
  it("update() refuse de passer un appartement à 'loué' sans bail actif ou en préavis réel", async () => {
    await expect(appartementsService.update(appartementId, { statut: "loue" })).rejects.toThrow(
      /aucun bail actif ou en préavis/i
    );

    const appartementInchange = await appartementsService.findById(appartementId);
    expect(appartementInchange?.statut).toBe("vacant");
  });

  it("update() autorise 'loué' pour corriger une désynchronisation existante, tant qu'un bail actif ou en préavis existe réellement", async () => {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });
    await bauxService.activer(bail.id);

    // Désynchronisation simulée : le champ miroir est remis à vacant à la
    // main (Module 2) alors que le bail est toujours réellement actif —
    // même scénario que le test "refuse d'activer un second bail..."
    // ci-dessus, mais ici on corrige plutôt que d'activer un second bail.
    await appartementsService.update(appartementId, { statut: "vacant" });

    const corrige = await appartementsService.update(appartementId, { statut: "loue" });
    expect(corrige.statut).toBe("loue");
  });

  it("résilie un bail actif et repasse l'appartement à vacant", async () => {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });
    await bauxService.activer(bail.id);

    const bailResilie = await bauxService.resilier(bail.id, { dateFin: "2026-10-31" });
    expect(bailResilie.statut).toBe("resilie");
    expect(bailResilie.dateFin).toBe("2026-10-31");

    const [appartementApresResiliation] = await db
      .select()
      .from(appartements)
      .where(eq(appartements.id, appartementId));
    expect(appartementApresResiliation?.statut).toBe("vacant");
  });

  it("ne réécrase jamais un statut d'appartement modifié manuellement entre-temps (ex. travaux) lors d'une résiliation", async () => {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });
    await bauxService.activer(bail.id);

    // Correction manuelle pendant que le bail est actif (ex. dégât des eaux
    // nécessitant des travaux) — voir Module 2, statut modifiable à la main.
    await appartementsService.update(appartementId, { statut: "travaux" });

    await bauxService.resilier(bail.id, { dateFin: "2026-10-31" });

    const [appartementApresResiliation] = await db
      .select()
      .from(appartements)
      .where(eq(appartements.id, appartementId));
    expect(appartementApresResiliation?.statut).toBe("travaux");
  });

  it("refuse de résilier un bail qui n'est ni actif ni en préavis", async () => {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });

    await expect(bauxService.resilier(bail.id, { dateFin: "2026-10-31" })).rejects.toThrow(/actif ou en préavis/i);
  });

  it("archive un bail résilié, jamais supprimé, et refuse d'archiver un bail encore actif", async () => {
    const bailActif = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });
    await bauxService.activer(bailActif.id);
    await expect(bauxService.archive(bailActif.id)).rejects.toThrow(/résilié/i);

    await bauxService.resilier(bailActif.id, { dateFin: "2026-10-31" });
    const bailArchive = await bauxService.archive(bailActif.id);
    expect(bailArchive.statut).toBe("archive");
    expect(bailArchive.archivedAt).not.toBeNull();

    const [rowEnBase] = await db.select().from(baux).where(eq(baux.id, bailActif.id));
    expect(rowEnBase).toBeDefined();
    expect(rowEnBase?.statut).toBe("archive");
  });

  it("update() générique ne peut jamais changer le statut d'un bail, même si le champ est forcé", async () => {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });

    // Simule un contournement du typage (bug ailleurs, appel non passé par
    // le ValidationPipe whitelist:true) : même ainsi, le service n'écrit
    // jamais `statut` (voir BauxService.update — champs listés
    // explicitement, pas de `...dto`).
    const dtoForce = { statut: "actif", dateFin: "2026-12-31" } as unknown as Parameters<
      typeof bauxService.update
    >[1];
    const resultat = await bauxService.update(bail.id, dtoForce);

    expect(resultat.statut).toBe("brouillon");
    expect(resultat.dateFin).toBe("2026-12-31");
  });

  it("update() autorise de corriger date_debut tant que le bail est en brouillon", async () => {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });

    const resultat = await bauxService.update(bail.id, { dateDebut: "2026-08-15" });

    expect(resultat.dateDebut).toBe("2026-08-15");
  });

  it("update() refuse de modifier date_debut une fois le bail activé, avec un message explicite", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-08-01",
      loyerMensuel: "800.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);

    await expect(bauxService.update(bail.id, { dateDebut: "2026-09-01" })).rejects.toThrow(
      "Impossible de modifier la date de début d'un bail qui n'est plus en brouillon."
    );

    const [rowEnBase] = await db.select().from(baux).where(eq(baux.id, bail.id));
    expect(rowEnBase?.dateDebut).toBe("2026-08-01");
  });

  it("une mise à jour partielle ne touche pas aux autres champs du bail", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-08-01",
      loyerMensuel: "950.00"
    });

    const resultat = await bauxService.update(bail.id, { dateFin: "2027-07-31" });

    expect(resultat.dateFin).toBe("2027-07-31");
    expect(resultat.typeBail).toBe("vide");
    expect(resultat.loyerMensuel).toBe("950.00");
    expect(resultat.dateDebut).toBe("2026-08-01");
  });

  // Champs "Édition d'un bail" (docs/backlog.md) : travaux_realises et
  // honoraires_bailleur/honoraires_locataire sont modifiables via
  // UpdateBailDto, contrairement à date_activation/date_resiliation.
  it("met à jour travaux_realises et honoraires_bailleur/honoraires_locataire", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-08-01"
    });

    const resultat = await bauxService.update(bail.id, {
      travauxRealises: "Réfection de la salle de bain en 2025",
      honorairesBailleur: "150.00",
      honorairesLocataire: "150.00"
    });

    expect(resultat.travauxRealises).toBe("Réfection de la salle de bain en 2025");
    expect(resultat.honorairesBailleur).toBe("150.00");
    expect(resultat.honorairesLocataire).toBe("150.00");

    const [rowEnBase] = await db.select().from(baux).where(eq(baux.id, bail.id));
    expect(rowEnBase?.honorairesBailleur).toBe("150.00");
  });

  it("CRUD garants rattachés à un bail, jamais supprimés", async () => {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });

    const garant = await garantsService.create({
      bailId: bail.id,
      nom: "Durand",
      prenom: "Claire",
      typeGarantie: "personne_physique"
    });
    expect(garant.bailId).toBe(bail.id);

    const garantsDuBail = await garantsService.findAll(bail.id);
    expect(garantsDuBail).toHaveLength(1);

    const garantArchive = await garantsService.archive(garant.id);
    expect(garantArchive.archivedAt).not.toBeNull();

    const garantEnBase = await garantsService.findById(garant.id);
    expect(garantEnBase).not.toBeNull();
    expect(garantEnBase?.archivedAt).not.toBeNull();
  });

  it("GarantsService ne renvoie jamais profession/revenus (données financières précises)", async () => {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });
    const [garant] = await db
      .insert(garants)
      .values({
        bailId: bail.id,
        nom: "Martin",
        prenom: "Sophie",
        typeGarantie: "personne_physique",
        profession: "MARQUEUR-PROFESSION-TEST",
        revenus: "3500.00",
        organisationId
      })
      .returning();
    if (!garant) {
      throw new Error("Échec de la création du garant de test");
    }

    const relu = await garantsService.findById(garant.id);
    expect(relu).not.toHaveProperty("profession");
    expect(relu).not.toHaveProperty("revenus");

    const [depuisFindAll] = await garantsService.findAll(bail.id);
    expect(depuisFindAll).not.toHaveProperty("profession");
    expect(depuisFindAll).not.toHaveProperty("revenus");

    const misAJour = await garantsService.update(garant.id, { telephone: "0600000000" });
    expect(misAJour).not.toHaveProperty("profession");
    expect(misAJour).not.toHaveProperty("revenus");
  });

  it("LocatairesService ne renvoie jamais anonymise_le (champ interne au mécanisme RGPD)", async () => {
    const [locataire] = await db
      .insert(locataires)
      .values({
        nom: "Petit",
        prenom: "Julien",
        anonymiseLe: new Date(),
        organisationId
      })
      .returning();
    if (!locataire) {
      throw new Error("Échec de la création du locataire de test");
    }

    const relu = await locatairesService.findById(locataire.id);
    expect(relu).not.toHaveProperty("anonymiseLe");

    const [depuisFindAll] = await locatairesService.findAll();
    expect(depuisFindAll).not.toHaveProperty("anonymiseLe");

    const misAJour = await locatairesService.update(locataire.id, { telephone: "0600000000" });
    expect(misAJour).not.toHaveProperty("anonymiseLe");
  });

  // Module Carnet de contacts (2026-09-13) : organisationId ajouté sur
  // locataires/garants (auparavant absent, LocatairesService.findAll()/
  // GarantsService.findAll() ne filtraient rien). Résolu à la création,
  // jamais déduit par jointure — voir packages/db/src/schema/locataires.ts.
  it("LocatairesService.findAll inclut un locataire non encore rattaché à un bail (création autonome)", async () => {
    const locataireSansBail = await locatairesService.create(userId, { nom: "Nouveau", prenom: "SansBail" });

    const liste = await requestContextService.executerAvecContexte({ utilisateurId: userId }, () =>
      locatairesService.findAll()
    );

    expect(liste.map((l) => l.id)).toContain(locataireSansBail.id);
  });

  it("LocatairesService.findAll scope par organisation — un locataire d'une autre organisation n'apparaît pas", async () => {
    const [autreOrganisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Autre Organisation Locataires" })
      .returning();
    if (!autreOrganisation) {
      throw new Error("Échec de l'insertion de l'autre organisation de test");
    }
    const [autreUser] = await db
      .insert(utilisateurs)
      .values({
        organisationId: autreOrganisation.id,
        email: `autre-org-locataires-${randomUUID()}@example.com`,
        nom: "Autre",
        prenom: "OrgLocataires",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!autreUser) {
      throw new Error("Échec de l'insertion de l'autre utilisateur de test");
    }

    const locataireOrgA = await locatairesService.create(userId, { nom: "Dupont", prenom: "Alice" });
    const locataireOrgB = await locatairesService.create(autreUser.id, { nom: "Etranger", prenom: "Bob" });

    const listeOrgA = await requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, () =>
      locatairesService.findAll()
    );
    expect(listeOrgA.map((l) => l.id)).toContain(locataireOrgA.id);
    expect(listeOrgA.map((l) => l.id)).not.toContain(locataireOrgB.id);

    const listeOrgB = await requestContextService.executerAvecContexte(
      { utilisateurId: autreUser.id, organisationId: autreOrganisation.id },
      () => locatairesService.findAll()
    );
    expect(listeOrgB.map((l) => l.id)).toContain(locataireOrgB.id);
    expect(listeOrgB.map((l) => l.id)).not.toContain(locataireOrgA.id);
  });

  it("GarantsService.findAll scope par organisation — un garant d'une autre organisation n'apparaît pas", async () => {
    const [autreOrganisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Autre Organisation Garants" })
      .returning();
    if (!autreOrganisation) {
      throw new Error("Échec de l'insertion de l'autre organisation de test");
    }
    const [autreUser] = await db
      .insert(utilisateurs)
      .values({
        organisationId: autreOrganisation.id,
        email: `autre-org-garants-${randomUUID()}@example.com`,
        nom: "Autre",
        prenom: "OrgGarants",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!autreUser) {
      throw new Error("Échec de l'insertion de l'autre utilisateur de test");
    }

    const autreSci = await scisService.create(autreUser.id, {
      nom: "Autre SCI Garants",
      regimeFiscal: "IR",
      adresse: "2 rue de Test",
      codePostal: "75002",
      ville: "Paris"
    });
    const autreBien = await bienService.create(autreUser.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: autreSci.id,
      nom: "Autre Immeuble Garants",
      adresse: "2 rue du Bail",
      codePostal: "75002",
      ville: "Paris",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    const autreAppartement = await appartementsService.create({
      bienId: autreBien.id,
      numero: "1",
      type: "T2",
      nombrePiecesPrincipales: 3,
      modeChauffage: "individuel",
      modeEauChaude: "individuel",
      loyerReference: "800.00"
    });
    const autreBail = await bauxService.create({
      appartementId: autreAppartement.id,
      typeBail: "vide",
      dateDebut: "2026-08-01",
      jourEcheance: 5
    });
    const bailOrgA = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });

    const garantOrgA = await garantsService.create({
      bailId: bailOrgA.id,
      nom: "Durand",
      prenom: "Claire",
      typeGarantie: "personne_physique"
    });
    const garantOrgB = await garantsService.create({
      bailId: autreBail.id,
      nom: "Etranger",
      prenom: "Bob",
      typeGarantie: "personne_physique"
    });

    const listeOrgA = await requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, () =>
      garantsService.findAll()
    );
    expect(listeOrgA.map((g) => g.id)).toContain(garantOrgA.id);
    expect(listeOrgA.map((g) => g.id)).not.toContain(garantOrgB.id);

    const listeOrgB = await requestContextService.executerAvecContexte(
      { utilisateurId: autreUser.id, organisationId: autreOrganisation.id },
      () => garantsService.findAll()
    );
    expect(listeOrgB.map((g) => g.id)).toContain(garantOrgB.id);
    expect(listeOrgB.map((g) => g.id)).not.toContain(garantOrgA.id);
  });

  // Sous-commit 4a (chantier scoping multi-organisation, 2026-09-18) :
  // BauxService.findAll() ne filtrait jusqu'ici jamais par organisation.
  // baux n'a pas de colonne organisationId directe — le scoping passe par
  // une jointure baux -> appartements -> bien (bien.organisationId).
  it("BauxService.findAll scope par organisation — un bail d'une autre organisation n'apparaît pas", async () => {
    const [autreOrganisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Autre Organisation Baux" })
      .returning();
    if (!autreOrganisation) {
      throw new Error("Échec de l'insertion de l'autre organisation de test");
    }
    const [autreUser] = await db
      .insert(utilisateurs)
      .values({
        organisationId: autreOrganisation.id,
        email: `autre-org-baux-${randomUUID()}@example.com`,
        nom: "Autre",
        prenom: "OrgBaux",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!autreUser) {
      throw new Error("Échec de l'insertion de l'autre utilisateur de test");
    }

    const autreSci = await scisService.create(autreUser.id, {
      nom: "Autre SCI Baux",
      regimeFiscal: "IR",
      adresse: "2 rue de Test",
      codePostal: "75002",
      ville: "Paris"
    });
    const autreBien = await bienService.create(autreUser.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: autreSci.id,
      nom: "Autre Immeuble Baux",
      adresse: "2 rue du Bail",
      codePostal: "75002",
      ville: "Paris",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    const autreAppartement = await appartementsService.create({
      bienId: autreBien.id,
      numero: "1",
      type: "T2",
      nombrePiecesPrincipales: 3,
      modeChauffage: "individuel",
      modeEauChaude: "individuel",
      loyerReference: "800.00"
    });
    const bailOrgB = await bauxService.create({
      appartementId: autreAppartement.id,
      typeBail: "vide",
      dateDebut: "2026-08-01",
      jourEcheance: 5
    });
    const bailOrgA = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });

    const listeOrgA = await requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, () =>
      bauxService.findAll()
    );
    expect(listeOrgA.map((b) => b.id)).toContain(bailOrgA.id);
    expect(listeOrgA.map((b) => b.id)).not.toContain(bailOrgB.id);

    const listeOrgB = await requestContextService.executerAvecContexte(
      { utilisateurId: autreUser.id, organisationId: autreOrganisation.id },
      () => bauxService.findAll()
    );
    expect(listeOrgB.map((b) => b.id)).toContain(bailOrgB.id);
    expect(listeOrgB.map((b) => b.id)).not.toContain(bailOrgA.id);

    // Combinaison appartementId + organisation (AND, jamais OR ni l'un qui
    // écrase l'autre) : sous le contexte de l'organisation A, filtrer par
    // l'appartement de l'organisation B (qui existe réellement en base)
    // doit renvoyer une liste vide — pas la liste non filtrée de
    // l'organisation A (le filtre appartementId serait alors ignoré).
    const listeOrgAAvecFiltreAutreAppartement = await requestContextService.executerAvecContexte(
      { utilisateurId: userId, organisationId },
      () => bauxService.findAll(autreAppartement.id)
    );
    expect(listeOrgAAvecFiltreAutreAppartement).toHaveLength(0);

    // Et la combinaison reste effective sur la propre donnée de
    // l'organisation A (le filtre appartementId n'est pas neutralisé par
    // l'ajout de la condition organisation).
    const listeOrgAAvecFiltrePropreAppartement = await requestContextService.executerAvecContexte(
      { utilisateurId: userId, organisationId },
      () => bauxService.findAll(appartementId)
    );
    expect(listeOrgAAvecFiltrePropreAppartement.map((b) => b.id)).toEqual([bailOrgA.id]);
  });

  // Sous-commit 4a : bail_locataires n'a pas de colonne organisationId
  // directe — le scoping passe par une triple jointure bail_locataires ->
  // baux -> appartements -> bien (bien.organisationId), un niveau plus loin
  // que BauxService.findAll() ci-dessus.
  it("BailLocatairesService.findAll scope par organisation — un rattachement d'une autre organisation n'apparaît pas", async () => {
    const [autreOrganisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Autre Organisation BailLocataires" })
      .returning();
    if (!autreOrganisation) {
      throw new Error("Échec de l'insertion de l'autre organisation de test");
    }
    const [autreUser] = await db
      .insert(utilisateurs)
      .values({
        organisationId: autreOrganisation.id,
        email: `autre-org-bail-locataires-${randomUUID()}@example.com`,
        nom: "Autre",
        prenom: "OrgBailLocataires",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!autreUser) {
      throw new Error("Échec de l'insertion de l'autre utilisateur de test");
    }

    const autreSci = await scisService.create(autreUser.id, {
      nom: "Autre SCI BailLocataires",
      regimeFiscal: "IR",
      adresse: "3 rue de Test",
      codePostal: "75003",
      ville: "Paris"
    });
    const autreBien = await bienService.create(autreUser.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: autreSci.id,
      nom: "Autre Immeuble BailLocataires",
      adresse: "3 rue du Bail",
      codePostal: "75003",
      ville: "Paris",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    const autreAppartement = await appartementsService.create({
      bienId: autreBien.id,
      numero: "1",
      type: "T2",
      nombrePiecesPrincipales: 3,
      modeChauffage: "individuel",
      modeEauChaude: "individuel",
      loyerReference: "800.00"
    });
    const bailOrgB = await bauxService.create({
      appartementId: autreAppartement.id,
      typeBail: "vide",
      dateDebut: "2026-08-01",
      jourEcheance: 5
    });
    const locataireOrgB = await locatairesService.create(autreUser.id, { nom: "Etranger", prenom: "Bob" });
    const lienOrgB = await bailLocatairesService.create({
      bailId: bailOrgB.id,
      locataireId: locataireOrgB.id,
      role: "titulaire"
    });

    const bailOrgA = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });
    const locataireOrgA = await locatairesService.create(userId, { nom: "Dupont", prenom: "Alice" });
    const lienOrgA = await bailLocatairesService.create({
      bailId: bailOrgA.id,
      locataireId: locataireOrgA.id,
      role: "titulaire"
    });

    const listeOrgA = await requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, () =>
      bailLocatairesService.findAll()
    );
    expect(listeOrgA.map((l) => l.id)).toContain(lienOrgA.id);
    expect(listeOrgA.map((l) => l.id)).not.toContain(lienOrgB.id);

    const listeOrgB = await requestContextService.executerAvecContexte(
      { utilisateurId: autreUser.id, organisationId: autreOrganisation.id },
      () => bailLocatairesService.findAll()
    );
    expect(listeOrgB.map((l) => l.id)).toContain(lienOrgB.id);
    expect(listeOrgB.map((l) => l.id)).not.toContain(lienOrgA.id);

    // Combinaison bailId + organisation (AND, jamais OR ni l'un qui écrase
    // l'autre) : sous le contexte de l'organisation A, filtrer par le bail
    // de l'organisation B (qui existe réellement en base) doit renvoyer une
    // liste vide — pas la liste non filtrée de l'organisation A (le filtre
    // bailId serait alors ignoré).
    const listeOrgAAvecFiltreAutreBail = await requestContextService.executerAvecContexte(
      { utilisateurId: userId, organisationId },
      () => bailLocatairesService.findAll(bailOrgB.id)
    );
    expect(listeOrgAAvecFiltreAutreBail).toHaveLength(0);

    // Et la combinaison reste effective sur la propre donnée de
    // l'organisation A.
    const listeOrgAAvecFiltrePropreBail = await requestContextService.executerAvecContexte(
      { utilisateurId: userId, organisationId },
      () => bailLocatairesService.findAll(bailOrgA.id)
    );
    expect(listeOrgAAvecFiltrePropreBail.map((l) => l.id)).toEqual([lienOrgA.id]);
  });

  // Vérifie que mettreAJourAvecAudit (packages/db) fonctionne aussi bien
  // avec la transaction (`tx`) utilisée par activer()/resilier() qu'avec
  // `this.db` directement — les deux écritures de la même transaction
  // (bail ET appartement) doivent être timbrées.
  it("timbre updated_by/version sur les deux écritures d'une transaction (activer un bail)", async () => {
    const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", jourEcheance: 5 });

    const bailActive = await requestContextService.executerAvecContexte(
      { utilisateurId: userId },
      () => bauxService.activer(bail.id)
    );
    expect(bailActive.updatedBy).toBe(userId);
    expect(bailActive.version).toBe(2);

    const appartementLoue = await appartementsService.findById(appartementId);
    expect(appartementLoue?.updatedBy).toBe(userId);
    expect(appartementLoue?.version).toBe(2);
  });

  // Génération des échéances à l'activation (docs/data-dictionary.md,
  // "Décision produit — génération des échéances à l'activation").
  describe("génération des échéances à l'activation", () => {
    it("refuse d'activer un bail si jour_echeance n'est pas renseigné", async () => {
      const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01" });
      await expect(bauxService.activer(bail.id)).rejects.toThrow(/jour d'échéance/i);
    });

    it("refuse d'activer un bail si le loyer mensuel n'est pas renseigné", async () => {
      // Appartement SANS loyer_reference : preremplirLoyerBail ne peut alors
      // rien préremplir, loyer_mensuel reste null.
      const sciSansLoyer = await scisService.create(userId, { nom: "SCI Sans Loyer", regimeFiscal: "IR", adresse: "1 rue de Test", codePostal: "75001", ville: "Paris" });
      const bienSansLoyer = await bienService.create(userId, {
        type: "immeuble",
        proprietaireType: "sci",
        sciId: sciSansLoyer.id,
        nom: "Immeuble Sans Loyer",
        adresse: "9 rue du Test",
        codePostal: "75001",
        ville: "Paris",
        typeHabitat: "collectif",
        regimeJuridique: "copropriete"
      });
      const appartementSansLoyer = await appartementsService.create({
        bienId: bienSansLoyer.id,
        numero: "9",
        type: "T1",
        nombrePiecesPrincipales: 3,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      const bail = await bauxService.create({
        appartementId: appartementSansLoyer.id,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        jourEcheance: 5
      });
      await expect(bauxService.activer(bail.id)).rejects.toThrow(/loyer mensuel/i);
    });

    it("génère le dépôt de garantie (si dû) et la première échéance de loyer à l'activation, toutes deux exigibles à date_debut", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "800.00",
        provisionsCharges: "50.00",
        // Un mois de loyer en principal : plafond légal d'un bail vide
        // (art. 22, lot A du 2026-12-11 ; 1600.00 avant ce contrôle).
        depotGarantie: "800.00",
        jourEcheance: 5
      });

      await bauxService.activer(bail.id);

      const lignesGenerees = await db.select().from(paiements).where(eq(paiements.bailId, bail.id));
      expect(lignesGenerees).toHaveLength(2);

      const depot = lignesGenerees.find((ligne) => ligne.type === "depot_garantie");
      expect(depot?.montant).toBe("800.00");
      // Exigible à date_debut (l'entrée réelle), jamais à la date
      // d'activation administrative — voir docs/data-dictionary.md.
      expect(depot?.dateEcheance).toBe("2026-08-01");
      expect(depot?.statut).toBe("impaye");

      const loyer = lignesGenerees.find((ligne) => ligne.type === "loyer");
      // date_debut tombe le 1er du mois : mois dû en entier, jour_echeance=5
      // n'a ici aucun effet (ni sur le montant, ni sur la date).
      expect(loyer?.montant).toBe(calculerMontantEcheanceEntree("800.00", "50.00", "2026-08-01"));
      expect(loyer?.montant).toBe("850.00");
      expect(loyer?.dateEcheance).toBe("2026-08-01");
      expect(loyer?.statut).toBe("impaye");
    });

    it("proratise la première échéance de loyer quand date_debut ne tombe pas le 1er du mois", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-20",
        loyerMensuel: "930.00",
        jourEcheance: 5
      });

      await bauxService.activer(bail.id);

      const [loyer] = await db
        .select()
        .from(paiements)
        .where(and(eq(paiements.bailId, bail.id), eq(paiements.type, "loyer")));
      // août = 31 jours, occupation du 20 au 31 inclus = 12 jours.
      // 930.00 / 31 * 12 jours = 360.00 exactement.
      expect(loyer?.montant).toBe(calculerMontantEcheanceEntree("930.00", null, "2026-08-20"));
      expect(loyer?.montant).toBe("360.00");
      expect(loyer?.dateEcheance).toBe("2026-08-20");
    });

    it("ne génère aucune ligne dépôt de garantie si depot_garantie est nul ou absent", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "800.00",
        jourEcheance: 5
      });

      await bauxService.activer(bail.id);

      const lignesGenerees = await db.select().from(paiements).where(eq(paiements.bailId, bail.id));
      expect(lignesGenerees).toHaveLength(1);
      expect(lignesGenerees[0]?.type).toBe("loyer");
    });

    // Trouvé par financial-logic-reviewer : loyerMensuel/depotGarantie
    // n'avaient pas le même @Transform(normaliserMontant) que
    // provisionsCharges — une saisie à virgule décimale (ex. formulaire
    // manuel) aurait échoué à @IsNumberString() pour ces deux champs
    // seulement. Reproduit le chemin réel (ValidationPipe), comme pour le
    // même bug déjà corrigé sur les DTO paiements (docs/error-log.md,
    // [2026-07-27]).
    it("normalise la virgule décimale sur loyer_mensuel/depot_garantie comme sur provisions_charges", async () => {
      const dto = plainToInstance(CreateBailDto, {
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "950,00",
        // Un mois de loyer (plafond légal d'un bail vide, lot A du
        // 2026-12-11 ; 1900,00 avant ce contrôle).
        depotGarantie: "950,00",
        provisionsCharges: "60,00",
        jourEcheance: 5
      });
      const erreurs = await validate(dto);
      expect(erreurs).toHaveLength(0);

      const bail = await bauxService.create(dto);
      expect(bail.loyerMensuel).toBe("950.00");
      expect(bail.depotGarantie).toBe("950.00");
      expect(bail.provisionsCharges).toBe("60.00");
    });
  });

  // Prorata à la résiliation (docs/data-dictionary.md, "Décision produit —
  // prorata à la résiliation").
  describe("prorata de la dernière échéance à la résiliation", () => {
    it("proratise l'échéance de loyer du mois de résiliation si elle n'est pas encore réglée", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "900.00",
        jourEcheance: 1
      });
      await bauxService.activer(bail.id);

      // Échéance du mois de résiliation, insérée directement (simule ce que
      // produirait le job planifié quotidien du Module 6, pas encore
      // implémenté) — impaye, comme au moment réel d'une résiliation.
      const [echeanceSeptembre] = await db
        .insert(paiements)
        .values({ bailId: bail.id, type: "loyer", montant: "900.00", dateEcheance: "2026-09-01" })
        .returning();
      if (!echeanceSeptembre) {
        throw new Error("Échec de l'insertion de l'échéance de test");
      }

      await bauxService.resilier(bail.id, { dateFin: "2026-09-15" });

      const [echeanceApresResiliation] = await db
        .select()
        .from(paiements)
        .where(eq(paiements.id, echeanceSeptembre.id));
      // Septembre = 30 jours, 15 jours occupés (1er au 15 inclus) : moitié du mois.
      expect(echeanceApresResiliation?.montant).toBe(calculerProrataOccupationPartielle("900.00", "2026-09-15"));
      expect(echeanceApresResiliation?.montant).toBe("450.00");
      expect(echeanceApresResiliation?.statut).toBe("impaye");
    });

    // Bug réel constaté en test manuel (frontend, BailActuelTab) : sans
    // date_resiliation, plusieurs baux résiliés sur le même appartement ne
    // pouvaient pas être départagés de façon fiable (date_fin peut coïncider
    // entre deux baux différents) — le mauvais bail résilié pouvait
    // s'afficher à la place de celui qu'on venait de résilier.
    it("pose date_resiliation une seule fois, au moment exact de la résiliation, jamais retouchée ensuite", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "900.00",
        jourEcheance: 1
      });
      await bauxService.activer(bail.id);

      const [avant] = await db.select().from(baux).where(eq(baux.id, bail.id));
      expect(avant?.dateResiliation).toBeNull();

      const avantResiliation = new Date();
      await bauxService.resilier(bail.id, { dateFin: "2026-09-15" });
      const apresResiliation = new Date();

      const [resilie] = await db.select().from(baux).where(eq(baux.id, bail.id));
      expect(resilie?.dateResiliation).not.toBeNull();
      const dateResiliation = resilie!.dateResiliation!.getTime();
      expect(dateResiliation).toBeGreaterThanOrEqual(avantResiliation.getTime());
      expect(dateResiliation).toBeLessThanOrEqual(apresResiliation.getTime());
    });

    it("deux baux résiliés successivement sur le même appartement ont des date_resiliation strictement ordonnées, même avec une date_fin identique", async () => {
      const premierBail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-01-01",
        loyerMensuel: "700.00",
        jourEcheance: 1
      });
      await bauxService.activer(premierBail.id);
      await bauxService.resilier(premierBail.id, { dateFin: "2026-07-15" });

      const secondBail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-07-01",
        loyerMensuel: "750.00",
        jourEcheance: 1
      });
      await bauxService.activer(secondBail.id);
      // Même date_fin que le premier bail (une simple coïncidence de
      // calendrier, ex. deux préavis calés sur la même échéance) : seule
      // date_resiliation permet de les départager de façon fiable.
      await bauxService.resilier(secondBail.id, { dateFin: "2026-07-15" });

      const [premier] = await db.select().from(baux).where(eq(baux.id, premierBail.id));
      const [second] = await db.select().from(baux).where(eq(baux.id, secondBail.id));
      expect(premier?.dateFin).toBe(second?.dateFin);
      expect(second!.dateResiliation!.getTime()).toBeGreaterThan(premier!.dateResiliation!.getTime());
    });

    // Scénario découvreur du correctif "entrée + Cas B simplifié" : un bail
    // signé mi-mois, activé administrativement bien plus tard (sans effet
    // sur aucun calcul — date_activation n'entre plus dans le prorata,
    // voir docs/data-dictionary.md), puis résilié encore plus tard, dans un
    // troisième mois différent. Vérifie que l'entrée (Cas A, proratisée sur
    // date_debut) et la résiliation (Cas B, depuis le 1er du mois) sont
    // toutes deux correctement facturées, que le mois intermédiaire (jamais
    // couvert, job Module 6 pas implémenté) reste un trou assumé et non une
    // ligne erronée, et qu'aucun mois n'est facturé deux fois.
    it("bail signé mi-mois, activé plusieurs mois après, résilié encore plus tard : entrée et résiliation correctement facturées, aucun double comptage", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-06-15",
        loyerMensuel: "900.00",
        jourEcheance: 5
      });

      // Activation "aujourd'hui" (quelle que soit la date réelle
      // d'exécution du test) : administrativement plusieurs semaines après
      // date_debut, sans aucun effet sur le calcul qui suit.
      await bauxService.activer(bail.id);

      const [echeanceJuin] = await db
        .select()
        .from(paiements)
        .where(and(eq(paiements.bailId, bail.id), eq(paiements.type, "loyer")));
      // juin = 30 jours, occupation du 15 au 30 inclus = 16 jours.
      // 900.00 / 30 * 16 jours = 480.00 exactement.
      expect(echeanceJuin?.dateEcheance).toBe("2026-06-15");
      expect(echeanceJuin?.montant).toBe("480.00");

      // Résiliation en août : un troisième mois, différent de juin (entrée)
      // ET de juillet (trou intermédiaire jamais facturé, hors périmètre).
      await bauxService.resilier(bail.id, { dateFin: "2026-08-10" });

      const toutesLesLignes = await db.select().from(paiements).where(eq(paiements.bailId, bail.id));

      // Juin (entrée) reste inchangé, jamais retouché par la résiliation.
      const ligneJuinApres = toutesLesLignes.find((ligne) => ligne.id === echeanceJuin?.id);
      expect(ligneJuinApres?.montant).toBe("480.00");
      expect(ligneJuinApres?.dateEcheance).toBe("2026-06-15");

      // Juillet : aucune ligne — trou intermédiaire assumé, pas une erreur.
      const lignesJuillet = toutesLesLignes.filter((ligne) => ligne.dateEcheance.slice(0, 7) === "2026-07");
      expect(lignesJuillet).toHaveLength(0);

      // Août (résiliation, Cas B) facturé depuis son 1er jour — jamais
      // depuis la date d'activation administrative, qui n'intervient plus
      // dans ce calcul : 10 jours occupés sur 31.
      // 900.00 / 31 * 10 jours = 290.32 (tronqué).
      const ligneAout = toutesLesLignes.find((ligne) => ligne.dateEcheance.slice(0, 7) === "2026-08");
      expect(ligneAout).toBeDefined();
      expect(ligneAout?.montant).toBe(calculerProrataOccupationPartielle("900.00", "2026-08-10"));
      expect(ligneAout?.montant).toBe("290.32");
      expect(ligneAout?.statut).toBe("impaye");

      // Exactement deux lignes au total : entrée (juin) + résiliation
      // (août) — aucun double comptage.
      expect(toutesLesLignes).toHaveLength(2);
    });

    it("ne touche pas à l'échéance du mois de résiliation si elle est déjà réglée intégralement", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "900.00",
        jourEcheance: 1
      });
      await bauxService.activer(bail.id);

      const [echeanceSeptembre] = await db
        .insert(paiements)
        .values({
          bailId: bail.id,
          type: "loyer",
          montant: "900.00",
          statut: "paye",
          dateEcheance: "2026-09-01"
        })
        .returning();
      if (!echeanceSeptembre) {
        throw new Error("Échec de l'insertion de l'échéance de test");
      }

      await bauxService.resilier(bail.id, { dateFin: "2026-09-15" });

      const [echeanceApresResiliation] = await db
        .select()
        .from(paiements)
        .where(eq(paiements.id, echeanceSeptembre.id));
      // Trop-perçu non traité automatiquement (docs/backlog.md, dette
      // technique) : le montant réglé n'est jamais rétroactivement réduit.
      expect(echeanceApresResiliation?.montant).toBe("900.00");
      expect(echeanceApresResiliation?.statut).toBe("paye");
    });

    // Les deux scénarios de trop-perçu documentés (docs/backlog.md,
    // Financier #1) : signalé dans la réponse de resilier(), jamais créé
    // automatiquement en `remboursements` (décision D3, docs/data-
    // dictionary.md) — la création reste un acte humain explicite.
    it("signale un trop-perçu quand l'échéance du mois de résiliation était déjà réglée intégralement", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "900.00",
        jourEcheance: 1
      });
      await bauxService.activer(bail.id);

      const [echeanceSeptembre] = await db
        .insert(paiements)
        .values({
          bailId: bail.id,
          type: "loyer",
          montant: "900.00",
          statut: "paye",
          dateEcheance: "2026-09-01"
        })
        .returning();
      if (!echeanceSeptembre) {
        throw new Error("Échec de l'insertion de l'échéance de test");
      }
      await db.insert(versements).values({
        paiementId: echeanceSeptembre.id,
        montant: "900.00",
        dateVersement: "2026-09-05",
        mode: "virement"
      });

      const resultat = await bauxService.resilier(bail.id, { dateFin: "2026-09-15" });

      // Septembre = 30 jours, 15 jours occupés : 900/30*15 = 450 vraiment
      // dus, mais 900 déjà reçus -> 450 de trop-perçu.
      expect(resultat.tropPercu).toEqual({ paiementId: echeanceSeptembre.id, montant: "450.00" });

      // Le montant stocké reste inchangé (échéance "paye", jamais touchée
      // automatiquement — comportement inchangé, voir test précédent).
      const [echeanceApresResiliation] = await db
        .select()
        .from(paiements)
        .where(eq(paiements.id, echeanceSeptembre.id));
      expect(echeanceApresResiliation?.montant).toBe("900.00");
      expect(echeanceApresResiliation?.statut).toBe("paye");
    });

    it("signale un trop-perçu quand un versement partiel dépasse le nouveau montant proratisé", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "900.00",
        jourEcheance: 1
      });
      await bauxService.activer(bail.id);

      const [echeanceSeptembre] = await db
        .insert(paiements)
        .values({
          bailId: bail.id,
          type: "loyer",
          montant: "900.00",
          statut: "partiel",
          dateEcheance: "2026-09-01"
        })
        .returning();
      if (!echeanceSeptembre) {
        throw new Error("Échec de l'insertion de l'échéance de test");
      }
      // 700 € versés : moins que les 900 pleins, mais plus que les 450
      // vraiment dus après le prorata de résiliation.
      await db.insert(versements).values({
        paiementId: echeanceSeptembre.id,
        montant: "700.00",
        dateVersement: "2026-09-05",
        mode: "virement"
      });

      const resultat = await bauxService.resilier(bail.id, { dateFin: "2026-09-15" });

      expect(resultat.tropPercu).toEqual({ paiementId: echeanceSeptembre.id, montant: "250.00" });

      // Cette échéance N'ÉTAIT PAS "paye" avant résiliation (elle était
      // "partiel") : le montant est bien reproratisé à 450, et le statut
      // recalculé passe à "paye" (700 reçus >= 450 dus).
      const [echeanceApresResiliation] = await db
        .select()
        .from(paiements)
        .where(eq(paiements.id, echeanceSeptembre.id));
      expect(echeanceApresResiliation?.montant).toBe("450.00");
      expect(echeanceApresResiliation?.statut).toBe("paye");
    });

    // Cas B (docs/data-dictionary.md) : même très longtemps après
    // l'activation (aucun job Module 6 pour générer les mois
    // intermédiaires), le mois de la résiliation elle-même ne doit jamais
    // rester sans ligne de paiement — même si la période inoccupée-mais-
    // non-facturée entre l'activation et ce mois-là reste un vrai trou
    // (hors périmètre : backfill de plusieurs mois, jamais demandé ici).
    it("génère l'échéance manquante du mois de résiliation même après un long délai sans échéance intermédiaire", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2024-08-01",
        loyerMensuel: "900.00",
        jourEcheance: 1
      });
      await bauxService.activer(bail.id);

      // Résiliation longtemps après l'activation, à une date passée (une
      // date de fin future est refusée depuis le 2026-11-13, voir
      // refusDateFinResiliation) : aucune échéance n'a été générée pour ce
      // mois-là (le job mensuel ne tourne pas dans ce test), mais le mois
      // de dateFin lui-même doit être facturé.
      await bauxService.resilier(bail.id, { dateFin: "2025-01-15" });

      const toutesLesLignes = await db.select().from(paiements).where(eq(paiements.bailId, bail.id));
      const lignesJanvier2025 = toutesLesLignes.filter(
        (ligne) => ligne.dateEcheance >= "2025-01-01" && ligne.dateEcheance < "2025-02-01"
      );
      expect(lignesJanvier2025).toHaveLength(1);
      // Le Cas B facture toujours depuis le 1er jour du mois de dateFin.
      // Janvier = 31 jours, 15 jours occupés (1er au 15 inclus).
      expect(lignesJanvier2025[0]?.montant).toBe(calculerProrataOccupationPartielle("900.00", "2025-01-15"));
      expect(lignesJanvier2025[0]?.montant).toBe("435.48");
      expect(lignesJanvier2025[0]?.statut).toBe("impaye");
    });

    it("rejette explicitement une résiliation dont dateFin précède dateDebut, sans rien modifier", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-15",
        loyerMensuel: "900.00",
        jourEcheance: 1
      });
      await bauxService.activer(bail.id);

      // dateFin antérieure à dateDebut (date_activation, purement
      // administrative, n'entre jamais dans cette comparaison — voir
      // activer() : ici elle serait "aujourd'hui", largement postérieure
      // aux deux, ce qui ne doit avoir aucune incidence).
      await expect(bauxService.resilier(bail.id, { dateFin: "2026-08-01" })).rejects.toThrow(
        /date de fin ne peut pas précéder/i
      );

      // Rien n'a été modifié : le bail reste actif, jamais passé à "résilié".
      const bailInchange = await bauxService.findById(bail.id);
      expect(bailInchange?.statut).toBe("actif");
      expect(bailInchange?.dateFin).toBeNull();

      // Et l'appartement reste "loué", jamais repassé à un autre statut.
      const [appartementInchange] = await db
        .select()
        .from(appartements)
        .where(eq(appartements.id, appartementId));
      expect(appartementInchange?.statut).toBe("loue");
    });

    it("accepte une résiliation dont dateFin est exactement dateDebut (un seul jour occupé), avec le bon montant", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-15",
        loyerMensuel: "900.00",
        jourEcheance: 1
      });
      await bauxService.activer(bail.id);

      const bailResilie = await bauxService.resilier(bail.id, { dateFin: "2026-08-15" });
      expect(bailResilie.statut).toBe("resilie");
      expect(bailResilie.dateFin).toBe("2026-08-15");

      // Un seul jour réellement occupé (le 15 août, dateDebut = dateFin) :
      // 900.00 / 31 jours * 1 jour = 29.03 (tronqué) — pas une seconde
      // proratisation de l'échéance d'entrée déjà partielle (bug corrigé
      // par ce même correctif, voir le commentaire dans resilier()).
      const [echeanceAout] = await db
        .select()
        .from(paiements)
        .where(and(eq(paiements.bailId, bail.id), eq(paiements.type, "loyer")));
      expect(echeanceAout?.dateEcheance).toBe("2026-08-15");
      expect(echeanceAout?.montant).toBe(calculerProrataOccupationPartielle("900.00", "2026-08-15", "2026-08-15"));
      expect(echeanceAout?.montant).toBe("29.03");

      // Une seule ligne au total : l'échéance d'entrée (Cas A) mise à jour
      // sur place, jamais une seconde ligne créée pour le même mois.
      const toutesLesLignes = await db.select().from(paiements).where(eq(paiements.bailId, bail.id));
      expect(toutesLesLignes).toHaveLength(1);
    });
  });
});
