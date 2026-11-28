import { randomUUID } from "crypto";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  bilanRegularisationCharges,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  depense,
  organisations,
  paiements,
  utilisateurs,
  versements,
  type Database
} from "db";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { PaiementsModule } from "../paiements/paiements.module";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { TachesJobService } from "../taches/taches-job.service";
import { TachesModule } from "../taches/taches.module";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { RegularisationChargesService } from "./regularisation-charges.service";

// Commit 7 des petites suites : jour frontière de la régularisation des
// charges. Deux bilans consécutifs, produits par le vrai déclenchement
// automatique (TachesJobService.genererTachesRegularisationCharges) à deux
// anniversaires successifs du bail, ne doivent jamais compter deux fois un
// même versement ni une même dépense : chaque euro reçu ou dépensé entre
// dans UN seul bilan.
describe("Régularisation des charges : jour frontière entre deux bilans consécutifs (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let db: Database;
  let bauxService: BauxService;
  let tachesJobService: TachesJobService;
  let regularisationChargesService: RegularisationChargesService;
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

    bauxService = moduleRef.get(BauxService);
    tachesJobService = moduleRef.get(TachesJobService);
    regularisationChargesService = moduleRef.get(RegularisationChargesService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Jour Frontière" })
      .returning();
    organisationId = organisation!.id;
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId,
        email: `jour-frontiere-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Frontière",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    const sci = await moduleRef.get(ScisService).create(user!.id, {
      nom: "SCI Jour Frontière",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await moduleRef.get(BienService).create(user!.id, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Jour Frontière",
      adresse: "1 rue de la Frontière",
      codePostal: "75001",
      ville: "Paris",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    bienId = bien.id;
    const appartement = await moduleRef.get(AppartementsService).create({
      bienId,
      numero: "1",
      type: "T2",
      nombrePiecesPrincipales: 2,
      modeChauffage: "individuel",
      modeEauChaude: "individuel"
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

  async function loyerPayeLe(bailId: string, date: string) {
    // Échéance de 780 € (700 de loyer + 80 de provisions, décomposition
    // figée), payée le jour même.
    const [paiement] = await db
      .insert(paiements)
      .values({
        bailId,
        type: "loyer",
        statut: "paye",
        montant: "780.00",
        dateEcheance: date,
        loyerHorsCharges: "700.00",
        charges: "80.00"
      })
      .returning();
    await db.insert(versements).values({ paiementId: paiement!.id, montant: "780.00", dateVersement: date, mode: "virement" });
  }

  async function depenseRecuperableLe(date: string, montant: string) {
    await db.insert(depense).values({
      categorie: "charges_copropriete",
      montant,
      dateDepense: date,
      libelle: `Charge récupérable du ${date}`,
      appartementId,
      bienId,
      organisationId,
      recuperable: true
    });
  }

  it("bail entré le 01/10/2026, loyer et dépense le 01/10/2027 (anniversaire) : comptés dans un seul des deux bilans annuels", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-10-01",
      loyerMensuel: "700.00",
      provisionsCharges: "80.00",
      jourEcheance: 1
    });
    await bauxService.activer(bail.id);

    // Le jour frontière : le loyer d'octobre 2027 payé le 01/10/2027, et une
    // facture de charges du même jour.
    await loyerPayeLe(bail.id, "2027-10-01");
    await depenseRecuperableLe("2027-10-01", "100.00");

    // Déclenchement automatique aux deux anniversaires successifs.
    await tachesJobService.genererTachesRegularisationCharges("2027-10-01");
    await tachesJobService.genererTachesRegularisationCharges("2028-10-01");

    const bilans = (await regularisationChargesService.obtenirHistoriquePourBail(bail.id)).sort((a, b) =>
      a.periodeDebut.localeCompare(b.periodeDebut)
    );
    expect(bilans).toHaveLength(2);
    const resume = bilans.map((b) => ({
      periode: `${b.periodeDebut} → ${b.periodeFin}`,
      provisionsRecues: b.provisionsRecues,
      chargesReelles: b.chargesReelles
    }));

    // Les deux périodes ne se chevauchent pas.
    expect(bilans[1]!.periodeDebut > bilans[0]!.periodeFin, JSON.stringify(resume)).toBe(true);

    // 80 € de provisions reçus une fois, 100 € de charges dépensés une fois :
    // la somme des deux bilans ne peut pas dépasser ce qui a réellement eu lieu.
    const centimes = (montant: string) => Math.round(Number(montant) * 100);
    const provisionsTotales = bilans.reduce((t, b) => t + centimes(b.provisionsRecues), 0);
    const chargesTotales = bilans.reduce((t, b) => t + centimes(b.chargesReelles), 0);
    expect({ provisionsTotales, chargesTotales, resume }).toEqual({
      provisionsTotales: 8000,
      chargesTotales: 10000,
      resume
    });
  });

  it("transition : un bilan déjà enregistré finissant le jour anniversaire (ancienne convention) n'est jamais recompté par le déclenchement suivant", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-10-01",
      loyerMensuel: "700.00",
      provisionsCharges: "80.00",
      jourEcheance: 1
    });
    await bauxService.activer(bail.id);
    await loyerPayeLe(bail.id, "2027-10-01");
    await depenseRecuperableLe("2027-10-01", "100.00");

    // Bilan enregistré avant ce commit : période 01/10/2026 → 01/10/2027
    // incluse (le déclenchement manuel accepte toujours ces bornes).
    await tachesJobService.genererTacheRegularisationSiNecessaire(bail.id, "2026-10-01", "2027-10-01", "2027-10-01");
    await tachesJobService.genererTachesRegularisationCharges("2028-10-01");

    const bilans = (await regularisationChargesService.obtenirHistoriquePourBail(bail.id)).sort((a, b) =>
      a.periodeDebut.localeCompare(b.periodeDebut)
    );
    expect(bilans.map((b) => [b.periodeDebut, b.periodeFin, b.provisionsRecues, b.chargesReelles])).toEqual([
      ["2026-10-01", "2027-10-01", "80.00", "100.00"],
      ["2027-10-02", "2028-09-30", "0.00", "0.00"]
    ]);
  });

  it("un bilan couvrant déjà toute l'année : le déclenchement automatique ne calcule rien de plus", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-10-01",
      loyerMensuel: "700.00",
      jourEcheance: 1
    });
    await bauxService.activer(bail.id);
    await tachesJobService.genererTacheRegularisationSiNecessaire(bail.id, "2026-10-01", "2027-09-30", "2027-09-30");

    await tachesJobService.genererTachesRegularisationCharges("2027-10-01");
    expect(await regularisationChargesService.obtenirHistoriquePourBail(bail.id)).toHaveLength(1);
  });


  it("second passage du déclenchement automatique le même jour : un seul bilan enregistré", async () => {
    const bail = await bauxService.create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2026-10-01",
      loyerMensuel: "700.00",
      jourEcheance: 1
    });
    await bauxService.activer(bail.id);

    await tachesJobService.genererTachesRegularisationCharges("2027-10-01");
    await tachesJobService.genererTachesRegularisationCharges("2027-10-01");
    const bilans = await regularisationChargesService.obtenirHistoriquePourBail(bail.id);
    expect(bilans.map((b) => [b.periodeDebut, b.periodeFin])).toEqual([["2026-10-01", "2027-09-30"]]);
  });


  // Compléments du 2026-11-28 (commit 7) : déclenchement manuel (POST du
  // bilan). Ordre : 404 d'appartenance, puis les refus, puis le calcul.
  describe("déclenchement manuel : refus de chevauchement et de fin future", () => {
    async function bailActifDu(dateDebut: string) {
      const bail = await bauxService.create({ appartementId, typeBail: "vide", dateDebut, loyerMensuel: "700.00", jourEcheance: 1 });
      await bauxService.activer(bail.id);
      return bail.id;
    }
    const bilansDe = (bailId: string) =>
      db.select().from(bilanRegularisationCharges).where(eq(bilanRegularisationCharges.bailId, bailId));

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      // 28/11/2026 à 0 h 30 à Paris (27/11 à 23 h 30 UTC) : la date du jour est celle de Paris.
      vi.setSystemTime(new Date("2026-11-27T23:30:00Z"));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("bail inconnu : 404 avant tout refus, même avec une fin future", async () => {
      await expect(
        tachesJobService.declencherRegularisationManuelle(randomUUID(), "2026-01-01", "2027-12-31")
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("bail d'une autre organisation : 404 avant tout refus", async () => {
      const bailId = await bailActifDu("2026-01-01");
      const [autreOrganisation] = await db.insert(organisations).values({ type: "particulier", nom: "Autre organisation" }).returning();
      const appel = moduleRef
        .get(RequestContextService)
        .executerAvecContexte({ utilisateurId: randomUUID(), organisationId: autreOrganisation!.id }, () =>
          tachesJobService.declencherRegularisationManuelle(bailId, "2026-01-01", "2027-12-31")
        );
      await expect(appel).rejects.toBeInstanceOf(NotFoundException);
      expect(await bilansDe(bailId)).toHaveLength(0);
    });

    it("date avec heure (contournement du jour frontière) : 400, aucun bilan", async () => {
      const bailId = await bailActifDu("2026-01-01");
      await tachesJobService.declencherRegularisationManuelle(bailId, "2026-01-01", "2026-06-30");
      const erreur = await tachesJobService
        .declencherRegularisationManuelle(bailId, "2026-06-30T00:00:00Z", "2026-11-28")
        .catch((e: unknown) => e);
      expect(erreur).toBeInstanceOf(BadRequestException);
      expect((erreur as Error).message).toBe('Date de début de période invalide : "2026-06-30T00:00:00Z" (attendu AAAA-MM-JJ).');
      expect(await bilansDe(bailId)).toHaveLength(1);
    });

    // Fin au plus tard la VEILLE (Paris), décision du 2026-11-28.
    it("période libre finissant hier (Paris) : bilan enregistré", async () => {
      const bailId = await bailActifDu("2026-01-01");
      const resultat = await tachesJobService.declencherRegularisationManuelle(bailId, "2026-01-01", "2026-11-27");
      expect(resultat.sens).toBe("equilibre");
      expect((await bilansDe(bailId)).map((b) => [b.periodeDebut, b.periodeFin])).toEqual([["2026-01-01", "2026-11-27"]]);
    });

    it("fin aujourd'hui (Paris) ou après : 409, aucun bilan", async () => {
      const bailId = await bailActifDu("2026-01-01");
      for (const fin of ["2026-11-28", "2026-11-29"]) {
        const erreur = await tachesJobService.declencherRegularisationManuelle(bailId, "2026-01-01", fin).catch((e: unknown) => e);
        expect(erreur).toBeInstanceOf(ConflictException);
        expect((erreur as Error).message).toBe(
          "La fin de période doit être au plus tard hier (27/11/2026) : les versements et dépenses du jour peuvent encore être saisis."
        );
      }
      expect(await bilansDe(bailId)).toHaveLength(0);
    });

    it("période qui reprend le jour de fin du bilan précédent : 409 avec la période existante et la première date possible", async () => {
      const bailId = await bailActifDu("2026-01-01");
      await tachesJobService.declencherRegularisationManuelle(bailId, "2026-01-01", "2026-06-30");

      await expect(tachesJobService.declencherRegularisationManuelle(bailId, "2026-06-30", "2026-11-27")).rejects.toThrow(
        "Cette période chevauche le bilan déjà calculé du 01/01/2026 au 30/06/2026. Un nouveau bilan peut commencer le 01/07/2026, lendemain du dernier bilan calculé."
      );
      expect(await bilansDe(bailId)).toHaveLength(1);

      await tachesJobService.declencherRegularisationManuelle(bailId, "2026-07-01", "2026-11-27");
      expect(await bilansDe(bailId)).toHaveLength(2);
    });

    it("même période recalculée : 409 (plus de second bilan identique)", async () => {
      const bailId = await bailActifDu("2026-01-01");
      await tachesJobService.declencherRegularisationManuelle(bailId, "2026-01-01", "2026-06-30");
      await expect(tachesJobService.declencherRegularisationManuelle(bailId, "2026-01-01", "2026-06-30")).rejects.toBeInstanceOf(
        ConflictException
      );
    });

    it("un bilan d'un AUTRE bail du même appartement ne bloque pas", async () => {
      const ancien = await bailActifDu("2025-01-01");
      await tachesJobService.declencherRegularisationManuelle(ancien, "2025-01-01", "2025-12-31");
      await bauxService.resilier(ancien, { dateFin: "2025-12-31" });
      const nouveau = await bailActifDu("2026-01-01");

      await tachesJobService.declencherRegularisationManuelle(nouveau, "2025-12-01", "2026-06-30");
      expect(await bilansDe(nouveau)).toHaveLength(1);
    });

    it("déclenchement automatique après un bilan manuel : jamais refusé, aucun chevauchement", async () => {
      vi.setSystemTime(new Date("2027-01-01T10:00:00Z"));
      const bailId = await bailActifDu("2026-01-01");
      await tachesJobService.declencherRegularisationManuelle(bailId, "2026-01-01", "2026-06-30");

      await tachesJobService.genererTachesRegularisationCharges("2027-01-01");
      const periodes = (await bilansDe(bailId)).map((b) => [b.periodeDebut, b.periodeFin]).sort();
      expect(periodes).toEqual([
        ["2026-01-01", "2026-06-30"],
        ["2026-07-01", "2026-12-31"]
      ]);
    });
  });

});
