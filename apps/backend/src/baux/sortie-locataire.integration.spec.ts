import { randomUUID } from "crypto";
import { rm } from "fs/promises";
import os from "os";
import path from "path";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  bailSortie,
  baux as tableBaux,
  bilanRegularisationCharges,
  bien as tableBien,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  etatsDesLieux,
  journalAudit,
  organisations,
  paiements,
  revisionLoyer,
  utilisateurs,
  versements,
  type Database
} from "db";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CommonModule } from "../common/common.module";
import { RequestContextService } from "../common/request-context";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { PaiementsModule } from "../paiements/paiements.module";
import { RemboursementsModule } from "../remboursements/remboursements.module";
import { RemboursementsService } from "../remboursements/remboursements.service";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { TableauDeBordModule } from "../tableau-de-bord/tableau-de-bord.module";
import { TableauDeBordService } from "../tableau-de-bord/tableau-de-bord.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";
import { BauxModule } from "./baux.module";
import { BauxService } from "./baux.service";
import type { EnregistrerSortieDto } from "./dto/sortie-locataire.dto";
import { PreavisService } from "./preavis.service";
import { SortieLocataireService } from "./sortie-locataire.service";

function justificatif(): Express.Multer.File {
  const contenu = "compte provisoire de l'immeuble";
  return {
    originalname: "arrete-provisoire.pdf",
    mimetype: "application/pdf",
    buffer: Buffer.from(contenu, "utf8"),
    size: Buffer.byteLength(contenu, "utf8")
  } as Express.Multer.File;
}

