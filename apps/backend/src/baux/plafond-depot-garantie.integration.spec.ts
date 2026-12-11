import { randomUUID } from "crypto";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import { baux, createDbClient, DEFAULT_DEV_DATABASE_URL, organisations, paiements, utilisateurs, type Database } from "db";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuthModule } from "../auth/auth.module";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CommonModule } from "../common/common.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { BauxModule } from "./baux.module";
import { BauxService } from "./baux.service";

// Plafond légal du dépôt de garantie (lot A du 2026-12-11,
// tmp/decisions-textes-legaux.md ; loi n° 89-462, art. 22, al. 1 et 6, et
// art. 25-6, texte intégral dans tmp/textes-legaux-art22-23.md) :
// - refus (400) au-delà du plafond à la création et à la modification d'un
//   brouillon ; refus (409) à l'activation ;
// - dépôt et type verrouillés (409) sur un bail actif, en préavis ou
//   résilié ;
// - un bail existant au-delà du plafond n'est jamais bloqué ni réécrit.
// La génération du bail Word est couverte dans
// bail-document-docx.integration.spec.ts.

const REFUS_VIDE_1000_800 =
  "Le dépôt de garantie (1 000,00 €) dépasse le plafond légal pour un bail vide : un mois de loyer en principal, soit 800,00 € au plus (loi n° 89-462, art. 22).";
const REFUS_MEUBLE_1600_01 =
  "Le dépôt de garantie (1 600,01 €) dépasse le plafond légal pour un bail meublé : deux mois de loyer en principal, soit 1 600,00 € au plus (loi n° 89-462, art. 25-6).";
const VERROU_DEPOT_ACTIF =
  "Le dépôt de garantie ne peut plus être modifié : il « ne doit faire l'objet d'aucune révision durant l'exécution du contrat de location » (loi n° 89-462, art. 22). Statut actuel du bail : actif.";
const VERROU_TYPE_ACTIF = "Le type de bail (vide ou meublé) ne se modifie que sur un bail en brouillon (statut actuel : actif).";

