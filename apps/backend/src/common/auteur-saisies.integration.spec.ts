import { randomUUID } from "crypto";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  baux,
  bilanRegularisationCharges,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  depense,
  organisations,
  paiements,
  revisionLoyer,
  tache,
  utilisateurs,
  type Database
} from "db";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BauxModule } from "../baux/baux.module";
import { BauxService } from "../baux/baux.service";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { DepensesModule } from "../depenses/depenses.module";
import { DepensesService } from "../depenses/depenses.service";
import { ModelesCourrierModule } from "../modeles-courrier/modeles-courrier.module";
import { PaiementsModule } from "../paiements/paiements.module";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { TachesJobService } from "../taches/taches-job.service";
import { TachesModule } from "../taches/taches.module";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { CommonModule } from "./common.module";
import { RequestContextService } from "./request-context";

// Décision 1 (lot 1c) : à la création, updated_by porte l'utilisateur à
// l'écran ; null pour ce qu'écrit un job (hors requête). Tables
// prioritaires de l'audit : paiements, dépense, révision de loyer, bilan
// de régularisation (et la tâche qui l'accompagne). Le contrôle textuel de
// toutes les insertions est dans auteur-insertions.spec.ts.
describe("auteur de chaque saisie, updated_by à la création (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let db: Database;
  let organisationId: string;
  let utilisateurId: string;
  let bienId: string;
  let appartementId: string;

  const aLEcran = <T>(callback: () => Promise<T>): Promise<T> =>
    moduleRef.get(RequestContextService).executerAvecContexte({ utilisateurId, organisationId }, callback);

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
        DepensesModule,
        ModelesCourrierModule,
        TachesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Organisation Auteur" }).returning();
    organisationId = organisation!.id;
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId,
        email: `auteur-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Auteur",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    utilisateurId = user!.id;
    const sci = await aLEcran(() =>
      moduleRef.get(ScisService).create(utilisateurId, {
        nom: "SCI Auteur",
        regimeFiscal: "IR",
        adresse: "1 rue de Test",
        codePostal: "75001",
        ville: "Paris"
      })
    );
    const bien = await aLEcran(() =>
      moduleRef.get(BienService).create(utilisateurId, {
        type: "immeuble",
        proprietaireType: "sci",
        sciId: sci.id,
        nom: "Immeuble Auteur",
        adresse: "1 rue de l'Auteur",
        codePostal: "75001",
        ville: "Paris",
        typeHabitat: "collectif",
        regimeJuridique: "copropriete"
      })
    );
    bienId = bien.id;
    const appartement = await aLEcran(() =>
      moduleRef.get(AppartementsService).create({
        bienId,
        numero: "1",
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      })
    );
    appartementId = appartement.id;
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  async function bailActif(dateDebut: string): Promise<string> {
    const bauxService = moduleRef.get(BauxService);
    const bail = await aLEcran(() =>
      bauxService.create({
        appartementId,
        typeBail: "vide",
        dateDebut,
        loyerMensuel: "700.00",
        provisionsCharges: "80.00",
        depotGarantie: "700.00",
        jourEcheance: 1
      })
    );
    await aLEcran(() => bauxService.activer(bail.id));
    return bail.id;
  }

  it("saisies à l'écran : bail, échéances créées à l'activation, dépense, correction du loyer → l'utilisateur", async () => {
    const bailId = await bailActif("2026-01-01");
    await aLEcran(() => moduleRef.get(BauxService).corrigerLoyer(bailId, { nouveauLoyer: "720.00", motif: "Erreur de saisie" }));
    const nouvelleDepense = await aLEcran(() =>
      moduleRef.get(DepensesService).create(utilisateurId, {
        categorie: "charges_copropriete",
        montant: "100.00",
        dateDepense: "2026-02-01",
        libelle: "Appel de charges",
        bienId,
        recuperable: true
      })
    );

    const [bail] = await db.select({ updatedBy: baux.updatedBy }).from(baux).where(eq(baux.id, bailId));
    expect(bail?.updatedBy).toBe(utilisateurId);
    const echeances = await db.select({ type: paiements.type, updatedBy: paiements.updatedBy }).from(paiements).where(eq(paiements.bailId, bailId));
    expect(echeances.map((e) => e.type).sort()).toEqual(["depot_garantie", "loyer"]);
    expect(echeances.every((e) => e.updatedBy === utilisateurId)).toBe(true);
    const [revision] = await db.select({ updatedBy: revisionLoyer.updatedBy }).from(revisionLoyer).where(eq(revisionLoyer.bailId, bailId));
    expect(revision?.updatedBy).toBe(utilisateurId);
    const [ligneDepense] = await db.select({ updatedBy: depense.updatedBy }).from(depense).where(eq(depense.id, nouvelleDepense.id));
    expect(ligneDepense?.updatedBy).toBe(utilisateurId);
  });

  it("régularisation déclenchée à l'écran : bilan → l'utilisateur ; par le job planifié (hors requête) : bilan et tâche → null", async () => {
    const tachesJobService = moduleRef.get(TachesJobService);
    const bailManuel = await bailActif("2025-01-01");
    await aLEcran(() => tachesJobService.declencherRegularisationManuelle(bailManuel, "2025-01-01", "2025-12-31"));
    const [bilanManuel] = await db
      .select({ updatedBy: bilanRegularisationCharges.updatedBy })
      .from(bilanRegularisationCharges)
      .where(eq(bilanRegularisationCharges.bailId, bailManuel));
    expect(bilanManuel?.updatedBy).toBe(utilisateurId);

    // Bail sur un autre appartement, pour le job planifié.
    const appartement = await aLEcran(() =>
      moduleRef.get(AppartementsService).create({
        bienId,
        numero: "2",
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      })
    );
    appartementId = appartement.id;
    const bailJob = await bailActif("2026-10-01");
    // Charges récupérables sans provisions reçues : bilan en faveur du
    // propriétaire, seul cas où le job crée aussi une tâche.
    await db.insert(depense).values({
      categorie: "charges_copropriete",
      montant: "300.00",
      dateDepense: "2027-03-01",
      libelle: "Charges récupérables",
      appartementId,
      bienId,
      organisationId,
      recuperable: true
    });
    await tachesJobService.genererTachesRegularisationCharges("2027-10-01");
    const bilansJob = await db
      .select({ updatedBy: bilanRegularisationCharges.updatedBy })
      .from(bilanRegularisationCharges)
      .where(eq(bilanRegularisationCharges.bailId, bailJob));
    expect(bilansJob).toEqual([{ updatedBy: null }]);
    const tachesJob = await db
      .select({ updatedBy: tache.updatedBy })
      .from(tache)
      .where(and(eq(tache.bailId, bailJob), eq(tache.type, "regularisation_charges")));
    expect(tachesJob).toEqual([{ updatedBy: null }]);
  });
});
