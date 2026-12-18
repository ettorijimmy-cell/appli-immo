import { randomUUID } from "crypto";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  appartements,
  baux,
  bilanRegularisationCharges,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  organisations,
  paiements,
  utilisateurs,
  versements,
  type Database
} from "db";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CommonModule } from "../common/common.module";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { DepensesModule } from "../depenses/depenses.module";
import { DepensesService } from "../depenses/depenses.service";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";

// Décision 12 du 2026-12-14 (défaut D8) : un versement ou une dépense
// récupérable daté dans une période de charges déjà régularisée est
// enregistré, avec un avertissement (jamais un refus).
const PERIODE = { periodeDebut: "2025-01-01", periodeFin: "2025-12-31" };
const MESSAGE_PERIODE = "période de charges déjà régularisée (du 01/01/2025 au 31/12/2025)";

describe("Saisie dans une période de charges déjà régularisée (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let db: Database;
  let versementsService: VersementsService;
  let depensesService: DepensesService;
  let userId: string;
  let organisationId: string;
  let bienId: string;
  let appartementId: string;
  let autreAppartementId: string;
  let bailId: string;

  async function creerEcheance(type: "loyer" | "charges" | "depot_garantie", loyerHorsCharges: string | null) {
    const [paiement] = await db
      .insert(paiements)
      .values({
        bailId,
        type,
        montant: "700.00",
        dateEcheance: "2025-06-01",
        loyerHorsCharges,
        charges: loyerHorsCharges === null ? null : "100.00"
      })
      .returning();
    return paiement!.id;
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
        VersementsModule,
        DepensesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();
    versementsService = moduleRef.get(VersementsService);
    depensesService = moduleRef.get(DepensesService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Organisation D8" }).returning();
    organisationId = organisation!.id;
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId,
        email: `periode-regularisee-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "D8",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    userId = user!.id;
    const sci = await moduleRef.get(ScisService).create(userId, {
      nom: "SCI D8",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await moduleRef.get(BienService).create(userId, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble D8",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    bienId = bien.id;
    const appartementsService = moduleRef.get(AppartementsService);
    const lot = { type: "T2", nombrePiecesPrincipales: 2, modeChauffage: "individuel", modeEauChaude: "individuel" } as const;
    appartementId = (await appartementsService.create({ bienId, numero: "1", tantieme: "600.00", ...lot })).id;
    autreAppartementId = (await appartementsService.create({ bienId, numero: "2", tantieme: "400.00", ...lot })).id;

    const [bail] = await db
      .insert(baux)
      .values({
        appartementId,
        typeBail: "vide",
        dateDebut: "2025-01-01",
        statut: "actif",
        loyerMensuel: "600.00",
        provisionsCharges: "100.00"
      })
      .returning();
    bailId = bail!.id;
    await db.update(appartements).set({ statut: "loue" }).where(eq(appartements.id, appartementId));
    await db.insert(bilanRegularisationCharges).values({
      bailId,
      ...PERIODE,
      provisionsRecues: "1200.00",
      chargesReelles: "1200.00",
      solde: "0.00",
      sens: "equilibre",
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

  describe("versement", () => {
    it("daté dans la période régularisée, sur une échéance de loyer décomposée : enregistré, avec l'avertissement", async () => {
      const paiementId = await creerEcheance("loyer", "600.00");
      const resultat = await versementsService.enregistrer({
        paiementId,
        montant: "700.00",
        mode: "virement",
        dateVersement: "2025-12-31"
      });
      expect(resultat.avertissement).toBe(
        `Ce versement est daté dans une ${MESSAGE_PERIODE} : le bilan de cette période, déjà calculé, n'en tient pas compte. À reprendre à la main si besoin.`
      );
      const enregistres = await db.select().from(versements).where(eq(versements.paiementId, paiementId));
      expect(enregistres).toHaveLength(1);
    });

    it("échéance de charges : avertissement aussi", async () => {
      const paiementId = await creerEcheance("charges", null);
      const resultat = await versementsService.enregistrer({ paiementId, montant: "100.00", mode: "virement", dateVersement: "2025-01-01" });
      expect(resultat.avertissement).toContain(MESSAGE_PERIODE);
    });

    it("daté le lendemain de la fin de la période : aucun avertissement", async () => {
      const paiementId = await creerEcheance("loyer", "600.00");
      const resultat = await versementsService.enregistrer({ paiementId, montant: "700.00", mode: "virement", dateVersement: "2026-01-01" });
      expect(resultat.avertissement).toBeNull();
    });

    it("échéance qui n'entre pas dans le bilan (dépôt de garantie, loyer sans décomposition) : aucun avertissement", async () => {
      const depot = await creerEcheance("depot_garantie", null);
      const loyerAncien = await creerEcheance("loyer", null);
      for (const paiementId of [depot, loyerAncien]) {
        const resultat = await versementsService.enregistrer({ paiementId, montant: "100.00", mode: "virement", dateVersement: "2025-06-05" });
        expect(resultat.avertissement).toBeNull();
      }
    });

    it("requête rejouée (même identifiant client) : même avertissement", async () => {
      const paiementId = await creerEcheance("loyer", "600.00");
      const dto = { paiementId, montant: "700.00", mode: "virement" as const, dateVersement: "2025-06-05", identifiantClient: randomUUID() };
      const premier = await versementsService.enregistrer(dto);
      const rejoue = await versementsService.enregistrer(dto);
      expect(rejoue.rejoue).toBe(true);
      expect(rejoue.avertissement).toBe(premier.avertissement);
      expect(rejoue.avertissement).toContain(MESSAGE_PERIODE);
    });
  });

  describe("dépense", () => {
    it("récupérable, rattachée au logement, datée dans la période : enregistrée, avec l'avertissement", async () => {
      const resultat = await depensesService.create(userId, {
        categorie: "charges_copropriete",
        montant: "150.00",
        dateDepense: "2025-03-10",
        libelle: "Entretien ascenseur",
        recuperable: true,
        appartementId
      });
      expect(resultat.avertissement).toBe(
        `Cette dépense récupérable est datée dans une ${MESSAGE_PERIODE} : le bilan de cette période, déjà calculé, n'en tient pas compte. À reprendre à la main si besoin.`
      );
    });

    it("non récupérable, ou sur un logement sans bilan, ou hors période : aucun avertissement", async () => {
      const base = { categorie: "charges_copropriete" as const, montant: "150.00", libelle: "Essai" };
      const nonRecuperable = await depensesService.create(userId, { ...base, dateDepense: "2025-03-10", recuperable: false, appartementId });
      const autreLogement = await depensesService.create(userId, {
        ...base,
        dateDepense: "2025-03-10",
        recuperable: true,
        appartementId: autreAppartementId
      });
      const horsPeriode = await depensesService.create(userId, { ...base, dateDepense: "2026-01-01", recuperable: true, appartementId });
      const surLeBien = await depensesService.create(userId, { ...base, dateDepense: "2025-03-10", recuperable: true, bienId });
      expect([nonRecuperable, autreLogement, horsPeriode, surLeBien].map((d) => d.avertissement)).toEqual([null, null, null, null]);
    });

    it("répartition entre lots : un avertissement pour le seul logement dont la période est régularisée", async () => {
      const source = await depensesService.create(userId, {
        categorie: "charges_copropriete",
        montant: "1000.00",
        dateDepense: "2025-03-10",
        libelle: "Ravalement",
        recuperable: true,
        bienId
      });
      const resultat = await depensesService.repartirDepenseEntreLots(source.id, userId);
      expect(resultat.enfants).toHaveLength(2);
      expect(resultat.avertissements).toEqual([
        `Logement 1 : Cette dépense récupérable est datée dans une ${MESSAGE_PERIODE} : le bilan de cette période, déjà calculé, n'en tient pas compte. À reprendre à la main si besoin.`
      ]);
    });

    it("répartition d'une dépense non récupérable : aucun avertissement", async () => {
      const source = await depensesService.create(userId, {
        categorie: "charges_copropriete",
        montant: "1000.00",
        dateDepense: "2025-03-10",
        libelle: "Ravalement",
        recuperable: false,
        bienId
      });
      const resultat = await depensesService.repartirDepenseEntreLots(source.id, userId);
      expect(resultat.avertissements).toEqual([]);
    });
  });
});