describe("Plafond légal du dépôt de garantie (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let bauxService: BauxService;
  let db: Database;
  let appartementId: string;
  let appartementService: AppartementsService;
  let bienId: string;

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
        BauxModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    bauxService = moduleRef.get(BauxService);
    appartementService = moduleRef.get(AppartementsService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Plafond Dépôt" })
      .returning();
    if (!organisation) {
      throw new Error("Échec de l'insertion de l'organisation de test");
    }
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `plafond-depot-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Plafond",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) {
      throw new Error("Échec de l'insertion de l'utilisateur de test");
    }
    // Appels sans contexte de requête, comme locataires-baux.integration.spec.ts
    // (aucun filtre d'organisation : le scoping n'est pas l'objet de ce test).

    const sci = await moduleRef
      .get(ScisService)
      .create(user.id, { nom: "SCI Plafond", regimeFiscal: "IR", adresse: "1 rue de Test", codePostal: "75001", ville: "Paris" });
    const bien = await moduleRef.get(BienService).create(user.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Plafond",
      adresse: "1 rue du Plafond",
      codePostal: "75001",
      ville: "Paris",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    bienId = bien.id;
    appartementId = (await nouvelAppartement("800.00")).id;
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  async function nouvelAppartement(loyerReference: string) {
    return appartementService.create({
      bienId,
      numero: `P-${randomUUID().slice(0, 6)}`,
      type: "T2",
      nombrePiecesPrincipales: 2,
      modeChauffage: "individuel",
      modeEauChaude: "individuel",
      loyerReference
    });
  }

  // État inatteignable par l'API depuis ce lot : un bail saisi avant le
  // contrôle, au-delà du plafond. Écrit directement, sur l'id exact.
  async function forcerDepot(bailId: string, depotGarantie: string) {
    await db.update(baux).set({ depotGarantie }).where(eq(baux.id, bailId));
  }

  async function bauxDeLAppartement(id: string) {
    return db.select().from(baux).where(eq(baux.appartementId, id));
  }

  describe("création", () => {
    it("bail vide au-delà d'un mois de loyer : 400 avec le plafond calculé, aucun bail créé", async () => {
      const appel = bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "800.00",
        depotGarantie: "1000.00",
        jourEcheance: 5
      });
      await expect(appel).rejects.toBeInstanceOf(BadRequestException);
      await expect(appel).rejects.toThrow(REFUS_VIDE_1000_800);
      expect(await bauxDeLAppartement(appartementId)).toHaveLength(0);
    });

    it("bail vide : dépôt égal à un mois accepté", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "800.00",
        depotGarantie: "800.00",
        jourEcheance: 5
      });
      expect(bail.depotGarantie).toBe("800.00");
    });

    it("bail meublé : deux mois acceptés, un centime de plus refusé (art. 25-6)", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "meuble",
        dateDebut: "2026-08-01",
        loyerMensuel: "800.00",
        depotGarantie: "1600.00",
        jourEcheance: 5
      });
      expect(bail.depotGarantie).toBe("1600.00");

      const autre = await nouvelAppartement("800.00");
      await expect(
        bauxService.create({
          appartementId: autre.id,
          typeBail: "meuble",
          dateDebut: "2026-08-01",
          loyerMensuel: "800.00",
          depotGarantie: "1600.01",
          jourEcheance: 5
        })
      ).rejects.toThrow(REFUS_MEUBLE_1600_01);
    });

    it("loyer pré-rempli depuis loyer_reference : le plafond porte sur ce loyer", async () => {
      await expect(
        bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", depotGarantie: "1000.00", jourEcheance: 5 })
      ).rejects.toThrow(REFUS_VIDE_1000_800);
    });

    it("provisions pour charges hors plafond : 800 de loyer + 50 de provisions, 850 de dépôt refusé", async () => {
      await expect(
        bauxService.create({
          appartementId,
          typeBail: "vide",
          dateDebut: "2026-08-01",
          loyerMensuel: "800.00",
          provisionsCharges: "50.00",
          depotGarantie: "850.00",
          jourEcheance: 5
        })
      ).rejects.toThrow(/dépasse le plafond légal pour un bail vide/);
    });
  });

  describe("modification d'un brouillon", () => {
    it("dépôt porté au-delà du plafond : 400, rien n'est écrit", async () => {
      const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", loyerMensuel: "800.00", jourEcheance: 5 });
      await expect(bauxService.update(bail.id, { depotGarantie: "1000.00" })).rejects.toBeInstanceOf(BadRequestException);
      await expect(bauxService.update(bail.id, { depotGarantie: "1000.00" })).rejects.toThrow(REFUS_VIDE_1000_800);
      expect((await bauxService.findById(bail.id))?.depotGarantie).toBeNull();
    });

    it("loyer baissé sous le dépôt : 400 (le plafond suit le loyer saisi)", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "1000.00",
        depotGarantie: "1000.00",
        jourEcheance: 5
      });
      await expect(bauxService.update(bail.id, { loyerMensuel: "800.00" })).rejects.toThrow(REFUS_VIDE_1000_800);
      expect((await bauxService.findById(bail.id))?.loyerMensuel).toBe("1000.00");
    });

    it("meublé passé en vide avec un dépôt de deux mois : 400", async () => {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "meuble",
        dateDebut: "2026-08-01",
        loyerMensuel: "500.00",
        depotGarantie: "1000.00",
        jourEcheance: 5
      });
      await expect(bauxService.update(bail.id, { typeBail: "vide" })).rejects.toThrow(
        "Le dépôt de garantie (1 000,00 €) dépasse le plafond légal pour un bail vide : un mois de loyer en principal, soit 500,00 € au plus (loi n° 89-462, art. 22)."
      );
      expect((await bauxService.findById(bail.id))?.typeBail).toBe("meuble");
    });

    it("dépôt dans le plafond accepté ; un champ sans rapport reste modifiable sur un ancien brouillon au-delà du plafond", async () => {
      const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", loyerMensuel: "800.00", jourEcheance: 5 });
      expect((await bauxService.update(bail.id, { depotGarantie: "800.00" })).depotGarantie).toBe("800.00");

      await forcerDepot(bail.id, "1000.00");
      expect((await bauxService.update(bail.id, { jourEcheance: 10 })).jourEcheance).toBe(10);
    });
  });

  describe("activation", () => {
    it("ancien brouillon au-delà du plafond : 409, ni activation ni échéance", async () => {
      const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-08-01", loyerMensuel: "800.00", jourEcheance: 5 });
      await forcerDepot(bail.id, "1000.00");

      const appel = bauxService.activer(bail.id);
      await expect(appel).rejects.toBeInstanceOf(ConflictException);
      await expect(appel).rejects.toThrow(`Impossible d'activer ce bail. ${REFUS_VIDE_1000_800}`);
      expect((await bauxService.findById(bail.id))?.statut).toBe("brouillon");
      expect(await db.select().from(paiements).where(eq(paiements.bailId, bail.id))).toHaveLength(0);
    });
  });

  describe("verrou hors brouillon (art. 22, al. 6)", () => {
    async function bailActif() {
      const bail = await bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut: "2026-08-01",
        loyerMensuel: "800.00",
        depotGarantie: "800.00",
        jourEcheance: 5
      });
      return bauxService.activer(bail.id);
    }

    it("bail actif : dépôt modifié → 409, rien n'est écrit, l'échéance du dépôt reste identique", async () => {
      const bail = await bailActif();
      const appel = bauxService.update(bail.id, { depotGarantie: "700.00" });
      await expect(appel).rejects.toBeInstanceOf(ConflictException);
      await expect(appel).rejects.toThrow(VERROU_DEPOT_ACTIF);
      expect((await bauxService.findById(bail.id))?.depotGarantie).toBe("800.00");
      const [echeanceDepot] = await db.select().from(paiements).where(eq(paiements.bailId, bail.id)).then((l) => l.filter((p) => p.type === "depot_garantie"));
      expect(echeanceDepot?.montant).toBe("800.00");
    });

    it("bail actif : type modifié → 409", async () => {
      const bail = await bailActif();
      const appel = bauxService.update(bail.id, { typeBail: "meuble" });
      await expect(appel).rejects.toBeInstanceOf(ConflictException);
      await expect(appel).rejects.toThrow(VERROU_TYPE_ACTIF);
      expect((await bauxService.findById(bail.id))?.typeBail).toBe("vide");
    });

    it("bail actif : dépôt, type et loyer renvoyés inchangés (formulaire complet) → accepté", async () => {
      const bail = await bailActif();
      const modifie = await bauxService.update(bail.id, { typeBail: "vide", depotGarantie: "800.0", loyerMensuel: "800", jourEcheance: 7 });
      expect(modifie).toMatchObject({ typeBail: "vide", depotGarantie: "800.00", loyerMensuel: "800.00", jourEcheance: 7 });
    });

    it("bail actif : loyer modifié → 409 (lot B4 : « Corriger le loyer » ou une révision), rien n'est écrit", async () => {
      const bail = await bailActif();
      const appel = bauxService.update(bail.id, { loyerMensuel: "820.00" });
      await expect(appel).rejects.toBeInstanceOf(ConflictException);
      await expect(appel).rejects.toThrow(
        "Le loyer ne se modifie plus ici : utilisez « Corriger le loyer » (erreur de saisie, motif obligatoire) ou une révision (statut actuel du bail : actif)."
      );
      expect((await bauxService.findById(bail.id))?.loyerMensuel).toBe("800.00");
    });

    it("bail actif : loyer ou dépôt envoyés à null → 400 lisible, jamais une erreur 500 (décision 5 de 16 h 40)", async () => {
      const bail = await bailActif();
      // JSON `null` tel que reçu, hors typage du DTO.
      const vide = null as unknown as string;
      await expect(bauxService.update(bail.id, { loyerMensuel: vide })).rejects.toThrow(
        new BadRequestException("Le loyer mensuel d'un bail hors brouillon ne peut pas être vidé.")
      );
      await expect(bauxService.update(bail.id, { depotGarantie: vide })).rejects.toThrow(
        new BadRequestException("Le dépôt de garantie d'un bail hors brouillon ne peut pas être vidé.")
      );
      expect(await bauxService.findById(bail.id)).toMatchObject({ loyerMensuel: "800.00", depotGarantie: "800.00" });
    });

    it("bail résilié : dépôt modifié → 409 avec le statut résilié", async () => {
      const bail = await bailActif();
      await bauxService.resilier(bail.id, { dateFin: "2026-09-30" });
      await expect(bauxService.update(bail.id, { depotGarantie: "500.00" })).rejects.toThrow(
        "Le dépôt de garantie ne peut plus être modifié : il « ne doit faire l'objet d'aucune révision durant l'exécution du contrat de location » (loi n° 89-462, art. 22). Statut actuel du bail : resilie."
      );
    });

    it("bail existant au-delà du plafond : jamais bloqué ni réécrit (autre champ modifiable, dépôt conservé)", async () => {
      const bail = await bailActif();
      await forcerDepot(bail.id, "1000.00");
      const modifie = await bauxService.update(bail.id, { jourEcheance: 12, depotGarantie: "1000.00" });
      expect(modifie).toMatchObject({ jourEcheance: 12, depotGarantie: "1000.00" });
    });
  });
});
