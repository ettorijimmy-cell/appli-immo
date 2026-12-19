import { randomUUID } from "crypto";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  bailPreavis,
  baux,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  journalAudit,
  organisations,
  paiements,
  revisionLoyer,
  utilisateurs,
  type Database
} from "db";
import { and, asc, eq, isNull } from "drizzle-orm";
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
import { dateDuJourParis } from "../common/date-paris";
import { RequestContextService } from "../common/request-context";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { GarantsModule } from "../garants/garants.module";
import { LocatairesModule } from "../locataires/locataires.module";
import { PaiementsModule } from "../paiements/paiements.module";
import { RemboursementsModule } from "../remboursements/remboursements.module";
import { RemboursementsService } from "../remboursements/remboursements.service";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { TableauDeBordModule } from "../tableau-de-bord/tableau-de-bord.module";
import { TableauDeBordService } from "../tableau-de-bord/tableau-de-bord.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { aLaDateDuVersement } from "../test-utils/versement-a-sa-date";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";
import { BauxModule } from "./baux.module";
import { BauxService } from "./baux.service";
import type { DeclarerPreavisDto } from "./dto/declarer-preavis.dto";
import type { ReparerPreavisDto } from "./dto/reparer-preavis.dto";
import { PreavisService } from "./preavis.service";

// Point 32 (décision 2 du 2026-12-19) : annulation avec l'accord de l'autre
// partie, daté du jour (même horloge, simulée, que le service).
const accordAnnulation = () => ({ accordAutrePartie: true as const, dateAccord: dateDuJourParis() });

