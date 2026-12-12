import { randomUUID } from "crypto";
import { rm } from "fs/promises";
import os from "os";
import path from "path";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  documents,
  elementsInventaireMeuble,
  etatDesLieuxCles,
  etatDesLieuxEquipementsDivers,
  etatDesLieuxInventaire,
  etatDesLieuxPieceSejour,
  organisations,
  utilisateurs,
  type Database
} from "db";
import { and, eq, isNull } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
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
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { DocumentsModule } from "../documents/documents.module";
import { DocumentsService } from "../documents/documents.service";
import { EtatsDesLieuxSignatureModule } from "../etats-des-lieux-signature/etats-des-lieux-signature.module";
import { EtatsDesLieuxSignatureService } from "../etats-des-lieux-signature/etats-des-lieux-signature.service";
import { LocatairesModule } from "../locataires/locataires.module";
import { LocatairesService } from "../locataires/locataires.service";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { EtatsDesLieuxModule } from "./etats-des-lieux.module";
import { EtatsDesLieuxService } from "./etats-des-lieux.service";

// Même motif que etat-des-lieux-document-docx-ligne-sans-entree
// .integration.spec.ts (2026-10-30) : signerEntree/signerSortie lancent une
// chaîne de documents figés (docx puis PDF) en ARRIÈRE-PLAN, jamais attendue
// par leur réponse. Ce fichier réutilise UNE SEULE connexion/transaction
// Postgres pour tout le test (createTransactionalTestHooks) : cette chaîne
// tourne donc sur la MÊME connexion que les requêtes du test, et
// postgres.js sérialise les requêtes d'une même connexion — les deux
// générations (entrée + sortie) et les vérifications du test s'exécutent
// l'une après l'autre, pas en parallèle comme en production (connexions
// distinctes là-bas). 17 tests signent les deux phases ; sous charge de
// suite complète, l'un ou l'autre dépassait le défaut Vitest (5000ms) —
// relevé localement le 2026-11-05 (environ 7 s seul, identique avant et
// après le chantier abandon d'un brouillon).
vi.setConfig({ testTimeout: 20000 });

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("Verrou de signature — submitX()/updateHeader()/photos (intégration Postgres réelle)", () => {
  const storageDirTest = path.join(os.tmpdir(), `appli-immo-test-verrou-${randomUUID()}`);
  process.env["DOCUMENTS_STORAGE_DIR"] = storageDirTest;

  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let db: Database;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let locatairesService: LocatairesService;
  let bauxService: BauxService;
  let bailLocatairesService: BailLocatairesService;
  let etatsDesLieuxService: EtatsDesLieuxService;
  let documentsService: DocumentsService;
  let etatsDesLieuxSignatureService: EtatsDesLieuxSignatureService;
  let requestContextService: RequestContextService;
  let organisationId: string;
  let userId: string;

  async function creerOrganisationEtUtilisateur(libelle: string): Promise<{ organisationId: string; userId: string }> {
    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: libelle }).returning();
    if (!organisation) {
      throw new Error("Échec de l'insertion de l'organisation de test");
    }
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `verrou-integration-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Verrou",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) {
      throw new Error("Échec de l'insertion de l'utilisateur de test");
    }
    return { organisationId: organisation.id, userId: user.id };
  }

  async function creerDossier(proprietaireUserId: string) {
    const sci = await scisService.create(proprietaireUserId, {
      nom: "SCI Verrou Test",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await bienService.create(proprietaireUserId, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Verrou Test",
      adresse: "1 rue du Verrou",
      codePostal: "75001",
      ville: "Lyon",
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
      loyerReference: "850.00"
    });
    await appartementsService.update(appartement.id, { nombreChambres: 1, nombreSallesDeBain: 1, nombreWc: 1 });
    const titulaire = await locatairesService.create(proprietaireUserId, { nom: "Dupont", prenom: "Jean" });
    const bail = await bauxService.create({
      appartementId: appartement.id,
      typeBail: "vide",
      dateDebut: "2026-08-01",
      loyerMensuel: "650.00",
      depotGarantie: "650.00",
      provisionsCharges: "30.00",
      jourEcheance: 5
    });
    await bailLocatairesService.create({ bailId: bail.id, locataireId: titulaire.id, role: "titulaire" });

    const etatDesLieux = await etatsDesLieuxService.create({ bailId: bail.id });
    return { etatDesLieuxId: etatDesLieux.id, titulaire };
  }

  function dtoSignature(locataireId: string, overrides: Record<string, unknown> = {}) {
    return {
      bailleur: { nomAffiche: "Jimmy Ettori", luEtApprouve: true, imagePng: PNG_1X1_BASE64 },
      locataires: [{ locataireId, luEtApprouve: true, imagePng: PNG_1X1_BASE64 }],
      ...overrides
    };
  }

  function avecContexte<T>(fn: () => T): T {
    return requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, fn);
  }

  async function signerEntree(etatDesLieuxId: string, locataireId: string) {
    await avecContexte(() => etatsDesLieuxSignatureService.signerEntree(etatDesLieuxId, dtoSignature(locataireId)));
  }

  async function signerSortie(etatDesLieuxId: string, locataireId: string) {
    await avecContexte(() => etatsDesLieuxSignatureService.signerSortie(etatDesLieuxId, dtoSignature(locataireId, { nouvelleAdresseLocataire: "1 rue du Départ, 69001 Lyon" })));
  }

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
        LocatairesModule,
        BauxModule,
        BailLocatairesModule,
        DocumentsModule,
        EtatsDesLieuxModule,
        EtatsDesLieuxSignatureModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    scisService = moduleRef.get(ScisService);
    bienService = moduleRef.get(BienService);
    appartementsService = moduleRef.get(AppartementsService);
    locatairesService = moduleRef.get(LocatairesService);
    bauxService = moduleRef.get(BauxService);
    bailLocatairesService = moduleRef.get(BailLocatairesService);
    etatsDesLieuxService = moduleRef.get(EtatsDesLieuxService);
    documentsService = moduleRef.get(DocumentsService);
    etatsDesLieuxSignatureService = moduleRef.get(EtatsDesLieuxSignatureService);
    requestContextService = moduleRef.get(RequestContextService);

    const organisationEtUser = await creerOrganisationEtUtilisateur("Organisation Verrou Test");
    organisationId = organisationEtUser.organisationId;
    userId = organisationEtUser.userId;
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
    await rm(storageDirTest, { recursive: true, force: true });
  });

  describe("avant toute signature", () => {
    it("submitPieceEntree/updateHeader fonctionnent normalement", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);
      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitPieceEntree(etatDesLieuxId, { mur: { description: "RAS", etatEntree: "B" } })
      );
      expect(resultat.murDescription).toBe("RAS");
      // Décision 11 (2026-11-06) : seule la nouvelle adresse reste
      // saisissable dans l'en-tête.
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.updateHeader(etatDesLieuxId, { nouvelleAdresseLocataire: "1 rue du Test" })
        )
      ).resolves.toBeTruthy();
    });
  });

  describe("après signature de l'entrée seule", () => {
    it("submitPieceEntree : refuse un champ 'entree' (ConflictException)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceEntree(etatDesLieuxId, { mur: { etatEntree: "M" } }))
      ).rejects.toThrow(ConflictException);
    });

    it("submitPieceEntree : refuse un champ 'commune' (description, figée dès l'entrée)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceEntree(etatDesLieuxId, { mur: { description: "Nouvelle fissure" } }))
      ).rejects.toThrow(ConflictException);
    });

    it("submitPieceEntree : autorise un champ 'sortie'", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitPieceEntree(etatDesLieuxId, { mur: { etatSortie: "B" } })
      );
      expect(resultat.murEtatSortie).toBe("B");
    });

    it("submitPieceSejour : une pièce JAMAIS créée à l'entrée reste créable après coup avec ses seuls champs de sortie — descriptions/états d'entrée restent null, non éditables (régression, bug remonté en test manuel desktop 2026-10-26)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      // Aucun submitPieceSejour avant la signature : la pièce n'existe pas
      // encore en base (même scénario que le dossier de test visuel
      // desktop — le Séjour n'avait jamais été rempli à l'entrée).
      await signerEntree(etatDesLieuxId, titulaire.id);

      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { mur: { etatSortie: "B" } })
      );
      expect(resultat.murEtatSortie).toBe("B");
      expect(resultat.murEtatEntree).toBeNull();
      expect(resultat.murDescription).toBeNull();

      const [enBase] = await db.select().from(etatDesLieuxPieceSejour).where(eq(etatDesLieuxPieceSejour.etatDesLieuxId, etatDesLieuxId));
      expect(enBase?.murEtatEntree).toBeNull();
      expect(enBase?.murDescription).toBeNull();
      expect(enBase?.murEtatSortie).toBe("B");

      // Toujours interdit de renseigner un champ "entree"/"commune" sur cette pièce, même après sa création.
      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { mur: { etatEntree: "M" } }))
      ).rejects.toThrow(ConflictException);
      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { mur: { description: "Fissure" } }))
      ).rejects.toThrow(ConflictException);

      // Figée à son tour une fois la sortie signée.
      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { mur: { etatSortie: "TB" } }))
      ).rejects.toThrow(ConflictException);
    });

    it("submitPieceSejour/Cuisine/Chambre/SalleDeBain/Wc/Autre/Compteurs : refusent chacun un champ 'entree'", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { mur: { etatEntree: "M" } }))
      ).rejects.toThrow(ConflictException);
      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceCuisine(etatDesLieuxId, { evier: { etatEntree: "M" } }))
      ).rejects.toThrow(ConflictException);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitPieceChambre(etatDesLieuxId, { numero: 1, mur: { etatEntree: "M" } })
        )
      ).rejects.toThrow(ConflictException);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitPieceSalleDeBain(etatDesLieuxId, { numero: 1, lavabo: { etatEntree: "M" } })
        )
      ).rejects.toThrow(ConflictException);
      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceWc(etatDesLieuxId, { numero: 1, wc: { etatEntree: "M" } }))
      ).rejects.toThrow(ConflictException);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 1, libelle: "Buanderie", mur: { etatEntree: "M" } })
        )
      ).rejects.toThrow(ConflictException);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCompteurs(etatDesLieuxId, { electricite: { numeroCompteurEntree: "X1" } })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitCompteurs : un champ 'sortie' reste autorisé", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitCompteurs(etatDesLieuxId, { electricite: { numeroCompteurSortie: "Y9" } })
      );
      expect(resultat.electriciteNumeroCompteurSortie).toBe("Y9");
    });

    it("submitCles : une ligne neuve avec un champ 'entree' reste interdite", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ typeCle: "cave", nombreEntree: 1 }] })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitCles : une ligne neuve avec SEULEMENT son identité (typeCle/libelleAutre) et un champ 'sortie' est autorisée — élément absent à l'entrée, remis avant la sortie", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, {
          lignes: [{ typeCle: "autre", libelleAutre: "Badge remis en cours de bail", nombreSortie: 1 }]
        })
      );
      const nouvelle = resultat.find((l) => l.libelleAutre === "Badge remis en cours de bail");
      expect(nouvelle?.nombreSortie).toBe(1);
      expect(nouvelle?.nombreEntree).toBeNull();
    });

    it("submitCles : une ligne neuve avec un champ 'commune' non-identité (commentaire) reste interdite", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, {
            lignes: [{ typeCle: "cave", nombreSortie: 1, commentaire: "note" }]
          })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitCles : toute ligne neuve est interdite une fois la sortie signée, même sans champ 'entree'", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, {
            lignes: [{ typeCle: "autre", libelleAutre: "Trop tard", nombreSortie: 1 }]
          })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitCles : interdit l'archivage (idsASupprimer) d'une ligne existante", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [ligne] = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ typeCle: "cave", nombreEntree: 1 }] })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() => etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [], idsASupprimer: [ligne!.id] }))
      ).rejects.toThrow(ConflictException);
      const [enBase] = await db.select().from(etatDesLieuxCles).where(eq(etatDesLieuxCles.id, ligne!.id));
      expect(enBase?.archivedAt).toBeNull(); // pas d'effet de bord malgré le refus
    });

    it("submitCles : une ligne ajoutée APRÈS la signature d'entrée reste retirable tant que la sortie n'est pas signée, contrairement à une ligne déjà existante à l'entrée (régression, revue 2026-10-26)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const lignesInitiales = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ typeCle: "cave", nombreEntree: 1 }] })
      );
      const ligneExistante = lignesInitiales.find((l) => l.typeCle === "cave");
      await signerEntree(etatDesLieuxId, titulaire.id);

      const apresAjout = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, {
          lignes: [{ typeCle: "autre", libelleAutre: "Clé remise en cours de bail", nombreSortie: 1 }]
        })
      );
      // Résultat non ordonné (SELECT sans ORDER BY, plusieurs lignes
      // actives désormais) — toujours retrouver par un champ discriminant,
      // jamais par position dans le tableau.
      const ligneNeuve = apresAjout.find((l) => l.libelleAutre === "Clé remise en cours de bail");
      expect(ligneExistante!.ajouteeApresSignatureEntree).toBe(false);
      expect(ligneNeuve!.ajouteeApresSignatureEntree).toBe(true);

      // Toujours interdit sur la ligne qui existait déjà à l'entrée.
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [], idsASupprimer: [ligneExistante!.id] })
        )
      ).rejects.toThrow(ConflictException);

      // Désormais autorisé sur la ligne ajoutée après coup.
      const apresRetrait = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [], idsASupprimer: [ligneNeuve!.id] })
      );
      expect(apresRetrait.find((l) => l.id === ligneNeuve!.id)).toBeUndefined();
      const [ligneNeuveEnBase] = await db.select().from(etatDesLieuxCles).where(eq(etatDesLieuxCles.id, ligneNeuve!.id));
      expect(ligneNeuveEnBase?.archivedAt).not.toBeNull();

      // Une AUTRE ligne ajoutée après l'entrée n'est plus retirable une fois la sortie signée.
      const apresAjout2 = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, {
          lignes: [{ typeCle: "autre", libelleAutre: "Clé local à vélos", nombreSortie: 1 }]
        })
      );
      const ligneNeuve2 = apresAjout2.find((l) => l.libelleAutre === "Clé local à vélos");
      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [], idsASupprimer: [ligneNeuve2!.id] })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitEquipementsDivers : ligne neuve avec un champ 'entree' interdite, avec seulement identité + 'sortie' autorisée, avec 'commentaire' interdite", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
            lignes: [{ libelle: "Nouveau", nombreEntree: 1 }]
          })
        )
      ).rejects.toThrow(ConflictException);

      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
          lignes: [{ libelle: "Télécommande portail", nombreSortie: 1, etatSortie: "bon" }]
        })
      );
      const nouvelle = resultat.find((l) => l.libelle === "Télécommande portail");
      expect(nouvelle?.etatSortie).toBe("bon");
      expect(nouvelle?.nombreEntree).toBeNull();
      expect(nouvelle?.etatEntree).toBeNull();

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
            lignes: [{ libelle: "Autre", nombreSortie: 1, commentaire: "note" }]
          })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitEquipementsDivers : toute ligne neuve est interdite une fois la sortie signée, et l'archivage d'une ligne existante reste interdit après l'entrée", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [ligne] = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, { lignes: [{ libelle: "Aspirateur" }] })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, { lignes: [], idsASupprimer: [ligne!.id] })
        )
      ).rejects.toThrow(ConflictException);
      const [enBase] = await db
        .select()
        .from(etatDesLieuxEquipementsDivers)
        .where(eq(etatDesLieuxEquipementsDivers.id, ligne!.id));
      expect(enBase?.archivedAt).toBeNull();

      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
            lignes: [{ libelle: "Trop tard", nombreSortie: 1 }]
          })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitEquipementsDivers : une ligne ajoutée APRÈS la signature d'entrée reste retirable tant que la sortie n'est pas signée, contrairement à une ligne déjà existante à l'entrée (régression, revue 2026-10-26)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const lignesInitiales = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, { lignes: [{ libelle: "Aspirateur" }] })
      );
      const ligneExistante = lignesInitiales.find((l) => l.libelle === "Aspirateur");
      await signerEntree(etatDesLieuxId, titulaire.id);

      const apresAjout = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
          lignes: [{ libelle: "Télécommande portail", nombreSortie: 1, etatSortie: "bon" }]
        })
      );
      // Résultat non ordonné (SELECT sans ORDER BY) — retrouver par un
      // champ discriminant, jamais par position dans le tableau.
      const ligneNeuve = apresAjout.find((l) => l.libelle === "Télécommande portail");
      expect(ligneExistante!.ajouteeApresSignatureEntree).toBe(false);
      expect(ligneNeuve!.ajouteeApresSignatureEntree).toBe(true);

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, { lignes: [], idsASupprimer: [ligneExistante!.id] })
        )
      ).rejects.toThrow(ConflictException);

      const apresRetrait = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, { lignes: [], idsASupprimer: [ligneNeuve!.id] })
      );
      expect(apresRetrait.find((l) => l.id === ligneNeuve!.id)).toBeUndefined();
      const [ligneNeuveEnBase] = await db
        .select()
        .from(etatDesLieuxEquipementsDivers)
        .where(eq(etatDesLieuxEquipementsDivers.id, ligneNeuve!.id));
      expect(ligneNeuveEnBase?.archivedAt).not.toBeNull();

      const apresAjout2 = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
          lignes: [{ libelle: "Barbecue", nombreSortie: 1 }]
        })
      );
      const ligneNeuve2 = apresAjout2.find((l) => l.libelle === "Barbecue");
      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, { lignes: [], idsASupprimer: [ligneNeuve2!.id] })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitInventaire : une ligne JAMAIS vue à l'entrée, posée seulement avec etatSortie après signature, est désormais autorisée — élément absent à l'entrée, découvert avant la sortie ; mais un champ 'entree' sur une ligne neuve reste interdit", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const elementsCatalogue = await db
        .select({ id: elementsInventaireMeuble.id })
        .from(elementsInventaireMeuble)
        .limit(3);
      if (elementsCatalogue.length < 3) {
        throw new Error("Catalogue elements_inventaire_meuble insuffisant sur ce Postgres de test");
      }
      const [elementVuAEntree, elementJamaisVu, elementEncoreJamaisVu] = elementsCatalogue;
      await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
          lignes: [{ elementId: elementVuAEntree!.id, nombreEntree: 1, etatEntree: "bon" }]
        })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);

      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
          lignes: [{ elementId: elementJamaisVu!.id, etatSortie: "dusage" }]
        })
      );
      const nouvelle = resultat.find((l) => l.elementId === elementJamaisVu!.id);
      expect(nouvelle?.etatSortie).toBe("dusage");
      expect(nouvelle?.etatEntree).toBeNull();

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
            lignes: [{ elementId: elementEncoreJamaisVu!.id, nombreEntree: 1 }]
          })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitInventaire : toute ligne neuve est interdite une fois la sortie signée, et l'archivage d'une ligne existante reste interdit après l'entrée", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [element] = await db.select({ id: elementsInventaireMeuble.id }).from(elementsInventaireMeuble).limit(1);
      if (!element) {
        throw new Error("Catalogue elements_inventaire_meuble vide sur ce Postgres de test");
      }
      await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
          lignes: [{ elementId: element.id, nombreEntree: 1, etatEntree: "bon" }]
        })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitInventaire(etatDesLieuxId, { lignes: [], elementsASupprimer: [element.id] })
        )
      ).rejects.toThrow(ConflictException);

      await signerSortie(etatDesLieuxId, titulaire.id);
      const [autreElement] = await db
        .select({ id: elementsInventaireMeuble.id })
        .from(elementsInventaireMeuble)
        .limit(2);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
            lignes: [{ elementId: autreElement!.id, etatSortie: "dusage" }]
          })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitInventaire : une ligne ajoutée APRÈS la signature d'entrée reste retirable tant que la sortie n'est pas signée, contrairement à une ligne déjà existante à l'entrée (régression, revue 2026-10-26)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const elementsCatalogue = await db
        .select({ id: elementsInventaireMeuble.id })
        .from(elementsInventaireMeuble)
        .limit(3);
      if (elementsCatalogue.length < 3) {
        throw new Error("Catalogue elements_inventaire_meuble insuffisant sur ce Postgres de test");
      }
      const [elementExistant, elementNeuf, elementNeuf2] = elementsCatalogue;
      await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
          lignes: [{ elementId: elementExistant!.id, nombreEntree: 1, etatEntree: "bon" }]
        })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);

      const resultatApresAjout = await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
          lignes: [{ elementId: elementNeuf!.id, etatSortie: "dusage" }]
        })
      );
      expect(resultatApresAjout.find((l) => l.elementId === elementNeuf!.id)?.ajouteeApresSignatureEntree).toBe(true);
      expect(resultatApresAjout.find((l) => l.elementId === elementExistant!.id)?.ajouteeApresSignatureEntree).toBe(
        false
      );

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
            lignes: [],
            elementsASupprimer: [elementExistant!.id]
          })
        )
      ).rejects.toThrow(ConflictException);

      const apresRetrait = await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, { lignes: [], elementsASupprimer: [elementNeuf!.id] })
      );
      expect(apresRetrait.find((l) => l.elementId === elementNeuf!.id)).toBeUndefined();
      const [ligneNeuveEnBase] = await db
        .select()
        .from(etatDesLieuxInventaire)
        .where(and(eq(etatDesLieuxInventaire.etatDesLieuxId, etatDesLieuxId), eq(etatDesLieuxInventaire.elementId, elementNeuf!.id)));
      expect(ligneNeuveEnBase?.archivedAt).not.toBeNull();

      await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
          lignes: [{ elementId: elementNeuf2!.id, etatSortie: "bon" }]
        })
      );
      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitInventaire(etatDesLieuxId, { lignes: [], elementsASupprimer: [elementNeuf2!.id] })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitCles : sur une ligne déjà existante, ne bloque PAS la resoumission à l'identique de typeCle — seul nombreSortie (sortie) peut être posé à la visite de sortie", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [ligne] = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ typeCle: "cave", nombreEntree: 1 }] })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);

      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, {
          lignes: [{ id: ligne!.id, typeCle: "cave", nombreSortie: 1 }]
        })
      );
      expect(resultat[0]!.nombreSortie).toBe(1);
      expect(resultat[0]!.nombreEntree).toBe(1); // jamais touché, toujours figé
    });

    it("submitCles : une vraie modification de typeCle sur une ligne existante reste refusée", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [ligne] = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ typeCle: "cave", nombreEntree: 1 }] })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, {
            lignes: [{ id: ligne!.id, typeCle: "boite_lettres", nombreSortie: 1 }]
          })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitEquipementsDivers : même principe (libelle resoumis à l'identique n'empêche pas d'enregistrer etatSortie)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [ligne] = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
          lignes: [{ libelle: "Aspirateur", nombreEntree: 1, etatEntree: "bon" }]
        })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);

      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
          lignes: [{ id: ligne!.id, libelle: "Aspirateur", etatSortie: "dusage" }]
        })
      );
      expect(resultat[0]!.etatSortie).toBe("dusage");

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
            lignes: [{ id: ligne!.id, libelle: "Aspirateur", etatEntree: "mauvais" }]
          })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("submitInventaire : même principe, avec elementId comme clé naturelle (pas de champ identité requis)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [element] = await db.select({ id: elementsInventaireMeuble.id }).from(elementsInventaireMeuble).limit(1);
      if (!element) {
        throw new Error("Catalogue elements_inventaire_meuble vide — seed manquant sur ce Postgres de test");
      }
      await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
          lignes: [{ elementId: element.id, nombreEntree: 1, etatEntree: "bon" }]
        })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
            lignes: [{ elementId: element.id, etatEntree: "mauvais" }]
          })
        )
      ).rejects.toThrow(ConflictException);

      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
          lignes: [{ elementId: element.id, etatSortie: "dusage" }]
        })
      );
      expect(resultat[0]!.etatSortie).toBe("dusage");
    });

    // Décision 11 (2026-11-06) : dateSortie, encore libre côté verrou, n'est
    // plus une saisie acceptée (400) ; avant, elle était autorisée ici.
    it("updateHeader : refuse dateEntree (verrou), refuse dateSortie (plus de saisie libre), autorise nouvelleAdresseLocataire", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() => etatsDesLieuxService.updateHeader(etatDesLieuxId, { dateEntree: "2026-01-01" }))
      ).rejects.toThrow(ConflictException);

      await expect(
        avecContexte(() => etatsDesLieuxService.updateHeader(etatDesLieuxId, { dateSortie: "2026-09-30" }))
      ).rejects.toThrow(BadRequestException);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.updateHeader(etatDesLieuxId, { nouvelleAdresseLocataire: "2 rue du Départ" })
        )
      ).resolves.toBeTruthy();
    });

    it("photos : l'ajout reste autorisé, l'archivage d'une photo de l'entrée est refusé", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const fichier = {
        originalname: "piece.jpg",
        mimetype: "image/jpeg",
        buffer: Buffer.from("contenu factice"),
        size: 16
      } as Express.Multer.File;
      const photoEntree = await avecContexte(() =>
        documentsService.upload({ entiteType: "etat_des_lieux", entiteId: etatDesLieuxId, categorie: "photo" }, fichier)
      );
      expect(photoEntree.etatDesLieuxPhase).toBe("entree");

      await signerEntree(etatDesLieuxId, titulaire.id);

      // Ajout toujours permis (la nouvelle photo est automatiquement
      // étiquetée "sortie" — resoudrePhaseEtatDesLieuxCourante).
      const photoSortie = await avecContexte(() =>
        documentsService.upload({ entiteType: "etat_des_lieux", entiteId: etatDesLieuxId, categorie: "photo" }, fichier)
      );
      expect(photoSortie.etatDesLieuxPhase).toBe("sortie");

      // Archivage de la photo d'entrée : refusé.
      await expect(avecContexte(() => documentsService.archiver(photoEntree.id))).rejects.toThrow(ConflictException);
      // Archivage de la photo de sortie : toujours permis (sortie pas encore signée).
      await expect(avecContexte(() => documentsService.archiver(photoSortie.id))).resolves.toBeTruthy();
    });

    it("photos : une photo sans phase (etat_des_lieux_phase NULL, antérieure à cette fonctionnalité) est traitée comme une photo d'entrée — refus d'archivage", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [photoSansPhase] = await db
        .insert(documents)
        .values({
          entiteType: "etat_des_lieux",
          entiteId: etatDesLieuxId,
          categorie: "photo",
          nomFichier: "photo-anterieure.jpg",
          mimeType: "image/jpeg",
          tailleOctets: 16,
          cheminStockage: `documents/etat_des_lieux/${etatDesLieuxId}/${randomUUID()}.enc`,
          etatDesLieuxPhase: null
        })
        .returning();
      if (!photoSansPhase) {
        throw new Error("Échec de l'insertion de la photo factice sans phase");
      }

      await signerEntree(etatDesLieuxId, titulaire.id);

      await expect(avecContexte(() => documentsService.archiver(photoSansPhase.id))).rejects.toThrow(
        ConflictException
      );
    });
  });

  describe("après signature de la sortie", () => {
    it("submitPieceEntree : refuse même un champ 'sortie' (tout est figé)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceEntree(etatDesLieuxId, { mur: { etatSortie: "TB" } }))
      ).rejects.toThrow(ConflictException);
    });

    it("updateHeader : refuse dateSortie et nouvelleAdresseLocataire", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await signerSortie(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() => etatsDesLieuxService.updateHeader(etatDesLieuxId, { dateSortie: "2026-10-01" }))
      ).rejects.toThrow(ConflictException);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.updateHeader(etatDesLieuxId, { nouvelleAdresseLocataire: "3 rue du Départ" })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("photos : plus aucun ajout ni archivage possible", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      const fichier = {
        originalname: "piece.jpg",
        mimetype: "image/jpeg",
        buffer: Buffer.from("contenu factice"),
        size: 16
      } as Express.Multer.File;
      const photo = await avecContexte(() =>
        documentsService.upload({ entiteType: "etat_des_lieux", entiteId: etatDesLieuxId, categorie: "photo" }, fichier)
      );

      await signerSortie(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() =>
          documentsService.upload({ entiteType: "etat_des_lieux", entiteId: etatDesLieuxId, categorie: "photo" }, fichier)
        )
      ).rejects.toThrow(ConflictException);
      await expect(avecContexte(() => documentsService.archiver(photo.id))).rejects.toThrow(ConflictException);
    });
  });

  describe("documents de catégorie 'signature' — immuables, quelle que soit la phase", () => {
    it("refuse l'archivage d'un document de signature par la route générique", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      const [docSignature] = await db
        .select()
        .from(documents)
        .where(and(eq(documents.entiteId, etatDesLieuxId), eq(documents.categorie, "signature")))
        .limit(1);
      if (!docSignature) {
        throw new Error("Aucun document de signature trouvé après signerEntree");
      }
      await expect(avecContexte(() => documentsService.archiver(docSignature.id))).rejects.toThrow(
        ConflictException
      );
    });

    it("refuse toute modification de métadonnées (update) d'un document de signature", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      const [docSignature] = await db
        .select()
        .from(documents)
        .where(and(eq(documents.entiteId, etatDesLieuxId), eq(documents.categorie, "signature")))
        .limit(1);
      if (!docSignature) {
        throw new Error("Aucun document de signature trouvé après signerEntree");
      }
      await expect(
        avecContexte(() => documentsService.update(docSignature.id, { categorie: "photo" }))
      ).rejects.toThrow(ConflictException);
    });
  });

  describe("fermé par défaut — exhaustivité réelle des 11 submitX()/updateHeader() (régression)", () => {
    // Délai élargi (défaut 5000ms trop serré) : 11 appels submitX()/
    // updateHeader() séquentiels, chacun une requête Postgres réelle —
    // confirmé par isolation (2026-10-31, docs/backlog.md) que la marge
    // par défaut est seule en cause sous charge système, jamais une
    // régression de ce test lui-même.
    it("une soumission intégralement remplie, après signature de sortie, refuse CHAQUE méthode avec ConflictException — jamais une Error générique (qui révélerait un champ non classé)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [elementInventaire] = await db
        .select({ id: elementsInventaireMeuble.id })
        .from(elementsInventaireMeuble)
        .limit(1);
      if (!elementInventaire) {
        throw new Error("Catalogue elements_inventaire_meuble vide sur ce Postgres de test");
      }
      // Toutes les lignes list-based doivent déjà exister (sinon l'insertion
      // neuve serait refusée pour une autre raison — la soumission d'une
      // ligne existante est le scénario qui exerce le plus de champs).
      const [ligneCles] = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ typeCle: "cave", nombreEntree: 1 }] })
      );
      const [ligneEquipement] = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
          lignes: [{ libelle: "Aspirateur", nombreEntree: 1, etatEntree: "bon" }]
        })
      );
      await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
          lignes: [{ elementId: elementInventaire.id, nombreEntree: 1, etatEntree: "bon" }]
        })
      );

      await signerEntree(etatDesLieuxId, titulaire.id);
      await signerSortie(etatDesLieuxId, titulaire.id);

      const socleComplet = () => ({
        description: "d",
        etatEntree: "B" as const,
        etatSortie: "B" as const
      });
      const prisesComplet = () => ({ ...socleComplet(), nombre: 4 });

      const appels: { nom: string; appel: () => Promise<unknown> }[] = [
        {
          nom: "submitPieceEntree",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitPieceEntree(etatDesLieuxId, {
                porte: socleComplet(),
                sonnette: socleComplet(),
                mur: socleComplet(),
                sol: socleComplet(),
                vitrageVolets: socleComplet(),
                plafond: socleComplet(),
                eclairage: socleComplet(),
                prises: prisesComplet()
              })
            )
        },
        {
          nom: "submitPieceSejour",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, {
                mur: socleComplet(),
                sol: socleComplet(),
                vitrageVolets: socleComplet(),
                plafond: socleComplet(),
                eclairage: socleComplet(),
                prises: prisesComplet()
              })
            )
        },
        {
          nom: "submitPieceCuisine",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitPieceCuisine(etatDesLieuxId, {
                mur: socleComplet(),
                sol: socleComplet(),
                vitrageVolets: socleComplet(),
                plafond: socleComplet(),
                eclairage: socleComplet(),
                prises: prisesComplet(),
                placards: socleComplet(),
                evier: socleComplet(),
                plaquesCuisson: socleComplet(),
                hotte: socleComplet(),
                electromenagerDescription: "d"
              })
            )
        },
        {
          nom: "submitPieceChambre",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitPieceChambre(etatDesLieuxId, {
                numero: 1,
                mur: socleComplet(),
                sol: socleComplet(),
                vitrageVolets: socleComplet(),
                plafond: socleComplet(),
                eclairage: socleComplet(),
                prises: prisesComplet()
              })
            )
        },
        {
          nom: "submitPieceSalleDeBain",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitPieceSalleDeBain(etatDesLieuxId, {
                numero: 1,
                mur: socleComplet(),
                sol: socleComplet(),
                vitrageVolets: socleComplet(),
                plafond: socleComplet(),
                eclairage: socleComplet(),
                prises: prisesComplet(),
                lavabo: socleComplet(),
                baignoire: socleComplet()
              })
            )
        },
        {
          nom: "submitPieceWc",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitPieceWc(etatDesLieuxId, {
                numero: 1,
                mur: socleComplet(),
                sol: socleComplet(),
                vitrageVolets: socleComplet(),
                plafond: socleComplet(),
                eclairage: socleComplet(),
                prises: prisesComplet(),
                lavabo: socleComplet(),
                wc: socleComplet()
              })
            )
        },
        {
          nom: "submitPieceAutre",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, {
                numero: 1,
                libelle: "Buanderie",
                mur: socleComplet(),
                sol: socleComplet(),
                vitrageVolets: socleComplet(),
                plafond: socleComplet(),
                eclairage: socleComplet(),
                prises: prisesComplet()
              })
            )
        },
        {
          nom: "submitCompteurs",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitCompteurs(etatDesLieuxId, {
                electricite: {
                  numeroCompteurEntree: "1",
                  numeroCompteurSortie: "1",
                  releveHpEntree: "1.00",
                  releveHpSortie: "1.00",
                  releveHcEntree: "1.00",
                  releveHcSortie: "1.00",
                  ancienOccupantEntree: "1.00",
                  ancienOccupantSortie: "1.00"
                },
                gaz: {
                  numeroCompteurEntree: "1",
                  numeroCompteurSortie: "1",
                  releveEntree: "1.00",
                  releveSortie: "1.00"
                },
                eau: {
                  releveFroideEntree: "1.00",
                  releveFroideSortie: "1.00",
                  releveChaudeEntree: "1.00",
                  releveChaudeSortie: "1.00"
                }
              })
            )
        },
        {
          nom: "submitCles",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitCles(etatDesLieuxId, {
                lignes: [
                  {
                    id: ligneCles!.id,
                    typeCle: "cave",
                    libelleAutre: "x",
                    nombreEntree: 2,
                    nombreSortie: 2,
                    commentaire: "c"
                  }
                ]
              })
            )
        },
        {
          nom: "submitEquipementsDivers",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
                lignes: [
                  {
                    id: ligneEquipement!.id,
                    libelle: "Aspirateur",
                    nombreEntree: 2,
                    etatEntree: "bon",
                    nombreSortie: 2,
                    etatSortie: "bon",
                    commentaire: "c"
                  }
                ]
              })
            )
        },
        {
          nom: "submitInventaire",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.submitInventaire(etatDesLieuxId, {
                lignes: [
                  {
                    elementId: elementInventaire.id,
                    nombreEntree: 2,
                    etatEntree: "bon",
                    nombreSortie: 2,
                    etatSortie: "bon",
                    commentaire: "c"
                  }
                ]
              })
            )
        },
        {
          nom: "updateHeader",
          appel: () =>
            avecContexte(() =>
              etatsDesLieuxService.updateHeader(etatDesLieuxId, {
                dateEntree: "2026-01-01",
                dateSortie: "2026-02-01",
                nouvelleAdresseLocataire: "x"
              })
            )
        }
      ];

      for (const { nom, appel } of appels) {
        await expect(appel(), nom).rejects.toThrow(ConflictException);
      }
    }, 15000);
  });

  describe("comparaison normalisée — relevé de compteur décimal (régression réelle, pas seulement unitaire)", () => {
    it("resoumet le même relevé décimal avec une représentation différente ('650.0' vs '650.00' normalisé par Postgres) sans être bloqué, tout en posant un nouveau champ 'sortie'", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      // electriciteReleveHpEntree est une colonne `decimal(10,2)` : Postgres
      // la normalise à "650.00" quelle que soit la précision envoyée.
      await avecContexte(() =>
        etatsDesLieuxService.submitCompteurs(etatDesLieuxId, { electricite: { releveHpEntree: "650" } })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);

      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitCompteurs(etatDesLieuxId, {
          // Même valeur numérique que la ligne en base ("650.00"), reçue
          // ici avec une précision différente ("650.0") — ne doit jamais
          // être vue comme une modification du champ "entree", déjà figé
          // par la signature.
          electricite: { releveHpEntree: "650.0", releveHpSortie: "700" }
        })
      );
      expect(resultat.electriciteReleveHpEntree).toBe("650.00"); // inchangé en base
      expect(resultat.electriciteReleveHpSortie).toBe("700.00");

      // Une vraie modification du relevé d'entrée reste refusée.
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCompteurs(etatDesLieuxId, { electricite: { releveHpEntree: "651" } })
        )
      ).rejects.toThrow(ConflictException);
    });
  });

  describe("comparaison normalisée — description NULL vs chaîne vide (régression réelle, bug remonté en test manuel desktop 2026-10-26)", () => {
    it("une pièce dont murDescription est NULL en base accepte une soumission de sortie où description vaut '' (ou des espaces), sans ConflictException sur un champ figé", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      // À l'entrée : seul etatEntree est renseigné pour "mur", jamais sa
      // description — murDescription reste NULL en base (cas réel :
      // l'utilisateur mobile n'a pas ouvert le commentaire de ce poste).
      await avecContexte(() => etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { mur: { etatEntree: "B" } }));
      await signerEntree(etatDesLieuxId, titulaire.id);

      // Soumission de sortie reproduisant exactement ce qu'envoyait le
      // desktop avant correction : description toujours présente dans le
      // payload, "" par défaut d'un champ contrôlé jamais rempli — un
      // champ "commune" (figé dès l'entrée) resoumis avec une
      // représentation différente de sa valeur actuelle (NULL), mais pas
      // une vraie modification. N'était auparavant jamais accepté
      // (ConflictException) ; la valeur écrite en base reflète ensuite ce
      // qui a été réellement soumis ("" ici) — seule la DÉCISION
      // d'autoriser l'écriture change, pas l'écriture elle-même.
      const resultat = await avecContexte(() =>
        etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { mur: { description: "", etatSortie: "B" } })
      );
      expect(resultat.murDescription).toBe("");
      expect(resultat.murEtatSortie).toBe("B");

      // Des espaces seuls sont équivalents à "" / NULL pour la DÉCISION
      // (pas de ConflictException), même si la valeur stockée maintenant
      // ("" juste au-dessus) diffère littéralement de "   ".
      const resultatEspaces = await avecContexte(() =>
        etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { mur: { description: "   ", etatSortie: "B" } })
      );
      expect(resultatEspaces.murDescription).toBe("   ");

      // Une vraie description (non vide) reste refusée — le champ est
      // réellement figé, seule la représentation d'une absence de valeur
      // est désormais tolérée.
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { mur: { description: "Fissure visible" } })
        )
      ).rejects.toThrow(ConflictException);
    });
  });

  describe("CLASSIFICATION_PAR_TABLE — garde-fou (doublon volontaire du test dédié, vérifié ici en conditions réelles)", () => {
    it("une table enregistrée dans le verrou expose bien des colonnes toutes classées (sanity check)", async () => {
      // Le test exhaustif dédié vit dans classification-colonnes-etat-des-lieux.spec.ts ;
      // celui-ci vérifie seulement qu'aucune des tables réellement
      // utilisées ci-dessus (etatDesLieuxCles via submitCles, par exemple)
      // n'a changé de forme sans que ce fichier d'intégration le remarque.
      const { etatDesLieuxId } = await creerDossier(userId);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ typeCle: "cave", nombreEntree: 1 }] })
        )
      ).resolves.toBeTruthy();
    });
  });

  describe("observations de sortie par pièce et commentaires de sortie par ligne", () => {
    const OBSERVATION = "Trace de meuble sur le mur";

    function soumissionsPieces(id: string, observationsSortie: string | null) {
      return [
        () => etatsDesLieuxService.submitPieceEntree(id, { observationsSortie }),
        () => etatsDesLieuxService.submitPieceSejour(id, { observationsSortie }),
        () => etatsDesLieuxService.submitPieceCuisine(id, { observationsSortie }),
        () => etatsDesLieuxService.submitPieceChambre(id, { numero: 1, observationsSortie }),
        () => etatsDesLieuxService.submitPieceSalleDeBain(id, { numero: 1, observationsSortie }),
        () => etatsDesLieuxService.submitPieceWc(id, { numero: 1, observationsSortie }),
        () => etatsDesLieuxService.submitPieceAutre(id, { numero: 1, libelle: "Cellier", observationsSortie })
      ];
    }

    it("avant toute signature : modifiable, comme les états de sortie", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);

      for (const soumettre of soumissionsPieces(etatDesLieuxId, OBSERVATION)) {
        await avecContexte(soumettre);
      }

      const etat = await avecContexte(() => etatsDesLieuxService.findById(etatDesLieuxId));
      expect(etat.sejour?.observationsSortie).toBe(OBSERVATION);
      expect(etat.chambres[0]?.observationsSortie).toBe(OBSERVATION);
      expect(etat.autres[0]?.observationsSortie).toBe(OBSERVATION);
    });

    it("entrée signée : les 7 pièces restent modifiables", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await avecContexte(() => etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 1, libelle: "Cellier" }));
      await signerEntree(etatDesLieuxId, titulaire.id);

      for (const soumettre of soumissionsPieces(etatDesLieuxId, OBSERVATION)) {
        await expect(avecContexte(soumettre)).resolves.toBeDefined();
      }
    });

    it("sortie signée : les 7 pièces refusent une réécriture", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await avecContexte(() => etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 1, libelle: "Cellier" }));
      await signerEntree(etatDesLieuxId, titulaire.id);
      for (const soumettre of soumissionsPieces(etatDesLieuxId, OBSERVATION)) {
        await avecContexte(soumettre);
      }
      await signerSortie(etatDesLieuxId, titulaire.id);

      for (const soumettre of soumissionsPieces(etatDesLieuxId, "Autre texte")) {
        await expect(avecContexte(soumettre)).rejects.toThrow(ConflictException);
      }
    }, 15000);

    it("sortie signée : effacer une observation est refusé, la resoumettre à l'identique reste sans effet", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await avecContexte(() => etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { observationsSortie: OBSERVATION }));
      await signerSortie(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { observationsSortie: null }))
      ).rejects.toThrow(ConflictException);
      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceSejour(etatDesLieuxId, { observationsSortie: OBSERVATION }))
      ).resolves.toBeDefined();
    });

    it("clés : commentaire de sortie modifiable après l'entrée, commentaire d'entrée figé, tout figé après la sortie", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [cle] = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ typeCle: "immeuble", nombreEntree: 2, commentaire: "Neuves" }] })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);

      const ligne = { id: cle!.id, typeCle: "immeuble" as const, commentaire: "Neuves" };
      const [apres] = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ ...ligne, commentaireSortie: "Une clé tordue" }] })
      );
      expect(apres?.commentaireSortie).toBe("Une clé tordue");
      await expect(
        avecContexte(() => etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ ...ligne, commentaire: "Changé" }] }))
      ).rejects.toThrow(ConflictException);

      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() => etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ ...ligne, commentaireSortie: "Changé" }] }))
      ).rejects.toThrow(ConflictException);
    });

    it("équipements divers : même règle", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [equipement] = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, { lignes: [{ libelle: "Aspirateur", nombreEntree: 1 }] })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);
      const ligne = { id: equipement!.id, libelle: "Aspirateur" };

      const [apres] = await avecContexte(() =>
        etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, { lignes: [{ ...ligne, commentaireSortie: "Cordon abîmé" }] })
      );
      expect(apres?.commentaireSortie).toBe("Cordon abîmé");

      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, { lignes: [{ ...ligne, commentaireSortie: "Changé" }] })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("inventaire : même règle, et le commentaire de sortie est relu", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const [element] = await db.select().from(elementsInventaireMeuble).limit(1);
      const elementId = element!.id;
      await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, { lignes: [{ elementId, nombreEntree: 1 }] })
      );
      await signerEntree(etatDesLieuxId, titulaire.id);

      await avecContexte(() =>
        etatsDesLieuxService.submitInventaire(etatDesLieuxId, { lignes: [{ elementId, commentaireSortie: "Pied cassé" }] })
      );
      const etat = await avecContexte(() => etatsDesLieuxService.findById(etatDesLieuxId));
      expect(etat.inventaire[0]?.commentaireSortie).toBe("Pied cassé");

      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitInventaire(etatDesLieuxId, { lignes: [{ elementId, commentaireSortie: "Changé" }] })
        )
      ).rejects.toThrow(ConflictException);
    });

    it("autre pièce absente à l'entrée : créée avec son libellé et ses champs de sortie, marquée", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);

      const piece = await avecContexte(() =>
        etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, {
          numero: 1,
          libelle: "Cellier",
          mur: { etatSortie: "B" },
          observationsSortie: "Pièce créée pendant le bail"
        })
      );

      expect(piece).toMatchObject({
        libelle: "Cellier",
        murEtatSortie: "B",
        observationsSortie: "Pièce créée pendant le bail",
        ajouteeApresSignatureEntree: true
      });
      expect(piece.murEtatEntree).toBeNull();
      expect(piece.murDescription).toBeNull();
    });

    it.each([
      ["état d'entrée", { mur: { etatEntree: "B" as const } }],
      ["description", { mur: { description: "Peinture" } }],
      ["nombre de prises", { prises: { nombre: 2 } }]
    ])("autre pièce absente à l'entrée : %s refusé", async (_nom, champs) => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 1, libelle: "Cellier", ...champs }))
      ).rejects.toThrow(ConflictException);
    });

    it("autre pièce ajoutée : la sortie reste modifiable, son libellé est figé", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await avecContexte(() => etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 1, libelle: "Cellier" }));

      const piece = await avecContexte(() =>
        etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 1, libelle: "Cellier", sol: { etatSortie: "M" } })
      );
      expect(piece.solEtatSortie).toBe("M");
      expect(piece.ajouteeApresSignatureEntree).toBe(true);

      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 1, libelle: "Remise" }))
      ).rejects.toThrow(ConflictException);
    });

    it("autre pièce : aucun ajout une fois la sortie signée", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await signerSortie(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() => etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 1, libelle: "Cellier" }))
      ).rejects.toThrow("aucune nouvelle pièce ne peut être ajoutée");
    });

    describe.each([
      ["chambre", (id: string, champs: Record<string, unknown>) => etatsDesLieuxService.submitPieceChambre(id, { numero: 2, ...champs })],
      ["salle de bain", (id: string, champs: Record<string, unknown>) => etatsDesLieuxService.submitPieceSalleDeBain(id, { numero: 2, ...champs })],
      ["WC", (id: string, champs: Record<string, unknown>) => etatsDesLieuxService.submitPieceWc(id, { numero: 2, ...champs })]
    ])("%s absente à l'entrée", (_nom, soumettre) => {
      it("créée avec ses seuls champs de sortie, marquée", async () => {
        const { etatDesLieuxId, titulaire } = await creerDossier(userId);
        await signerEntree(etatDesLieuxId, titulaire.id);

        const piece = await avecContexte(() =>
          soumettre(etatDesLieuxId, { mur: { etatSortie: "B" }, observationsSortie: "Créée pendant le bail" })
        );

        expect(piece).toMatchObject({
          murEtatSortie: "B",
          murEtatEntree: null,
          murDescription: null,
          observationsSortie: "Créée pendant le bail",
          ajouteeApresSignatureEntree: true
        });
      });

      it.each([
        ["état d'entrée", { mur: { etatEntree: "B" } }],
        ["description", { mur: { description: "Peinture" } }],
        ["nombre de prises", { prises: { nombre: 2 } }]
      ])("%s refusé", async (_champ, champs) => {
        const { etatDesLieuxId, titulaire } = await creerDossier(userId);
        await signerEntree(etatDesLieuxId, titulaire.id);

        await expect(avecContexte(() => soumettre(etatDesLieuxId, champs))).rejects.toThrow(ConflictException);
      });

      it("la sortie reste modifiable, sans perdre le marquage", async () => {
        const { etatDesLieuxId, titulaire } = await creerDossier(userId);
        await signerEntree(etatDesLieuxId, titulaire.id);
        await avecContexte(() => soumettre(etatDesLieuxId, {}));

        const piece = await avecContexte(() => soumettre(etatDesLieuxId, { sol: { etatSortie: "M" } }));

        expect(piece).toMatchObject({ solEtatSortie: "M", ajouteeApresSignatureEntree: true });
      });

      it("aucun ajout une fois la sortie signée, même sans aucun champ", async () => {
        const { etatDesLieuxId, titulaire } = await creerDossier(userId);
        await signerEntree(etatDesLieuxId, titulaire.id);
        await signerSortie(etatDesLieuxId, titulaire.id);

        await expect(avecContexte(() => soumettre(etatDesLieuxId, {}))).rejects.toThrow(
          "aucune nouvelle pièce ne peut être ajoutée"
        );
      });

      it("créée avant la signature d'entrée : non marquée", async () => {
        const { etatDesLieuxId } = await creerDossier(userId);

        const piece = await avecContexte(() => soumettre(etatDesLieuxId, {}));

        expect(piece).toMatchObject({ ajouteeApresSignatureEntree: false });
      });
    });

    it("autre pièce présente à l'entrée : la sortie reste enregistrable", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await avecContexte(() => etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 1, libelle: "Cellier" }));
      await signerEntree(etatDesLieuxId, titulaire.id);

      const piece = await avecContexte(() =>
        etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 1, libelle: "Cellier", mur: { etatSortie: "B" } })
      );

      expect(piece.murEtatSortie).toBe("B");
    });

    it("autre pièce avant la signature d'entrée : création toujours possible", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);

      const piece = await avecContexte(() =>
        etatsDesLieuxService.submitPieceAutre(etatDesLieuxId, { numero: 2, libelle: "Dressing" })
      );

      expect(piece.libelle).toBe("Dressing");
      expect(piece.ajouteeApresSignatureEntree).toBe(false);
    });

    it("une clé ajoutée après l'entrée peut porter un commentaire de sortie", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);

      const [cle] = await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, {
          lignes: [{ typeCle: "cave", nombreSortie: 1, commentaireSortie: "Remise en cours de bail" }]
        })
      );

      expect(cle?.commentaireSortie).toBe("Remise en cours de bail");
    });
  });

  // Chantier hors connexion (option A de Jimmy, 2026-12-12) : le téléphone
  // donne un UUID v7 à chaque nouvelle ligne de clé ou d'équipement divers.
  // Rejouer un envoi dont la réponse s'est perdue met alors à jour la même
  // ligne au lieu d'en insérer une seconde.
  describe("identifiant de ligne créé par le téléphone — rejeu sans doublon", () => {
    async function clesActives(etatDesLieuxId: string) {
      return db
        .select()
        .from(etatDesLieuxCles)
        .where(and(eq(etatDesLieuxCles.etatDesLieuxId, etatDesLieuxId), isNull(etatDesLieuxCles.archivedAt)));
    }

    it("submitCles : une ligne neuve garde l'id v7 fourni ; rejouer le même envoi ne crée aucun doublon", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);
      const idImmeuble = uuidv7();
      const idAutre = uuidv7();
      const envoi = {
        lignes: [
          { id: idImmeuble, typeCle: "immeuble" as const, nombreEntree: 2 },
          { id: idAutre, typeCle: "autre" as const, libelleAutre: "Cadenas", nombreEntree: 1 }
        ]
      };

      const premier = await avecContexte(() => etatsDesLieuxService.submitCles(etatDesLieuxId, envoi));
      expect(premier.map((l) => l.id).sort()).toEqual([idImmeuble, idAutre].sort());

      await avecContexte(() => etatsDesLieuxService.submitCles(etatDesLieuxId, envoi));
      await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, {
          lignes: [{ id: idImmeuble, typeCle: "immeuble", nombreEntree: 3 }]
        })
      );

      const lignes = await clesActives(etatDesLieuxId);
      expect(lignes).toHaveLength(2);
      expect(lignes.find((l) => l.id === idImmeuble)?.nombreEntree).toBe(3);
      expect(lignes.find((l) => l.id === idAutre)?.libelleAutre).toBe("Cadenas");
    });

    it("submitEquipementsDivers : même règle, rejeu sans doublon", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);
      const id = uuidv7();
      const envoi = { lignes: [{ id, libelle: "Store banne", etatEntree: "bon" as const, nombreEntree: 1 }] };

      await avecContexte(() => etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, envoi));
      const rejoue = await avecContexte(() => etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, envoi));

      expect(rejoue).toHaveLength(1);
      expect(rejoue[0]?.id).toBe(id);
    });

    it("refuse (404) l'id d'une ligne d'un AUTRE état des lieux, sans rien écrire", async () => {
      const premier = await creerDossier(userId);
      const second = await creerDossier(userId);
      const [ligneAutreDossier] = await avecContexte(() =>
        etatsDesLieuxService.submitCles(second.etatDesLieuxId, { lignes: [{ typeCle: "cave", nombreEntree: 1 }] })
      );

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(premier.etatDesLieuxId, {
            lignes: [{ id: ligneAutreDossier!.id, typeCle: "cave", nombreEntree: 5 }]
          })
        )
      ).rejects.toThrow(NotFoundException);
      expect(await clesActives(premier.etatDesLieuxId)).toHaveLength(0);
      const [inchangee] = await db.select().from(etatDesLieuxCles).where(eq(etatDesLieuxCles.id, ligneAutreDossier!.id));
      expect(inchangee?.nombreEntree).toBe(1);
      expect(inchangee?.etatDesLieuxId).toBe(second.etatDesLieuxId);
    });

    it("refuse (404) l'id d'une ligne archivée : elle ne revient jamais par un rejeu", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);
      const id = uuidv7();
      await avecContexte(() =>
        etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ id, typeCle: "cave", nombreEntree: 1 }] })
      );
      await avecContexte(() => etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [], idsASupprimer: [id] }));

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, { lignes: [{ id, typeCle: "cave", nombreEntree: 1 }] })
        )
      ).rejects.toThrow(NotFoundException);
      expect(await clesActives(etatDesLieuxId)).toHaveLength(0);
    });

    it("refuse (404) un id inconnu qui n'est pas un UUID v7, comme avant", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, {
            lignes: [{ id: randomUUID(), typeCle: "cave", nombreEntree: 1 }]
          })
        )
      ).rejects.toThrow(NotFoundException);
      expect(await clesActives(etatDesLieuxId)).toHaveLength(0);
    });

    it("refuse (400) deux lignes neuves avec le même id dans un même envoi, sans rien écrire", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);
      const id = uuidv7();
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, {
            lignes: [
              { id, typeCle: "cave", nombreEntree: 1 },
              { id, typeCle: "parking", nombreEntree: 1 }
            ]
          })
        )
      ).rejects.toThrow(BadRequestException);
      expect(await clesActives(etatDesLieuxId)).toHaveLength(0);
    });

    it("après l'entrée signée : les règles d'une ligne neuve s'appliquent (champ 'entree' refusé ; identité + sortie acceptées, marquée ajoutée après l'entrée, rejouable)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);

      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitCles(etatDesLieuxId, {
            lignes: [{ id: uuidv7(), typeCle: "cave", nombreEntree: 1 }]
          })
        )
      ).rejects.toThrow(ConflictException);

      const id = uuidv7();
      const envoi = { lignes: [{ id, typeCle: "autre" as const, libelleAutre: "Badge", nombreSortie: 1 }] };
      await avecContexte(() => etatsDesLieuxService.submitCles(etatDesLieuxId, envoi));
      await avecContexte(() => etatsDesLieuxService.submitCles(etatDesLieuxId, envoi));

      const lignes = await clesActives(etatDesLieuxId);
      expect(lignes).toHaveLength(1);
      expect(lignes[0]?.id).toBe(id);
      expect(lignes[0]?.ajouteeApresSignatureEntree).toBe(true);
    });

    it("après la sortie signée : une ligne neuve avec id reste refusée (409)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await signerSortie(etatDesLieuxId, titulaire.id);
      await expect(
        avecContexte(() =>
          etatsDesLieuxService.submitEquipementsDivers(etatDesLieuxId, {
            lignes: [{ id: uuidv7(), libelle: "Trop tard", nombreSortie: 1 }]
          })
        )
      ).rejects.toThrow(ConflictException);
    });
  });

  // Décision 12 (2026-12-12) : une photo prise sur le téléphone porte un
  // identifiant client (UUID v7) ; la renvoyer (réponse perdue, file
  // d'envoi) rend le document déjà créé, jamais un doublon.
  describe("photos : identifiant client contre les doublons au rejeu", () => {
    const fichier = {
      originalname: "piece.jpg",
      mimetype: "image/jpeg",
      buffer: Buffer.from("contenu factice"),
      size: 16
    } as Express.Multer.File;

    function photo(etatDesLieuxId: string, identifiantClient?: string) {
      return avecContexte(() =>
        documentsService.upload(
          {
            entiteType: "etat_des_lieux",
            entiteId: etatDesLieuxId,
            categorie: "photo",
            etatDesLieuxPieceType: "sejour",
            ...(identifiantClient !== undefined && { identifiantClient })
          },
          fichier
        )
      );
    }

    async function photosDe(etatDesLieuxId: string) {
      return db.select().from(documents).where(eq(documents.entiteId, etatDesLieuxId));
    }

    it("rejouer le même envoi rend le même document, une seule ligne", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);
      const identifiantClient = uuidv7();
      const premier = await photo(etatDesLieuxId, identifiantClient);
      const second = await photo(etatDesLieuxId, identifiantClient);
      expect(second.id).toBe(premier.id);
      const lignes = await photosDe(etatDesLieuxId);
      expect(lignes).toHaveLength(1);
      expect(lignes[0]?.identifiantClient).toBe(identifiantClient);
    });

    it("sans identifiant client : rien ne change, deux envois font deux photos", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);
      await photo(etatDesLieuxId);
      await photo(etatDesLieuxId);
      const lignes = await photosDe(etatDesLieuxId);
      expect(lignes).toHaveLength(2);
      expect(lignes.every((l) => l.identifiantClient === null)).toBe(true);
    });

    it("rejeu après la sortie signée : le document déjà créé est rendu ; une photo nouvelle reste refusée (409)", async () => {
      const { etatDesLieuxId, titulaire } = await creerDossier(userId);
      const identifiantClient = uuidv7();
      const premier = await photo(etatDesLieuxId, identifiantClient);
      await signerEntree(etatDesLieuxId, titulaire.id);
      await signerSortie(etatDesLieuxId, titulaire.id);
      expect((await photo(etatDesLieuxId, identifiantClient)).id).toBe(premier.id);
      await expect(photo(etatDesLieuxId, uuidv7())).rejects.toThrow(ConflictException);
    });

    it("le même identifiant sur un autre état des lieux n'est jamais confondu", async () => {
      const dossierA = await creerDossier(userId);
      const dossierB = await creerDossier(userId);
      const identifiantClient = uuidv7();
      const a = await photo(dossierA.etatDesLieuxId, identifiantClient);
      const b = await photo(dossierB.etatDesLieuxId, identifiantClient);
      expect(b.id).not.toBe(a.id);
      expect(b.entiteId).toBe(dossierB.etatDesLieuxId);
    });

    it("le même identifiant pour une autre pièce : conflit (409), jamais le document d'une autre pièce", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);
      const identifiantClient = uuidv7();
      await photo(etatDesLieuxId, identifiantClient);
      await expect(
        avecContexte(() =>
          documentsService.upload(
            {
              entiteType: "etat_des_lieux",
              entiteId: etatDesLieuxId,
              categorie: "photo",
              etatDesLieuxPieceType: "cuisine",
              identifiantClient
            },
            fichier
          )
        )
      ).rejects.toThrow(ConflictException);
    });

    it("un identifiant client qui n'est pas un UUID v7 est refusé (400)", async () => {
      const { etatDesLieuxId } = await creerDossier(userId);
      await expect(photo(etatDesLieuxId, randomUUID())).rejects.toThrow(BadRequestException);
    });
  });
});
