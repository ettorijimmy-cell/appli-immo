import { randomUUID } from "crypto";
import { ConflictException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  bailLocataires,
  candidat,
  comptesBancairesSci,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  equipements,
  evenementCalendrier,
  garants,
  organisations,
  sinistre,
  utilisateurs,
  type Database
} from "db";
import { count, eq } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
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
import { CandidatsModule } from "../candidats/candidats.module";
import { CandidatsService } from "../candidats/candidats.service";
import { ComptesBancairesSciModule } from "../comptes-bancaires-sci/comptes-bancaires-sci.module";
import { ComptesBancairesSciService } from "../comptes-bancaires-sci/comptes-bancaires-sci.service";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { EquipementsModule } from "../equipements/equipements.module";
import { EquipementsService } from "../equipements/equipements.service";
import { EvenementsCalendrierModule } from "../evenements-calendrier/evenements-calendrier.module";
import { EvenementsCalendrierService } from "../evenements-calendrier/evenements-calendrier.service";
import { GarantsModule } from "../garants/garants.module";
import { GarantsService } from "../garants/garants.service";
import { LocatairesModule } from "../locataires/locataires.module";
import { LocatairesService } from "../locataires/locataires.service";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { SinistresModule } from "../sinistres/sinistres.module";
import { SinistresService } from "../sinistres/sinistres.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { CommonModule } from "./common.module";
import { RequestContextService } from "./request-context";

// Défaut D4 de l'audit du 2026-12-14 (lot 1a) : une fiche enfant ne se crée
// ni ne se modifie sous un parent archivé. Parent relu en FOR KEY SHARE
// (common/desarchivage.ts, exigerParentNonArchive), 409 qui nomme le parent,
// aucune écriture. Un cas par couple parent/enfant ; les couples déjà
// protégés avant ce lot (appartement/bien, bien/SCI, bail/appartement) ont
// leurs propres tests.

interface TableEnfant extends PgTable {
  id: PgColumn;
  version: PgColumn;
}

