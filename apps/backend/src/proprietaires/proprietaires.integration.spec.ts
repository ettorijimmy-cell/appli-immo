import { randomUUID } from "crypto";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import {
  bien,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  journalAudit,
  organisations,
  proprietaire,
  utilisateurs,
  type Database
} from "db";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CommonModule } from "../common/common.module";
import { RequestContextService } from "../common/request-context";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { ScisModule } from "../scis/scis.module";
import { ScisService } from "../scis/scis.service";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { CreateProprietaireDto } from "./dto/create-proprietaire.dto";
import { UpdateProprietaireDto } from "./dto/update-proprietaire.dto";
import { ProprietairesModule } from "./proprietaires.module";
import { ProprietairesService } from "./proprietaires.service";

// Fiche propriétaire (C6, décisions 26 à 29) : écriture, appartenance,
// archivage, et rattachement d'un bien en nom propre.
describe("Propriétaires en nom propre (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  interface Organisation {
    organisationId: string;
    utilisateurId: string;
  }

  let moduleRef: TestingModule;
  let db: Database;
  let contexte: RequestContextService;
  let proprietairesService: ProprietairesService;
  let bienService: BienService;
  let scisService: ScisService;
  let orgA: Organisation;
  let orgB: Organisation;

  async function creerOrganisation(suffixe: string): Promise<Organisation> {
    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: `Organisation propriétaires ${suffixe}` })
      .returning();
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `proprietaires-${suffixe}-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Proprietaires",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    return { organisationId: organisation!.id, utilisateurId: user!.id };
  }

  beforeEach(async () => {
    db = await begin();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        DatabaseModule,
        AuditModule,
        UsersModule,
        AuthModule,
        ScisModule,
        ProprietairesModule,
        BienModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();
    contexte = moduleRef.get(RequestContextService);
    proprietairesService = moduleRef.get(ProprietairesService);
    bienService = moduleRef.get(BienService);
    scisService = moduleRef.get(ScisService);
    orgA = await creerOrganisation("A");
    orgB = await creerOrganisation("B");
  });

  afterEach(async () => {
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
  });

  const dans = <T>(organisation: Organisation, fn: () => Promise<T>): Promise<T> => contexte.executerAvecContexte(organisation, fn);
  const enA = <T>(fn: () => Promise<T>): Promise<T> => dans(orgA, fn);

  function creerProprietaire(valeurs: Partial<CreateProprietaireDto> = {}) {
    return enA(() =>
      proprietairesService.create(orgA.utilisateurId, {
        prenom: "Jean",
        nom: "Exemple",
        adresse: "3 place du Bailleur",
        codePostal: "19100",
        ville: "Brive",
        ...valeurs
      })
    );
  }

  const ADRESSE_BIEN = { type: "maison" as const, adresse: "2 rue de Test", codePostal: "75002", ville: "Paris" };

  function creerBien(valeurs: { proprietaireId?: string; nomProprietaire?: string }) {
    return enA(() =>
      bienService.create(orgA.utilisateurId, { ...ADRESSE_BIEN, proprietaireType: "personne_physique", ...valeurs })
    );
  }

  describe("fiche", () => {
    it("créée dans l'organisation de l'utilisateur, modifiée, champ facultatif effacé par null", async () => {
      const fiche = await creerProprietaire({ email: "jean@example.com" });
      expect(fiche).toMatchObject({ organisationId: orgA.organisationId, statut: "actif", archivedAt: null, version: 1 });

      const modifiee = await enA(() => proprietairesService.update(fiche.id, { nom: "Exemplaire", email: null }));
      expect(modifiee).toMatchObject({
        prenom: "Jean",
        nom: "Exemplaire",
        email: null,
        ville: "Brive",
        version: 2,
        updatedBy: orgA.utilisateurId
      });
    });

    it("nom blanc ou nul refusé ; nom seul accepté", async () => {
      const erreurs = async (classe: new () => object, valeurs: object) =>
        (await validate(plainToInstance(classe, valeurs))).map((e) => e.property);
      expect(await erreurs(CreateProprietaireDto, { nom: "Exemple" })).toEqual([]);
      expect(await erreurs(CreateProprietaireDto, { nom: "  " })).toEqual(["nom"]);
      expect(await erreurs(CreateProprietaireDto, {})).toEqual(["nom"]);
      expect(await erreurs(UpdateProprietaireDto, { adresse: null, email: null })).toEqual([]);
      expect(await erreurs(UpdateProprietaireDto, { nom: null })).toEqual(["nom"]);
      expect(await erreurs(UpdateProprietaireDto, { email: "pas-un-email" })).toEqual(["email"]);
    });

    it("invisible et intouchable depuis une autre organisation (404)", async () => {
      const fiche = await creerProprietaire();
      const enB = <T>(fn: () => Promise<T>) => dans(orgB, fn);
      expect(await enB(() => proprietairesService.findAll())).toEqual([]);
      expect((await enA(() => proprietairesService.findAll())).map((p) => p.id)).toEqual([fiche.id]);
      for (const action of [
        () => proprietairesService.findById(fiche.id),
        () => proprietairesService.update(fiche.id, { nom: "Pirate" }),
        () => proprietairesService.archive(fiche.id),
        () => proprietairesService.desarchiver(fiche.id)
      ]) {
        await expect(enB(action)).rejects.toThrow(new NotFoundException("Propriétaire introuvable"));
      }
      const [enBase] = await db.select().from(proprietaire).where(eq(proprietaire.id, fiche.id));
      expect(enBase).toMatchObject({ nom: "Exemple", version: 1, archivedAt: null });
    });
  });

  describe("bien en nom propre", () => {
    it("rattaché à la fiche ; le nom affiché suit la fiche, pas la colonne de repli", async () => {
      const fiche = await creerProprietaire();
      const cree = await creerBien({ proprietaireId: fiche.id });
      expect(cree).toMatchObject({ proprietaireId: fiche.id, nomProprietaire: "Jean Exemple", sciId: null });

      await enA(() => proprietairesService.update(fiche.id, { prenom: "Jeanne" }));
      expect((await enA(() => bienService.findById(cree.id))).nomProprietaire).toBe("Jeanne Exemple");
      expect((await enA(() => bienService.findAll()))[0]).toMatchObject({ id: cree.id, nomProprietaire: "Jeanne Exemple" });
      expect((await enA(() => bienService.update(cree.id, { ville: "Lyon" }))).nomProprietaire).toBe("Jeanne Exemple");
      expect(await bienService.resoudreNomBailleur(cree.id)).toBe("Jeanne Exemple");
      const [enBase] = await db.select().from(bien).where(eq(bien.id, cree.id));
      expect(enBase!.nomProprietaire).toBe("Jean Exemple");
    });

    it("bailleur : adresse et téléphone de la fiche, ou siège de la SCI", async () => {
      const fiche = await creerProprietaire({ telephone: "0600000000" });
      const enNomPropre = await creerBien({ proprietaireId: fiche.id });
      expect(await bienService.resoudreBailleur(enNomPropre.id)).toEqual({
        nom: "Jean Exemple",
        adresse: { adresse: "3 place du Bailleur", codePostal: "19100", ville: "Brive" },
        telephone: "0600000000"
      });

      const sci = await enA(() =>
        scisService.create(orgA.utilisateurId, {
          nom: "SCI Siège",
          regimeFiscal: "IR",
          adresse: "1 rue du Siège",
          codePostal: "75001",
          ville: "Paris"
        })
      );
      const enSci = await enA(() =>
        bienService.create(orgA.utilisateurId, { ...ADRESSE_BIEN, proprietaireType: "sci", sciId: sci.id })
      );
      expect(enSci.proprietaireId).toBeNull();
      expect(await bienService.resoudreBailleur(enSci.id)).toEqual({
        nom: "SCI Siège",
        adresse: { adresse: "1 rue du Siège", codePostal: "75001", ville: "Paris" },
        telephone: null
      });
      expect(await bienService.resoudreBailleur(randomUUID())).toBeNull();
    });

    it("fiche d'une autre organisation : 404, aucun bien créé", async () => {
      const etrangere = await dans(orgB, () => proprietairesService.create(orgB.utilisateurId, { nom: "Étranger" }));
      await expect(creerBien({ proprietaireId: etrangere.id })).rejects.toThrow(new NotFoundException("Propriétaire introuvable"));
      expect(await enA(() => bienService.findAll())).toEqual([]);
    });

    it("fiche absente, en double avec le nom, ou fournie pour une SCI : 400", async () => {
      const fiche = await creerProprietaire();
      await expect(creerBien({})).rejects.toThrow(BadRequestException);
      await expect(creerBien({ nomProprietaire: "  " })).rejects.toThrow(BadRequestException);
      await expect(creerBien({ proprietaireId: fiche.id, nomProprietaire: "Jean Exemple" })).rejects.toThrow(BadRequestException);
      await expect(
        enA(() =>
          bienService.create(orgA.utilisateurId, {
            ...ADRESSE_BIEN,
            proprietaireType: "sci",
            sciId: randomUUID(),
            proprietaireId: fiche.id
          })
        )
      ).rejects.toThrow(BadRequestException);
    });

    it("ancien desktop (nom seul) : fiche active de même nom reprise, sinon créée sans adresse", async () => {
      const fiche = await creerProprietaire();
      expect((await creerBien({ nomProprietaire: "Jean Exemple" })).proprietaireId).toBe(fiche.id);

      const premier = await creerBien({ nomProprietaire: "Léa Nouvelle" });
      const second = await creerBien({ nomProprietaire: "Léa Nouvelle" });
      expect(second.proprietaireId).toBe(premier.proprietaireId);
      expect(await enA(() => proprietairesService.findById(premier.proprietaireId!))).toMatchObject({
        prenom: null,
        nom: "Léa Nouvelle",
        adresse: null
      });

      // Même nom dans une autre organisation : jamais partagée.
      const enB = await dans(orgB, () =>
        bienService.create(orgB.utilisateurId, {
          ...ADRESSE_BIEN,
          proprietaireType: "personne_physique",
          nomProprietaire: "Léa Nouvelle"
        })
      );
      expect(enB.proprietaireId).not.toBe(premier.proprietaireId);
    });
  });

  describe("archivage", () => {
    it("refusé tant qu'un bien non archivé est rattaché, puis accepté ; plus aucun bien ni modification ensuite", async () => {
      const fiche = await creerProprietaire();
      const un = await creerBien({ proprietaireId: fiche.id });
      const deux = await creerBien({ proprietaireId: fiche.id });
      const archiver = () => enA(() => proprietairesService.archive(fiche.id));

      await expect(archiver()).rejects.toThrow(new ConflictException("Archivez d'abord les 2 biens de ce propriétaire."));
      await enA(() => bienService.archive(un.id));
      await expect(archiver()).rejects.toThrow(new ConflictException("Archivez d'abord le bien de ce propriétaire."));
      await enA(() => bienService.archive(deux.id));
      expect(await archiver()).toMatchObject({ statut: "archive", updatedBy: orgA.utilisateurId });

      await expect(archiver()).rejects.toThrow(/^Déjà archivé le /);
      await expect(enA(() => proprietairesService.update(fiche.id, { nom: "X" }))).rejects.toThrow(
        "Cette fiche est archivée : elle ne peut plus être modifiée."
      );
      await expect(creerBien({ proprietaireId: fiche.id })).rejects.toThrow(
        "Ce propriétaire est archivé : aucun bien ne peut lui être rattaché tant qu'il n'est pas désarchivé."
      );
      // Ancien desktop : une fiche archivée n'est jamais reprise.
      expect((await creerBien({ nomProprietaire: "Jean Exemple" })).proprietaireId).not.toBe(fiche.id);
    });

    it("désarchivage : propriétaire d'abord, puis le bien ; trace au journal", async () => {
      const fiche = await creerProprietaire();
      const logement = await creerBien({ proprietaireId: fiche.id });
      await enA(() => bienService.archive(logement.id));
      await enA(() => proprietairesService.archive(fiche.id));

      await expect(enA(() => bienService.desarchiver(logement.id))).rejects.toThrow(
        "Le propriétaire « Jean Exemple » est archivé : désarchivez-le d'abord."
      );
      expect(await enA(() => proprietairesService.desarchiver(fiche.id))).toMatchObject({ statut: "actif", archivedAt: null });
      await expect(enA(() => proprietairesService.desarchiver(fiche.id))).rejects.toThrow("Cette fiche n'est pas archivée.");
      expect(await enA(() => bienService.desarchiver(logement.id))).toMatchObject({
        statut: "actif",
        nomProprietaire: "Jean Exemple"
      });

      const traces = await db.select().from(journalAudit).where(eq(journalAudit.entiteId, fiche.id));
      expect(traces).toHaveLength(1);
      expect(traces[0]).toMatchObject({
        entiteType: "proprietaire",
        action: "modification",
        donneesApres: { action: "desarchivage", statut: "actif" },
        utilisateurId: orgA.utilisateurId
      });
    });
  });
});
