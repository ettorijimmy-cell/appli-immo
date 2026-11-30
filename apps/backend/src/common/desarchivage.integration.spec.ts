import { randomUUID } from "crypto";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  appartements,
  baux,
  bien,
  candidat,
  contact,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  equipements,
  evenementCalendrier,
  journalAudit,
  locataires,
  organisations,
  scis,
  sinistre,
  utilisateurs,
  type Database
} from "db";
import { and, eq } from "drizzle-orm";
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
import { ContactsModule } from "../contacts/contacts.module";
import { ContactsService } from "../contacts/contacts.service";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { EquipementsModule } from "../equipements/equipements.module";
import { EquipementsService } from "../equipements/equipements.service";
import { EvenementsCalendrierModule } from "../evenements-calendrier/evenements-calendrier.module";
import { EvenementsCalendrierService } from "../evenements-calendrier/evenements-calendrier.service";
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

// Commit 10 des petites suites (décisions de Jimmy du 2026-11-29) :
// désarchivage de 9 fiches. Ordre : 404 d'appartenance → 409 « Cette fiche
// n'est pas archivée. » → 409 parent archivé (message qui le nomme) →
// UPDATE conditionnel ; jamais de cascade ; statut rétabli (SCI active,
// bien actif, appartement vacant, locataire ancien ou actif, autres
// inchangés) ; trace dans journal_audit. Les courses (deux désarchivages,
// désarchivage d'un enfant pendant l'archivage du parent) sont en vrai
// parallèle dans desarchivage-concurrence.integration.spec.ts.

const NON_ARCHIVEE = "Cette fiche n'est pas archivée.";

interface TableArchivable extends PgTable {
  id: PgColumn;
  archivedAt: PgColumn;
}