// Sortie du locataire : remise des clés et restitution du dépôt de
// garantie (petites suites, commit 11, étape 3 ; décisions de Jimmy du
// 2026-11-30). Bail : loyer 700 € hors charges, dépôt 1 000 €, entré le
// 01/01/2025, résilié au 31/01/2026. Date du jour (Paris) figée au
// 10/05/2026 : seul `Date` est simulé.
describe("Sortie du locataire : remise des clés et restitution du dépôt (intégration Postgres réelle)", () => {
  const storageDirTest = path.join(os.tmpdir(), `appli-immo-test-sortie-${randomUUID()}`);
  process.env["DOCUMENTS_STORAGE_DIR"] = storageDirTest;

  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let db: Database;
  let requestContextService: RequestContextService;
  let sortieService: SortieLocataireService;
  let bauxService: BauxService;
  let versementsService: VersementsService;
  let remboursementsService: RemboursementsService;
  let tableauDeBordService: TableauDeBordService;
  let userId: string;
  let organisationId: string;
  let autreOrganisationId: string;
  let sciId: string;

  const dansMonOrganisation = <T>(fn: () => Promise<T>): Promise<T> =>
    requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, fn);
  const dansUneAutreOrganisation = <T>(fn: () => Promise<T>): Promise<T> =>
    requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId: autreOrganisationId }, fn);

  const remise = (surcharges: Partial<EnregistrerSortieDto> = {}): EnregistrerSortieDto => ({
    dateRemiseCles: "2026-01-31",
    modeRemiseCles: "main_propre",
    nouvelleAdresseLocataire: "5 rue Neuve, 75011 Paris",
    adresseTransmiseLe: "2026-01-31",
    etatDesLieuxSortie: "non_renseigne",
    ...surcharges
  });

  async function creerBien(typeHabitat: "collectif" | "individuel" | null) {
    return dansMonOrganisation(() =>
      moduleRef.get(BienService).create(userId, {
        type: "immeuble",
        proprietaireType: "sci",
        sciId,
        nom: `Immeuble ${randomUUID().slice(0, 6)}`,
        adresse: "1 rue de la Sortie",
        codePostal: "75001",
        ville: "Paris",
        ...(typeHabitat ? { typeHabitat } : {}),
        regimeJuridique: "copropriete"
      })
    );
  }

  // Bail actif avec le dépôt encaissé (versement de `verse` €).
  async function bailActif(
    options: { typeHabitat?: "collectif" | "individuel" | null; verse?: string; provisionsCharges?: string } = {}
  ) {
    const bien = await creerBien(options.typeHabitat === undefined ? "collectif" : options.typeHabitat);
    return dansMonOrganisation(async () => {
      const appartement = await moduleRef.get(AppartementsService).create({
        bienId: bien.id,
        numero: "1",
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      // Meublé (vide avant le lot A du 2026-12-11) : loyer de 700 € et dépôt
      // de 1 000 € conservés, car toutes les assertions en dépendent
      // (majoration de 10 % du loyer, provision de 20 % du dépôt). Le
      // plafond d'un meublé (deux mois, art. 25-6) les accepte ; la sortie
      // et la restitution ne dépendent pas du type de bail.
      const bail = await bauxService.create({
        appartementId: appartement.id,
        typeBail: "meuble",
        dateDebut: "2025-01-01",
        loyerMensuel: "700.00",
        depotGarantie: "1000.00",
        ...(options.provisionsCharges ? { provisionsCharges: options.provisionsCharges } : {}),
        jourEcheance: 1
      });
      await bauxService.activer(bail.id);
      const [depot] = await db
        .select()
        .from(paiements)
        .where(and(eq(paiements.bailId, bail.id), eq(paiements.type, "depot_garantie")));
      await versementsService.ajouter({
        paiementId: depot!.id,
        montant: options.verse ?? "1000.00",
        mode: "virement",
        dateVersement: "2025-01-01"
      });
      return { bailId: bail.id, bienId: bien.id, appartementId: appartement.id, depotId: depot!.id };
    });
  }

  async function bailResilie(
    options: { typeHabitat?: "collectif" | "individuel" | null; verse?: string; provisionsCharges?: string } = {}
  ) {
    const bail = await bailActif(options);
    await dansMonOrganisation(() => bauxService.resilier(bail.bailId, { dateFin: "2026-01-31" }));
    return bail;
  }

  const lignesSortie = (bailId: string) => db.select().from(bailSortie).where(eq(bailSortie.bailId, bailId));

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-05-10T10:00:00Z"));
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
        RemboursementsModule,
        TableauDeBordModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    requestContextService = moduleRef.get(RequestContextService);
    sortieService = moduleRef.get(SortieLocataireService);
    bauxService = moduleRef.get(BauxService);
    versementsService = moduleRef.get(VersementsService);
    remboursementsService = moduleRef.get(RemboursementsService);
    tableauDeBordService = moduleRef.get(TableauDeBordService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Organisation Sortie" }).returning();
    const [autre] = await db.insert(organisations).values({ type: "particulier", nom: "Autre Organisation Sortie" }).returning();
    organisationId = organisation!.id;
    autreOrganisationId = autre!.id;
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId,
        email: `sortie-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Sortie",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    userId = user!.id;
    const sci = await moduleRef.get(ScisService).create(userId, {
      nom: "SCI Sortie",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    sciId = sci.id;
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
    vi.useRealTimers();
  });

  afterAll(async () => {
    await rootDb.$client.end();
    await rm(storageDirTest, { recursive: true, force: true });
  });

  describe("ordre des refus : 404 → 409 → 400", () => {
    it("bail d'une autre organisation : 404 « Bail introuvable » sur les quatre routes, rien n'est écrit", async () => {
      const { bailId } = await bailResilie();
      await expect(dansUneAutreOrganisation(() => sortieService.consulter(bailId))).rejects.toThrow(NotFoundException);
      await expect(dansUneAutreOrganisation(() => sortieService.enregistrer(bailId, remise()))).rejects.toThrow("Bail introuvable");
      await expect(dansUneAutreOrganisation(() => sortieService.modifier(bailId, { ...remise(), version: 1 }))).rejects.toThrow(
        NotFoundException
      );
      await expect(dansUneAutreOrganisation(() => sortieService.archiver(bailId))).rejects.toThrow(NotFoundException);
      expect(await lignesSortie(bailId)).toHaveLength(0);
    });

    it("bail actif : 409 avant le 400 d'une provision hors plafond", async () => {
      const { bailId } = await bailActif();
      const refus = dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ provisionConservee: "999.00" })));
      await expect(refus).rejects.toThrow(ConflictException);
      await expect(refus).rejects.toThrow(
        "La sortie du locataire ne s'enregistre que pour un bail en préavis ou résilié (statut actuel : actif)."
      );
      expect(await lignesSortie(bailId)).toHaveLength(0);
    });

    it("bail résilié : 400 pour une provision au-delà de 20 % du dépôt RÉELLEMENT reçu, une date future ou un logement individuel", async () => {
      const { bailId } = await bailResilie({ verse: "500.00" });
      const auDela = dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ provisionConservee: "100.01" })));
      await expect(auDela).rejects.toThrow(BadRequestException);
      await expect(auDela).rejects.toThrow(
        "La provision conservée (100,01 €) dépasse 20 % du dépôt réellement reçu : 100,00 € au plus (loi n° 89-462, art. 22)."
      );
      await expect(dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ dateRemiseCles: "2026-05-11" })))).rejects.toThrow(
        "La date de remise des clés (11/05/2026) ne peut pas être postérieure à aujourd'hui (10/05/2026)."
      );
      expect(await lignesSortie(bailId)).toHaveLength(0);

      const individuel = await bailResilie({ typeHabitat: "individuel" });
      await expect(
        dansMonOrganisation(() => sortieService.enregistrer(individuel.bailId, remise({ provisionConservee: "10.00" })))
      ).rejects.toThrow("Le logement n'est pas dans un immeuble collectif (type d'habitat « individuel »)");
    });
  });

  describe("enregistrer, modifier, archiver", () => {
    it("bail résilié : la sortie est enregistrée, la situation calculée (date limite à deux mois), l'action journalisée", async () => {
      const { bailId } = await bailResilie();
      const resultat = await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      expect(resultat.actif).toMatchObject({
        bailId,
        dateRemiseCles: "2026-01-31",
        modeRemiseCles: "main_propre",
        etatDesLieuxSortie: "non_renseigne",
        provisionConservee: null,
        soldeImmediatConvenu: false,
        version: 1,
        archivedAt: null
      });
      expect(resultat.contexte).toMatchObject({
        statutBail: "resilie",
        typeHabitat: "collectif",
        depotRecuCentimes: 100000,
        plafondProvisionCentimes: 20000,
        loyerHorsChargesCentimes: 70000
      });
      expect(resultat.situation?.principal).toMatchObject({ montantDuCentimes: 100000, dateLimite: "2026-03-31", dateReglement: null });
      // Non restitué au 10/05/2026 : périodes au 01/04 et au 01/05.
      expect(resultat.situation?.principal.majoration).toMatchObject({ periodes: 2, montantCentimes: 14000, enCours: true });
      expect(resultat.preremplissage).toEqual({
        nature: "principal",
        montantOrigineCentimes: 100000,
        montantRembourseCentimes: 100000,
        motifRetenue: null
      });
      const audit = await db.select().from(journalAudit).where(eq(journalAudit.entiteId, resultat.actif!.id));
      expect(audit).toHaveLength(1);
      expect(audit[0]!.donneesApres).toMatchObject({ action: "enregistrement", bailId });
    });

    it("bail en préavis : accepté ; une seconde saisie est refusée (409, modifiez la sortie existante)", async () => {
      const { bailId } = await bailActif();
      await dansMonOrganisation(() =>
        moduleRef.get(PreavisService).declarer(bailId, {
          auteur: "locataire",
          dateReception: "2026-02-15",
          modeRemise: "lrar",
          dureeMois: 3,
          motifReduit: null,
          dateFin: "2026-05-15"
        })
      );
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ dateRemiseCles: "2026-05-02" })));
      const seconde = dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      await expect(seconde).rejects.toThrow(ConflictException);
      await expect(seconde).rejects.toThrow("Une sortie du locataire est déjà enregistrée pour ce bail : modifiez-la.");
      expect(await lignesSortie(bailId)).toHaveLength(1);
    });

    it("modification : avec la version lue, corrigée en place (version + 1) ; avec une version périmée, 409 et rien n'est écrit", async () => {
      const { bailId } = await bailResilie();
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      const modifiee = await dansMonOrganisation(() =>
        sortieService.modifier(bailId, { ...remise({ etatDesLieuxSortie: "conforme", modeRemiseCles: "lrar" }), version: 1 })
      );
      expect(modifiee.actif).toMatchObject({ etatDesLieuxSortie: "conforme", modeRemiseCles: "lrar", version: 2 });
      expect(modifiee.situation?.principal.dateLimite).toBe("2026-02-28");

      const perimee = dansMonOrganisation(() => sortieService.modifier(bailId, { ...remise(), version: 1 }));
      await expect(perimee).rejects.toThrow(ConflictException);
      await expect(perimee).rejects.toThrow("La sortie du locataire a été modifiée entre-temps : rechargez la fiche.");
      const lignes = await lignesSortie(bailId);
      expect(lignes).toHaveLength(1);
      expect(lignes[0]).toMatchObject({ etatDesLieuxSortie: "conforme", version: 2 });
    });

    it("bail archivé après la résiliation : la sortie reste modifiable (date d'approbation des comptes, délai du solde)", async () => {
      const { bailId } = await bailResilie();
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ provisionConservee: "200.00" })));
      await dansMonOrganisation(() => bauxService.archive(bailId));
      const modifiee = await dansMonOrganisation(() =>
        sortieService.modifier(bailId, { ...remise({ provisionConservee: "200.00", dateApprobationComptesImmeuble: "2026-03-31" }), version: 1 })
      );
      expect(modifiee.contexte.statutBail).toBe("archive");
      expect(modifiee.situation?.solde).toMatchObject({ montantDuCentimes: 20000, dateLimite: "2026-04-30" });
      // Une nouvelle sortie reste refusée sur un bail archivé.
      await dansMonOrganisation(() => sortieService.archiver(bailId));
      await expect(dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()))).rejects.toThrow(
        "La sortie du locataire ne s'enregistre que pour un bail en préavis ou résilié (statut actuel : archive)."
      );
    });

    it("date d'approbation impossible : 400, jamais une erreur de la base", async () => {
      const { bailId } = await bailResilie();
      const refus = dansMonOrganisation(() =>
        sortieService.enregistrer(bailId, remise({ provisionConservee: "200.00", dateApprobationComptesImmeuble: "2027-02-30" }))
      );
      await expect(refus).rejects.toThrow(BadRequestException);
      await expect(refus).rejects.toThrow("Date d'approbation des comptes invalide : 2027-02-30.");
    });

    it("archivage : la sortie passe dans l'historique, une nouvelle saisie redevient possible ; modifier sans sortie active → 409", async () => {
      const { bailId } = await bailResilie();
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      const archivee = await dansMonOrganisation(() => sortieService.archiver(bailId));
      expect(archivee.actif).toBeNull();
      expect(archivee.historique).toHaveLength(1);
      expect(archivee.situation).toBeNull();

      await expect(dansMonOrganisation(() => sortieService.modifier(bailId, { ...remise(), version: 2 }))).rejects.toThrow(
        "Aucune sortie du locataire n'est enregistrée pour ce bail."
      );
      await expect(dansMonOrganisation(() => sortieService.archiver(bailId))).rejects.toThrow(ConflictException);
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ dateRemiseCles: "2026-02-02" })));
      const lignes = await lignesSortie(bailId);
      expect(lignes.filter((ligne) => ligne.archivedAt === null)).toHaveLength(1);
      expect(lignes).toHaveLength(2);
    });
  });

  describe("situation de restitution (lecture calculée par packages/core)", () => {
    it("préremplit l'adresse depuis l'état des lieux ; aucune sortie → situation absente", async () => {
      const { bailId } = await bailResilie();
      await db.insert(etatsDesLieux).values({ bailId, nouvelleAdresseLocataire: "12 avenue du Départ, 69001 Lyon" });
      const lecture = await dansMonOrganisation(() => sortieService.consulter(bailId));
      expect(lecture.actif).toBeNull();
      expect(lecture.situation).toBeNull();
      expect(lecture.contexte).toMatchObject({ adresseEtatDesLieux: "12 avenue du Départ, 69001 Lyon" });
    });

    it("loyer révisé après la remise des clés : la majoration prend le loyer en vigueur à la remise (décision 11.11)", async () => {
      const { bailId } = await bailResilie();
      await db.insert(revisionLoyer).values({
        bailId,
        organisationId,
        dateEffet: "2026-03-01",
        loyerAvant: "680.00",
        loyerApres: "700.00",
        trimestreReference: 4,
        anneeReference: 2025,
        indiceReferenceValeur: "145.00",
        indicePrecedentValeur: "141.00",
        // Ligne sans tâche (révision hors Briky) : motif obligatoire
        // depuis le lot B4 (CHECK revision_loyer_motif_si_sans_tache).
        motif: "Révision faite hors Briky (test)"
      });
      const resultat = await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      expect(resultat.contexte).toMatchObject({ loyerHorsChargesCentimes: 68000 });
      expect(resultat.situation?.principal.majoration).toMatchObject({ periodes: 2, montantCentimes: 13600 });
    });

    it("correction du loyer après la remise des clés : ignorée, le loyer en vigueur reste celui du bail (lot B4, décision 1)", async () => {
      const { bailId } = await bailResilie();
      // Correction d'une erreur de saisie : elle vaut depuis la dernière
      // indexation, jamais comme un changement de loyer daté.
      await db.insert(revisionLoyer).values({
        bailId,
        organisationId,
        nature: "correction",
        motif: "Erreur de saisie du loyer",
        dateEffet: "2026-03-01",
        loyerAvant: "999.00",
        loyerApres: "680.00"
      });
      const resultat = await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      // 700 € : loyer du bail (bailResilie), pas les 999 € « avant » de la correction.
      expect(resultat.contexte).toMatchObject({ loyerHorsChargesCentimes: 70000 });
    });

    it("immeuble collectif : restitution provisoire avec la provision (motif + justificatif), puis solde en attente de l'approbation des comptes", async () => {
      const { bailId, depotId } = await bailResilie();
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ provisionConservee: "200.00" })));
      await dansMonOrganisation(() =>
        remboursementsService.create(
          {
            bailId,
            paiementId: depotId,
            type: "depot_garantie",
            montantOrigine: "1000.00",
            montantRembourse: "800.00",
            dateRemboursement: "2026-03-20",
            mode: "virement",
            motifRetenue: "provision_immeuble_collectif"
          },
          justificatif()
        )
      );
      const lecture = await dansMonOrganisation(() => sortieService.consulter(bailId));
      expect(lecture.situation?.principal).toMatchObject({ montantDuCentimes: 80000, dateReglement: "2026-03-20", majoration: null });
      expect(lecture.situation?.solde).toMatchObject({
        montantDuCentimes: 20000,
        dateLimite: null,
        libelleDateManquante: "Date d'approbation des comptes à saisir"
      });
      expect(lecture.enAttente.map((obligation) => obligation.nature)).toEqual(["solde"]);
      expect(lecture.preremplissage).toEqual({ nature: "solde", montantOrigineCentimes: 20000, montantRembourseCentimes: 20000, motifRetenue: null });
    });

    it("type d'habitat devenu « individuel » après la saisie d'une provision : anomalie signalée, pas d'erreur 500", async () => {
      const { bailId, bienId } = await bailResilie();
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ provisionConservee: "200.00" })));
      await db.update(tableBien).set({ typeHabitat: "individuel" }).where(eq(tableBien.id, bienId));
      const lecture = await dansMonOrganisation(() => sortieService.consulter(bailId));
      expect(lecture.situation).toBeNull();
      expect(lecture.anomalie).toContain("Le logement n'est pas dans un immeuble collectif");
    });

    it("loyer du bail non renseigné : délais et montants calculés, majoration retirée avec un message ; la carte garde la ligne", async () => {
      const { bailId } = await bailResilie();
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      await db.update(tableBaux).set({ loyerMensuel: null }).where(eq(tableBaux.id, bailId));
      const lecture = await dansMonOrganisation(() => sortieService.consulter(bailId));
      expect(lecture.situation?.principal).toMatchObject({ montantDuCentimes: 100000, dateLimite: "2026-03-31", majoration: null });
      expect(lecture.anomalie).toBe("Loyer mensuel du bail non renseigné : la majoration indicative ne peut pas être calculée.");
      const lignes = await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser());
      expect(lignes).toHaveLength(1);
      expect(lignes[0]).toMatchObject({ restitution: { dateLimite: "2026-03-31", majoration: null }, anomalie: lecture.anomalie });
    });

    it("situation incalculable (type d'habitat changé) : la carte garde la ligne avec la date limite et le message", async () => {
      const { bailId, bienId } = await bailResilie();
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ provisionConservee: "200.00" })));
      await db.update(tableBien).set({ typeHabitat: "individuel" }).where(eq(tableBien.id, bienId));
      const lignes = await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser());
      expect(lignes).toHaveLength(1);
      expect(lignes[0]).toMatchObject({ restitution: { nature: "principal", montantDuCentimes: 100000, dateLimite: "2026-03-31" } });
      expect(lignes[0]!.anomalie).toContain("Le logement n'est pas dans un immeuble collectif");
    });

    it("dépôt reçu = versements actifs seulement (décision 11.8)", async () => {
      const { bailId, depotId } = await bailResilie();
      await db.update(versements).set({ archivedAt: new Date() }).where(eq(versements.paiementId, depotId));
      const lecture = await dansMonOrganisation(() => sortieService.consulter(bailId));
      expect(lecture.contexte).toMatchObject({ depotRecuCentimes: 0, plafondProvisionCentimes: 0 });
    });
  });

  describe("remboursement : motif « provision immeuble collectif (art. 22) »", () => {
    const provisoire = (bailId: string, depotId: string, montantRembourse: string) => ({
      bailId,
      paiementId: depotId,
      type: "depot_garantie" as const,
      montantOrigine: "1000.00",
      montantRembourse,
      dateRemboursement: "2026-03-20",
      mode: "virement" as const,
      motifRetenue: "provision_immeuble_collectif" as const
    });

    it("justificatif obligatoire, comme toute retenue", async () => {
      const { bailId, depotId } = await bailResilie();
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ provisionConservee: "200.00" })));
      await expect(dansMonOrganisation(() => remboursementsService.create(provisoire(bailId, depotId, "800.00")))).rejects.toThrow(
        "Un motif de retenue et un justificatif sont requis lorsque le montant remboursé est inférieur au montant reçu."
      );
    });

    it("sans provision enregistrée dans la sortie du locataire : 409 ; retenue différente de la provision : 400", async () => {
      const { bailId, depotId } = await bailResilie();
      const sansSortie = dansMonOrganisation(() => remboursementsService.create(provisoire(bailId, depotId, "800.00"), justificatif()));
      await expect(sansSortie).rejects.toThrow(ConflictException);
      await expect(sansSortie).rejects.toThrow(
        "Aucune provision n'est enregistrée dans la sortie du locataire de ce bail : enregistrez-la d'abord (fiche du bail, « Sortie du locataire »)."
      );
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ provisionConservee: "200.00" })));
      const ecart = dansMonOrganisation(() => remboursementsService.create(provisoire(bailId, depotId, "850.00"), justificatif()));
      await expect(ecart).rejects.toThrow(BadRequestException);
      await expect(ecart).rejects.toThrow(
        "La retenue « provision immeuble collectif » (150,00 €) doit être égale à la provision enregistrée dans la sortie du locataire (200,00 €)."
      );
    });
  });

  describe("carte « Sorties à régulariser » du tableau de bord (restitution)", () => {
    it("liste les sorties dont une restitution est en attente, de l'organisation seulement ; sort de la liste une fois réglée", async () => {
      const { bailId, depotId, appartementId } = await bailResilie();
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      const lignes = await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser());
      expect(lignes).toHaveLength(1);
      expect(lignes[0]).toMatchObject({
        bailId,
        appartementId,
        appartementNumero: "1",
        restitution: {
          nature: "principal",
          montantDuCentimes: 100000,
          dateLimite: "2026-03-31",
          majoration: { periodes: 2, montantCentimes: 14000, enCours: true }
        },
        // Bail sans provisions : aucune régularisation de sortie.
        regularisationCharges: null
      });
      expect(await dansUneAutreOrganisation(() => tableauDeBordService.getSortiesARegulariser())).toEqual([]);

      await dansMonOrganisation(() =>
        remboursementsService.create({
          bailId,
          paiementId: depotId,
          type: "depot_garantie",
          montantOrigine: "1000.00",
          montantRembourse: "1000.00",
          dateRemboursement: "2026-05-10",
          mode: "virement"
        })
      );
      expect(await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser())).toEqual([]);
    });
  });

  // Petites suites, commit 8 : régularisation des charges de sortie
  // (décisions de Jimmy du 2026-12-01). Bail avec 50 € de provisions par
  // mois ; bilans insérés directement (le calcul lui-même est couvert par
  // les tests de la régularisation des charges).
  describe("régularisation des charges de sortie (commit 8)", () => {
    async function bilan(bailId: string, periodeDebut: string, periodeFin: string) {
      await db.insert(bilanRegularisationCharges).values({
        bailId,
        organisationId,
        periodeDebut,
        periodeFin,
        provisionsRecues: "650.00",
        chargesReelles: "600.00",
        solde: "50.00",
        sens: "faveur_locataire"
      });
    }

    function remboursementComplet(bailId: string, depotId: string) {
      return dansMonOrganisation(() =>
        remboursementsService.create({
          bailId,
          paiementId: depotId,
          type: "depot_garantie",
          montantOrigine: "1000.00",
          montantRembourse: "1000.00",
          dateRemboursement: "2026-03-20",
          mode: "virement"
        })
      );
    }

    it("bail avec provisions sans bilan : signalé (période du début du bail à la date de fin, date limite de restitution)", async () => {
      const { bailId } = await bailResilie({ provisionsCharges: "50.00" });
      const lecture = await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      expect(lecture.regularisationCharges).toEqual({
        etat: "a_faire",
        nature: "unique",
        periodeDebut: "2025-01-01",
        periodeFin: "2026-01-31",
        dateLimiteRestitution: "2026-03-31"
      });
      const lignes = await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser());
      expect(lignes).toHaveLength(1);
      expect(lignes[0]).toMatchObject({ bailId, regularisationCharges: { etat: "a_faire", periodeFin: "2026-01-31" } });
    });

    it("bilan jusqu'à la date de fin : plus signalé ; bilan antérieur : période dès son lendemain", async () => {
      const { bailId } = await bailResilie({ provisionsCharges: "50.00" });
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      await bilan(bailId, "2025-01-01", "2025-12-31");
      expect((await dansMonOrganisation(() => sortieService.consulter(bailId))).regularisationCharges).toMatchObject({
        etat: "a_faire",
        periodeDebut: "2026-01-01"
      });
      await bilan(bailId, "2026-01-01", "2026-01-31");
      expect((await dansMonOrganisation(() => sortieService.consulter(bailId))).regularisationCharges).toEqual({ etat: "faite" });
      // La restitution reste due : la ligne de la carte reste, sans régularisation.
      const lignes = await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser());
      expect(lignes).toHaveLength(1);
      expect(lignes[0]!.regularisationCharges).toBeNull();
    });

    it("bail sans provisions : rien à régulariser", async () => {
      const { bailId } = await bailResilie();
      const lecture = await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      expect(lecture.regularisationCharges).toEqual({ etat: "sans_provisions" });
    });

    it("dépôt intégralement restitué mais régularisation à faire : la ligne de la carte est gardée ; retirée une fois le bilan fait", async () => {
      const { bailId, depotId } = await bailResilie({ provisionsCharges: "50.00" });
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      await remboursementComplet(bailId, depotId);
      const lignes = await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser());
      expect(lignes).toHaveLength(1);
      expect(lignes[0]).toMatchObject({ bailId, restitution: null, regularisationCharges: { etat: "a_faire" } });
      await bilan(bailId, "2025-01-01", "2026-01-31");
      expect(await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser())).toEqual([]);
    });

    it("immeuble collectif avec provision : provisoire, puis définitive (approbation à saisir, puis date limite du solde), faite au solde du dépôt", async () => {
      const { bailId, depotId } = await bailResilie({ provisionsCharges: "50.00" });
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ provisionConservee: "200.00" })));
      expect((await dansMonOrganisation(() => sortieService.consulter(bailId))).regularisationCharges).toMatchObject({
        etat: "a_faire",
        nature: "provisoire"
      });

      await bilan(bailId, "2025-01-01", "2026-01-31");
      expect((await dansMonOrganisation(() => sortieService.consulter(bailId))).regularisationCharges).toEqual({
        etat: "definitive_a_faire",
        dateLimite: null,
        libelleDateManquante: "Date d'approbation des comptes à saisir"
      });
      const modifiee = await dansMonOrganisation(() =>
        sortieService.modifier(bailId, { ...remise({ provisionConservee: "200.00", dateApprobationComptesImmeuble: "2026-03-31" }), version: 1 })
      );
      expect(modifiee.regularisationCharges).toEqual({ etat: "definitive_a_faire", dateLimite: "2026-04-30", libelleDateManquante: null });

      // Restitution provisoire (provision conservée), puis solde du dépôt.
      await dansMonOrganisation(() =>
        remboursementsService.create(
          {
            bailId,
            paiementId: depotId,
            type: "depot_garantie",
            montantOrigine: "1000.00",
            montantRembourse: "800.00",
            dateRemboursement: "2026-03-20",
            mode: "virement",
            motifRetenue: "provision_immeuble_collectif"
          },
          justificatif()
        )
      );
      const avantSolde = await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser());
      expect(avantSolde).toHaveLength(1);
      expect(avantSolde[0]).toMatchObject({ restitution: { nature: "solde" }, regularisationCharges: { etat: "definitive_a_faire" } });

      await dansMonOrganisation(() =>
        remboursementsService.create({
          bailId,
          paiementId: depotId,
          type: "depot_garantie",
          montantOrigine: "200.00",
          montantRembourse: "200.00",
          dateRemboursement: "2026-04-20",
          mode: "virement"
        })
      );
      expect((await dansMonOrganisation(() => sortieService.consulter(bailId))).regularisationCharges).toEqual({ etat: "faite" });
      expect(await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser())).toEqual([]);
    });

    // Signalement Q2 (décision de Jimmy du 2026-12-04, 08 h 40) : solde
    // réglé AVANT la saisie de la date d'approbation des comptes : accepté
    // (« faite »), signalé dans la lecture de la sortie et sur la carte, sans
    // bloquer ; disparaît une fois la date saisie.
    it("Q2 : solde réglé sans date d'approbation saisie : faite, signalée (lecture et carte) ; signalement retiré une fois la date saisie", async () => {
      const { bailId, depotId } = await bailResilie({ provisionsCharges: "50.00" });
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise({ provisionConservee: "200.00" })));
      await bilan(bailId, "2025-01-01", "2026-01-31");
      await dansMonOrganisation(() =>
        remboursementsService.create(
          {
            bailId,
            paiementId: depotId,
            type: "depot_garantie",
            montantOrigine: "1000.00",
            montantRembourse: "800.00",
            dateRemboursement: "2026-03-20",
            mode: "virement",
            motifRetenue: "provision_immeuble_collectif"
          },
          justificatif()
        )
      );
      expect((await dansMonOrganisation(() => sortieService.consulter(bailId))).signalementApprobation).toBeNull();
      await dansMonOrganisation(() =>
        remboursementsService.create({
          bailId,
          paiementId: depotId,
          type: "depot_garantie",
          montantOrigine: "200.00",
          montantRembourse: "200.00",
          dateRemboursement: "2026-04-20",
          mode: "virement"
        })
      );

      const signalement =
        "Solde du dépôt réglé le 20/04/2026 avant la saisie de la date d'approbation des comptes de l'immeuble : saisissez cette date pour vérifier la régularisation définitive.";
      const lecture = await dansMonOrganisation(() => sortieService.consulter(bailId));
      expect(lecture.regularisationCharges).toEqual({ etat: "faite" });
      expect(lecture.signalementApprobation).toBe(signalement);
      const lignes = await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser());
      expect(lignes).toEqual([
        expect.objectContaining({ bailId, restitution: null, regularisationCharges: null, signalementApprobation: signalement })
      ]);

      const modifiee = await dansMonOrganisation(() =>
        sortieService.modifier(bailId, { ...remise({ provisionConservee: "200.00", dateApprobationComptesImmeuble: "2026-04-10" }), version: 1 })
      );
      expect(modifiee.signalementApprobation).toBeNull();
      expect(modifiee.regularisationCharges).toEqual({ etat: "faite" });
      expect(await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser())).toEqual([]);
    });

    it("cloisonnement : une autre organisation ne voit pas la ligne de régularisation", async () => {
      const { bailId, depotId } = await bailResilie({ provisionsCharges: "50.00" });
      await dansMonOrganisation(() => sortieService.enregistrer(bailId, remise()));
      await remboursementComplet(bailId, depotId);
      expect(await dansMonOrganisation(() => tableauDeBordService.getSortiesARegulariser())).toHaveLength(1);
      expect(await dansUneAutreOrganisation(() => tableauDeBordService.getSortiesARegulariser())).toEqual([]);
    });
  });
});
