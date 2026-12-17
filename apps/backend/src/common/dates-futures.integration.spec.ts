import { randomUUID } from "crypto";
import { rm } from "fs/promises";
import os from "os";
import path from "path";
import { BadRequestException, ValidationPipe, type ArgumentMetadata } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  locataires,
  organisations,
  remboursements,
  utilisateurs,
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
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { CreateLocataireDto } from "../locataires/dto/create-locataire.dto";
import { LocatairesModule } from "../locataires/locataires.module";
import { LocatairesService } from "../locataires/locataires.service";
import { PaiementsModule } from "../paiements/paiements.module";
import { PaiementsService } from "../paiements/paiements.service";
import { CreateRemboursementDto } from "../remboursements/dto/create-remboursement.dto";
import { RemboursementsModule } from "../remboursements/remboursements.module";
import { RemboursementsService } from "../remboursements/remboursements.service";
import { StorageModule } from "../storage/storage.module";
import { createTransactionalTestHooks } from "../test-utils/transactional-test";
import { UsersModule } from "../users/users.module";
import { VersementsModule } from "../versements/versements.module";
import { VersementsService } from "../versements/versements.service";
import { CommonModule } from "./common.module";
import { RequestContextService } from "./request-context";

// Décision 18 du 2026-12-17 : date de naissance, date de déclaration d'un
// sinistre, date du dernier entretien et date d'un remboursement ne
// peuvent pas être après aujourd'hui (date de Paris). Chemin réel :
// ValidationPipe (réglages de main.ts) puis service — rien n'est écrit sur
// un refus. Les neuf champs sont couverts un par un dans
// date-valide.decorator.spec.ts ; ici, deux créations de bout en bout.
// Horloge à 23 h 30 UTC le 15/03/2026 : déjà le 16/03 à Paris.
describe("Dates futures refusées (décision 18, intégration Postgres réelle)", () => {
  const storageDirTest = path.join(os.tmpdir(), `appli-immo-test-dates-futures-${randomUUID()}`);
  process.env["DOCUMENTS_STORAGE_DIR"] = storageDirTest;

  const rootDb = createDbClient(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
  const { begin, rollback } = createTransactionalTestHooks(rootDb);
  const pipe = new ValidationPipe({ whitelist: true, transform: true });

  let moduleRef: TestingModule;
  let db: Database;
  let requestContext: RequestContextService;
  let contexte: { utilisateurId: string; organisationId: string };

  function enA<T>(fn: () => Promise<T>): Promise<T> {
    return requestContext.executerAvecContexte(contexte, fn);
  }

  async function valider<T>(metatype: new () => T, corps: object): Promise<T> {
    return (await pipe.transform(corps, { type: "body", metatype } as ArgumentMetadata)) as T;
  }

  async function messagesDuRefus(promesse: Promise<unknown>): Promise<unknown> {
    const erreur = await promesse.catch((e: unknown) => e);
    expect(erreur).toBeInstanceOf(BadRequestException);
    return ((erreur as BadRequestException).getResponse() as { message: unknown }).message;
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
        BienModule,
        AppartementsModule,
        BauxModule,
        StorageModule,
        PaiementsModule,
        VersementsModule,
        RemboursementsModule,
        LocatairesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();
    requestContext = moduleRef.get(RequestContextService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Dates futures" }).returning();
    const [utilisateur] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `dates-futures-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "DatesFutures",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    contexte = { utilisateurId: utilisateur!.id, organisationId: organisation!.id };
  });

  afterEach(async () => {
    vi.useRealTimers();
    await moduleRef?.close();
    await rollback();
  });

  afterAll(async () => {
    await rootDb.$client.end();
    await rm(storageDirTest, { recursive: true, force: true });
  });

  function figerHorloge() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-15T23:30:00Z"));
  }

  describe("date de naissance d'un locataire", () => {
    const nom = `Futur-${randomUUID().slice(0, 8)}`;

    async function creer(dateNaissance: string) {
      const dto = await valider(CreateLocataireDto, { nom, prenom: "Léa", dateNaissance });
      return enA(() => moduleRef.get(LocatairesService).create(contexte.utilisateurId, dto));
    }

    it("le lendemain de la date de Paris : 400, aucun locataire écrit", async () => {
      figerHorloge();
      expect(await messagesDuRefus(creer("2026-03-17"))).toEqual([
        "La date de naissance (17/03/2026) ne peut pas être après aujourd'hui (16/03/2026)."
      ]);
      vi.useRealTimers();
      expect(await db.select().from(locataires).where(eq(locataires.nom, nom))).toEqual([]);
    });

    it("la date de Paris (déjà le lendemain en UTC) : acceptée et enregistrée", async () => {
      figerHorloge();
      const cree = await creer("2026-03-16");
      vi.useRealTimers();
      expect(cree.dateNaissance).toBe("2026-03-16");
    });
  });

  describe("date d'un remboursement", () => {
    let bailId: string;

    beforeEach(async () => {
      bailId = await enA(async () => {
        const bien = await moduleRef.get(BienService).create(contexte.utilisateurId, {
          type: "maison",
          proprietaireType: "personne_physique",
          nomProprietaire: "Propriétaire",
          adresse: "1 rue du Futur",
          codePostal: "75001",
          ville: "Paris"
        });
        const appartement = await moduleRef.get(AppartementsService).create({
          bienId: bien.id,
          numero: "F-1",
          type: "T2",
          nombrePiecesPrincipales: 2,
          modeChauffage: "individuel",
          modeEauChaude: "individuel"
        });
        const bail = await moduleRef.get(BauxService).create({
          appartementId: appartement.id,
          typeBail: "vide",
          dateDebut: "2026-01-01",
          loyerMensuel: "700.00"
        });
        const paiement = await moduleRef
          .get(PaiementsService)
          .create({ bailId: bail.id, type: "loyer", montant: "700.00", dateEcheance: "2026-02-05" });
        await moduleRef
          .get(VersementsService)
          .ajouter({ paiementId: paiement.id, montant: "100.00", mode: "virement", dateVersement: "2026-02-05" });
        return bail.id;
      });
    });

    async function rembourser(dateRemboursement: string) {
      const dto = await valider(CreateRemboursementDto, {
        bailId,
        type: "trop_percu",
        montantOrigine: "50.00",
        montantRembourse: "50.00",
        dateRemboursement,
        mode: "virement"
      });
      return enA(() => moduleRef.get(RemboursementsService).create(dto));
    }

    it("le lendemain de la date de Paris : 400, aucun remboursement écrit", async () => {
      figerHorloge();
      expect(await messagesDuRefus(rembourser("2026-03-17"))).toEqual([
        "La date du remboursement (17/03/2026) ne peut pas être après aujourd'hui (16/03/2026)."
      ]);
      vi.useRealTimers();
      expect(await db.select().from(remboursements).where(eq(remboursements.bailId, bailId))).toEqual([]);
    });

    it("la date de Paris : acceptée et enregistrée", async () => {
      figerHorloge();
      const cree = await rembourser("2026-03-16");
      vi.useRealTimers();
      expect(cree.dateRemboursement).toBe("2026-03-16");
    });
  });
});
