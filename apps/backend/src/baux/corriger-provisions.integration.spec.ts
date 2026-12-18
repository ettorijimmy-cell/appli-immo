import { randomUUID } from "crypto";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  baux,
  correctionProvisions,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  journalAudit,
  organisations,
  paiements,
  utilisateurs,
  type Database
} from "db";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertesJobService } from "../alertes/alertes-job.service";
import { AlertesModule } from "../alertes/alertes.module";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BailLocatairesModule } from "../bail-locataires/bail-locataires.module";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CandidatsModule } from "../candidats/candidats.module";
import { CommonModule } from "../common/common.module";
import { RequestContextService } from "../common/request-context";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { GarantsModule } from "../garants/garants.module";
import { LocatairesModule } from "../locataires/locataires.module";
import { PaiementsModule } from "../paiements/paiements.module";
import { PaiementsService } from "../paiements/paiements.service";
import { RemboursementsModule } from "../remboursements/remboursements.module";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { TableauDeBordModule } from "../tableau-de-bord/tableau-de-bord.module";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { aLaDateDuVersement } from "../test-utils/versement-a-sa-date";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";
import { BauxModule } from "./baux.module";
import { BauxService } from "./baux.service";
import { PreavisService } from "./preavis.service";

// « Corriger les provisions » (lot 5, défaut D2, décision 13 ; réponses de
// Jimmy du 2026-12-18) : POST /baux/:id/corriger-provisions. Bail vide :
// 550 € = 500 + 50 de provisions, échéance le 5, entré le 01/10/2026 ;
// échéances produites par le vrai job. Date du jour (Paris) figée par
// test (seul `Date` est simulé).
describe("Corriger les provisions (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let bauxService: BauxService;
  let preavisService: PreavisService;
  let paiementsService: PaiementsService;
  let versementsService: VersementsService;
  let alertesJobService: AlertesJobService;
  let requestContextService: RequestContextService;
  let db: Database;
  let userId: string;
  let organisationId: string;
  let autreOrganisationId: string;
  let bienId: string;

  const dansMonOrganisation = <T>(fn: () => Promise<T>): Promise<T> =>
    requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, fn);

  function aujourdHui(date: string) {
    vi.setSystemTime(new Date(`${date}T10:00:00Z`));
  }

  async function bail(statut: "brouillon" | "actif" = "actif", moisGeneres: string[] = [], dateDebut = "2026-10-01") {
    const appartement = await dansMonOrganisation(() =>
      moduleRef.get(AppartementsService).create({
        bienId,
        numero: `P-${randomUUID().slice(0, 6)}`,
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel",
        loyerReference: "500.00"
      })
    );
    const cree = await dansMonOrganisation(() =>
      bauxService.create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut,
        loyerMensuel: "500.00",
        provisionsCharges: "50.00",
        jourEcheance: 5
      })
    );
    if (statut === "actif") {
      await dansMonOrganisation(() => bauxService.activer(cree.id));
    }
    for (const mois of moisGeneres) {
      await alertesJobService.genererEcheancesRecurrentes(`${mois}-01`);
    }
    return cree.id;
  }

  const echeancesLoyer = (bailId: string) =>
    db
      .select()
      .from(paiements)
      .where(and(eq(paiements.bailId, bailId), eq(paiements.type, "loyer")))
      .orderBy(asc(paiements.dateEcheance));

  async function echeanceDuMois(bailId: string, mois: string) {
    const liste = (await echeancesLoyer(bailId)).filter((e) => e.dateEcheance.startsWith(mois) && e.archivedAt === null);
    expect(liste).toHaveLength(1);
    return liste[0]!;
  }

  async function payer(bailId: string, mois: string) {
    const echeance = await echeanceDuMois(bailId, mois);
    await aLaDateDuVersement(`${mois}-05`, () =>
      dansMonOrganisation(() =>
        versementsService.ajouter({ paiementId: echeance.id, montant: echeance.montant, mode: "virement", dateVersement: `${mois}-05` })
      )
    );
  }

  const corriger = (bailId: string, dto: { dateEffet: string; nouvellesProvisions: string; motif: string }) =>
    dansMonOrganisation(() => bauxService.corrigerProvisions(bailId, dto));

  const lignesCorrection = (bailId: string) =>
    db.select().from(correctionProvisions).where(eq(correctionProvisions.bailId, bailId));

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    aujourdHui("2027-03-20");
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
        LocatairesModule,
        GarantsModule,
        BailLocatairesModule,
        CandidatsModule,
        TableauDeBordModule,
        AlertesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    bauxService = moduleRef.get(BauxService);
    preavisService = moduleRef.get(PreavisService);
    paiementsService = moduleRef.get(PaiementsService);
    versementsService = moduleRef.get(VersementsService);
    alertesJobService = moduleRef.get(AlertesJobService);
    requestContextService = moduleRef.get(RequestContextService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Organisation Provisions" }).returning();
    const [autre] = await db.insert(organisations).values({ type: "particulier", nom: "Autre Organisation Provisions" }).returning();
    organisationId = organisation!.id;
    autreOrganisationId = autre!.id;
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId,
        email: `corriger-provisions-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Provisions",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    userId = user!.id;
    const sci = await moduleRef.get(ScisService).create(userId, {
      nom: "SCI Provisions",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await moduleRef.get(BienService).create(userId, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Provisions",
      adresse: "1 rue des Provisions",
      codePostal: "75001",
      ville: "Paris",
      typeHabitat: "collectif",
      regimeJuridique: "copropriete"
    });
    bienId = bien.id;
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
    vi.useRealTimers();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  it("effet au 01/12/2026 : impayées de janvier à mars recalculées, décembre payé à revoir, octobre et novembre intacts ; historique, audit, prochaines échéances", async () => {
    aujourdHui("2026-10-02");
    const bailId = await bail("actif");
    for (const mois of ["2026-11", "2026-12", "2027-01", "2027-02", "2027-03"]) {
      aujourdHui(`${mois}-02`);
      await alertesJobService.genererEcheancesRecurrentes(`${mois}-01`);
    }
    for (const mois of ["2026-10", "2026-11", "2026-12"]) {
      await payer(bailId, mois);
    }
    aujourdHui("2027-03-20");

    const resultat = await corriger(bailId, { dateEffet: "2026-12-01", nouvellesProvisions: "65.00", motif: "  Erreur de saisie des provisions  " });

    expect(resultat.bail.provisionsCharges).toBe("65.00");
    expect(resultat.echeancesRecalculees.map((e) => [e.dateEcheance, e.montant, e.charges])).toEqual([
      ["2027-01-05", "565.00", "65.00"],
      ["2027-02-05", "565.00", "65.00"],
      ["2027-03-05", "565.00", "65.00"]
    ]);
    expect(resultat.echeancesARevoir.map((e) => [e.dateEcheance, e.motif])).toEqual([["2026-12-05", "versement"]]);
    expect(resultat.messageEcheances).toBe(
      "Échéances impayées recalculées avec les nouvelles provisions (65,00 €) : 05/01/2027 (565,00 €), 05/02/2027 (565,00 €), 05/03/2027 (565,00 €). À revoir à la main, non modifiées : 05/12/2026 (charges 50,00 €, versement déjà reçu). Les prochaines échéances seront générées avec les nouvelles provisions."
    );
    expect((await echeancesLoyer(bailId)).map((e) => [e.dateEcheance, e.montant, e.loyerHorsCharges, e.charges, e.statut])).toEqual([
      ["2026-10-01", "550.00", "500.00", "50.00", "paye"],
      ["2026-11-05", "550.00", "500.00", "50.00", "paye"],
      ["2026-12-05", "550.00", "500.00", "50.00", "paye"],
      ["2027-01-05", "565.00", "500.00", "65.00", "impaye"],
      ["2027-02-05", "565.00", "500.00", "65.00", "impaye"],
      ["2027-03-05", "565.00", "500.00", "65.00", "impaye"]
    ]);
    expect(await lignesCorrection(bailId)).toEqual([
      expect.objectContaining({
        dateEffet: "2026-12-01",
        provisionsAvant: "50.00",
        provisionsApres: "65.00",
        motif: "Erreur de saisie des provisions",
        organisationId,
        updatedBy: userId,
        archivedAt: null
      })
    ]);
    const [ligne] = await lignesCorrection(bailId);
    expect(await db.select().from(journalAudit).where(eq(journalAudit.entiteId, ligne!.id))).toEqual([
      expect.objectContaining({
        entiteType: "correction_provisions",
        action: "creation",
        utilisateurId: userId,
        donneesAvant: { bailId, provisionsCharges: "50.00" },
        donneesApres: expect.objectContaining({ bailId, provisionsCharges: "65.00", dateEffet: "2026-12-01" })
      })
    ]);

    aujourdHui("2027-04-02");
    await alertesJobService.genererEcheancesRecurrentes("2027-04-01");
    expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "565.00", charges: "65.00" });

    // « dont charges » d'un mois ancien : provisions en vigueur à sa date.
    expect((await dansMonOrganisation(() => paiementsService.loyerPrevu(bailId, "2026-11-05"))).prevu).toMatchObject({
      charges: "50.00",
      montant: "550.00"
    });
    expect((await dansMonOrganisation(() => paiementsService.loyerPrevu(bailId, "2026-12-05"))).prevu).toMatchObject({
      charges: "65.00"
    });
  });

  it("refus sans écriture : brouillon, date hors bornes, avant la dernière correction, valeur identique, motif vide, autre organisation", async () => {
    const brouillon = await bail("brouillon");
    await expect(corriger(brouillon, { dateEffet: "2026-12-01", nouvellesProvisions: "60.00", motif: "x" })).rejects.toThrow(
      new ConflictException("Ce bail est en brouillon : modifiez les provisions pour charges depuis « Modifier ».")
    );

    const bailId = await bail("actif");
    await expect(corriger(bailId, { dateEffet: "2026-09-30", nouvellesProvisions: "60.00", motif: "x" })).rejects.toThrow(
      new BadRequestException("La date d'effet ne peut pas être antérieure à la date de début du bail (01/10/2026).")
    );
    await expect(corriger(bailId, { dateEffet: "2027-03-21", nouvellesProvisions: "60.00", motif: "x" })).rejects.toThrow(
      new BadRequestException("La date d'effet ne peut pas être postérieure à aujourd'hui.")
    );
    await expect(corriger(bailId, { dateEffet: "2027-01-01", nouvellesProvisions: "50.00", motif: "x" })).rejects.toThrow(
      new BadRequestException("Les nouvelles provisions sont identiques aux provisions actuelles.")
    );
    await expect(corriger(bailId, { dateEffet: "2027-01-01", nouvellesProvisions: "60.00", motif: "   " })).rejects.toThrow(
      new BadRequestException("Indiquez le motif (obligatoire).")
    );
    await expect(
      requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId: autreOrganisationId }, () =>
        bauxService.corrigerProvisions(bailId, { dateEffet: "2027-01-01", nouvellesProvisions: "60.00", motif: "x" })
      )
    ).rejects.toThrow(NotFoundException);
    expect(await lignesCorrection(bailId)).toEqual([]);

    await corriger(bailId, { dateEffet: "2027-02-01", nouvellesProvisions: "60.00", motif: "Première correction" });
    await expect(corriger(bailId, { dateEffet: "2027-01-31", nouvellesProvisions: "70.00", motif: "x" })).rejects.toThrow(
      new BadRequestException(
        "La date d'effet ne peut pas être antérieure à celle de la dernière correction des provisions (01/02/2027)."
      )
    );
    expect(await lignesCorrection(bailId)).toHaveLength(1);
    // Même date d'effet que la dernière : acceptée.
    await corriger(bailId, { dateEffet: "2027-02-01", nouvellesProvisions: "70.00", motif: "Seconde correction" });
    expect((await lignesCorrection(bailId)).map((l) => [l.provisionsAvant, l.provisionsApres]).sort()).toEqual([
      ["50.00", "60.00"],
      ["60.00", "70.00"]
    ]);
    // Deux corrections à la même date d'effet (départagées par leur id
    // UUID v7) : avant cette date, la valeur d'origine, jamais
    // l'intermédiaire.
    for (let essai = 0; essai < 3; essai += 1) {
      expect((await dansMonOrganisation(() => paiementsService.loyerPrevu(bailId, "2027-01-05"))).prevu).toMatchObject({
        charges: "50.00"
      });
    }
    expect((await dansMonOrganisation(() => paiementsService.loyerPrevu(bailId, "2027-02-05"))).prevu).toMatchObject({
      charges: "70.00"
    });
  });

  it("sans provisions (NULL) vers 0,00 € : identique, refusé sans écriture", async () => {
    const bailId = await bail("actif");
    await db.update(baux).set({ provisionsCharges: null }).where(eq(baux.id, bailId));
    await expect(corriger(bailId, { dateEffet: "2026-12-01", nouvellesProvisions: "0.00", motif: "x" })).rejects.toThrow(
      new BadRequestException("Les nouvelles provisions sont identiques aux provisions actuelles.")
    );
    expect(await lignesCorrection(bailId)).toEqual([]);
  });

  it("bail sans provisions entré le 15/10 : le mois d'entrée au prorata est à revoir, novembre recalculé", async () => {
    aujourdHui("2026-11-02");
    const bailId = await bail("actif", ["2026-11"], "2026-10-15");
    await db.update(baux).set({ provisionsCharges: null }).where(eq(baux.id, bailId));
    for (const echeance of await echeancesLoyer(bailId)) {
      await db
        .update(paiements)
        .set({ montant: echeance.loyerHorsCharges!, charges: "0.00" })
        .where(eq(paiements.id, echeance.id));
    }
    const entree = await echeanceDuMois(bailId, "2026-10");
    expect(entree.loyerHorsCharges, "loyer d'entrée au prorata").not.toBe("500.00");

    const resultat = await corriger(bailId, { dateEffet: "2026-10-15", nouvellesProvisions: "40.00", motif: "Provisions oubliées" });

    expect(resultat.echeancesRecalculees.map((e) => [e.dateEcheance, e.montant])).toEqual([["2026-11-05", "540.00"]]);
    expect(resultat.echeancesARevoir.map((e) => [e.dateEcheance, e.motif])).toEqual([["2026-10-15", "mois_d_entree"]]);
    expect(await echeanceDuMois(bailId, "2026-10")).toMatchObject({ montant: entree.loyerHorsCharges, charges: "0.00" });
  });

  it("« Modifier » (PATCH) : provisions verrouillées hors brouillon, valeur inchangée acceptée, brouillon libre", async () => {
    const bailId = await bail("actif");
    await expect(dansMonOrganisation(() => bauxService.update(bailId, { provisionsCharges: "60.00" }))).rejects.toThrow(
      new ConflictException(
        "Les provisions pour charges ne se modifient plus ici : utilisez « Corriger les provisions » (date d'effet et motif obligatoires) (statut actuel du bail : actif)."
      )
    );
    await expect(
      dansMonOrganisation(() => bauxService.update(bailId, { provisionsCharges: null as unknown as string }))
    ).rejects.toThrow(ConflictException);
    const inchange = await dansMonOrganisation(() => bauxService.update(bailId, { provisionsCharges: "50.00", jourEcheance: 6 }));
    expect(inchange).toMatchObject({ provisionsCharges: "50.00", jourEcheance: 6 });

    const brouillon = await bail("brouillon");
    expect(await dansMonOrganisation(() => bauxService.update(brouillon, { provisionsCharges: "60.00" }))).toMatchObject({
      provisionsCharges: "60.00"
    });
  });

  it("bail en préavis : le mois de fin (prorata) est à revoir, jamais recalculé", async () => {
    aujourdHui("2027-01-02");
    const bailId = await bail("actif", ["2026-11", "2026-12", "2027-01"]);
    await dansMonOrganisation(() =>
      preavisService.declarer(bailId, {
        auteur: "locataire",
        dateReception: "2026-10-15",
        modeRemise: "lrar",
        dureeMois: 3,
        motifReduit: null,
        dateFin: "2027-01-15"
      })
    );
    const fin = await echeanceDuMois(bailId, "2027-01");
    expect(fin.montant, "mois de fin au prorata").not.toBe("550.00");

    const resultat = await corriger(bailId, { dateEffet: "2026-12-01", nouvellesProvisions: "60.00", motif: "Correction en préavis" });

    expect(resultat.echeancesRecalculees.map((e) => e.dateEcheance)).toEqual(["2026-12-05"]);
    expect(resultat.echeancesARevoir).toEqual([
      { paiementId: fin.id, dateEcheance: "2027-01-05", charges: fin.charges, motif: "mois_de_fin" }
    ]);
    expect(await echeanceDuMois(bailId, "2027-01")).toMatchObject({ montant: fin.montant, charges: fin.charges });
    const [bailApres] = await db.select().from(baux).where(eq(baux.id, bailId));
    expect(bailApres).toMatchObject({ statut: "preavis", provisionsCharges: "60.00" });
  });

  it("bail sans provisions : un premier montant passe par la correction et recalcule les impayées", async () => {
    aujourdHui("2026-12-02");
    const bailId = await bail("actif", ["2026-11", "2026-12"]);
    await db.update(baux).set({ provisionsCharges: null }).where(eq(baux.id, bailId));
    for (const echeance of await echeancesLoyer(bailId)) {
      await db.update(paiements).set({ montant: "500.00", charges: "0.00" }).where(eq(paiements.id, echeance.id));
    }

    const resultat = await corriger(bailId, { dateEffet: "2026-11-01", nouvellesProvisions: "40.00", motif: "Provisions oubliées" });

    expect(resultat.echeancesRecalculees.map((e) => [e.dateEcheance, e.montant])).toEqual([
      ["2026-11-05", "540.00"],
      ["2026-12-05", "540.00"]
    ]);
    expect(await lignesCorrection(bailId)).toEqual([expect.objectContaining({ provisionsAvant: null, provisionsApres: "40.00" })]);
  });
});