describe("Fiche enfant d'un parent archivé : création et modification refusées (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let db: Database;
  let requestContextService: RequestContextService;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let bauxService: BauxService;
  let locatairesService: LocatairesService;
  let bailLocatairesService: BailLocatairesService;
  let candidatsService: CandidatsService;
  let comptesService: ComptesBancairesSciService;
  let equipementsService: EquipementsService;
  let evenementsService: EvenementsCalendrierService;
  let garantsService: GarantsService;
  let sinistresService: SinistresService;
  let userId: string;
  let organisationId: string;

  const enA = <T>(fn: () => Promise<T>): Promise<T> =>
    requestContextService.executerAvecContexte({ utilisateurId: userId, organisationId }, fn);

  async function compter(table: PgTable): Promise<number> {
    const [ligne] = await db.select({ n: count() }).from(table);
    return ligne?.n ?? 0;
  }

  async function version(table: TableEnfant, id: string): Promise<number> {
    const [ligne] = await db.select({ version: table.version }).from(table).where(eq(table.id, id));
    return ligne?.version as number;
  }

  async function creerBien(): Promise<string> {
    const nouveau = await bienService.create(userId, {
      type: "maison",
      proprietaireType: "personne_physique",
      nomProprietaire: "Propriétaire Parent archivé",
      adresse: "4 rue des Archives",
      codePostal: "75004",
      ville: "Paris"
    });
    return nouveau.id;
  }

  async function creerAppartement(numero: string, bienId?: string): Promise<string> {
    const appartement = await appartementsService.create({
      bienId: bienId ?? (await creerBien()),
      numero,
      type: "T2",
      nombrePiecesPrincipales: 2,
      modeChauffage: "individuel",
      modeEauChaude: "individuel"
    });
    return appartement.id;
  }

  async function creerBailBrouillon(): Promise<string> {
    const bail = await bauxService.create({
      appartementId: await creerAppartement(`B-${randomUUID().slice(0, 6)}`),
      typeBail: "vide",
      dateDebut: "2026-01-01",
      loyerMensuel: "700.00"
    });
    return bail.id;
  }

  // Refus attendu : 409 au message exact, et aucune ligne ajoutée.
  async function attendreRefusCreation(table: PgTable, appel: () => Promise<unknown>, message: string) {
    const avant = await compter(table);
    const promesse = enA(appel);
    await expect(promesse).rejects.toThrow(ConflictException);
    await expect(promesse).rejects.toThrow(message);
    expect(await compter(table)).toBe(avant);
  }

  // Refus attendu : 409 au message exact, et la fiche n'a pas bougé.
  async function attendreRefusModification(table: TableEnfant, id: string, appel: () => Promise<unknown>, message: string) {
    const avant = await version(table, id);
    const promesse = enA(appel);
    await expect(promesse).rejects.toThrow(ConflictException);
    await expect(promesse).rejects.toThrow(message);
    expect(await version(table, id)).toBe(avant);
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
        ComptesBancairesSciModule,
        BienModule,
        AppartementsModule,
        BauxModule,
        LocatairesModule,
        BailLocatairesModule,
        CandidatsModule,
        EquipementsModule,
        EvenementsCalendrierModule,
        GarantsModule,
        SinistresModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();

    requestContextService = moduleRef.get(RequestContextService);
    scisService = moduleRef.get(ScisService);
    bienService = moduleRef.get(BienService);
    appartementsService = moduleRef.get(AppartementsService);
    bauxService = moduleRef.get(BauxService);
    locatairesService = moduleRef.get(LocatairesService);
    bailLocatairesService = moduleRef.get(BailLocatairesService);
    candidatsService = moduleRef.get(CandidatsService);
    comptesService = moduleRef.get(ComptesBancairesSciService);
    equipementsService = moduleRef.get(EquipementsService);
    evenementsService = moduleRef.get(EvenementsCalendrierService);
    garantsService = moduleRef.get(GarantsService);
    sinistresService = moduleRef.get(SinistresService);

    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: "Organisation Parent archivé" })
      .returning();
    if (!organisation) {
      throw new Error("Échec de l'insertion de l'organisation de test");
    }
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation.id,
        email: `parent-archive-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "ParentArchive",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    if (!user) {
      throw new Error("Échec de l'insertion de l'utilisateur de test");
    }
    organisationId = organisation.id;
    userId = user.id;
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  it("équipement / appartement archivé : création et modification refusées", async () => {
    const appartementId = await enA(() => creerAppartement("EQ-1"));
    const equipement = await enA(() => equipementsService.create({ appartementId, type: "chaudiere" }));
    await enA(() => appartementsService.archive(appartementId));
    const message = "L'appartement n° EQ-1 est archivé : désarchivez-le d'abord.";

    await attendreRefusCreation(equipements, () => equipementsService.create({ appartementId, type: "ballon_eau_chaude" }), message);
    await attendreRefusModification(
      equipements,
      equipement.id,
      () => equipementsService.update(equipement.id, { intervalleEntretienMois: 12 }),
      message
    );
  });

  it("candidat / appartement archivé : création, modification, et rattachement à un appartement archivé refusés", async () => {
    const appartementId = await enA(() => creerAppartement("CA-1"));
    const rattache = await enA(() => candidatsService.create(userId, { nom: "Petit", prenom: "Jules", appartementId }));
    const libre = await enA(() => candidatsService.create(userId, { nom: "Roux", prenom: "Anna" }));
    await enA(() => appartementsService.archive(appartementId));
    const message = "L'appartement n° CA-1 est archivé : désarchivez-le d'abord.";

    await attendreRefusCreation(candidat, () => candidatsService.create(userId, { nom: "Blanc", prenom: "Léo", appartementId }), message);
    await attendreRefusModification(candidat, rattache.id, () => candidatsService.update(rattache.id, { prenom: "Julien" }), message);
    await attendreRefusModification(candidat, libre.id, () => candidatsService.update(libre.id, { appartementId }), message);
    // Le reporter sur un autre appartement, non archivé, reste possible.
    const autreAppartementId = await enA(() => creerAppartement("CA-2"));
    const deplace = await enA(() => candidatsService.update(rattache.id, { appartementId: autreAppartementId }));
    expect(deplace.appartementId).toBe(autreAppartementId);
  });

  it("sinistre / bien archivé et appartement archivé : création et modification refusées", async () => {
    const bienId = await enA(() => creerBien());
    const surBien = await enA(() => sinistresService.create(userId, { type: "degat_eaux", dateDeclaration: "2026-08-15", bienId }));
    await enA(() => bienService.archive(bienId));
    const messageBien = "Le bien « 4 rue des Archives » est archivé : désarchivez-le d'abord.";
    await attendreRefusCreation(
      sinistre,
      () => sinistresService.create(userId, { type: "incendie", dateDeclaration: "2026-08-15", bienId }),
      messageBien
    );
    await attendreRefusModification(sinistre, surBien.id, () => sinistresService.update(surBien.id, { notes: "Expert passé" }), messageBien);

    const appartementId = await enA(() => creerAppartement("SI-1"));
    const surAppartement = await enA(() =>
      sinistresService.create(userId, { type: "degat_eaux", dateDeclaration: "2026-08-15", appartementId })
    );
    await enA(() => appartementsService.archive(appartementId));
    const messageAppartement = "L'appartement n° SI-1 est archivé : désarchivez-le d'abord.";
    await attendreRefusCreation(
      sinistre,
      () => sinistresService.create(userId, { type: "incendie", dateDeclaration: "2026-08-15", appartementId }),
      messageAppartement
    );
    await attendreRefusModification(
      sinistre,
      surAppartement.id,
      () => sinistresService.update(surAppartement.id, { notes: "Expert passé" }),
      messageAppartement
    );
  });

  it("événement du calendrier / bien archivé et appartement archivé : création et modification refusées", async () => {
    const bienId = await enA(() => creerBien());
    const surBien = await enA(() => evenementsService.create(userId, { type: "autre", titre: "Visite", dateDebut: "2026-08-15", bienId }));
    await enA(() => bienService.archive(bienId));
    const messageBien = "Le bien « 4 rue des Archives » est archivé : désarchivez-le d'abord.";
    await attendreRefusCreation(
      evenementCalendrier,
      () => evenementsService.create(userId, { type: "autre", titre: "Autre visite", dateDebut: "2026-08-16", bienId }),
      messageBien
    );
    await attendreRefusModification(
      evenementCalendrier,
      surBien.id,
      () => evenementsService.update(surBien.id, { titre: "Visite déplacée" }),
      messageBien
    );

    const appartementId = await enA(() => creerAppartement("EV-1"));
    const surAppartement = await enA(() =>
      evenementsService.create(userId, { type: "autre", titre: "Visite", dateDebut: "2026-08-15", appartementId })
    );
    await enA(() => appartementsService.archive(appartementId));
    const messageAppartement = "L'appartement n° EV-1 est archivé : désarchivez-le d'abord.";
    await attendreRefusCreation(
      evenementCalendrier,
      () => evenementsService.create(userId, { type: "autre", titre: "Autre visite", dateDebut: "2026-08-16", appartementId }),
      messageAppartement
    );
    await attendreRefusModification(
      evenementCalendrier,
      surAppartement.id,
      () => evenementsService.update(surAppartement.id, { titre: "Visite déplacée" }),
      messageAppartement
    );
  });

  it("garant / bail archivé : création et modification refusées", async () => {
    const bailId = await enA(() => creerBailBrouillon());
    const garant = await enA(() => garantsService.create({ bailId, nom: "Durand", prenom: "Claire", typeGarantie: "personne_physique" }));
    await enA(() => bauxService.archive(bailId));
    const message = "Ce bail est archivé : on ne peut plus y ajouter ni y modifier de garant, ni y rattacher de locataire.";

    await attendreRefusCreation(
      garants,
      () => garantsService.create({ bailId, nom: "Moreau", prenom: "Paul", typeGarantie: "personne_physique" }),
      message
    );
    await attendreRefusModification(garants, garant.id, () => garantsService.update(garant.id, { prenom: "Clara" }), message);
  });

  it("rattachement locataire–bail / bail archivé ou locataire archivé : création refusée", async () => {
    const bailArchiveId = await enA(() => creerBailBrouillon());
    const locataire = await enA(() => locatairesService.create(userId, { nom: "Martin", prenom: "Léa" }));
    await enA(() => bauxService.archive(bailArchiveId));
    await attendreRefusCreation(
      bailLocataires,
      () => bailLocatairesService.create({ bailId: bailArchiveId, locataireId: locataire.id, role: "titulaire" }),
      "Ce bail est archivé : on ne peut plus y ajouter ni y modifier de garant, ni y rattacher de locataire."
    );

    const bailId = await enA(() => creerBailBrouillon());
    const locataireArchive = await enA(() => locatairesService.create(userId, { nom: "Bernard", prenom: "Hugo" }));
    await enA(() => locatairesService.archive(locataireArchive.id));
    await attendreRefusCreation(
      bailLocataires,
      () => bailLocatairesService.create({ bailId, locataireId: locataireArchive.id, role: "titulaire" }),
      "Le locataire Hugo Bernard est archivé : désarchivez-le d'abord."
    );
  });

  it("compte bancaire / SCI archivée : création refusée (pas de modification : aucune route)", async () => {
    const sci = await enA(() =>
      scisService.create(userId, { nom: "SCI Archivée", regimeFiscal: "IR", adresse: "5 rue de Test", codePostal: "75005", ville: "Paris" })
    );
    await enA(() => scisService.archive(sci.id));
    await attendreRefusCreation(
      comptesBancairesSci,
      () => comptesService.create({ sciId: sci.id, iban: "FR7630006000011234567890189", bic: "AGRIFRPP123" }),
      "La SCI « SCI Archivée » est archivée : désarchivez-la d'abord."
    );
  });

  it("parent non archivé : création et modification toujours acceptées", async () => {
    const appartementId = await enA(() => creerAppartement("OK-1"));
    const equipement = await enA(() => equipementsService.create({ appartementId, type: "chaudiere" }));
    const modifie = await enA(() => equipementsService.update(equipement.id, { intervalleEntretienMois: 24 }));
    expect(modifie.intervalleEntretienMois).toBe(24);
    const bailId = await enA(() => creerBailBrouillon());
    const garant = await enA(() => garantsService.create({ bailId, nom: "Durand", prenom: "Claire", typeGarantie: "personne_physique" }));
    expect((await enA(() => garantsService.update(garant.id, { prenom: "Clara" }))).prenom).toBe("Clara");
  });
});