// Réparation des préavis incohérents (commit 9 des petites suites,
// décisions de Jimmy du 2026-11-29) : POST /baux/:id/preavis/reparer.
// Les trois formes n'apparaissent par aucun chemin normal : elles sont
// produites ici par écriture directe en base, sur des baux jetables (un
// appartement par bail). Bail : 550 € = 500 + 50, échéance le 5, entré le
// 01/10/2026 ; échéances produites par le vrai job. La date du jour (Paris)
// est figée par test (seul `Date` est simulé).
describe("Préavis : réparation des formes incohérentes (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let bauxService: BauxService;
  let preavisService: PreavisService;
  let versementsService: VersementsService;
  let remboursementsService: RemboursementsService;
  let tableauDeBordService: TableauDeBordService;
  let alertesJobService: AlertesJobService;
  let requestContextService: RequestContextService;
  let db: Database;
  let userId: string;
  let organisationId: string;
  let autreOrganisationId: string;
  let bienId: string;

  const dansMonOrganisation = <T>(fn: () => Promise<T>): Promise<T> =>
    requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, fn);
  const dansUneAutreOrganisation = <T>(fn: () => Promise<T>): Promise<T> =>
    requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId: autreOrganisationId }, fn);

  function aujourdHui(date: string) {
    vi.setSystemTime(new Date(`${date}T10:00:00Z`));
  }

  const congeLocataire = (dateFin: string, surcharges: Partial<DeclarerPreavisDto> = {}): DeclarerPreavisDto => ({
    auteur: "locataire",
    dateReception: "2027-01-15",
    modeRemise: "lrar",
    dureeMois: 3,
    motifReduit: null,
    dateFin,
    ...surcharges
  });

  async function bailAvecEcheances(moisGeneres: string[]) {
    const appartement = await dansMonOrganisation(() =>
      moduleRef.get(AppartementsService).create({
        bienId,
        numero: `R-${randomUUID().slice(0, 6)}`,
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel",
        loyerReference: "500.00"
      })
    );
    const bail = await dansMonOrganisation(() =>
      bauxService.create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut: "2026-10-01",
        loyerMensuel: "500.00",
        provisionsCharges: "50.00",
        jourEcheance: 5
      })
    );
    await dansMonOrganisation(() => bauxService.activer(bail.id));
    for (const mois of moisGeneres) {
      await alertesJobService.genererEcheancesRecurrentes(`${mois}-01`);
    }
    return bail.id;
  }

  type SaisieReparation = Omit<ReparerPreavisDto, "dateFinBailVue" | "dateFinPreavisVue" | "echeancesACreerVues"> &
    Partial<Pick<ReparerPreavisDto, "dateFinBailVue" | "dateFinPreavisVue" | "echeancesACreerVues">>;
  // Dates « vues à l'écran » : celles de la base au moment de l'appel, sauf
  // si le test les fixe.
  async function datesVues(bailId: string) {
    const [bail] = await db.select().from(baux).where(eq(baux.id, bailId));
    const [active] = await db
      .select()
      .from(bailPreavis)
      .where(and(eq(bailPreavis.bailId, bailId), isNull(bailPreavis.archivedAt)));
    return { dateFinBailVue: bail?.dateFin ?? null, dateFinPreavisVue: active?.dateFin ?? null };
  }
  const apercu = (bailId: string, choix: ReparerPreavisDto["choix"], dateFin?: string) =>
    dansMonOrganisation(() => preavisService.apercuReparation(bailId, { choix, ...(dateFin ? { dateFin } : {}) }));
  // Échéances « vues » dans la confirmation : l'aperçu du serveur au moment
  // de l'appel (vide s'il refuse : la réparation refusera de même), sauf si
  // le test les fixe.
  async function echeancesVues(bailId: string, saisie: SaisieReparation) {
    try {
      const { echeancesACreer } = await apercu(bailId, saisie.choix, saisie.declaration?.dateFin);
      return echeancesACreer.map(({ dateEcheance, montant }) => ({ dateEcheance, montant }));
    } catch {
      return [];
    }
  }
  const reparer = async (bailId: string, saisie: SaisieReparation) => {
    const dto: ReparerPreavisDto = {
      ...(await datesVues(bailId)),
      echeancesACreerVues: await echeancesVues(bailId, saisie),
      ...saisie
    };
    return dansMonOrganisation(() => preavisService.reparer(bailId, dto));
  };
  const lister = () => dansMonOrganisation(() => tableauDeBordService.getPreavisARegulariser());

  async function echeancesLoyer(bailId: string) {
    return db
      .select()
      .from(paiements)
      .where(and(eq(paiements.bailId, bailId), eq(paiements.type, "loyer")))
      .orderBy(asc(paiements.dateEcheance), asc(paiements.createdAt));
  }

  // Échéance de loyer archivée insérée directement (mois « déjà couvert »).
  const echeanceArchivee = (bailId: string, dateEcheance: string) =>
    db.insert(paiements).values({
      bailId,
      type: "loyer",
      montant: "550.00",
      loyerHorsCharges: "500.00",
      charges: "50.00",
      dateEcheance,
      archivedAt: new Date()
    });

  const resumeEcheances = async (bailId: string) =>
    (await echeancesLoyer(bailId)).map((e) => [e.dateEcheance, e.montant, e.archivedAt === null ? "active" : "archivee"]);

  async function echeanceDuMois(bailId: string, mois: string) {
    const liste = (await echeancesLoyer(bailId)).filter((e) => e.dateEcheance.startsWith(mois) && e.archivedAt === null);
    if (liste.length !== 1) {
      throw new Error(`Attendu une échéance non archivée en ${mois}, trouvé ${liste.length}`);
    }
    return liste[0]!;
  }

  async function lireBail(bailId: string) {
    const [bail] = await db.select().from(baux).where(eq(baux.id, bailId));
    return bail!;
  }

  const lignesPreavis = (bailId: string) =>
    db.select().from(bailPreavis).where(eq(bailPreavis.bailId, bailId)).orderBy(asc(bailPreavis.createdAt), asc(bailPreavis.id));

  async function ligneActive(bailId: string) {
    const actives = (await lignesPreavis(bailId)).filter((ligne) => ligne.archivedAt === null);
    expect(actives.length).toBeLessThanOrEqual(1);
    return actives[0] ?? null;
  }

  // États incohérents, par écriture directe (le trigger de la migration
  // 0079 n'autorise qu'un archivage par ligne et aucune suppression).
  const archiverLigneActive = (bailId: string) =>
    db
      .update(bailPreavis)
      .set({ archivedAt: new Date(), motifFin: "annule" })
      .where(and(eq(bailPreavis.bailId, bailId), isNull(bailPreavis.archivedAt)));

  async function tracesReparation(bailId: string) {
    const audit = await db.select().from(journalAudit).where(eq(journalAudit.entiteType, "bail_preavis"));
    return audit
      .map(
        (ligne) =>
          ligne.donneesApres as {
            action?: string;
            bailId?: string;
            forme?: string;
            choix?: string;
            echeancesCreees?: unknown;
          } | null
      )
      .filter((donnees) => donnees?.action === "reparation" && donnees.bailId === bailId);
  }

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
    versementsService = moduleRef.get(VersementsService);
    remboursementsService = moduleRef.get(RemboursementsService);
    tableauDeBordService = moduleRef.get(TableauDeBordService);
    alertesJobService = moduleRef.get(AlertesJobService);
    requestContextService = moduleRef.get(RequestContextService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Organisation Réparation" }).returning();
    const [autreOrganisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Autre Organisation Réparation" })
      .returning();
    organisationId = organisation!.id;
    autreOrganisationId = autreOrganisation!.id;

    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId,
        email: `preavis-reparation-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Réparation",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    userId = user!.id;

    const sci = await moduleRef.get(ScisService).create(userId, {
      nom: "SCI Réparation",
      regimeFiscal: "IR",
      adresse: "1 rue de Test",
      codePostal: "75001",
      ville: "Paris"
    });
    const bien = await moduleRef.get(BienService).create(userId, {
      type: "immeuble",
      proprietaireType: "sci",
      sciId: sci.id,
      nom: "Immeuble Réparation",
      adresse: "1 rue de la Réparation",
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

  describe("preuve : bail en préavis dont baux.date_fin est vide", () => {
    it("le job saute février et mars ; l'option 2a les crée pleins, puis le job crée avril au prorata", async () => {
      aujourdHui("2027-01-20");
      const bailId = await bailAvecEcheances(["2026-10", "2026-11", "2026-12", "2027-01"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ dateFin: null }).where(eq(baux.id, bailId));

      await alertesJobService.genererEcheancesRecurrentes("2027-02-01");
      await alertesJobService.genererEcheancesRecurrentes("2027-03-01");
      // Constat : aucun mois depuis janvier (le job lève « Bail en préavis
      // sans date de fin. », journalise et saute le bail).
      expect((await resumeEcheances(bailId)).map(([date]) => date)).toEqual([
        "2026-10-01",
        "2026-11-05",
        "2026-12-05",
        "2027-01-05"
      ]);

      aujourdHui("2027-03-20");
      const resultat = await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" });

      expect(resultat.realignement.echeancesCreees.map((e) => [e.dateEcheance, e.montant])).toEqual([
        ["2027-02-05", "550.00"],
        ["2027-03-05", "550.00"]
      ]);
      expect(await lireBail(bailId)).toMatchObject({ statut: "preavis", dateFin: "2027-04-15" });
      await alertesJobService.genererEcheancesRecurrentes("2027-04-01");
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "275.00", loyerHorsCharges: "250.00", charges: "25.00" });
      await alertesJobService.genererEcheancesRecurrentes("2027-05-01");
      expect((await resumeEcheances(bailId)).filter(([date]) => String(date).startsWith("2027-05"))).toEqual([]);
      expect(await lister()).toEqual([]);
    });
  });

  describe("forme 1 : bail en préavis sans préavis actif → enregistrer le préavis manquant", () => {
    it("nouvelle ligne (date de fin d'origine reprise de la dernière ligne archivée), bail aligné, avril réaligné, sortie de la carte, audit", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => bauxService.update(bailId, { dateFin: "2029-09-30" }));
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await archiverLigneActive(bailId);
      expect(await lister()).toMatchObject([{ bailId, forme: "sans_preavis_actif" }]);
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "275.00" });

      const resultat = await reparer(bailId, {
        forme: "sans_preavis_actif",
        choix: "enregistrer_preavis_manquant",
        declaration: congeLocataire("2027-04-30")
      });

      const active = await ligneActive(bailId);
      expect(active).toMatchObject({ dateFin: "2027-04-30", dateFinBailAvant: "2029-09-30", dateFinProposee: "2027-04-15" });
      expect(resultat).toMatchObject({ statut: "preavis", dateFin: "2027-04-30", preavis: { id: active!.id } });
      expect(await lireBail(bailId)).toMatchObject({ statut: "preavis", dateFin: "2027-04-30" });
      // Recul 15/04 → 30/04 : avril redevient un mois entier.
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "550.00", statut: "impaye" });
      expect(await lignesPreavis(bailId)).toHaveLength(2);
      expect(await lister()).toEqual([]);
      expect(await tracesReparation(bailId)).toMatchObject([
        { action: "reparation", forme: "sans_preavis_actif", choix: "enregistrer_preavis_manquant" }
      ]);
    });

    // D2 (i), décision du 2026-12-03 (14 h 58) : en 1a, aucun préavis n'est
    // en cours, aucun mois à venir n'est recréé (exemple du point important
    // 3 de la relecture : une franchise archivée après un préavis clos ne
    // doit pas revenir).
    it("1a, D2 (i) : mai (franchise archivée après un préavis annulé) n'est ni listé par l'aperçu ni recréé ; avril inchangé", async () => {
      aujourdHui("2027-01-20");
      const bailId = await bailAvecEcheances(["2027-01", "2027-02", "2027-03", "2027-04", "2027-05"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      aujourdHui("2027-01-25");
      await dansMonOrganisation(() => preavisService.annuler(bailId, accordAnnulation()));
      aujourdHui("2027-03-01");
      const mai = await echeanceDuMois(bailId, "2027-05");
      await db.update(paiements).set({ archivedAt: new Date() }).where(eq(paiements.id, mai.id));
      await db.update(baux).set({ statut: "preavis", dateFin: "2027-04-30" }).where(eq(baux.id, bailId));
      aujourdHui("2027-04-20");
      expect(await lister()).toMatchObject([{ bailId, forme: "sans_preavis_actif" }]);
      const avril = await echeanceDuMois(bailId, "2027-04");

      expect(
        (await apercu(bailId, "enregistrer_preavis_manquant", "2027-06-30")).echeancesACreer
      ).toEqual([]);
      const resultat = await reparer(bailId, {
        forme: "sans_preavis_actif",
        choix: "enregistrer_preavis_manquant",
        declaration: congeLocataire("2027-06-30")
      });

      expect(resultat.realignement.echeancesCreees).toEqual([]);
      expect((await echeancesLoyer(bailId)).filter((e) => e.dateEcheance.startsWith("2027-05") && e.archivedAt === null)).toEqual([]);
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ id: avril.id, montant: "550.00" });
    });

    it("même date que le bail (chemin par défaut) : avril inchangé au prorata", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await archiverLigneActive(bailId);
      const avant = await echeancesLoyer(bailId);

      const resultat = await reparer(bailId, {
        forme: "sans_preavis_actif",
        choix: "enregistrer_preavis_manquant",
        declaration: congeLocataire("2027-04-15")
      });

      expect(resultat.realignement).toMatchObject({ echeancesRecalculees: [], echeancesArchivees: [], echeancesCreees: [] });
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await lireBail(bailId)).toMatchObject({ statut: "preavis", dateFin: "2027-04-15" });
    });

    it("sans ligne archivée : date de fin d'origine vide ; baux.date_fin vide aussi : mois sautés créés", async () => {
      aujourdHui("2027-01-20");
      const bailId = await bailAvecEcheances(["2027-01"]);
      await db.update(baux).set({ statut: "preavis", dateFin: null }).where(eq(baux.id, bailId));
      await alertesJobService.genererEcheancesRecurrentes("2027-02-01");
      aujourdHui("2027-03-20");

      const resultat = await reparer(bailId, {
        forme: "sans_preavis_actif",
        choix: "enregistrer_preavis_manquant",
        declaration: congeLocataire("2027-04-15")
      });

      expect(await ligneActive(bailId)).toMatchObject({ dateFin: "2027-04-15", dateFinBailAvant: null });
      expect(resultat.realignement.echeancesCreees.map((e) => e.dateEcheance)).toEqual(["2027-02-05", "2027-03-05"]);
      expect(await lister()).toEqual([]);
    });

    it("refus 400 : déclaration absente, déclaration incohérente (fin avant la réception) ; rien n'est écrit", async () => {
      const bailId = await bailAvecEcheances(["2027-02"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await archiverLigneActive(bailId);
      const avant = await lignesPreavis(bailId);

      await expect(reparer(bailId, { forme: "sans_preavis_actif", choix: "enregistrer_preavis_manquant" })).rejects.toThrow(
        BadRequestException
      );
      await expect(
        reparer(bailId, {
          forme: "sans_preavis_actif",
          choix: "enregistrer_preavis_manquant",
          declaration: congeLocataire("2027-01-10")
        })
      ).rejects.toThrow("La date de fin du préavis ne peut pas précéder la date de réception du congé.");
      expect(await lignesPreavis(bailId)).toEqual(avant);
    });
  });

  describe("forme 2 : date de fin du bail différente de celle du préavis", () => {
    it("2a, la date du préavis est la bonne : mai (généré plein d'après le bail) archivé, bail ramené au 15/04, ligne inchangée", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      const declaree = await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ dateFin: "2027-05-31" }).where(eq(baux.id, bailId));
      await alertesJobService.genererEcheancesRecurrentes("2027-05-01");
      const mai = await echeanceDuMois(bailId, "2027-05");
      expect(mai).toMatchObject({ montant: "550.00" });
      aujourdHui("2027-05-10");

      const resultat = await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" });

      expect(resultat.realignement.echeancesArchivees).toEqual([mai.id]);
      expect(await lireBail(bailId)).toMatchObject({ statut: "preavis", dateFin: "2027-04-15" });
      expect(await ligneActive(bailId)).toMatchObject({ id: declaree.preavis!.id, dateFin: "2027-04-15" });
      expect(await lignesPreavis(bailId)).toHaveLength(1);
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "275.00" });
      // Sort de l'incohérence ; préavis écoulé, il reste à résilier.
      expect(await lister()).toMatchObject([{ bailId, motif: "preavis_echu", dateFin: "2027-04-15" }]);
      expect(await tracesReparation(bailId)).toMatchObject([{ forme: "date_fin_divergente", choix: "date_du_preavis" }]);
    });

    it("2b, la date du bail est la bonne (30/04) : ligne corrigée à cette date (« corrige »), avril recalculé d'après elle", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => bauxService.update(bailId, { dateFin: "2029-09-30" }));
      const declaree = await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ dateFin: "2027-04-30" }).where(eq(baux.id, bailId));

      await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_bail" });

      const lignes = await lignesPreavis(bailId);
      expect(lignes).toHaveLength(2);
      expect(lignes.find((l) => l.id === declaree.preavis!.id)).toMatchObject({ motifFin: "corrige" });
      expect(await ligneActive(bailId)).toMatchObject({
        auteur: "locataire",
        dateReception: "2027-01-15",
        dureeMois: 3,
        modeRemise: "lrar",
        dateFin: "2027-04-30",
        dateFinProposee: "2027-04-15",
        dateFinBailAvant: "2029-09-30"
      });
      expect(await lireBail(bailId)).toMatchObject({ statut: "preavis", dateFin: "2027-04-30" });
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "550.00", statut: "impaye" });
      expect(await lister()).toEqual([]);
      expect(await tracesReparation(bailId)).toMatchObject([{ forme: "date_fin_divergente", choix: "date_du_bail" }]);
    });

    // Point 7 de la relecture du delta (b) : 2b réussie qui recrée un mois
    // à venir, puis annulation (référence = déclaration d'origine, aucun
    // doublon) ; 2b en avance puis annulation.
    it("2b en recul (préavis 30/04, bail 30/06) : mai (à venir, archivé) recréé, ligne corrigée ; annulation ensuite : rien de plus, aucun doublon", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04", "2027-05"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-30")));
      await db.update(baux).set({ dateFin: "2027-06-30" }).where(eq(baux.id, bailId));
      aujourdHui("2027-04-20");

      const reparation = await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_bail" });

      expect(reparation.realignement.echeancesCreees.map((e) => [e.dateEcheance, e.montant])).toEqual([["2027-05-05", "550.00"]]);
      expect(await ligneActive(bailId)).toMatchObject({ dateFin: "2027-06-30" });
      const mai = await echeanceDuMois(bailId, "2027-05");
      aujourdHui("2027-04-25");

      const annulation = await dansMonOrganisation(() => preavisService.annuler(bailId, accordAnnulation()));

      expect(annulation.realignement.echeancesCreees).toEqual([]);
      expect(await echeanceDuMois(bailId, "2027-05")).toMatchObject({ id: mai.id, montant: "550.00" });
    });

    it("2b en avance (préavis 30/06, bail 30/04) puis annulation : mai et juin (archivés par l'avance), juillet (par la déclaration) recréés", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04", "2027-05", "2027-06", "2027-07"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-06-30")));
      await db.update(baux).set({ dateFin: "2027-04-30" }).where(eq(baux.id, bailId));
      aujourdHui("2027-04-10");
      const reparation = await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_bail" });
      expect(reparation.realignement.echeancesArchivees).toHaveLength(2);
      aujourdHui("2027-04-20");

      const annulation = await dansMonOrganisation(() => preavisService.annuler(bailId, accordAnnulation()));

      expect(annulation.realignement.echeancesCreees.map((e) => [e.dateEcheance, e.montant])).toEqual([
        ["2027-05-05", "550.00"],
        ["2027-06-05", "550.00"],
        ["2027-07-05", "550.00"]
      ]);
    });

    it("2b, la date du bail est antérieure (15/04 au lieu du 30/04) : avril ramené au prorata", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-30")));
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "550.00" });
      await db.update(baux).set({ dateFin: "2027-04-15" }).where(eq(baux.id, bailId));

      await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_bail" });

      expect(await ligneActive(bailId)).toMatchObject({ dateFin: "2027-04-15" });
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "275.00", loyerHorsCharges: "250.00", charges: "25.00" });
      expect(await lister()).toEqual([]);
    });

    it("2a, la date du préavis est postérieure (30/04 au lieu du 15/04) : bail reculé, avril plein", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-30")));
      await db.update(baux).set({ dateFin: "2027-04-15" }).where(eq(baux.id, bailId));
      const avril = await echeanceDuMois(bailId, "2027-04");
      await db.update(paiements).set({ montant: "275.00", loyerHorsCharges: "250.00", charges: "25.00" }).where(eq(paiements.id, avril.id));

      await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" });

      expect(await lireBail(bailId)).toMatchObject({ dateFin: "2027-04-30" });
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "550.00", statut: "impaye" });
      expect(await lister()).toEqual([]);
    });

    it("2b refusée (409, rien n'est écrit) : date du bail vide ; date du bail avant la réception du congé", async () => {
      const bailId = await bailAvecEcheances(["2027-02"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ dateFin: null }).where(eq(baux.id, bailId));
      const avant = await lignesPreavis(bailId);

      await expect(reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_bail" })).rejects.toThrow(
        "La date de fin du bail est vide : seule la date du préavis peut être retenue."
      );

      await db.update(baux).set({ dateFin: "2027-01-10" }).where(eq(baux.id, bailId));
      await expect(reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_bail" })).rejects.toThrow(
        "La date de fin du bail (10/01/2027) ne peut pas devenir celle du préavis : La date de fin du préavis ne peut pas précéder la date de réception du congé."
      );
      expect(await lignesPreavis(bailId)).toEqual(avant);
    });

    it("2a refusée si un trop-perçu d'un mois redevenu dû a déjà été remboursé (409), rien n'est modifié", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      const avril = await echeanceDuMois(bailId, "2027-04");
      await aLaDateDuVersement("2027-04-05", () =>
        dansMonOrganisation(() =>
          versementsService.ajouter({ paiementId: avril.id, montant: "275.00", mode: "virement", dateVersement: "2027-04-05" })
        )
      );
      await dansMonOrganisation(() => preavisService.corriger(bailId, congeLocataire("2027-03-31")));
      await dansMonOrganisation(() =>
        remboursementsService.create({
          bailId,
          paiementId: avril.id,
          type: "trop_percu",
          montantOrigine: "275.00",
          montantRembourse: "275.00",
          dateRemboursement: "2027-04-20",
          mode: "virement"
        })
      );
      // Préavis actif porté au 15/05 par écriture directe, bail resté au 31/03.
      const active = (await ligneActive(bailId))!;
      await db.update(bailPreavis).set({ archivedAt: new Date(), motifFin: "corrige" }).where(eq(bailPreavis.id, active.id));
      await db.insert(bailPreavis).values({
        bailId,
        organisationId,
        auteur: active.auteur,
        dateReception: active.dateReception,
        modeRemise: active.modeRemise,
        dureeMois: active.dureeMois,
        motifReduit: active.motifReduit,
        dateFinProposee: active.dateFinProposee,
        dateFin: "2027-05-15",
        dateFinBailAvant: active.dateFinBailAvant,
        declareeLe: new Date(),
        declareePar: userId,
        updatedBy: userId
      });
      aujourdHui("2027-05-10");
      const avant = await echeancesLoyer(bailId);

      await expect(reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" })).rejects.toThrow(
        "Un trop-perçu de l'échéance du 05/04/2027 a déjà été remboursé"
      );
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect((await lireBail(bailId)).dateFin).toBe("2027-03-31");
      expect(await tracesReparation(bailId)).toEqual([]);
    });
  });

  // Décision de Jimmy du 2026-11-29 soir (Q2) : départ après la dernière
  // échéance NON archivée, mois déjà couverts sautés (archivés compris),
  // plafond de 12 mois (409 au-delà), liste confirmée par l'écran.
  describe("rattrapage des mois sautés (baux.date_fin vide)", () => {
    async function preavisSansDateFin(moisGeneres: string[], conge = congeLocataire("2027-04-15")) {
      const bailId = await bailAvecEcheances(moisGeneres);
      await dansMonOrganisation(() => preavisService.declarer(bailId, conge));
      await db.update(baux).set({ dateFin: null }).where(eq(baux.id, bailId));
      return bailId;
    }

    it("une échéance future mal datée (archivée) ne masque plus le rattrapage : février et mars créés", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2026-10", "2026-11", "2026-12", "2027-01"]);
      await echeanceArchivee(bailId, "2027-09-05");
      aujourdHui("2027-03-20");

      const resultat = await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" });

      expect(resultat.realignement.echeancesCreees.map((e) => [e.dateEcheance, e.montant])).toEqual([
        ["2027-02-05", "550.00"],
        ["2027-03-05", "550.00"]
      ]);
    });

    it("un mois archivé déjà couvert est sauté : janvier et mars créés, février (archivé) jamais remplacé", async () => {
      aujourdHui("2026-12-20");
      const bailId = await preavisSansDateFin(["2026-10", "2026-11", "2026-12"]);
      await echeanceArchivee(bailId, "2027-02-05");
      aujourdHui("2027-03-20");

      expect((await apercu(bailId, "date_du_preavis")).echeancesACreer.map((e) => e.dateEcheance)).toEqual([
        "2027-01-05",
        "2027-03-05"
      ]);
      await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" });

      expect((await resumeEcheances(bailId)).filter(([date]) => String(date) >= "2027-01")).toEqual([
        ["2027-01-05", "550.00", "active"],
        ["2027-02-05", "550.00", "archivee"],
        ["2027-03-05", "550.00", "active"]
      ]);
    });

    // Décision de Jimmy du 2026-11-29 soir (Q3), exemple du relecteur.
    // Décisions de Jimmy du 2026-11-29 22 h 49 (Q6 et Q7) : dès qu'un
    // rattrapage est en jeu, une échéance NON archivée datée après
    // min(mois de fin, mois courant) est refusée (409), à corriger d'abord.
    async function refusSansEcriture(bailId: string, message: string) {
      const avant = await echeancesLoyer(bailId);
      const lignesAvant = await lignesPreavis(bailId);
      await expect(apercu(bailId, "date_du_preavis")).rejects.toThrow(new ConflictException(message));
      await expect(
        reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis", echeancesACreerVues: [] })
      ).rejects.toThrow(new ConflictException(message));
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await lignesPreavis(bailId)).toEqual(lignesAvant);
      expect((await lireBail(bailId)).dateFin).toBeNull();
      expect(await tracesReparation(bailId)).toEqual([]);
    }
    const septembreMalDate = (bailId: string) =>
      db
        .insert(paiements)
        .values({ bailId, type: "loyer", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00", dateEcheance: "2027-09-05" })
        .returning();

    it("Q6 : échéance non archivée mal datée au 05/09/2027 entre le mois courant et la fin (15/10/2027) : 409 qui la nomme, aucune écriture", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2026-10", "2026-11", "2026-12", "2027-01"], congeLocataire("2027-10-15"));
      await septembreMalDate(bailId);
      aujourdHui("2027-03-20");

      await refusSansEcriture(
        bailId,
        "Rattrapage refusé : l'échéance de loyer du 05/09/2027 (550,00 €, versements reçus : 0,00 €) est datée après la période à rattraper (jusqu'à mars 2027). Rien n'a été modifié. Vérifiez-la et corrigez-la d'abord (Finances : corrigez sa date si elle est erronée, ou archivez-la si elle a été créée par erreur), ou attendez son mois si elle a été créée en avance, puis réparez le préavis."
      );
    });

    it("Q7 : échéance du 05/09/2027 payée (550 €) après la fin (15/04/2027) : 409 qui mentionne les versements, aucune écriture", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2026-10", "2026-11", "2026-12", "2027-01"]);
      const [septembre] = await septembreMalDate(bailId);
      await aLaDateDuVersement("2027-02-05", () =>
        dansMonOrganisation(() =>
          versementsService.ajouter({ paiementId: septembre!.id, montant: "550.00", mode: "virement", dateVersement: "2027-02-05" })
        )
      );
      aujourdHui("2027-03-20");

      await refusSansEcriture(
        bailId,
        "Rattrapage refusé : l'échéance de loyer du 05/09/2027 (550,00 €, versements reçus : 550,00 €) est datée après la période à rattraper (jusqu'à mars 2027). Rien n'a été modifié. Vérifiez-la et corrigez-la d'abord (Finances : corrigez sa date si elle est erronée, ou archivez-la si elle a été créée par erreur), ou attendez son mois si elle a été créée en avance, puis réparez le préavis."
      );
    });

    it("Q6 : la même échéance, impayée, après la fin (15/04/2027) : 409 aussi", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2026-10", "2026-11", "2026-12", "2027-01"]);
      await septembreMalDate(bailId);
      aujourdHui("2027-03-20");

      await expect(apercu(bailId, "date_du_preavis")).rejects.toThrow("l'échéance de loyer du 05/09/2027 (550,00 €, versements reçus : 0,00 €)");
    });

    // Q8 et Q9 (décisions de Jimmy du 2026-11-30, remplacent Q5) : refus si
    // une révision a une date retenue (la plus tardive de date_effet et de
    // la date d'application, created_at en date de Paris) au 1er jour du
    // premier mois touché ou après ; pas de borne haute.
    // Ligne sans tâche : motif obligatoire depuis le lot B4 (CHECK
    // revision_loyer_motif_si_sans_tache).
    const revision = (
      bailId: string,
      dateEffet: string,
      dateApplication = dateEffet,
      nature: "indexation" | "correction" = "indexation"
    ) =>
      db.insert(revisionLoyer).values({
        bailId,
        organisationId,
        nature,
        motif: "Révision de test",
        dateEffet,
        loyerAvant: "500.00",
        loyerApres: "510.00",
        ...(nature === "indexation" && {
          trimestreReference: 2,
          anneeReference: 2026,
          indiceReferenceValeur: "145.17",
          indicePrecedentValeur: "142.29"
        }),
        createdAt: new Date(`${dateApplication}T10:00:00Z`)
      });
    const messageRevision = (date: string, mois: string) =>
      `Rattrapage refusé : le loyer de ce bail a été révisé le ${date}, pendant ou après la période des échéances à créer ou recalculer (à partir ${mois}). Rien n'a été modifié. Créez ou corrigez ces mois à la main avec le montant applicable à chacun (Finances, « Nouveau paiement »), puis réparez le préavis.`;

    it("Q8 : révision le 01/03/2027, pendant le rattrapage de février et mars : 409 (aperçu et réparation), aucune écriture", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2026-10", "2026-11", "2026-12", "2027-01"]);
      await revision(bailId, "2027-03-01");
      aujourdHui("2027-03-20");

      await refusSansEcriture(bailId, messageRevision("01/03/2027", "de février 2027"));
    });

    it("lot B4 (décision 1) : une correction du loyer le 01/03/2027 ne bloque pas le rattrapage (seules les indexations comptent)", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2026-10", "2026-11", "2026-12", "2027-01"]);
      await revision(bailId, "2027-03-01", "2027-03-01", "correction");
      aujourdHui("2027-03-20");

      const resultat = await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" });
      expect(resultat.realignement.echeancesCreees.map((e) => e.dateEcheance)).toEqual(["2027-02-05", "2027-03-05"]);
    });

    it("Q9 (exemple I2) : révision d'effet le 10/01/2027 appliquée en retard le 12/03/2027 : 409, aucune écriture", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2026-10", "2026-11", "2026-12", "2027-01"]);
      await revision(bailId, "2027-01-10", "2027-03-12");
      aujourdHui("2027-03-20");

      await refusSansEcriture(bailId, messageRevision("12/03/2027", "de février 2027"));
    });

    it("Q8/Q9 : révision antérieure au premier mois touché (effet le 01/01, appliquée le 05/01/2027) : rattrapage accepté", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2026-10", "2026-11", "2026-12", "2027-01"]);
      await revision(bailId, "2027-01-01", "2027-01-05");
      aujourdHui("2027-03-20");

      const resultat = await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" });

      expect(resultat.realignement.echeancesCreees.map((e) => e.dateEcheance)).toEqual(["2027-02-05", "2027-03-05"]);
    });

    it("Q8 (exemple I1) : clôture sur bail actif sans aucune création, révision au 01/06/2027 (avril et mai seraient remis au loyer révisé) : 409, aucune écriture", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      aujourdHui("2027-05-10");
      await alertesJobService.genererEcheancesRecurrentes("2027-05-01");
      // Révision appliquée le 01/06 (550 → 560), avant la génération de juin.
      await revision(bailId, "2027-06-01");
      await db.update(baux).set({ loyerMensuel: "510.00" }).where(eq(baux.id, bailId));
      aujourdHui("2027-06-20");
      await alertesJobService.genererEcheancesRecurrentes("2027-06-01");
      expect(await echeanceDuMois(bailId, "2027-06")).toMatchObject({ montant: "560.00" });
      const avant = await echeancesLoyer(bailId);
      const attendu = messageRevision("01/06/2027", "d'avril 2027");

      await expect(apercu(bailId, "clore_preavis")).rejects.toThrow(new ConflictException(attendu));
      await expect(
        reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis", echeancesACreerVues: [] })
      ).rejects.toThrow(attendu);
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "275.00" });
      expect(await ligneActive(bailId)).not.toBeNull();
      expect(await tracesReparation(bailId)).toEqual([]);
    });

    it("Q8 : recul de la clôture sur bail actif (mai et juin à créer), révision le 01/06/2027 : 409 à partir d'avril, aucune écriture", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      await revision(bailId, "2027-06-01");
      aujourdHui("2027-06-10");
      const avant = await echeancesLoyer(bailId);
      const attendu = messageRevision("01/06/2027", "d'avril 2027");

      await expect(apercu(bailId, "clore_preavis")).rejects.toThrow(new ConflictException(attendu));
      await expect(
        reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis", echeancesACreerVues: [] })
      ).rejects.toThrow(attendu);
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await ligneActive(bailId)).not.toBeNull();
    });

    // Q10 resserré (décision du 2026-11-30 matin, commit 9b) : refus
    // seulement si la réparation crée au moins un mois ET qu'une échéance
    // non archivée avec versements est datée après la NOUVELLE fin.
    it("Q10 (exemple d'origine) : recul 2b du 30/06 au 30/09/2027 qui crée des mois, échéance du 05/10/2027 payée : 409 qui la nomme, aucune écriture", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-06-30")));
      await db.update(baux).set({ dateFin: "2027-09-30" }).where(eq(baux.id, bailId));
      const [octobre] = await db
        .insert(paiements)
        .values({ bailId, type: "loyer", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00", dateEcheance: "2027-10-05" })
        .returning();
      await aLaDateDuVersement("2027-08-05", () =>
        dansMonOrganisation(() =>
          versementsService.ajouter({ paiementId: octobre!.id, montant: "550.00", mode: "virement", dateVersement: "2027-08-05" })
        )
      );
      aujourdHui("2027-11-30");
      const avant = await echeancesLoyer(bailId);
      const lignesAvant = await lignesPreavis(bailId);
      const attendu = new ConflictException(
"Réparation refusée : l'échéance de loyer du 05/10/2027 (550,00 €, versements reçus : 550,00 €) est datée après la nouvelle date de fin (30/09/2027) et a reçu des versements, alors que la réparation va créer des échéances impayées. Rien n'a été modifié. Vérifiez-la et corrigez-la d'abord (Finances : corrigez sa date si elle est erronée, ou archivez le versement saisi sur le mauvais mois puis saisissez-le de nouveau sur le bon), puis réparez le préavis."
      );

      await expect(apercu(bailId, "date_du_bail")).rejects.toThrow(attendu);
      await expect(
        reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_bail", echeancesACreerVues: [] })
      ).rejects.toThrow(attendu);
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await lignesPreavis(bailId)).toEqual(lignesAvant);
      expect((await lireBail(bailId)).dateFin).toBe("2027-09-30");
      expect(await tracesReparation(bailId)).toEqual([]);
    });

    it("Q10 : 2b (préavis 30/06, bail 30/09), juillet à septembre créés par le job et payés : accepté, ligne corrigée au 30/09", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-06-30")));
      await db.update(baux).set({ dateFin: "2027-09-30" }).where(eq(baux.id, bailId));
      for (const mois of ["2027-05", "2027-06", "2027-07", "2027-08", "2027-09"]) {
        await alertesJobService.genererEcheancesRecurrentes(`${mois}-01`);
      }
      for (const mois of ["2027-07", "2027-08", "2027-09"]) {
        const echeance = await echeanceDuMois(bailId, mois);
        await aLaDateDuVersement(`${mois}-05`, () =>
          dansMonOrganisation(() =>
            versementsService.ajouter({ paiementId: echeance.id, montant: echeance.montant, mode: "virement", dateVersement: `${mois}-05` })
          )
        );
      }
      aujourdHui("2027-10-10");

      const resultat = await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_bail" });

      expect(resultat.realignement.echeancesCreees).toEqual([]);
      expect(await ligneActive(bailId)).toMatchObject({ dateFin: "2027-09-30" });
      // Sorti de l'incohérence ; préavis écoulé au 10/10, il reste à résilier.
      expect(await lister()).toMatchObject([{ bailId, motif: "preavis_echu", dateFin: "2027-09-30" }]);
    });

    // Conséquence du correctif du défaut B (relecture financial-logic-reviewer
    // du 2026-12-03) : un mois À VENIR archivé, recréé par le recul 2b,
    // compte comme « mois créé » pour Q10. Avant, cette réparation ne créait
    // rien et était acceptée (juillet gardé en trop-perçu).
    it("Q10 : 2b (préavis 30/04, bail 30/06) qui recrée mai (à venir, archivé), juillet saisi et payé : 409 qui nomme juillet, aucune écriture", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04", "2027-05"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-30")));
      await db.update(baux).set({ dateFin: "2027-06-30" }).where(eq(baux.id, bailId));
      const [juillet] = await db
        .insert(paiements)
        .values({ bailId, type: "loyer", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00", dateEcheance: "2027-07-05" })
        .returning();
      await aLaDateDuVersement("2027-04-05", () =>
        dansMonOrganisation(() =>
          versementsService.ajouter({ paiementId: juillet!.id, montant: "550.00", mode: "virement", dateVersement: "2027-04-05" })
        )
      );
      aujourdHui("2027-04-20");
      const avant = await echeancesLoyer(bailId);
      const lignesAvant = await lignesPreavis(bailId);
      const debutMessage = "Réparation refusée : l'échéance de loyer du 05/07/2027 (550,00 €, versements reçus : 550,00 €) est datée après la nouvelle date de fin (30/06/2027)";

      await expect(apercu(bailId, "date_du_bail")).rejects.toThrow(debutMessage);
      await expect(
        reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_bail", echeancesACreerVues: [] })
      ).rejects.toThrow(debutMessage);
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await lignesPreavis(bailId)).toEqual(lignesAvant);
      expect((await lireBail(bailId)).dateFin).toBe("2027-06-30");
      expect(await tracesReparation(bailId)).toEqual([]);
    });

    it("vieux bail dont seule l'échéance d'entrée existe : 409 du plafond (aperçu et réparation), aucune écriture", async () => {
      aujourdHui("2027-10-20");
      const bailId = await preavisSansDateFin([], congeLocataire("2028-01-15", { dateReception: "2027-10-15" }));
      aujourdHui("2027-12-20");
      const avant = await echeancesLoyer(bailId);
      const lignesAvant = await lignesPreavis(bailId);
      const attendu =
        "Rattrapage refusé : 14 échéances de loyer impayées seraient créées (de novembre 2026 à décembre 2027), au-delà du plafond de 12 mois. Rien n'a été modifié.";

      await expect(apercu(bailId, "date_du_preavis")).rejects.toThrow(attendu);
      await expect(reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" })).rejects.toThrow(
        new ConflictException(
          "Rattrapage refusé : 14 échéances de loyer impayées seraient créées (de novembre 2026 à décembre 2027), au-delà du plafond de 12 mois. Rien n'a été modifié. Vérifiez les échéances de ce bail ; au besoin, créez d'abord à la main les mois manquants les plus anciens (Finances, « Nouveau paiement »), jusqu'à ce qu'il en reste 12 au plus, puis réparez le préavis."
        )
      );
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await lignesPreavis(bailId)).toEqual(lignesAvant);
      expect((await lireBail(bailId)).dateFin).toBeNull();
      expect(await tracesReparation(bailId)).toEqual([]);
    });

    it("exactement 12 mois : acceptés (novembre 2026 à octobre 2027)", async () => {
      aujourdHui("2027-10-15");
      const bailId = await preavisSansDateFin([], congeLocataire("2028-01-15", { dateReception: "2027-10-15" }));
      aujourdHui("2027-10-20");

      const resultat = await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" });

      expect(resultat.realignement.echeancesCreees).toHaveLength(12);
      expect(resultat.realignement.echeancesCreees[0]!.dateEcheance).toBe("2026-11-05");
      expect(resultat.realignement.echeancesCreees[11]!.dateEcheance).toBe("2027-10-05");
      expect(await lireBail(bailId)).toMatchObject({ dateFin: "2028-01-15" });
    });

    it("409 si l'état change entre l'aperçu et la réparation (mars couvert par une échéance archivée entre-temps), aucune écriture", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2027-01"]);
      aujourdHui("2027-03-20");
      const vues = (await apercu(bailId, "date_du_preavis")).echeancesACreer.map(({ dateEcheance, montant }) => ({
        dateEcheance,
        montant
      }));
      expect(vues.map((e) => e.dateEcheance)).toEqual(["2027-02-05", "2027-03-05"]);
      await echeanceArchivee(bailId, "2027-03-05");
      const avant = await echeancesLoyer(bailId);

      await expect(
        reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis", echeancesACreerVues: vues })
      ).rejects.toThrow("Les échéances à créer ont changé depuis l'affichage : rechargez la fiche.");
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await tracesReparation(bailId)).toEqual([]);
    });

    it("trace d'audit : les échéances créées sont listées", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2027-01"]);
      aujourdHui("2027-03-20");

      await reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" });

      expect(await tracesReparation(bailId)).toMatchObject([
        {
          echeancesCreees: [
            { dateEcheance: "2027-02-05", montant: "550.00" },
            { dateEcheance: "2027-03-05", montant: "550.00" }
          ]
        }
      ]);
    });

    // Relecture, point 7 : refus 409 et non erreur 500.
    it("date du préavis antérieure à l'entrée dans les lieux : 409 (aperçu et réparation), aucune écriture", async () => {
      const bailId = await preavisSansDateFin(["2027-01"]);
      const active = (await ligneActive(bailId))!;
      await db.update(bailPreavis).set({ archivedAt: new Date(), motifFin: "corrige" }).where(eq(bailPreavis.id, active.id));
      await db.insert(bailPreavis).values({
        bailId,
        organisationId,
        auteur: active.auteur,
        dateReception: "2026-08-01",
        modeRemise: active.modeRemise,
        dureeMois: 1,
        motifReduit: "zone_tendue",
        dateFinProposee: "2026-09-01",
        dateFin: "2026-09-01",
        dateFinBailAvant: active.dateFinBailAvant,
        declareeLe: new Date(),
        declareePar: userId,
        updatedBy: userId
      });
      const attendu = "La date de fin retenue (01/09/2026) précède la date de début du bail (01/10/2026) : corrigez d'abord le bail.";

      await expect(apercu(bailId, "date_du_preavis")).rejects.toThrow(new ConflictException(attendu));
      await expect(reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" })).rejects.toThrow(attendu);
      expect((await lireBail(bailId)).dateFin).toBeNull();
    });

    it("409 si la liste des échéances à créer a changé depuis l'affichage, aucune écriture", async () => {
      aujourdHui("2027-01-20");
      const bailId = await preavisSansDateFin(["2027-01"]);
      aujourdHui("2027-03-20");
      const avant = await echeancesLoyer(bailId);

      await expect(
        reparer(bailId, {
          forme: "date_fin_divergente",
          choix: "date_du_preavis",
          echeancesACreerVues: [{ dateEcheance: "2027-02-05", montant: "550.00" }]
        })
      ).rejects.toThrow(new ConflictException("Les échéances à créer ont changé depuis l'affichage : rechargez la fiche."));
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect((await lireBail(bailId)).dateFin).toBeNull();
      expect(await tracesReparation(bailId)).toEqual([]);
    });
  });

  describe("forme 3 : préavis resté ouvert sur un bail qui n'est pas en préavis", () => {
    // Décision de Jimmy du 2026-11-29 soir (Q1) : sur un bail actif, même
    // réalignement qu'une annulation (mois de fin remis plein, mois manquants
    // créés, refus si un trop-perçu a déjà été remboursé).
    it("bail actif : déclaration refusée avec le nouveau message ; ligne close « annule », bail inchangé, avril remis plein (275 → 550) ; déclaration redevenue possible", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      const avril = await echeanceDuMois(bailId, "2027-04");
      expect(avril).toMatchObject({ montant: "275.00" });

      await expect(dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-30")))).rejects.toThrow(
        "Un préavis est resté ouvert sur ce bail alors qu'il n'est pas en préavis : réparez-le depuis la fiche du bail avant d'en déclarer un nouveau."
      );

      expect((await apercu(bailId, "clore_preavis")).echeancesACreer).toEqual([]);
      const resultat = await reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis" });

      expect(await ligneActive(bailId)).toBeNull();
      expect((await lignesPreavis(bailId)).map((l) => l.motifFin)).toEqual(["annule"]);
      expect(await lireBail(bailId)).toMatchObject({ statut: "actif", dateFin: null });
      expect(resultat.realignement.echeancesRecalculees.map((m) => m.paiementId)).toEqual([avril.id]);
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({
        id: avril.id,
        montant: "550.00",
        loyerHorsCharges: "500.00",
        charges: "50.00",
        statut: "impaye"
      });
      expect((await resumeEcheances(bailId)).map(([date]) => date)).toEqual(["2026-10-01", "2027-02-05", "2027-03-05", "2027-04-05"]);
      expect(await lister()).toEqual([]);
      expect(await tracesReparation(bailId)).toMatchObject([{ forme: "preavis_actif_hors_preavis", choix: "clore_preavis" }]);

      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-30")));
      expect(await lireBail(bailId)).toMatchObject({ statut: "preavis", dateFin: "2027-04-30" });
    });

    it("bail actif, préavis échu depuis : avril remis plein, mai et juin manquants créés (listés par l'aperçu)", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      aujourdHui("2027-06-10");

      expect((await apercu(bailId, "clore_preavis")).echeancesACreer).toEqual([
        { dateEcheance: "2027-05-05", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00" },
        { dateEcheance: "2027-06-05", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00" }
      ]);
      const resultat = await reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis" });

      expect(resultat.realignement.echeancesCreees.map((e) => [e.dateEcheance, e.montant])).toEqual([
        ["2027-05-05", "550.00"],
        ["2027-06-05", "550.00"]
      ]);
      expect(await resumeEcheances(bailId)).toEqual([
        ["2026-10-01", "550.00", "active"],
        ["2027-02-05", "550.00", "active"],
        ["2027-03-05", "550.00", "active"],
        ["2027-04-05", "550.00", "active"],
        ["2027-05-05", "550.00", "active"],
        ["2027-06-05", "550.00", "active"]
      ]);
      expect(await ligneActive(bailId)).toBeNull();
    });

    // Défaut B (2026-12-03) : la clôture sur bail actif recule comme une
    // annulation ; un mois À VENIR archivé par la déclaration est recréé,
    // listé par l'aperçu comme par la réparation.
    it("bail actif, mai à venir archivé par la déclaration : l'aperçu le liste, la réparation le recrée plein (550,00), l'archivé reste archivé", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04", "2027-05"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      const maiArchive = (await echeancesLoyer(bailId)).find((e) => e.dateEcheance === "2027-05-05");
      expect(maiArchive?.archivedAt).not.toBeNull();
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      aujourdHui("2027-04-20");

      expect((await apercu(bailId, "clore_preavis")).echeancesACreer).toEqual([
        { dateEcheance: "2027-05-05", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00" }
      ]);
      const resultat = await reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis" });

      expect(resultat.realignement.echeancesCreees.map((e) => [e.dateEcheance, e.montant])).toEqual([["2027-05-05", "550.00"]]);
      const mai = await echeanceDuMois(bailId, "2027-05");
      expect(mai).toMatchObject({ montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00", statut: "impaye" });
      expect(mai.id).not.toBe(maiArchive!.id);
      expect((await echeancesLoyer(bailId)).find((e) => e.id === maiArchive!.id)?.archivedAt).not.toBeNull();
    });

    // Option (b) (2026-12-03, 14 h 32) : même règle dans l'aperçu et la
    // réparation — une échéance archivée avant la déclaration n'est pas
    // recréée.
    it("bail actif, option (b) : juin archivé à la main AVANT la déclaration n'est ni listé par l'aperçu ni recréé ; mai l'est", async () => {
      aujourdHui("2027-04-01");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04", "2027-05", "2027-06"]);
      const juin = await echeanceDuMois(bailId, "2027-06");
      await db.update(paiements).set({ archivedAt: new Date() }).where(eq(paiements.id, juin.id));
      aujourdHui("2027-04-02");
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      aujourdHui("2027-04-20");

      expect((await apercu(bailId, "clore_preavis")).echeancesACreer.map((e) => e.dateEcheance)).toEqual(["2027-05-05"]);
      const resultat = await reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis" });

      expect(resultat.realignement.echeancesCreees.map((e) => e.dateEcheance)).toEqual(["2027-05-05"]);
      expect((await echeancesLoyer(bailId)).filter((e) => e.dateEcheance.startsWith("2027-06") && e.archivedAt === null)).toEqual([]);
    });

    it("bail actif : refus 409 sans écriture si le trop-perçu du mois de fin a déjà été remboursé", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      const avril = await echeanceDuMois(bailId, "2027-04");
      await aLaDateDuVersement("2027-04-05", () =>
        dansMonOrganisation(() =>
          versementsService.ajouter({ paiementId: avril.id, montant: "550.00", mode: "virement", dateVersement: "2027-04-05" })
        )
      );
      await dansMonOrganisation(() =>
        remboursementsService.create({
          bailId,
          paiementId: avril.id,
          type: "trop_percu",
          montantOrigine: "275.00",
          montantRembourse: "275.00",
          dateRemboursement: "2027-04-20",
          mode: "virement"
        })
      );
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      const avant = await echeancesLoyer(bailId);
      const lignesAvant = await lignesPreavis(bailId);

      await expect(reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis" })).rejects.toThrow(
        "Un trop-perçu de l'échéance du 05/04/2027 a déjà été remboursé"
      );
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await lignesPreavis(bailId)).toEqual(lignesAvant);
      expect(await ligneActive(bailId)).not.toBeNull();
      expect(await tracesReparation(bailId)).toEqual([]);
    });

    // Décision de Jimmy du 2026-11-29 soir (Q4) : plafond de 12 mois sur
    // toutes les créations d'une réparation, recul compris.
    it("Q4 : bail actif, préavis échu depuis 18 mois : 409 du plafond (aperçu et réparation), aucune écriture", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      aujourdHui("2028-10-10");
      const avant = await echeancesLoyer(bailId);
      const lignesAvant = await lignesPreavis(bailId);
      const attendu = new ConflictException(
        "Rattrapage refusé : 18 échéances de loyer impayées seraient créées (de mai 2027 à octobre 2028), au-delà du plafond de 12 mois. Rien n'a été modifié. Vérifiez les échéances de ce bail ; au besoin, créez d'abord à la main les mois manquants les plus anciens (Finances, « Nouveau paiement »), jusqu'à ce qu'il en reste 12 au plus, puis réparez le préavis."
      );

      await expect(apercu(bailId, "clore_preavis")).rejects.toThrow(attendu);
      await expect(
        reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis", echeancesACreerVues: [] })
      ).rejects.toThrow(attendu);
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await lignesPreavis(bailId)).toEqual(lignesAvant);
      expect(await tracesReparation(bailId)).toEqual([]);
    });

    it("Q4 : exactement 12 mois créés par le recul : accepté", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      aujourdHui("2028-04-10");

      const resultat = await reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis" });

      expect(resultat.realignement.echeancesCreees).toHaveLength(12);
      expect(resultat.realignement.echeancesCreees[11]!.dateEcheance).toBe("2028-04-05");
    });

    it("Q4 : corriger() n'est pas plafonné (recul de 18 mois accepté)", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      aujourdHui("2028-10-10");

      const resultat = await dansMonOrganisation(() => preavisService.corriger(bailId, congeLocataire("2028-10-31")));

      expect(resultat.realignement.echeancesCreees).toHaveLength(18);
    });

    it("Q10 : clôture sur bail actif, mai et juin créés par le job et payés après l'ancienne fin : acceptée, avril remis plein", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      for (const mois of ["2027-05", "2027-06"]) {
        await alertesJobService.genererEcheancesRecurrentes(`${mois}-01`);
        const echeance = await echeanceDuMois(bailId, mois);
        await aLaDateDuVersement(`${mois}-05`, () =>
          dansMonOrganisation(() =>
            versementsService.ajouter({ paiementId: echeance.id, montant: "550.00", mode: "virement", dateVersement: `${mois}-05` })
          )
        );
      }
      aujourdHui("2027-06-20");

      await reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis" });

      expect(await ligneActive(bailId)).toBeNull();
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "550.00" });
    });

    it("Q10 : clôture sur bail actif qui CRÉE juin, mai payé après l'ancienne fin : acceptée (nouvelle fin vide)", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      await alertesJobService.genererEcheancesRecurrentes("2027-05-01");
      const mai = await echeanceDuMois(bailId, "2027-05");
      await aLaDateDuVersement("2027-05-05", () =>
        dansMonOrganisation(() =>
          versementsService.ajouter({ paiementId: mai.id, montant: "550.00", mode: "virement", dateVersement: "2027-05-05" })
        )
      );
      aujourdHui("2027-06-20");

      const resultat = await reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis" });

      expect(resultat.realignement.echeancesCreees.map((e) => [e.dateEcheance, e.montant])).toEqual([["2027-06-05", "550.00"]]);
      expect(await ligneActive(bailId)).toBeNull();
    });

    it("motif selon le statut : résilié « resilie » ; archivé résilié « resilie » ; archivé sans résiliation et brouillon « annule »", async () => {
      const cas = [
        { statut: "resilie" as const, dateResiliation: new Date(), attendu: "resilie" },
        { statut: "archive" as const, dateResiliation: new Date(), attendu: "resilie" },
        { statut: "archive" as const, dateResiliation: null, attendu: "annule" },
        { statut: "brouillon" as const, dateResiliation: null, attendu: "annule" }
      ];
      for (const { statut, dateResiliation, attendu } of cas) {
        const bailId = await bailAvecEcheances(["2027-02"]);
        await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
        await db
          .update(baux)
          .set({ statut, dateResiliation, archivedAt: statut === "archive" ? new Date() : null })
          .where(eq(baux.id, bailId));
        const bailAvant = await lireBail(bailId);
        const echeancesAvant = await echeancesLoyer(bailId);

        await reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis" });

        // Brouillon, résilié, archivé : aucun réalignement (décision Q1).
        expect(await echeancesLoyer(bailId), statut).toEqual(echeancesAvant);

        expect((await lignesPreavis(bailId)).map((l) => l.motifFin), statut).toEqual([attendu]);
        expect(await lireBail(bailId), statut).toMatchObject({
          statut: bailAvant.statut,
          dateFin: bailAvant.dateFin,
          archivedAt: bailAvant.archivedAt
        });
      }
      expect(await lister()).toEqual([]);
    });
  });

  describe("contrôles", () => {
    it("404 depuis une autre organisation, rien n'est écrit", async () => {
      const bailId = await bailAvecEcheances(["2027-02"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ dateFin: "2027-04-30" }).where(eq(baux.id, bailId));

      await expect(
        dansUneAutreOrganisation(() =>
          preavisService.reparer(bailId, {
            forme: "date_fin_divergente",
            choix: "date_du_preavis",
            dateFinBailVue: "2027-04-30",
            dateFinPreavisVue: "2027-04-15",
            echeancesACreerVues: []
          })
        )
      ).rejects.toThrow(NotFoundException);
      await expect(
        dansUneAutreOrganisation(() => preavisService.apercuReparation(bailId, { choix: "date_du_preavis" }))
      ).rejects.toThrow(NotFoundException);
      expect((await lireBail(bailId)).dateFin).toBe("2027-04-30");
      expect(await tracesReparation(bailId)).toEqual([]);
    });

    it("409 si la forme a changé (vue : dates divergentes, réelle : sans préavis actif), ou si le préavis est redevenu cohérent", async () => {
      const bailId = await bailAvecEcheances(["2027-02"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await archiverLigneActive(bailId);

      await expect(reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis" })).rejects.toThrow(
        new ConflictException("La situation du préavis a changé : rechargez la fiche.")
      );

      const coherent = await bailAvecEcheances(["2027-02"]);
      await dansMonOrganisation(() => preavisService.declarer(coherent, congeLocataire("2027-04-15")));
      await expect(reparer(coherent, { forme: "date_fin_divergente", choix: "date_du_preavis" })).rejects.toThrow(
        "La situation du préavis a changé : rechargez la fiche."
      );
      expect(await tracesReparation(bailId)).toEqual([]);
      expect(await tracesReparation(coherent)).toEqual([]);
    });

    it("409 si une date a changé depuis l'affichage (même forme) : rien n'est écrit", async () => {
      const bailId = await bailAvecEcheances(["2027-02"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ dateFin: "2027-04-30" }).where(eq(baux.id, bailId));
      const avant = await lignesPreavis(bailId);

      await expect(
        reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_bail", dateFinBailVue: "2027-05-31" })
      ).rejects.toThrow("La situation du préavis a changé : rechargez la fiche.");
      await expect(
        reparer(bailId, { forme: "date_fin_divergente", choix: "date_du_preavis", dateFinPreavisVue: "2027-04-20" })
      ).rejects.toThrow("La situation du préavis a changé : rechargez la fiche.");
      expect(await lignesPreavis(bailId)).toEqual(avant);
      expect((await lireBail(bailId)).dateFin).toBe("2027-04-30");
    });

    it("400 : choix d'une autre forme", async () => {
      const bailId = await bailAvecEcheances(["2027-02"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ dateFin: "2027-04-30" }).where(eq(baux.id, bailId));

      await expect(reparer(bailId, { forme: "date_fin_divergente", choix: "clore_preavis" })).rejects.toThrow(
        new BadRequestException("Ce choix de réparation ne correspond pas à la forme du préavis.")
      );
    });
  });

  describe("messages des actions normales (textes du § 1.4)", () => {
    it("forme 1 : corriger, annuler et déclarer renvoient vers la réparation", async () => {
      const bailId = await bailAvecEcheances(["2027-02"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await archiverLigneActive(bailId);
      const attendu =
        "Le bail est en préavis, mais aucun préavis n'est enregistré : réparez le préavis depuis la fiche du bail (« Réparer le préavis »).";

      await expect(dansMonOrganisation(() => preavisService.corriger(bailId, congeLocataire("2027-04-20")))).rejects.toThrow(attendu);
      await expect(dansMonOrganisation(() => preavisService.annuler(bailId, accordAnnulation()))).rejects.toThrow(attendu);
      await expect(dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-20")))).rejects.toThrow(attendu);
    });

    it("forme 2 : corriger, annuler, déclarer et résilier renvoient vers la réparation", async () => {
      const bailId = await bailAvecEcheances(["2027-02"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await db.update(baux).set({ dateFin: "2027-04-30" }).where(eq(baux.id, bailId));
      const attendu =
        "La date de fin du bail (30/04/2027) ne correspond pas à celle du préavis (15/04/2027) : réparez le préavis depuis la fiche du bail (« Réparer le préavis »).";

      await expect(dansMonOrganisation(() => preavisService.corriger(bailId, congeLocataire("2027-04-20")))).rejects.toThrow(attendu);
      await expect(dansMonOrganisation(() => preavisService.annuler(bailId, accordAnnulation()))).rejects.toThrow(attendu);
      await expect(dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-20")))).rejects.toThrow(attendu);
      await expect(dansMonOrganisation(() => bauxService.resilier(bailId, { dateFin: "2027-03-15" }))).rejects.toThrow(
        "Le préavis de ce bail est incohérent (date de fin du bail différente de celle du préavis, ou préavis introuvable) : réparez le préavis depuis la fiche du bail (« Réparer le préavis ») avant de résilier."
      );
    });

    it("préavis cohérent : messages inchangés", async () => {
      const bailId = await bailAvecEcheances(["2027-02"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await expect(dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-20")))).rejects.toThrow(
        "Ce bail est déjà en préavis : corrigez le préavis existant ou annulez-le."
      );
      const actif = await bailAvecEcheances(["2027-02"]);
      await expect(dansMonOrganisation(() => preavisService.annuler(actif, accordAnnulation()))).rejects.toThrow("Ce bail n'a pas de préavis en cours.");
    });
  });

  // Lot 5, P1 : corriger() et annuler() passent par les contrôles de la
  // réparation. Q10 : refus (409, rien d'écrit). Q8 et Q9 : l'action est
  // faite, avec un avertissement (réponse de Jimmy du 2026-12-18 : « faire
  // + avertir »).
  describe("lot 5, P1 : contrôles de corriger() et annuler()", () => {
    // Révision appliquée (indexation 500 → 510, ou correction) : ligne
    // revision_loyer et loyer du bail, comme le fait l'application.
    async function revise(bailId: string, dateEffet: string, nature: "indexation" | "correction" = "indexation") {
      await db.insert(revisionLoyer).values({
        bailId,
        organisationId,
        nature,
        motif: "Révision de test",
        dateEffet,
        loyerAvant: "500.00",
        loyerApres: "510.00",
        ...(nature === "indexation" && {
          trimestreReference: 2,
          anneeReference: 2026,
          indiceReferenceValeur: "145.17",
          indicePrecedentValeur: "142.29"
        }),
        createdAt: new Date(`${dateEffet}T10:00:00Z`)
      });
      await db.update(baux).set({ loyerMensuel: "510.00" }).where(eq(baux.id, bailId));
    }
    const avertissementRevision = (date: string, mois: string) =>
      `Le loyer de ce bail a été révisé le ${date}, pendant ou après la période des échéances recalculées ou recréées (à partir ${mois}). Elles l'ont été au loyer actuel du bail : vérifiez-les dans Finances et corrigez à la main le montant de chaque mois antérieur à la révision.`;

    // Préavis au 15/04/2027 déclaré le 02/04 ; avril au prorata (275,00 €).
    async function bailEnPreavisAuQuinzeAvril() {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "275.00" });
      return bailId;
    }

    it("corriger (recul au 30/06) après une révision du 05/04/2027 : fait, avril remis plein au loyer actuel, avertissement", async () => {
      const bailId = await bailEnPreavisAuQuinzeAvril();
      await revise(bailId, "2027-04-05");
      aujourdHui("2027-04-10");

      const resultat = await dansMonOrganisation(() => preavisService.corriger(bailId, congeLocataire("2027-06-30")));

      expect(resultat.avertissement).toBe(avertissementRevision("05/04/2027", "d'avril 2027"));
      expect(resultat.dateFin).toBe("2027-06-30");
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "560.00" });
      expect(await ligneActive(bailId)).toMatchObject({ dateFin: "2027-06-30" });
    });

    it("annuler après une révision du 05/04/2027 : fait, avertissement", async () => {
      const bailId = await bailEnPreavisAuQuinzeAvril();
      await revise(bailId, "2027-04-05");
      aujourdHui("2027-04-10");

      const resultat = await dansMonOrganisation(() => preavisService.annuler(bailId, accordAnnulation()));

      expect(resultat.avertissement).toBe(avertissementRevision("05/04/2027", "d'avril 2027"));
      expect(resultat.statut).toBe("actif");
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "560.00" });
      expect(await ligneActive(bailId)).toBeNull();
    });

    it("révision antérieure au premier mois touché (01/03/2027), ou simple correction du loyer : aucun avertissement", async () => {
      const bailId = await bailEnPreavisAuQuinzeAvril();
      await revise(bailId, "2027-03-01");
      aujourdHui("2027-04-10");
      expect((await dansMonOrganisation(() => preavisService.corriger(bailId, congeLocataire("2027-06-30")))).avertissement).toBeNull();

      const autre = await bailEnPreavisAuQuinzeAvril();
      await revise(autre, "2027-04-05", "correction");
      aujourdHui("2027-04-10");
      expect((await dansMonOrganisation(() => preavisService.annuler(autre, accordAnnulation()))).avertissement).toBeNull();
    });

    it("corriger en rapprochant la fin (30/06 → 15/04) après une révision du 01/05 : avertissement à partir d'avril, avril au prorata du loyer actuel, mai archivé", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-06-30")));
      aujourdHui("2027-05-02");
      await revise(bailId, "2027-05-01");
      await alertesJobService.genererEcheancesRecurrentes("2027-05-01");

      const resultat = await dansMonOrganisation(() => preavisService.corriger(bailId, congeLocataire("2027-04-15")));

      expect(resultat.avertissement).toBe(avertissementRevision("01/05/2027", "d'avril 2027"));
      expect(resultat.dateFin).toBe("2027-04-15");
      // Avril : 15 jours sur 30 de 560,00 € (510 + 50, loyer actuel).
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "280.00" });
      const mai = (await echeancesLoyer(bailId)).filter((e) => e.dateEcheance.startsWith("2027-05"));
      expect(mai).toHaveLength(1);
      expect(mai[0]!.archivedAt).not.toBeNull();
    });

    it("Q10 : corriger (recul 30/04 → 30/06) qui recrée mai, juillet saisi et payé : 409 qui nomme juillet, rien d'écrit", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04", "2027-05"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-30")));
      const [juillet] = await db
        .insert(paiements)
        .values({ bailId, type: "loyer", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00", dateEcheance: "2027-07-05" })
        .returning();
      await aLaDateDuVersement("2027-04-05", () =>
        dansMonOrganisation(() =>
          versementsService.ajouter({ paiementId: juillet!.id, montant: "550.00", mode: "virement", dateVersement: "2027-04-05" })
        )
      );
      aujourdHui("2027-04-20");
      const avant = await echeancesLoyer(bailId);
      const lignesAvant = await lignesPreavis(bailId);

      await expect(dansMonOrganisation(() => preavisService.corriger(bailId, congeLocataire("2027-06-30")))).rejects.toThrow(
        new ConflictException(
          "Correction refusée : l'échéance de loyer du 05/07/2027 (550,00 €, versements reçus : 550,00 €) est datée après la nouvelle date de fin (30/06/2027) et a reçu des versements, alors que la correction va créer des échéances impayées. Rien n'a été modifié. Vérifiez-la et corrigez-la d'abord (Finances : corrigez sa date si elle est erronée, ou archivez le versement saisi sur le mauvais mois puis saisissez-le de nouveau sur le bon), puis corrigez le préavis."
        )
      );
      expect(await echeancesLoyer(bailId)).toEqual(avant);
      expect(await lignesPreavis(bailId)).toEqual(lignesAvant);
      expect((await lireBail(bailId)).dateFin).toBe("2027-04-30");
    });

    it("Q10 ne s'applique pas à l'annulation (aucune nouvelle fin) : juillet payé, annulation faite", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04", "2027-05"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-30")));
      const [juillet] = await db
        .insert(paiements)
        .values({ bailId, type: "loyer", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00", dateEcheance: "2027-07-05" })
        .returning();
      await aLaDateDuVersement("2027-04-05", () =>
        dansMonOrganisation(() =>
          versementsService.ajouter({ paiementId: juillet!.id, montant: "550.00", mode: "virement", dateVersement: "2027-04-05" })
        )
      );
      aujourdHui("2027-04-20");

      const resultat = await dansMonOrganisation(() => preavisService.annuler(bailId, accordAnnulation()));
      expect(resultat.statut).toBe("actif");
      expect(resultat.avertissement).toBeNull();
    });
  });

  // Décision 53 : dans le réalignement (corriger, annuler, réparer),
  // chaque mois recalculé ou recréé reçoit les provisions en vigueur à la
  // date de son échéance (historique de « Corriger les provisions ») ;
  // avertissement si une échéance PAYÉE change de statut ou de montant.
  // Loyer actuel inchangé (décision 49).
  describe("décision 53 : provisions en vigueur dans le réalignement", () => {
    async function payer(bailId: string, mois: string, montant?: string) {
      const echeance = await echeanceDuMois(bailId, mois);
      await aLaDateDuVersement(`${mois}-06`, () =>
        dansMonOrganisation(() =>
          versementsService.ajouter({
            paiementId: echeance.id,
            montant: montant ?? echeance.montant,
            mode: "virement",
            dateVersement: `${mois}-06`
          })
        )
      );
    }
    const corrigerProvisions = (bailId: string, dateEffet: string, nouvellesProvisions: string) =>
      dansMonOrganisation(() => bauxService.corrigerProvisions(bailId, { dateEffet, nouvellesProvisions, motif: "Test décision 53" }));
    const avertissementPayees = (liste: string) =>
      `par cette action : ${liste}. Vérifiez-les dans Finances : reste dû à réclamer, ou trop-perçu à rembourser.`;

    it("correction des provisions au 01/06, puis recul d'un préavis qui finissait le 15/04 : avril et mai aux anciennes provisions, juin aux nouvelles ; avril payé devenu partiel → avertissement", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "275.00", charges: "25.00" });
      await payer(bailId, "2027-04");
      aujourdHui("2027-06-10");
      await corrigerProvisions(bailId, "2027-06-01", "60.00");

      const resultat = await dansMonOrganisation(() => preavisService.corriger(bailId, congeLocataire("2027-09-30")));

      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({
        montant: "550.00",
        loyerHorsCharges: "500.00",
        charges: "50.00",
        statut: "partiel"
      });
      expect(await echeanceDuMois(bailId, "2027-05")).toMatchObject({ montant: "550.00", charges: "50.00", statut: "impaye" });
      expect(await echeanceDuMois(bailId, "2027-06")).toMatchObject({ montant: "560.00", charges: "60.00", statut: "impaye" });
      expect(resultat.avertissement).toBe(
        `Échéance déjà payée modifiée ${avertissementPayees("05/04/2027 (275,00 € → 550,00 €, payée → partielle)")}`
      );
    });

    it("annulation après une correction des provisions datée après l'échéance du mois de fin : mois de fin remis plein aux anciennes provisions, payé devenu partiel → avertissement", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-06-15")));
      for (const mois of ["2027-05", "2027-06"]) {
        aujourdHui(`${mois}-02`);
        await alertesJobService.genererEcheancesRecurrentes(`${mois}-01`);
      }
      const juin = await echeanceDuMois(bailId, "2027-06");
      expect(juin.montant, "juin au prorata").toBe("275.00");
      await payer(bailId, "2027-06");
      aujourdHui("2027-06-10");
      // Effet le 06/06, après l'échéance de juin (05/06) : juin garde 50,00 €.
      await corrigerProvisions(bailId, "2027-06-06", "60.00");

      const resultat = await dansMonOrganisation(() => preavisService.annuler(bailId, accordAnnulation()));

      expect(resultat.statut).toBe("actif");
      expect(await echeanceDuMois(bailId, "2027-06")).toMatchObject({ montant: "550.00", charges: "50.00", statut: "partiel" });
      expect(resultat.avertissement).toBe(
        `Échéance déjà payée modifiée ${avertissementPayees("05/06/2027 (275,00 € → 550,00 €, payée → partielle)")}`
      );
    });

    it("annulation, correction des provisions au 01/06 (avant l'échéance de juin) : juin remis plein aux nouvelles provisions ; sans échéance payée touchée, aucun avertissement", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-06-15")));
      for (const mois of ["2027-05", "2027-06"]) {
        aujourdHui(`${mois}-02`);
        await alertesJobService.genererEcheancesRecurrentes(`${mois}-01`);
      }
      aujourdHui("2027-06-10");
      await corrigerProvisions(bailId, "2027-06-01", "60.00");

      const resultat = await dansMonOrganisation(() => preavisService.annuler(bailId, accordAnnulation()));

      expect(await echeanceDuMois(bailId, "2027-06")).toMatchObject({ montant: "560.00", charges: "60.00", statut: "impaye" });
      expect(await echeanceDuMois(bailId, "2027-05")).toMatchObject({ montant: "550.00", charges: "50.00" });
      expect(resultat.avertissement).toBeNull();
    });

    it("réparation (clôture sur bail actif) : mois redevenus dus aux provisions en vigueur, avertissement pour le payé", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-04-15")));
      await payer(bailId, "2027-04");
      await db.update(baux).set({ statut: "actif", dateFin: null }).where(eq(baux.id, bailId));
      aujourdHui("2027-06-10");
      await corrigerProvisions(bailId, "2027-06-01", "60.00");

      const resultat = await reparer(bailId, { forme: "preavis_actif_hors_preavis", choix: "clore_preavis" });

      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "550.00", charges: "50.00", statut: "partiel" });
      expect(await echeanceDuMois(bailId, "2027-05")).toMatchObject({ montant: "550.00", charges: "50.00" });
      expect(await echeanceDuMois(bailId, "2027-06")).toMatchObject({ montant: "560.00", charges: "60.00" });
      expect(resultat.avertissement).toBe(
        `Échéance déjà payée modifiée ${avertissementPayees("05/04/2027 (275,00 € → 550,00 €, payée → partielle)")}`
      );
    });

    it("sans correction des provisions, déclaration et avance de la fin : jamais d'avertissement (une payée n'est pas modifiée)", async () => {
      aujourdHui("2027-04-02");
      const bailId = await bailAvecEcheances(["2027-02", "2027-03", "2027-04"]);
      await payer(bailId, "2027-04");
      const declaration = await dansMonOrganisation(() => preavisService.declarer(bailId, congeLocataire("2027-06-30")));
      expect(declaration.avertissement).toBeUndefined();
      const avance = await dansMonOrganisation(() => preavisService.corriger(bailId, congeLocataire("2027-04-15")));
      expect(avance.avertissement).toBeNull();
      expect(await echeanceDuMois(bailId, "2027-04")).toMatchObject({ montant: "550.00", statut: "paye" });
    });
  });
});
