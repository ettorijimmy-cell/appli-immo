import { randomUUID } from "crypto";
import { rm } from "fs/promises";
import os from "os";
import path from "path";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { createDbClient, DEFAULT_DEV_DATABASE_URL, organisations, remboursements, utilisateurs, type Database } from "db";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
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
import { PaiementsModule } from "../paiements/paiements.module";
import { PaiementsService } from "../paiements/paiements.service";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";
import { RemboursementsModule } from "./remboursements.module";
import { RemboursementsService } from "./remboursements.service";

function fichierTest(contenu: string, nom = "devis-peinture.pdf"): Express.Multer.File {
  return {
    originalname: nom,
    mimetype: "application/pdf",
    buffer: Buffer.from(contenu, "utf8"),
    size: Buffer.byteLength(contenu, "utf8")
  } as Express.Multer.File;
}

// Vérifie les décisions de conception "versements & remboursements"
// (docs/data-dictionary.md) : un remboursement est toujours un acte
// humain explicite (jamais créé automatiquement), plusieurs remboursements
// partiels sont autorisés sur un même paiement d'origine tant que leur
// somme ne dépasse jamais le montant réellement reçu (rejet strict, sans
// exception).
describe("Remboursements — validations D3/D4 (intégration Postgres réelle)", () => {
  const storageDirTest = path.join(os.tmpdir(), `appli-immo-test-remboursements-${randomUUID()}`);
  process.env["DOCUMENTS_STORAGE_DIR"] = storageDirTest;

  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let bauxService: BauxService;
  let paiementsService: PaiementsService;
  let versementsService: VersementsService;
  let remboursementsService: RemboursementsService;
  let requestContextService: RequestContextService;
  let db: Database;
  let userId: string;
  let organisationId: string;
  let bailId: string;
  let depotGarantiePaiementId: string;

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
        RemboursementsModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    scisService = moduleRef.get(ScisService);
    bienService = moduleRef.get(BienService);
    appartementsService = moduleRef.get(AppartementsService);
    bauxService = moduleRef.get(BauxService);
    paiementsService = moduleRef.get(PaiementsService);
    versementsService = moduleRef.get(VersementsService);
    remboursementsService = moduleRef.get(RemboursementsService);
    requestContextService = moduleRef.get(RequestContextService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Remboursements Intégration" })
      .returning();
    if (!organisation) {
      throw new Error("Échec de l'insertion de l'organisation de test");
    }

    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `remboursements-integration-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Remboursements",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) {
      throw new Error("Échec de l'insertion de l'utilisateur de test");
    }
    userId = user.id;
    organisationId = organisation.id;

    const sci = await scisService.create(user.id, { nom: "SCI Remboursements Test", regimeFiscal: "IR", adresse: "1 rue de Test", codePostal: "75001", ville: "Paris" });
    const bien = await bienService.create(user.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Remboursements Test",
      adresse: "1 rue des Remboursements",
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
    const bail = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2026-01-01",
      // Loyer porté à 1000.00 (800.00 avant) : dépôt de 1000.00 dans le
      // plafond légal d'un bail vide (art. 22, lot A du 2026-12-11).
      loyerMensuel: "1000.00",
      depotGarantie: "1000.00",
      jourEcheance: 5
    });
    await bauxService.activer(bail.id);
    bailId = bail.id;

    // activer() a généré le paiement type=depot_garantie et la première
    // échéance de loyer. On isole le dépôt de garantie et on simule son
    // versement intégral par le locataire.
    const tousLesPaiements = await paiementsService.findAll(bailId);
    const depotGarantiePaiement = tousLesPaiements.find((p) => p.type === "depot_garantie");
    if (!depotGarantiePaiement) {
      throw new Error("Paiement dépôt de garantie introuvable après activation");
    }
    depotGarantiePaiementId = depotGarantiePaiement.id;
    await versementsService.ajouter({
      paiementId: depotGarantiePaiementId,
      montant: "1000.00",
      mode: "virement",
      dateVersement: "2026-01-01"
    });
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
    await rm(storageDirTest, { recursive: true, force: true });
  });

  it("rejette un bailId inexistant avant toute écriture de pièce jointe (pas de blob orphelin)", async () => {
    await expect(
      remboursementsService.create(
        {
          bailId: randomUUID(),
          type: "depot_garantie",
          montantOrigine: "1000.00",
          montantRembourse: "750.00",
          dateRemboursement: "2026-07-15",
          mode: "virement",
          motifRetenue: "degradation_locative"
        },
        fichierTest("ne doit jamais être écrit")
      )
    ).rejects.toThrow(NotFoundException);
  });

  it("crée un remboursement du dépôt de garantie intégral, avec commentaire", async () => {
    const remboursement = await remboursementsService.create({
      bailId,
      paiementId: depotGarantiePaiementId,
      type: "depot_garantie",
      montantOrigine: "1000.00",
      montantRembourse: "1000.00",
      commentaire: "Restitution intégrale, aucune dégradation constatée",
      dateRemboursement: "2026-07-15",
      mode: "virement"
    });

    expect(remboursement.type).toBe("depot_garantie");
    expect(remboursement.montantRembourse).toBe("1000.00");
    expect(remboursement.commentaire).toBe("Restitution intégrale, aucune dégradation constatée");
  });

  it("autorise plusieurs remboursements partiels successifs tant que leur somme ne dépasse pas le montant reçu", async () => {
    // Tout remboursement partiel d'un dépôt de garantie est une retenue au
    // sens de la loi (montant_rembourse < montant_origine) : motif +
    // justificatif requis sur les deux, comme sur un seul remboursement
    // partiel.
    await remboursementsService.create(
      {
        bailId,
        paiementId: depotGarantiePaiementId,
        type: "depot_garantie",
        montantOrigine: "1000.00",
        montantRembourse: "600.00",
        dateRemboursement: "2026-07-15",
        mode: "virement",
        motifRetenue: "degradation_locative"
      },
      fichierTest("devis peinture")
    );

    // Second remboursement plus tard (ex. après résolution d'un litige sur
    // le solde) : 600 + 400 = 1000, exactement le montant reçu.
    const second = await remboursementsService.create(
      {
        bailId,
        paiementId: depotGarantiePaiementId,
        type: "depot_garantie",
        montantOrigine: "1000.00",
        montantRembourse: "400.00",
        commentaire: "Solde après retenue négociée",
        dateRemboursement: "2026-08-01",
        mode: "virement",
        motifRetenue: "charges_impayees"
      },
      fichierTest("décompte de charges")
    );

    expect(second.montantRembourse).toBe("400.00");

    const tous = await remboursementsService.findAll(bailId);
    expect(tous).toHaveLength(2);
  });

  it("rejette explicitement un remboursement qui dépasserait le montant réellement reçu, rejet strict sans exception", async () => {
    await remboursementsService.create(
      {
        bailId,
        paiementId: depotGarantiePaiementId,
        type: "depot_garantie",
        montantOrigine: "1000.00",
        montantRembourse: "700.00",
        dateRemboursement: "2026-07-15",
        mode: "virement",
        motifRetenue: "loyers_impayes"
      },
      fichierTest("décompte loyers impayés")
    );

    // 700 + 400 = 1100 > 1000 reçus : rejeté, même si l'écart est faible.
    await expect(
      remboursementsService.create({
        bailId,
        paiementId: depotGarantiePaiementId,
        type: "depot_garantie",
        montantOrigine: "1000.00",
        montantRembourse: "400.00",
        dateRemboursement: "2026-08-01",
        mode: "virement"
      })
    ).rejects.toThrow(ConflictException);

    // Rien n'a été créé pour la tentative rejetée.
    const tous = await remboursementsService.findAll(bailId);
    expect(tous).toHaveLength(1);
  });

  it("retenue sur dégradations : montant_rembourse peut différer de montant_origine, avec motif structuré et pièce justificative chiffrée", async () => {
    const remboursement = await remboursementsService.create(
      {
        bailId,
        paiementId: depotGarantiePaiementId,
        type: "depot_garantie",
        montantOrigine: "1000.00",
        montantRembourse: "750.00",
        commentaire: "Retenue de 250 € : peinture à refaire (état des lieux de sortie)",
        dateRemboursement: "2026-07-15",
        mode: "virement",
        motifRetenue: "degradation_locative"
      },
      fichierTest("devis peinture 250 euros")
    );

    expect(remboursement.montantOrigine).toBe("1000.00");
    expect(remboursement.montantRembourse).toBe("750.00");
    expect(remboursement.commentaire).toContain("Retenue");
    expect(remboursement.motifRetenue).toBe("degradation_locative");
    expect(remboursement.pieceJustificativeNomFichier).toBe("devis-peinture.pdf");
    expect(remboursement.pieceJustificativeMimeType).toBe("application/pdf");
    // pieceJustificativeChemin ne doit jamais apparaître dans la projection
    // exposée à l'API — même règle que documents.cheminStockage.
    expect(remboursement).not.toHaveProperty("pieceJustificativeChemin");

    const { contenu, nomFichier } = await remboursementsService.telechargerPieceJustificative(remboursement.id);
    expect(contenu.toString("utf8")).toBe("devis peinture 250 euros");
    expect(nomFichier).toBe("devis-peinture.pdf");
  });

  it("rejette une retenue sans motif ou sans pièce jointe (les deux sont requis ensemble)", async () => {
    await expect(
      remboursementsService.create({
        bailId,
        paiementId: depotGarantiePaiementId,
        type: "depot_garantie",
        montantOrigine: "1000.00",
        montantRembourse: "750.00",
        dateRemboursement: "2026-07-15",
        mode: "virement"
        // ni motifRetenue ni fichier alors que 750 < 1000 : retenue réelle non justifiée.
      })
    ).rejects.toThrow(BadRequestException);

    await expect(
      remboursementsService.create(
        {
          bailId,
          paiementId: depotGarantiePaiementId,
          type: "depot_garantie",
          montantOrigine: "1000.00",
          montantRembourse: "750.00",
          dateRemboursement: "2026-07-15",
          mode: "virement",
          motifRetenue: "degradation_locative"
          // motif fourni mais pas de fichier.
        }
        // pas de fichier
      )
    ).rejects.toThrow(BadRequestException);

    const tous = await remboursementsService.findAll(bailId);
    expect(tous).toHaveLength(0);
  });

  it("rejette un motif de retenue fourni hors retenue réelle (remboursement intégral)", async () => {
    await expect(
      remboursementsService.create(
        {
          bailId,
          paiementId: depotGarantiePaiementId,
          type: "depot_garantie",
          montantOrigine: "1000.00",
          montantRembourse: "1000.00",
          dateRemboursement: "2026-07-15",
          mode: "virement",
          motifRetenue: "autre"
        },
        fichierTest("justificatif superflu")
      )
    ).rejects.toThrow(BadRequestException);
  });

  it("un remboursement archivé n'entre plus dans le calcul de la somme déjà remboursée", async () => {
    const premier = await remboursementsService.create({
      bailId,
      paiementId: depotGarantiePaiementId,
      type: "depot_garantie",
      montantOrigine: "1000.00",
      montantRembourse: "1000.00",
      dateRemboursement: "2026-07-15",
      mode: "virement"
    });

    // Erreur de saisie détectée après coup : le remboursement est archivé
    // (jamais supprimé physiquement).
    const archive = await remboursementsService.archive(premier.id);
    expect(archive.archivedAt).not.toBeNull();

    // Un nouveau remboursement complet redevient possible : l'ancien,
    // archivé, ne compte plus dans la somme.
    const corrige = await remboursementsService.create({
      bailId,
      paiementId: depotGarantiePaiementId,
      type: "depot_garantie",
      montantOrigine: "1000.00",
      montantRembourse: "1000.00",
      dateRemboursement: "2026-07-16",
      mode: "virement"
    });
    expect(corrige.montantRembourse).toBe("1000.00");
  });

  it("trop-perçu (type distinct) : même validation, appliquée à un paiement de loyer plutôt qu'un dépôt", async () => {
    const paiementLoyer = await paiementsService.create({
      bailId,
      type: "loyer",
      montant: "500.00",
      dateEcheance: "2026-06-05"
    });
    // Trop-perçu de 300 € (800 € versés pour 500 € dus, par exemple après
    // une proration de résiliation réduisant le montant dû après coup).
    await versementsService.ajouter({
      paiementId: paiementLoyer.id,
      montant: "800.00",
      mode: "virement",
      dateVersement: "2026-06-05"
    });

    const remboursement = await remboursementsService.create({
      bailId,
      paiementId: paiementLoyer.id,
      type: "trop_percu",
      montantOrigine: "300.00",
      montantRembourse: "300.00",
      dateRemboursement: "2026-07-01",
      mode: "virement"
    });
    expect(remboursement.type).toBe("trop_percu");

    // Rejeté : la validation porte sur le montant réellement reçu SUR CE
    // PAIEMENT (800 €), pas sur montant_origine — tenter de rembourser
    // au-delà de 800 € au total est refusé.
    await expect(
      remboursementsService.create({
        bailId,
        paiementId: paiementLoyer.id,
        type: "trop_percu",
        montantOrigine: "300.00",
        montantRembourse: "600.00",
        dateRemboursement: "2026-07-02",
        mode: "virement"
      })
    ).rejects.toThrow(ConflictException);
  });

  // Sous-commit 4b (chantier scoping multi-organisation, 2026-09-18) :
  // RemboursementsService.findAll() ne filtrait jusqu'ici jamais par
  // organisation. remboursements n'a pas de colonne organisationId directe
  // — le scoping passe par une triple jointure remboursements -> baux ->
  // appartements -> bien (bien.organisationId).
  it("RemboursementsService.findAll scope par organisation — un remboursement d'une autre organisation n'apparaît pas", async () => {
    const [autreOrganisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Autre Organisation Remboursements" })
      .returning();
    if (!autreOrganisation) {
      throw new Error("Échec de l'insertion de l'autre organisation de test");
    }
    const [autreUser] = await db
      .insert(utilisateurs)
      .values({
        organisationId: autreOrganisation.id,
        email: `autre-org-remboursements-${randomUUID()}@example.com`,
        nom: "Autre",
        prenom: "OrgRemboursements",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!autreUser) {
      throw new Error("Échec de l'insertion de l'autre utilisateur de test");
    }

    const autreSci = await scisService.create(autreUser.id, {
      nom: "Autre SCI Remboursements",
      regimeFiscal: "IR",
      adresse: "2 rue de Test",
      codePostal: "75002",
      ville: "Paris"
    });
    const autreBien = await bienService.create(autreUser.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: autreSci.id,
      nom: "Autre Immeuble Remboursements",
      adresse: "2 rue des Remboursements",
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
    // 1000 € reçus sur ce bail : un remboursement sans échéance liée est
    // plafonné au total reçu sur le bail (décision 3 du 2026-12-14).
    const autreDepot = await paiementsService.create({
      bailId: autreBail.id,
      type: "depot_garantie",
      montant: "1000.00",
      dateEcheance: "2026-08-01"
    });
    await versementsService.ajouter({
      paiementId: autreDepot.id,
      montant: "1000.00",
      mode: "virement",
      dateVersement: "2026-08-01"
    });
    const remboursementOrgB = await remboursementsService.create({
      bailId: autreBail.id,
      type: "depot_garantie",
      montantOrigine: "1000.00",
      montantRembourse: "1000.00",
      dateRemboursement: "2026-07-15",
      mode: "virement"
    });

    const remboursementOrgA = await remboursementsService.create({
      bailId,
      paiementId: depotGarantiePaiementId,
      type: "depot_garantie",
      montantOrigine: "1000.00",
      montantRembourse: "1000.00",
      dateRemboursement: "2026-07-15",
      mode: "virement"
    });

    const listeOrgA = await requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, () =>
      remboursementsService.findAll()
    );
    expect(listeOrgA.map((r) => r.id)).toContain(remboursementOrgA.id);
    expect(listeOrgA.map((r) => r.id)).not.toContain(remboursementOrgB.id);

    const listeOrgB = await requestContextService.executerAvecContexte(
      { utilisateurId: autreUser.id, organisationId: autreOrganisation.id },
      () => remboursementsService.findAll()
    );
    expect(listeOrgB.map((r) => r.id)).toContain(remboursementOrgB.id);
    expect(listeOrgB.map((r) => r.id)).not.toContain(remboursementOrgA.id);

    // Combinaison bailId + organisation (AND) : sous le contexte de
    // l'organisation A, filtrer par le bail de l'organisation B doit
    // renvoyer une liste vide.
    const listeOrgAAvecFiltreAutreBail = await requestContextService.executerAvecContexte(
      { utilisateurId: userId, organisationId },
      () => remboursementsService.findAll(autreBail.id)
    );
    expect(listeOrgAAvecFiltreAutreBail).toHaveLength(0);
    const listeOrgAAvecFiltrePropreBail = await requestContextService.executerAvecContexte(
      { utilisateurId: userId, organisationId },
      () => remboursementsService.findAll(bailId)
    );
    expect(listeOrgAAvecFiltrePropreBail.map((r) => r.id)).toEqual([remboursementOrgA.id]);
  });

  // Correctif (signalé sans être corrigé à la Priorité E3, chantier
  // scoping multi-organisation, 2026-09-22) : dto.paiementId n'était
  // vérifié que pour son appartenance à l'organisation appelante, jamais
  // pour son appartenance au bail désigné par dto.bailId. Un paiementId
  // d'un autre bail de la MÊME organisation passait la vérification et le
  // plafond de remboursement (montant réellement reçu) était alors calculé
  // sur les versements de ce paiement étranger plutôt que sur ceux du bail
  // réellement remboursé.
  describe("cohérence bailId/paiementId", () => {
    it("rejette un paiementId d'un autre bail de la même organisation (BadRequestException, pas NotFoundException), sans créer de remboursement ni calculer de plafond sur ce paiement", async () => {
      // Second bail de la MÊME organisation, avec son propre paiement de
      // dépôt de garantie versé à un montant délibérément différent
      // (2000 €, contre 1000 € pour le premier bail) : si le plafond était
      // par erreur calculé sur ce paiement étranger, un remboursement de
      // 1500 € (> 1000 € reçus sur le bon paiement, mais < 2000 € reçus
      // sur le mauvais) serait accepté à tort. La preuve porte sur le
      // rejet total de la tentative, pas seulement sur un plafond correct.
      const bien2 = await bienService.create(userId, {
        type: "immeuble",
        proprietaireType: "personne_physique",
        nomProprietaire: "Propriétaire Test",
        nom: "Second Immeuble Remboursements Test",
        adresse: "3 rue des Remboursements",
        codePostal: "75001",
        ville: "Paris",
        typeHabitat: "collectif",
        regimeJuridique: "copropriete"
      });
      const appartement2 = await appartementsService.create({
        bienId: bien2.id,
        numero: "2",
        type: "T2",
        nombrePiecesPrincipales: 3,
        modeChauffage: "individuel",
        modeEauChaude: "individuel",
        loyerReference: "800.00"
      });
      const bail2 = await bauxService.create({
        appartementId: appartement2.id,
        typeBail: "vide",
        dateDebut: "2026-02-01",
        // Loyer porté à 2000.00 (800.00 avant) : dans le plafond légal
        // (art. 22, lot A du 2026-12-11).
        loyerMensuel: "2000.00",
        depotGarantie: "2000.00",
        jourEcheance: 5
      });
      await bauxService.activer(bail2.id);
      const paiementsBail2 = await paiementsService.findAll(bail2.id);
      const depotGarantieBail2 = paiementsBail2.find((p) => p.type === "depot_garantie");
      if (!depotGarantieBail2) {
        throw new Error("Paiement dépôt de garantie du second bail introuvable après activation");
      }
      await versementsService.ajouter({
        paiementId: depotGarantieBail2.id,
        montant: "2000.00",
        mode: "virement",
        dateVersement: "2026-02-01"
      });

      await expect(
        remboursementsService.create({
          bailId, // premier bail (dépôt reçu : 1000.00)
          paiementId: depotGarantieBail2.id, // paiement du second bail (dépôt reçu : 2000.00)
          type: "depot_garantie",
          montantOrigine: "1000.00",
          montantRembourse: "1500.00",
          dateRemboursement: "2026-07-15",
          mode: "virement"
        })
      ).rejects.toThrow(BadRequestException);

      const tousBail1 = await remboursementsService.findAll(bailId);
      expect(tousBail1).toHaveLength(0);
      const tousBail2 = await remboursementsService.findAll(bail2.id);
      expect(tousBail2).toHaveLength(0);
    });

    it("cas normal : paiementId omis, réussit sans vérification de cohérence", async () => {
      const remboursement = await remboursementsService.create({
        bailId,
        type: "depot_garantie",
        montantOrigine: "1000.00",
        montantRembourse: "1000.00",
        dateRemboursement: "2026-07-15",
        mode: "virement"
      });
      expect(remboursement.paiementId).toBeNull();
    });

    it("cas normal : paiementId correspondant bien au bailId, réussit inchangé", async () => {
      const remboursement = await remboursementsService.create({
        bailId,
        paiementId: depotGarantiePaiementId,
        type: "depot_garantie",
        montantOrigine: "1000.00",
        montantRembourse: "1000.00",
        dateRemboursement: "2026-07-15",
        mode: "virement"
      });
      expect(remboursement.paiementId).toBe(depotGarantiePaiementId);
    });
  });

  // Décision 3 du 2026-12-14 (défaut D3 de l'audit) : un remboursement
  // saisi sans échéance liée est plafonné à « total reçu sur le bail −
  // total déjà remboursé sur le bail » (actifs seulement). Ici, le bail a
  // reçu 1000 € (dépôt de garantie, beforeEach).
  describe("plafond d'un remboursement sans échéance liée", () => {
    const MESSAGE_PLAFOND_BAIL = /^Le total des remboursements de ce bail ne peut pas dépasser le total réellement reçu sur le bail/;

    function sansEcheance(montantRembourse: string) {
      return remboursementsService.create({
        bailId,
        type: "trop_percu",
        montantOrigine: montantRembourse,
        montantRembourse,
        dateRemboursement: "2026-07-01",
        mode: "virement"
      });
    }

    async function remboursementsDuBail() {
      return db.select({ id: remboursements.id }).from(remboursements).where(eq(remboursements.bailId, bailId));
    }

    it("refuse au-delà du total reçu sur le bail (409, montants dans le message), sans rien écrire", async () => {
      const appel = sansEcheance("1000.01");
      await expect(appel).rejects.toThrow(ConflictException);
      await expect(appel).rejects.toThrow(
        "Le total des remboursements de ce bail ne peut pas dépasser le total réellement reçu sur le bail (reçu : 1 000,00 € ; déjà remboursé : 0,00 €)."
      );
      expect(await remboursementsDuBail()).toEqual([]);
    });

    it("accepte exactement le total reçu, puis refuse le moindre centime de plus", async () => {
      await sansEcheance("1000.00");
      await expect(sansEcheance("0.01")).rejects.toThrow(MESSAGE_PLAFOND_BAIL);
      expect(await remboursementsDuBail()).toHaveLength(1);
    });

    it("compte les remboursements déjà liés à une échéance du même bail", async () => {
      await remboursementsService.create({
        bailId,
        paiementId: depotGarantiePaiementId,
        type: "depot_garantie",
        montantOrigine: "1000.00",
        montantRembourse: "1000.00",
        dateRemboursement: "2026-07-15",
        mode: "virement"
      });
      await expect(sansEcheance("0.01")).rejects.toThrow(
        "(reçu : 1 000,00 € ; déjà remboursé : 1 000,00 €)"
      );
    });

    it("compte les versements de toutes les échéances du bail, pas ceux d'un versement annulé", async () => {
      const loyer = await paiementsService.create({ bailId, type: "loyer", montant: "500.00", dateEcheance: "2026-06-05" });
      await versementsService.ajouter({ paiementId: loyer.id, montant: "500.00", mode: "virement", dateVersement: "2026-06-05" });
      const annule = await versementsService.ajouter({
        paiementId: loyer.id,
        montant: "200.00",
        mode: "virement",
        dateVersement: "2026-06-06"
      });
      await versementsService.annuler(annule.id);
      // Reçu : 1000 (dépôt) + 500 (loyer) ; le versement annulé de 200 € ne compte pas.
      await sansEcheance("1500.00");
      await expect(sansEcheance("0.01")).rejects.toThrow("(reçu : 1 500,00 € ; déjà remboursé : 1 500,00 €)");
    });

    it("un remboursement archivé ne compte plus dans le déjà remboursé", async () => {
      const premier = await sansEcheance("1000.00");
      await remboursementsService.archive(premier.id);
      const second = await sansEcheance("1000.00");
      expect(second.montantRembourse).toBe("1000.00");
    });

    // Décision 16 du 2026-12-17 : un remboursement lié à une échéance est
    // contrôlé sur son échéance ET sur le total du bail.
    it("remboursement lié : dans le plafond de son échéance mais au-delà du total du bail → 409, rien écrit", async () => {
      const loyer = await paiementsService.create({ bailId, type: "loyer", montant: "500.00", dateEcheance: "2026-06-05" });
      await versementsService.ajouter({ paiementId: loyer.id, montant: "100.00", mode: "virement", dateVersement: "2026-06-05" });
      // Reçu sur le bail : 1000 (dépôt) + 100 (loyer) ; 1050 déjà remboursés sans échéance.
      await sansEcheance("1050.00");

      const appel = remboursementsService.create({
        bailId,
        paiementId: loyer.id,
        type: "trop_percu",
        montantOrigine: "60.00",
        montantRembourse: "60.00",
        dateRemboursement: "2026-07-02",
        mode: "virement"
      });
      await expect(appel).rejects.toThrow(ConflictException);
      // Milliers séparés par une espace insécable (formaterMontantChiffres).
      await expect(appel).rejects.toThrow("(reçu : 1 100,00 € ; déjà remboursé : 1 050,00 €)");
      expect(await remboursementsDuBail()).toHaveLength(1);
    });

    it("remboursement lié : accepté s'il respecte son échéance et le total du bail", async () => {
      const loyer = await paiementsService.create({ bailId, type: "loyer", montant: "500.00", dateEcheance: "2026-06-05" });
      await versementsService.ajouter({ paiementId: loyer.id, montant: "100.00", mode: "virement", dateVersement: "2026-06-05" });
      await sansEcheance("1000.00");

      const lie = await remboursementsService.create({
        bailId,
        paiementId: loyer.id,
        type: "trop_percu",
        montantOrigine: "100.00",
        montantRembourse: "100.00",
        dateRemboursement: "2026-07-02",
        mode: "virement"
      });
      expect(lie.paiementId).toBe(loyer.id);
    });
  });

  // Petites suites, compléments de la décision 3 (2026-11-22) : un
  // remboursement de trop-perçu est strictement positif ; 0 € n'est permis
  // que pour une retenue totale sur le dépôt de garantie (motif et
  // justificatif exigés).
  describe("montant remboursé à 0 €", () => {
    const MESSAGE_TROP_PERCU_NUL =
      "Montant invalide pour « montant remboursé » : un remboursement de trop-perçu doit être supérieur à 0 €. Un montant remboursé de 0 € n'est possible que pour une retenue totale sur le dépôt de garantie.";

    async function trancheTropPercu() {
      const paiementLoyer = await paiementsService.create({
        bailId,
        type: "loyer",
        montant: "500.00",
        dateEcheance: "2026-06-05"
      });
      await versementsService.ajouter({
        paiementId: paiementLoyer.id,
        montant: "800.00",
        mode: "virement",
        dateVersement: "2026-06-05"
      });
      return paiementLoyer.id;
    }

    async function remboursementsDuBail() {
      return db.select({ id: remboursements.id }).from(remboursements).where(eq(remboursements.bailId, bailId));
    }

    it.each(["0", "0.00"])(
      "refuse un trop-perçu à %s € (400, message qui nomme le champ), sans rien écrire",
      async (montantRembourse) => {
        const paiementId = await trancheTropPercu();
        const appel = remboursementsService.create({
          bailId,
          paiementId,
          type: "trop_percu",
          montantOrigine: "300.00",
          montantRembourse,
          dateRemboursement: "2026-07-01",
          mode: "virement"
        });
        await expect(appel).rejects.toThrow(BadRequestException);
        await expect(appel).rejects.toThrow(MESSAGE_TROP_PERCU_NUL);
        expect(await remboursementsDuBail()).toEqual([]);
      }
    );

    it("refuse aussi un trop-perçu à 0 € sans paiement d'origine, sans rien écrire", async () => {
      const appel = remboursementsService.create({
        bailId,
        type: "trop_percu",
        montantOrigine: "300.00",
        montantRembourse: "0.00",
        dateRemboursement: "2026-07-01",
        mode: "virement"
      });
      await expect(appel).rejects.toThrow(BadRequestException);
      await expect(appel).rejects.toThrow(MESSAGE_TROP_PERCU_NUL);
      expect(await remboursementsDuBail()).toEqual([]);
    });

    it("le refus du trop-perçu à 0 € passe avant les contrôles du paiement (paiement d'un autre bail)", async () => {
      const bien2 = await bienService.create(userId, {
        type: "immeuble",
        proprietaireType: "personne_physique",
        nomProprietaire: "Propriétaire Test",
        nom: "Second Immeuble Trop-perçu",
        adresse: "4 rue des Remboursements",
        codePostal: "75001",
        ville: "Paris",
        typeHabitat: "collectif",
        regimeJuridique: "copropriete"
      });
      const appartement2 = await appartementsService.create({
        bienId: bien2.id,
        numero: "3",
        type: "T2",
        nombrePiecesPrincipales: 3,
        modeChauffage: "individuel",
        modeEauChaude: "individuel",
        loyerReference: "800.00"
      });
      const bail2 = await bauxService.create({
        appartementId: appartement2.id,
        typeBail: "vide",
        dateDebut: "2026-02-01",
        // Loyer porté à 1000.00 (800.00 avant) : dans le plafond légal
        // (art. 22, lot A du 2026-12-11).
        loyerMensuel: "1000.00",
        depotGarantie: "1000.00",
        jourEcheance: 5
      });
      await bauxService.activer(bail2.id);
      const paiementAutreBail = (await paiementsService.findAll(bail2.id))[0];
      if (!paiementAutreBail) {
        throw new Error("Aucun paiement sur le second bail après activation");
      }

      const appel = remboursementsService.create({
        bailId,
        paiementId: paiementAutreBail.id,
        type: "trop_percu",
        montantOrigine: "300.00",
        montantRembourse: "0.00",
        dateRemboursement: "2026-07-01",
        mode: "virement"
      });
      await expect(appel).rejects.toThrow(MESSAGE_TROP_PERCU_NUL);
      expect(await remboursementsDuBail()).toEqual([]);
    });

    it("un bail d'une autre organisation reste un 404 avant le refus du montant", async () => {
      const [autreOrganisation] = await db
        .insert(organisations)
        .values({ type: "particulier", nom: "Autre organisation trop-perçu" })
        .returning();
      if (!autreOrganisation) {
        throw new Error("Échec de l'insertion de l'autre organisation");
      }
      await expect(
        requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId: autreOrganisation.id }, () =>
          remboursementsService.create({
            bailId,
            type: "trop_percu",
            montantOrigine: "300.00",
            montantRembourse: "0.00",
            dateRemboursement: "2026-07-01",
            mode: "virement"
          })
        )
      ).rejects.toThrow(NotFoundException);
    });

    it("accepte toujours un trop-perçu strictement positif", async () => {
      const paiementId = await trancheTropPercu();
      const remboursement = await remboursementsService.create({
        bailId,
        paiementId,
        type: "trop_percu",
        montantOrigine: "300.00",
        montantRembourse: "0.01",
        dateRemboursement: "2026-07-01",
        mode: "virement"
      });
      expect(remboursement.montantRembourse).toBe("0.01");
    });

    it("accepte toujours 0 € pour une retenue totale sur le dépôt de garantie (motif et justificatif)", async () => {
      const remboursement = await remboursementsService.create(
        {
          bailId,
          paiementId: depotGarantiePaiementId,
          type: "depot_garantie",
          montantOrigine: "1000.00",
          montantRembourse: "0.00",
          dateRemboursement: "2026-07-15",
          mode: "virement",
          motifRetenue: "loyers_impayes"
        },
        fichierTest("décompte des loyers impayés")
      );
      expect(remboursement.montantRembourse).toBe("0.00");
      expect(remboursement.motifRetenue).toBe("loyers_impayes");
    });
  });
});
