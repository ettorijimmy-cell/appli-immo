import { randomUUID } from "crypto";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  bailPreavis,
  baux,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  organisations,
  utilisateurs,
  type Database
} from "db";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlertesModule } from "../alertes/alertes.module";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BailLocatairesModule } from "../bail-locataires/bail-locataires.module";
import { BauxModule } from "../baux/baux.module";
import { BauxService } from "../baux/baux.service";
import type { DeclarerPreavisDto } from "../baux/dto/declarer-preavis.dto";
import { PreavisService } from "../baux/preavis.service";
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
import { RemboursementsModule } from "../remboursements/remboursements.module";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { TableauDeBordModule } from "./tableau-de-bord.module";
import { TableauDeBordService } from "./tableau-de-bord.service";

// Carte « Préavis à régulariser » du tableau de bord (commit 6 des petites
// suites, compléments du 2026-11-28) : GET /tableau-de-bord/preavis-a-regulariser,
// lecture seule, calculée à chaque appel. La date du jour (Paris) est figée
// par test : seul `Date` est simulé, les minuteries restent réelles.
// Les états incohérents n'apparaissent par aucun chemin normal : ils sont
// produits ici par écriture directe en base.
describe("Préavis à régulariser (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let db: Database;
  let bauxService: BauxService;
  let preavisService: PreavisService;
  let tableauDeBordService: TableauDeBordService;
  let requestContextService: RequestContextService;
  let organisationId: string;
  let autreOrganisationId: string;
  let userId: string;
  let autreUserId: string;
  let bienId: string;

  const dansMonOrganisation = <T>(fn: () => Promise<T>): Promise<T> =>
    requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, fn);
  const dansLAutreOrganisation = <T>(fn: () => Promise<T>): Promise<T> =>
    requestContextService.executerAvecContexte({ utilisateurId: autreUserId, organisationId: autreOrganisationId }, fn);

  function aujourdHui(date: string) {
    vi.setSystemTime(new Date(`${date}T10:00:00Z`));
  }

  // Congé du locataire reçu le 15/01/2027, 3 mois : fin le 15/04/2027.
  const conge = (dateFin = "2027-04-15"): DeclarerPreavisDto => ({
    auteur: "locataire",
    dateReception: "2027-01-15",
    modeRemise: "lrar",
    dureeMois: 3,
    motifReduit: null,
    dateFin
  });

  async function creerAppartement(contexte: <T>(fn: () => Promise<T>) => Promise<T>, idBien: string, numero: string) {
    return contexte(() =>
      moduleRef.get(AppartementsService).create({
        bienId: idBien,
        numero,
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel",
        loyerReference: "500.00"
      })
    );
  }

  async function bailActif(
    numero: string,
    contexte: <T>(fn: () => Promise<T>) => Promise<T> = dansMonOrganisation,
    idBien = bienId
  ) {
    const appartement = await creerAppartement(contexte, idBien, numero);
    const bail = await contexte(() =>
      bauxService.create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut: "2026-10-01",
        loyerMensuel: "500.00",
        provisionsCharges: "50.00",
        jourEcheance: 5
      })
    );
    await contexte(() => bauxService.activer(bail.id));
    return { bailId: bail.id, appartementId: appartement.id };
  }

  async function bailEnPreavis(numero: string, dateFin = "2027-04-15") {
    const { bailId, appartementId } = await bailActif(numero);
    await dansMonOrganisation(() => preavisService.declarer(bailId, conge(dateFin)));
    return { bailId, appartementId };
  }

  const lister = () => dansMonOrganisation(() => tableauDeBordService.getPreavisARegulariser());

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
    tableauDeBordService = moduleRef.get(TableauDeBordService);
    requestContextService = moduleRef.get(RequestContextService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Org Préavis à régulariser" }).returning();
    const [autreOrganisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Autre org Préavis à régulariser" })
      .returning();
    organisationId = organisation!.id;
    autreOrganisationId = autreOrganisation!.id;

    const creerUtilisateur = async (orgId: string) => {
      const [user] = await db
        .insert(utilisateurs)
        .values({
          organisationId: orgId,
          email: `preavis-a-regulariser-${randomUUID()}@example.com`,
          nom: "Test",
          prenom: "Préavis",
          motDePasseHash: "peu-importe-pour-ce-test",
          statut: "actif"
        })
        .returning();
      return user!.id;
    };
    userId = await creerUtilisateur(organisationId);
    autreUserId = await creerUtilisateur(autreOrganisationId);

    const creerBien = async (contexte: <T>(fn: () => Promise<T>) => Promise<T>, utilisateur: string, nom: string) =>
      contexte(async () => {
        const sci = await moduleRef.get(ScisService).create(utilisateur, {
          nom: `SCI ${nom}`,
          regimeFiscal: "IR",
          adresse: "1 rue de Test",
          codePostal: "75001",
          ville: "Paris"
        });
        const bien = await moduleRef.get(BienService).create(utilisateur, {
          type: "immeuble",
          proprietaireType: "sci",
          sciId: sci.id,
          nom,
          adresse: `1 rue ${nom}`,
          codePostal: "75001",
          ville: "Paris",
          typeHabitat: "collectif",
          regimeJuridique: "copropriete"
        });
        return bien.id;
      });
    bienId = await creerBien(dansMonOrganisation, userId, "Immeuble Préavis");
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
    vi.useRealTimers();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  describe("préavis échu", () => {
    it("jour de fin du préavis : absent ; lendemain : présent, avec bien, appartement et date de fin", async () => {
      const { bailId, appartementId } = await bailEnPreavis("A1");

      aujourdHui("2027-04-15");
      expect(await lister()).toEqual([]);

      aujourdHui("2027-04-16");
      expect(await lister()).toEqual([
        {
          bailId,
          appartementId,
          appartementNumero: "A1",
          bienId,
          bienNom: "Immeuble Préavis",
          bienAdresse: "1 rue Immeuble Préavis",
          motif: "preavis_echu",
          dateFin: "2027-04-15"
        }
      ]);
    });

    it("préavis en cours (fin dans le futur) : absent", async () => {
      await bailEnPreavis("A2");
      expect(await lister()).toEqual([]);
    });

    it("date du jour de Paris, pas UTC : 15/04 à 22 h 30 UTC = 16/04 à 0 h 30 à Paris → présent", async () => {
      await bailEnPreavis("A4");
      vi.setSystemTime(new Date("2027-04-15T21:59:00Z"));
      expect(await lister()).toEqual([]);
      vi.setSystemTime(new Date("2027-04-15T22:30:00Z"));
      expect((await lister()).map((ligne) => ligne.appartementNumero)).toEqual(["A4"]);
    });

    it("sort de la carte après une correction qui reporte la date de fin dans le futur", async () => {
      const { bailId } = await bailEnPreavis("A5");
      aujourdHui("2027-04-20");
      expect(await lister()).toHaveLength(1);

      await dansMonOrganisation(() =>
        preavisService.corriger(bailId, { ...conge("2027-05-31"), dateReception: "2027-02-28" })
      );
      expect(await lister()).toEqual([]);
    });

    it("sort de la carte après la résiliation", async () => {
      const { bailId } = await bailEnPreavis("A3");
      aujourdHui("2027-04-20");
      expect(await lister()).toHaveLength(1);

      await dansMonOrganisation(() => bauxService.resilier(bailId, { dateFin: "2027-04-15" }));
      expect(await lister()).toEqual([]);
    });
  });

  describe("préavis incohérent (états produits en base)", () => {
    it("bail en préavis sans préavis actif", async () => {
      const { bailId } = await bailEnPreavis("B1");
      await db
        .update(bailPreavis)
        .set({ archivedAt: new Date(), motifFin: "annule" })
        .where(and(eq(bailPreavis.bailId, bailId), isNull(bailPreavis.archivedAt)));

      expect(await lister()).toMatchObject([
        {
          bailId,
          motif: "preavis_incoherent",
          forme: "sans_preavis_actif",
          statut: "preavis",
          dateFinBail: "2027-04-15",
          dateFinPreavis: null
        }
      ]);
    });

    it("date de fin du bail différente de celle du préavis : présent même avant la fin, l'incohérence l'emporte après", async () => {
      const { bailId } = await bailEnPreavis("B2");
      await db.update(baux).set({ dateFin: "2027-05-31" }).where(eq(baux.id, bailId));

      const attendu = {
        bailId,
        motif: "preavis_incoherent",
        forme: "date_fin_divergente",
        statut: "preavis",
        dateFinBail: "2027-05-31",
        dateFinPreavis: "2027-04-15"
      };
      expect(await lister()).toMatchObject([attendu]);
      aujourdHui("2027-06-15");
      expect(await lister()).toMatchObject([attendu]);
    });

    it("préavis actif sur un bail qui n'est plus en préavis", async () => {
      const { bailId } = await bailEnPreavis("B3");
      await db.update(baux).set({ statut: "actif" }).where(eq(baux.id, bailId));

      expect(await lister()).toMatchObject([
        {
          bailId,
          motif: "preavis_incoherent",
          forme: "preavis_actif_hors_preavis",
          statut: "actif",
          dateFinBail: "2027-04-15",
          dateFinPreavis: "2027-04-15"
        }
      ]);
    });

    it("préavis resté ouvert sur un bail résilié (retour arrière) : présent, quel que soit le statut", async () => {
      const { bailId } = await bailEnPreavis("B4");
      await db.update(baux).set({ statut: "resilie" }).where(eq(baux.id, bailId));

      expect(await lister()).toMatchObject([
        { bailId, motif: "preavis_incoherent", forme: "preavis_actif_hors_preavis", statut: "resilie" }
      ]);
    });

    it("bail en préavis sans date de fin, préavis actif : date de fin divergente", async () => {
      const { bailId } = await bailEnPreavis("B5");
      await db.update(baux).set({ dateFin: null }).where(eq(baux.id, bailId));

      expect(await lister()).toMatchObject([
        { bailId, motif: "preavis_incoherent", forme: "date_fin_divergente", dateFinBail: null, dateFinPreavis: "2027-04-15" }
      ]);
    });

    it("ordre : incohérents d'abord, puis échus par date de fin", async () => {
      aujourdHui("2027-03-20");
      const echuTard = await bailEnPreavis("C1", "2027-04-30");
      const echuTot = await bailEnPreavis("C2", "2027-04-15");
      const incoherent = await bailEnPreavis("C3", "2027-04-15");
      await db.update(baux).set({ dateFin: "2027-05-31" }).where(eq(baux.id, incoherent.bailId));

      aujourdHui("2027-05-02");
      expect((await lister()).map((ligne) => ligne.bailId)).toEqual([incoherent.bailId, echuTot.bailId, echuTard.bailId]);
    });
  });

  describe("hors de la carte et cloisonnement", () => {
    it("bail actif sans préavis, même avec une date de fin passée : absent", async () => {
      const { bailId } = await bailActif("D1");
      await db.update(baux).set({ dateFin: "2027-01-31" }).where(eq(baux.id, bailId));
      expect(await lister()).toEqual([]);
    });

    it("deux organisations : chacune ne voit que ses baux", async () => {
      await bailEnPreavis("E1");
      const autreBienId = await requestContextService.executerAvecContexte(
        { utilisateurId: autreUserId, organisationId: autreOrganisationId },
        async () => {
          const sci = await moduleRef.get(ScisService).create(autreUserId, {
            nom: "SCI Autre",
            regimeFiscal: "IR",
            adresse: "2 rue de Test",
            codePostal: "75002",
            ville: "Paris"
          });
          const bien = await moduleRef.get(BienService).create(autreUserId, {
            type: "immeuble",
            proprietaireType: "sci",
            sciId: sci.id,
            nom: "Immeuble Autre",
            adresse: "2 rue Autre",
            codePostal: "75002",
            ville: "Paris",
            typeHabitat: "collectif",
            regimeJuridique: "copropriete"
          });
          return bien.id;
        }
      );
      const autre = await bailActif("E2", dansLAutreOrganisation, autreBienId);
      await dansLAutreOrganisation(() => preavisService.declarer(autre.bailId, conge()));

      aujourdHui("2027-04-16");
      const miens = await lister();
      const siens = await dansLAutreOrganisation(() => tableauDeBordService.getPreavisARegulariser());
      expect(miens.map((ligne) => ligne.appartementNumero)).toEqual(["E1"]);
      expect(siens.map((ligne) => ligne.appartementNumero)).toEqual(["E2"]);
    });
  });
});
