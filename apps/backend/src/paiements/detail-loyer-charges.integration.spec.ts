import { randomUUID } from "crypto";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import {
  bilanRegularisationCharges,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  journalAudit,
  organisations,
  paiements,
  revisionLoyer,
  utilisateurs,
  type Database
} from "db";
import { eq, inArray } from "drizzle-orm";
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
import { ModelesCourrierModule } from "../modeles-courrier/modeles-courrier.module";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { TachesJobService } from "../taches/taches-job.service";
import { TachesModule } from "../taches/taches.module";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";
import { CreatePaiementDto } from "./dto/create-paiement.dto";
import { PaiementsModule } from "./paiements.module";
import { PaiementsService } from "./paiements.service";

// Décision 41 de Jimmy du 2026-12-17 : détail loyer / charges d'une échéance
// de loyer saisie à la main.
describe("Échéance de loyer : détail loyer / charges (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let db: Database;
  let paiementsService: PaiementsService;
  let contexte: { utilisateurId: string; organisationId: string };
  let bailId: string;

  function avecContexte<T>(fn: () => Promise<T>): Promise<T> {
    return moduleRef.get(RequestContextService).executerAvecContexte(contexte, fn);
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
    paiementsService = moduleRef.get(PaiementsService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Détail Loyer" })
      .returning();
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `detail-loyer-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Détail",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    contexte = { utilisateurId: user!.id, organisationId: organisation!.id };

    bailId = await avecContexte(async () => {
      const sci = await moduleRef.get(ScisService).create(user!.id, {
        nom: "SCI Détail Loyer",
        regimeFiscal: "IR",
        adresse: "1 rue de Test",
        codePostal: "75001",
        ville: "Paris"
      });
      const bien = await moduleRef.get(BienService).create(user!.id, {
        type: "immeuble",
        proprietaireType: "sci",
        sciId: sci.id,
        nom: "Immeuble Détail Loyer",
        adresse: "1 rue du Détail",
        codePostal: "19100",
        ville: "Brive",
        typeHabitat: "collectif",
        regimeJuridique: "copropriete"
      });
      const appartement = await moduleRef.get(AppartementsService).create({
        bienId: bien.id,
        numero: "1",
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      const bail = await moduleRef.get(BauxService).create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut: "2026-01-15",
        loyerMensuel: "650.00",
        provisionsCharges: "30.00",
        jourEcheance: 5
      });
      await moduleRef.get(BauxService).activer(bail.id);
      return bail.id;
    });
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  describe("création (« Nouveau paiement », « dont charges »)", () => {
    const echeance = { type: "loyer", montant: "500.00", dateEcheance: "2026-03-05" } as const;

    it("enregistre les charges et le loyer hors charges (total − charges)", async () => {
      const cree = await avecContexte(() => paiementsService.create({ bailId, ...echeance, charges: "30.00" }));
      const [ligne] = await db.select().from(paiements).where(eq(paiements.id, cree.id));
      expect(ligne).toMatchObject({ montant: "500.00", loyerHorsCharges: "470.00", charges: "30.00", statut: "impaye" });
    });

    it("refuse des charges supérieures au total, sans rien créer", async () => {
      const avant = await db.select().from(paiements).where(eq(paiements.bailId, bailId));
      await expect(
        avecContexte(() => paiementsService.create({ bailId, ...echeance, charges: "500.01" }))
      ).rejects.toThrow(
        new BadRequestException("Les charges (500,01 €) ne peuvent pas dépasser le montant de l'échéance (500,00 €).")
      );
      expect(await db.select().from(paiements).where(eq(paiements.bailId, bailId))).toHaveLength(avant.length);
    });

    it("refuse des charges négatives à la validation, et normalise la virgule", async () => {
      const base = { bailId, ...echeance };
      const refus = await validate(plainToInstance(CreatePaiementDto, { ...base, charges: "-1" }));
      expect(refus.map((e) => Object.values(e.constraints ?? {}))).toEqual([
        ["Montant invalide pour « dont charges » : il ne peut pas être négatif."]
      ]);
      const dto = plainToInstance(CreatePaiementDto, { ...base, charges: "30,50" });
      expect(await validate(dto)).toEqual([]);
      expect(dto.charges).toBe("30.50");
    });

    it("refuse « dont charges » pour un autre type d'échéance", async () => {
      await expect(
        avecContexte(() => paiementsService.create({ bailId, ...echeance, type: "charges", charges: "30.00" }))
      ).rejects.toThrow("« dont charges » ne concerne qu'une échéance de loyer.");
    });

    // Un desktop installé avant ce champ ne l'envoie pas.
    it("accepte encore une échéance sans « dont charges » : détail vide", async () => {
      const cree = await avecContexte(() => paiementsService.create({ bailId, ...echeance }));
      expect(cree).toMatchObject({ loyerHorsCharges: null, charges: null });
    });
  });

  describe("« Compléter loyer / charges »", () => {
    const completer = (id: string, charges = "30.00") =>
      avecContexte(() => paiementsService.completerDetail(id, { charges }));

    async function creerEcheance(dateEcheance = "2026-03-05", type: "loyer" | "charges" = "loyer"): Promise<string> {
      return avecContexte(async () => {
        const echeance = await paiementsService.create({ bailId, type, montant: "500.00", dateEcheance });
        await moduleRef.get(VersementsService).ajouter({
          paiementId: echeance.id,
          montant: "500.00",
          mode: "virement",
          dateVersement: dateEcheance
        });
        return echeance.id;
      });
    }
    const ligneDe = async (id: string) => (await db.select().from(paiements).where(eq(paiements.id, id)))[0]!;

    it("renseigne les deux montants, sans toucher au total ni au statut ; auteur, version et journal", async () => {
      const id = await creerEcheance();
      const avant = await ligneDe(id);
      expect(await completer(id)).toMatchObject({ montant: "500.00", loyerHorsCharges: "470.00", charges: "30.00" });

      const apres = await ligneDe(id);
      expect(apres).toEqual({
        ...avant,
        loyerHorsCharges: "470.00",
        charges: "30.00",
        updatedBy: contexte.utilisateurId,
        updatedAt: apres.updatedAt,
        version: avant.version + 1
      });
      expect(await db.select().from(journalAudit).where(eq(journalAudit.entiteId, id))).toMatchObject([
        {
          entiteType: "paiements",
          action: "modification",
          utilisateurId: contexte.utilisateurId,
          donneesAvant: { loyerHorsCharges: null, charges: null },
          donneesApres: { action: "completer_detail_loyer", montant: "500.00", loyerHorsCharges: "470.00", charges: "30.00" }
        }
      ]);
    });

    it("refuse un détail déjà complet, une échéance archivée, un autre type, des charges au-delà du total : rien d'écrit", async () => {
      const complete = await creerEcheance();
      await completer(complete);
      const archivee = await creerEcheance("2026-04-05");
      await avecContexte(() => paiementsService.archive(archivee));
      const autreType = await creerEcheance("2026-05-05", "charges");
      const tropDeCharges = await creerEcheance("2026-06-05");
      const ids = [complete, archivee, autreType, tropDeCharges];
      const avant = await Promise.all(ids.map(ligneDe));

      await expect(completer(complete, "40.00")).rejects.toThrow(
        new ConflictException("Le loyer et les charges de cette échéance sont déjà renseignés.")
      );
      await expect(completer(archivee)).rejects.toThrow(
        new ConflictException("Cette fiche est archivée : elle ne peut plus être modifiée.")
      );
      await expect(completer(autreType)).rejects.toThrow(
        new BadRequestException("Seule une échéance de loyer a un détail loyer / charges.")
      );
      await expect(completer(tropDeCharges, "500.01")).rejects.toThrow(BadRequestException);

      expect(await Promise.all(ids.map(ligneDe))).toEqual(avant);
      const journal = await db.select().from(journalAudit).where(inArray(journalAudit.entiteId, ids));
      expect(journal.map((l) => l.entiteId)).toEqual([complete]);
    });

    it("404 pour une échéance d'une autre organisation", async () => {
      const id = await creerEcheance();
      const [autre] = await db.insert(organisations).values({ type: "particulier", nom: "Autre" }).returning();
      await expect(
        moduleRef
          .get(RequestContextService)
          .executerAvecContexte({ ...contexte, organisationId: autre!.id }, () =>
            paiementsService.completerDetail(id, { charges: "30.00" })
          )
      ).rejects.toThrow(NotFoundException);
      expect((await ligneDe(id)).charges).toBeNull();
    });

    // Un bilan compte les versements datés dans sa période, et deux périodes
    // ne se recouvrent jamais.
    it("régularisation : compté dans le bilan suivant, jamais dans un bilan déjà enregistré", async () => {
      const declencher = (debut: string, fin: string) =>
        avecContexte(() => moduleRef.get(TachesJobService).declencherRegularisationManuelle(bailId, debut, fin));
      const mars = await creerEcheance("2026-03-05");
      const avril = await creerEcheance("2026-04-05");
      expect(await declencher("2026-01-15", "2026-03-31")).toMatchObject({ provisionsRecues: "0.00" });
      const bilansAvant = await db.select().from(bilanRegularisationCharges).where(eq(bilanRegularisationCharges.bailId, bailId));
      expect(bilansAvant).toHaveLength(1);

      await completer(mars);
      await completer(avril);
      expect(await db.select().from(bilanRegularisationCharges).where(eq(bilanRegularisationCharges.bailId, bailId))).toEqual(
        bilansAvant
      );
      // Mars, versé pendant la période déjà bilantée, n'est pas rattrapé.
      expect(await declencher("2026-04-01", "2026-05-31")).toMatchObject({ provisionsRecues: "30.00" });
    });
  });

  describe("loyerPrevu()", () => {
    it("mois plein, mois d'entrée égal à l'échéance de l'activation, rien avant le début", async () => {
      expect(await avecContexte(() => paiementsService.loyerPrevu(bailId, "2026-12-05"))).toEqual({
        prevu: { montant: "680.00", loyerHorsCharges: "650.00", charges: "30.00" }
      });
      const [entree] = await db.select().from(paiements).where(eq(paiements.bailId, bailId));
      expect(await avecContexte(() => paiementsService.loyerPrevu(bailId, "2026-01-15"))).toEqual({
        prevu: { montant: entree!.montant, loyerHorsCharges: entree!.loyerHorsCharges, charges: entree!.charges }
      });
      expect(await avecContexte(() => paiementsService.loyerPrevu(bailId, "2025-12-05"))).toEqual({ prevu: null });
    });

    it("avant une révision : l'ancien loyer ; une correction de loyer n'est pas un changement daté", async () => {
      const commun = { bailId, loyerApres: "650.00", organisationId: contexte.organisationId, motif: "Essai" };
      await db.insert(revisionLoyer).values([
        { ...commun, nature: "indexation", dateEffet: "2026-07-01", loyerAvant: "640.00" },
        { ...commun, nature: "correction", dateEffet: "2026-09-01", loyerAvant: "999.00" }
      ]);
      const montantDe = async (date: string) =>
        (await avecContexte(() => paiementsService.loyerPrevu(bailId, date))).prevu?.montant;
      expect(await montantDe("2026-06-05")).toBe("670.00");
      expect(await montantDe("2026-08-05")).toBe("680.00");
    });

    it("404 pour un bail d'une autre organisation", async () => {
      const [autre] = await db.insert(organisations).values({ type: "particulier", nom: "Autre" }).returning();
      await expect(
        moduleRef
          .get(RequestContextService)
          .executerAvecContexte({ ...contexte, organisationId: autre!.id }, () =>
            paiementsService.loyerPrevu(bailId, "2026-12-05")
          )
      ).rejects.toThrow(NotFoundException);
    });
  });
});