describe("Désarchivage des fiches (intégration Postgres réelle)", () => {
  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);

  let moduleRef: TestingModule;
  let db: Database;
  let requestContextService: RequestContextService;
  let scisService: ScisService;
  let bienService: BienService;
  let appartementsService: AppartementsService;
  let bauxService: BauxService;
  let bailLocatairesService: BailLocatairesService;
  let locatairesService: LocatairesService;
  let candidatsService: CandidatsService;
  let contactsService: ContactsService;
  let equipementsService: EquipementsService;
  let evenementsService: EvenementsCalendrierService;
  let sinistresService: SinistresService;
  let orgA: { organisationId: string; userId: string };
  let orgB: { organisationId: string; userId: string };

  const enA = <T>(fn: () => Promise<T>): Promise<T> =>
    requestContextService.executerAvecContexte({ utilisateurId: orgA.userId, organisationId: orgA.organisationId }, fn);
  const enB = <T>(fn: () => Promise<T>): Promise<T> =>
    requestContextService.executerAvecContexte({ utilisateurId: orgB.userId, organisationId: orgB.organisationId }, fn);

  async function creerOrganisation(suffixe: string) {
    const [organisation] = await db
      .insert(organisations)
      .values({ type: "particulier", nom: `Organisation Désarchivage ${suffixe}` })
      .returning();
    const [user] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `desarchivage-${suffixe}-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: `Desarchivage${suffixe}`,
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    return { organisationId: organisation!.id, userId: user!.id };
  }

  const creerSci = async (nom = `SCI ${randomUUID().slice(0, 6)}`) =>
    (await scisService.create(orgA.userId, { nom, regimeFiscal: "IR", adresse: "1 rue de Test", codePostal: "75001", ville: "Paris" })).id;
  const creerBien = async (sciId?: string, nom?: string) =>
    (
      await bienService.create(orgA.userId, {
        type: "maison",
        ...(sciId
          ? { proprietaireType: "sci" as const, sciId }
          : { proprietaireType: "personne_physique" as const, nomProprietaire: "Propriétaire" }),
        ...(nom ? { nom } : {}),
        adresse: "2 rue de Test",
        codePostal: "75002",
        ville: "Paris"
      })
    ).id;
  const creerAppartement = async (bienId: string, numero = `A-${randomUUID().slice(0, 6)}`) =>
    (
      await appartementsService.create({
        bienId,
        numero,
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      })
    ).id;

  async function lire(table: TableArchivable, id: string) {
    const [ligne] = await db.select().from(table).where(eq(table.id, id));
    return ligne as Record<string, unknown> & { archivedAt: Date | null };
  }

  async function traces(id: string) {
    const lignes = await db.select().from(journalAudit).where(eq(journalAudit.entiteId, id));
    return lignes
      .map((l) => ({ entiteType: l.entiteType, action: l.action, apres: l.donneesApres as { action?: string; statut?: string } }))
      .filter((l) => l.apres?.action === "desarchivage");
  }

  interface Cas {
    nom: string;
    table: TableArchivable;
    entiteType: string;
    creer: () => Promise<string>;
    archiver: (id: string) => Promise<unknown>;
    desarchiver: (id: string) => Promise<unknown>;
    statutAttendu: string | null;
  }

  const cas = (): Cas[] => [
    {
      nom: "SCI",
      table: scis,
      entiteType: "scis",
      creer: () => creerSci(),
      archiver: (id) => scisService.archive(id),
      desarchiver: (id) => scisService.desarchiver(id),
      statutAttendu: "active"
    },
    {
      nom: "bien",
      table: bien,
      entiteType: "bien",
      creer: () => creerBien(),
      archiver: (id) => bienService.archive(id),
      desarchiver: (id) => bienService.desarchiver(id),
      statutAttendu: "actif"
    },
    {
      nom: "appartement",
      table: appartements,
      entiteType: "appartements",
      creer: async () => creerAppartement(await creerBien()),
      archiver: (id) => appartementsService.archive(id),
      desarchiver: (id) => appartementsService.desarchiver(id),
      statutAttendu: "vacant"
    },
    {
      nom: "équipement",
      table: equipements,
      entiteType: "equipements",
      creer: async () => (await equipementsService.create({ appartementId: await creerAppartement(await creerBien()), type: "chaudiere" })).id,
      archiver: (id) => equipementsService.archive(id),
      desarchiver: (id) => equipementsService.desarchiver(id),
      statutAttendu: null
    },
    {
      nom: "candidat",
      table: candidat,
      entiteType: "candidat",
      creer: async () => (await candidatsService.create(orgA.userId, { nom: "Petit", prenom: "Jules" })).id,
      archiver: (id) => candidatsService.archive(id),
      desarchiver: (id) => candidatsService.desarchiver(id),
      statutAttendu: "en_attente"
    },
    {
      nom: "sinistre",
      table: sinistre,
      entiteType: "sinistre",
      creer: async () => (await sinistresService.create(orgA.userId, { type: "degat_eaux", dateDeclaration: "2026-08-15" })).id,
      archiver: (id) => sinistresService.archive(id),
      desarchiver: (id) => sinistresService.desarchiver(id),
      statutAttendu: "declare"
    },
    {
      nom: "événement",
      table: evenementCalendrier,
      entiteType: "evenement_calendrier",
      creer: async () => (await evenementsService.create(orgA.userId, { type: "autre", titre: "Visite", dateDebut: "2026-08-15" })).id,
      archiver: (id) => evenementsService.archive(id),
      desarchiver: (id) => evenementsService.desarchiver(id),
      statutAttendu: null
    },
    {
      nom: "locataire (jamais rattaché à un bail)",
      table: locataires,
      entiteType: "locataires",
      creer: async () => (await locatairesService.create(orgA.userId, { nom: "Martin", prenom: "Léa" })).id,
      archiver: (id) => locatairesService.archive(id),
      desarchiver: (id) => locatairesService.desarchiver(id),
      statutAttendu: "actif"
    },
    {
      nom: "contact",
      table: contact,
      entiteType: "contact",
      creer: async () => (await contactsService.create(orgA.userId, { nom: "Artisan", typeEntite: "personne_physique", role: "artisan" })).id,
      archiver: (id) => contactsService.archive(id),
      desarchiver: (id) => contactsService.desarchiver(id),
      statutAttendu: null
    }
  ];
  const nomsCas = cas().map((c) => c.nom);
  const casNomme = (nom: string) => cas().find((c) => c.nom === nom)!;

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
        BailLocatairesModule,
        LocatairesModule,
        CandidatsModule,
        ContactsModule,
        EquipementsModule,
        EvenementsCalendrierModule,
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
    bailLocatairesService = moduleRef.get(BailLocatairesService);
    locatairesService = moduleRef.get(LocatairesService);
    candidatsService = moduleRef.get(CandidatsService);
    contactsService = moduleRef.get(ContactsService);
    equipementsService = moduleRef.get(EquipementsService);
    evenementsService = moduleRef.get(EvenementsCalendrierService);
    sinistresService = moduleRef.get(SinistresService);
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

  describe.each(nomsCas)("%s", (nom) => {
    it("désarchivage : archived_at vidé, statut rétabli, trace d'audit ; un second désarchivage → 409, sans écriture", async () => {
      const c = casNomme(nom);
      const id = await enA(() => c.creer());
      await enA(() => c.archiver(id));

      await enA(() => c.desarchiver(id));

      const ligne = await lire(c.table, id);
      expect(ligne.archivedAt).toBeNull();
      if (c.statutAttendu !== null) {
        expect(ligne["statut"]).toBe(c.statutAttendu);
      }
      expect(await traces(id)).toMatchObject([{ entiteType: c.entiteType, action: "modification", apres: { action: "desarchivage" } }]);

      const avant = await lire(c.table, id);
      const appel = enA(() => c.desarchiver(id));
      await expect(appel).rejects.toThrow(ConflictException);
      await expect(appel).rejects.toThrow(NON_ARCHIVEE);
      expect(await lire(c.table, id)).toEqual(avant);
      expect(await traces(id)).toHaveLength(1);
    });

    it("fiche non archivée → 409 « Cette fiche n'est pas archivée. » ; autre organisation → 404 (même archivée)", async () => {
      const c = casNomme(nom);
      const id = await enA(() => c.creer());
      await expect(enA(() => c.desarchiver(id))).rejects.toThrow(new ConflictException(NON_ARCHIVEE));

      await enA(() => c.archiver(id));
      const avant = await lire(c.table, id);
      await expect(enB(() => c.desarchiver(id))).rejects.toThrow(NotFoundException);
      await expect(enA(() => c.desarchiver(randomUUID()))).rejects.toThrow(NotFoundException);
      expect(await lire(c.table, id)).toEqual(avant);
      expect(await traces(id)).toEqual([]);
    });
  });

  describe("parent archivé : 409 qui nomme le parent à désarchiver d'abord, sans écriture", () => {
    it("bien d'une SCI archivée ; une fois la SCI désarchivée, le bien se désarchive", async () => {
      const sciId = await enA(() => creerSci("SCI Les Tilleuls"));
      const bienId = await enA(() => creerBien(sciId));
      await enA(() => bienService.archive(bienId));
      await enA(() => scisService.archive(sciId));
      const avant = await lire(bien, bienId);

      await expect(enA(() => bienService.desarchiver(bienId))).rejects.toThrow(
        new ConflictException("La SCI « SCI Les Tilleuls » est archivée : désarchivez-la d'abord.")
      );
      expect(await lire(bien, bienId)).toEqual(avant);
      expect(await traces(bienId)).toEqual([]);

      await enA(() => scisService.desarchiver(sciId));
      await enA(() => bienService.desarchiver(bienId));
      expect((await lire(bien, bienId)).archivedAt).toBeNull();
      // Jamais de cascade : désarchiver le bien ne touche pas la SCI, et inversement.
      expect((await lire(scis, sciId)).archivedAt).toBeNull();
    });

    it("appartement d'un bien archivé (nommé par son nom, sinon son adresse)", async () => {
      const bienId = await enA(() => creerBien(undefined, "Résidence du Parc"));
      const appartementId = await enA(() => creerAppartement(bienId));
      await enA(() => appartementsService.archive(appartementId));
      await enA(() => bienService.archive(bienId));

      await expect(enA(() => appartementsService.desarchiver(appartementId))).rejects.toThrow(
        new ConflictException("Le bien « Résidence du Parc » est archivé : désarchivez-le d'abord.")
      );
      const sansNom = await enA(() => creerBien());
      const autre = await enA(() => creerAppartement(sansNom));
      await enA(() => appartementsService.archive(autre));
      await enA(() => bienService.archive(sansNom));
      await expect(enA(() => appartementsService.desarchiver(autre))).rejects.toThrow(
        "Le bien « 2 rue de Test » est archivé : désarchivez-le d'abord."
      );
    });

    it("équipement, candidat, sinistre et événement d'un appartement archivé ; sinistre et événement d'un bien archivé", async () => {
      const bienId = await enA(() => creerBien(undefined, "Résidence du Parc"));
      const appartementId = await enA(() => creerAppartement(bienId, "12"));
      const equipementId = (await enA(() => equipementsService.create({ appartementId, type: "chaudiere" }))).id;
      const candidatId = (await enA(() => candidatsService.create(orgA.userId, { nom: "Petit", prenom: "Jules", appartementId }))).id;
      const sinistreAppartement = (await enA(() => sinistresService.create(orgA.userId, { type: "degat_eaux", dateDeclaration: "2026-08-15", appartementId }))).id;
      const evenementAppartement = (await enA(() => evenementsService.create(orgA.userId, { type: "autre", titre: "Visite", dateDebut: "2026-08-15", appartementId }))).id;
      const sinistreBien = (await enA(() => sinistresService.create(orgA.userId, { type: "degat_eaux", dateDeclaration: "2026-08-15", bienId }))).id;
      const evenementBien = (await enA(() => evenementsService.create(orgA.userId, { type: "autre", titre: "Visite", dateDebut: "2026-08-15", bienId }))).id;
      await enA(() => equipementsService.archive(equipementId));
      await enA(() => candidatsService.archive(candidatId));
      await enA(() => sinistresService.archive(sinistreAppartement));
      await enA(() => evenementsService.archive(evenementAppartement));
      await enA(() => sinistresService.archive(sinistreBien));
      await enA(() => evenementsService.archive(evenementBien));
      await enA(() => appartementsService.archive(appartementId));

      const appartementArchive = "L'appartement n° 12 est archivé : désarchivez-le d'abord.";
      await expect(enA(() => equipementsService.desarchiver(equipementId))).rejects.toThrow(new ConflictException(appartementArchive));
      await expect(enA(() => candidatsService.desarchiver(candidatId))).rejects.toThrow(new ConflictException(appartementArchive));
      await expect(enA(() => sinistresService.desarchiver(sinistreAppartement))).rejects.toThrow(new ConflictException(appartementArchive));
      await expect(enA(() => evenementsService.desarchiver(evenementAppartement))).rejects.toThrow(new ConflictException(appartementArchive));
      // Le bien n'est pas archivé : sinistre et événement du bien se désarchivent.
      await enA(() => sinistresService.desarchiver(sinistreBien));
      await enA(() => evenementsService.desarchiver(evenementBien));

      await enA(() => sinistresService.archive(sinistreBien));
      await enA(() => evenementsService.archive(evenementBien));
      await enA(() => bienService.archive(bienId));
      const bienArchive = "Le bien « Résidence du Parc » est archivé : désarchivez-le d'abord.";
      await expect(enA(() => sinistresService.desarchiver(sinistreBien))).rejects.toThrow(new ConflictException(bienArchive));
      await expect(enA(() => evenementsService.desarchiver(evenementBien))).rejects.toThrow(new ConflictException(bienArchive));
      for (const [table, id] of [
        [equipements, equipementId],
        [candidat, candidatId],
        [sinistre, sinistreAppartement],
        [evenementCalendrier, evenementAppartement]
      ] as const) {
        expect((await lire(table, id)).archivedAt).not.toBeNull();
      }

      // Bien puis appartement désarchivés : les enfants se désarchivent un à un (jamais de cascade).
      await enA(() => bienService.desarchiver(bienId));
      expect((await lire(appartements, appartementId)).archivedAt).not.toBeNull();
      await enA(() => appartementsService.desarchiver(appartementId));
      expect((await lire(equipements, equipementId)).archivedAt).not.toBeNull();
      await enA(() => equipementsService.desarchiver(equipementId));
      await enA(() => candidatsService.desarchiver(candidatId));
      expect((await lire(candidat, candidatId)).archivedAt).toBeNull();
    });

    it("un lien vers un contact archivé ne bloque pas (événement lié à un contact archivé)", async () => {
      const contactId = (await enA(() => contactsService.create(orgA.userId, { nom: "Artisan", typeEntite: "personne_physique", role: "artisan" }))).id;
      const evenementId = (await enA(() => evenementsService.create(orgA.userId, { type: "autre", titre: "Intervention", dateDebut: "2026-08-15", contactId }))).id;
      await enA(() => evenementsService.archive(evenementId));
      await enA(() => contactsService.archive(contactId));

      await enA(() => evenementsService.desarchiver(evenementId));

      expect((await lire(evenementCalendrier, evenementId)).archivedAt).toBeNull();
      expect((await lire(contact, contactId)).archivedAt).not.toBeNull();
    });
  });

  // Compléments du 2026-11-30 soir, Q1 (décision de Jimmy) : « actif » s'il
  // a un lien NON retiré vers un bail actif ou en préavis ; sinon « ancien »
  // s'il a déjà été rattaché à un bail ; sinon « actif ». L'état (locataire
  // archivé lié à un bail en cours) est produit par SQL : l'appli refuse
  // aujourd'hui de l'archiver, mais il peut exister (bail brouillon activé
  // après l'archivage du locataire, ou archivage antérieur à la règle).
  async function locataireArchiveLie(statutBail: "actif" | "preavis" | "resilie", lienRetire: boolean) {
    const appartementId = await enA(async () => creerAppartement(await creerBien()));
    const bail = await enA(() => bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-01-01", loyerMensuel: "700.00" }));
    const locataire = await enA(() => locatairesService.create(orgA.userId, { nom: "Roux", prenom: "Nina" }));
    const lien = await enA(() => bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" }));
    if (lienRetire) {
      await enA(() => bailLocatairesService.archive(lien.id));
    }
    await db.update(baux).set({ statut: statutBail }).where(eq(baux.id, bail.id));
    await db.update(locataires).set({ statut: "archive", archivedAt: new Date() }).where(eq(locataires.id, locataire.id));
    return locataire.id;
  }

  describe("statut rétabli", () => {
    it("locataire lié (lien non retiré) à un bail actif ou en préavis : « actif », trace comprise", async () => {
      for (const statutBail of ["actif", "preavis"] as const) {
        const locataireId = await locataireArchiveLie(statutBail, false);
        await enA(() => locatairesService.desarchiver(locataireId));
        expect(await lire(locataires, locataireId)).toMatchObject({ archivedAt: null, statut: "actif" });
        expect(await traces(locataireId)).toEqual([
          { entiteType: "locataires", action: "modification", apres: { action: "desarchivage", statut: "actif" } }
        ]);
      }
    });

    it("locataire dont le lien vers un bail actif est retiré, ou lié à un bail résilié : « ancien »", async () => {
      const lienRetire = await locataireArchiveLie("actif", true);
      await enA(() => locatairesService.desarchiver(lienRetire));
      expect(await lire(locataires, lienRetire)).toMatchObject({ archivedAt: null, statut: "ancien" });

      const bailResilie = await locataireArchiveLie("resilie", false);
      await enA(() => locatairesService.desarchiver(bailResilie));
      expect(await lire(locataires, bailResilie)).toMatchObject({ archivedAt: null, statut: "ancien" });
    });

    it("locataire jamais rattaché à un bail : « actif »", async () => {
      const locataire = await enA(() => locatairesService.create(orgA.userId, { nom: "Faure", prenom: "Lou" }));
      await enA(() => locatairesService.archive(locataire.id));
      await enA(() => locatairesService.desarchiver(locataire.id));
      expect(await lire(locataires, locataire.id)).toMatchObject({ archivedAt: null, statut: "actif" });
    });

    it("locataire déjà rattaché à un bail (lien retiré) : « ancien »", async () => {
      const appartementId = await enA(async () => creerAppartement(await creerBien()));
      const bail = await enA(() => bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-01-01", loyerMensuel: "700.00" }));
      const locataire = await enA(() => locatairesService.create(orgA.userId, { nom: "Bernard", prenom: "Hugo" }));
      const lien = await enA(() => bailLocatairesService.create({ bailId: bail.id, locataireId: locataire.id, role: "titulaire" }));
      await enA(() => bailLocatairesService.archive(lien.id));
      await enA(() => locatairesService.archive(locataire.id));

      await enA(() => locatairesService.desarchiver(locataire.id));

      expect(await lire(locataires, locataire.id)).toMatchObject({ archivedAt: null, statut: "ancien" });
    });

    it("appartement archivé avec un bail actif ou en préavis : 409, sans écriture ni trace", async () => {
      // Compléments du 2026-11-30 soir, Q2 : état produit par SQL (archivage
      // antérieur à la règle du 2026-11-12, qui le refuse aujourd'hui).
      for (const statutBail of ["actif", "preavis"] as const) {
        const appartementId = await enA(async () => creerAppartement(await creerBien()));
        const bail = await enA(() => bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-01-01", loyerMensuel: "700.00" }));
        await db.update(baux).set({ statut: statutBail }).where(eq(baux.id, bail.id));
        await db.update(appartements).set({ statut: "archive", archivedAt: new Date() }).where(eq(appartements.id, appartementId));
        const avant = await lire(appartements, appartementId);

        const erreur = await enA(() => appartementsService.desarchiver(appartementId)).catch((e: unknown) => e);
        expect(erreur).toBeInstanceOf(ConflictException);
        expect((erreur as ConflictException).message).toBe(
          "Cet appartement a un bail actif ou en préavis : il ne peut pas être désarchivé au statut « vacant ». Résiliez d'abord ce bail, puis désarchivez l'appartement."
        );
        expect(await lire(appartements, appartementId)).toEqual(avant);
        expect(await traces(appartementId)).toEqual([]);
      }
    });

    it("appartement archivé avec un bail brouillon ou résilié : se désarchive", async () => {
      for (const statutBail of ["brouillon", "resilie"] as const) {
        const appartementId = await enA(async () => creerAppartement(await creerBien()));
        const bail = await enA(() => bauxService.create({ appartementId, typeBail: "vide", dateDebut: "2026-01-01", loyerMensuel: "700.00" }));
        await db.update(baux).set({ statut: statutBail }).where(eq(baux.id, bail.id));
        await enA(() => appartementsService.archive(appartementId));
        await enA(() => appartementsService.desarchiver(appartementId));
        expect(await lire(appartements, appartementId)).toMatchObject({ archivedAt: null, statut: "vacant" });
      }
    });

    it("appartement archivé depuis un autre statut (travaux) : revient « vacant » ; candidat « refusé » et sinistre « clôturé » gardent leur statut", async () => {
      const bienId = await enA(() => creerBien());
      const appartementId = await enA(() => creerAppartement(bienId));
      await db.update(appartements).set({ statut: "travaux" }).where(eq(appartements.id, appartementId));
      await enA(() => appartementsService.archive(appartementId));
      await enA(() => appartementsService.desarchiver(appartementId));
      expect(await lire(appartements, appartementId)).toMatchObject({ statut: "vacant" });

      const candidatId = (await enA(() => candidatsService.create(orgA.userId, { nom: "Petit", prenom: "Jules" }))).id;
      await db.update(candidat).set({ statut: "refuse" }).where(eq(candidat.id, candidatId));
      await enA(() => candidatsService.archive(candidatId));
      await enA(() => candidatsService.desarchiver(candidatId));
      expect(await lire(candidat, candidatId)).toMatchObject({ statut: "refuse" });

      const sinistreId = (await enA(() => sinistresService.create(orgA.userId, { type: "degat_eaux", dateDeclaration: "2026-08-15" }))).id;
      await db.update(sinistre).set({ statut: "clos" }).where(and(eq(sinistre.id, sinistreId)));
      await enA(() => sinistresService.archive(sinistreId));
      await enA(() => sinistresService.desarchiver(sinistreId));
      expect(await lire(sinistre, sinistreId)).toMatchObject({ statut: "clos" });
    });
  });
});
