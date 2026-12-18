import { randomBytes, randomUUID } from "crypto";
import path from "path";
import { ConflictException, HttpStatus } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import { createDbClient, DEFAULT_DEV_DATABASE_URL, organisations, paiements, utilisateurs, versements, type Database } from "db";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type { Response } from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
import { PaiementsModule } from "../paiements/paiements.module";
import { ScisModule } from "../scis/scis.module";
import { UsersModule } from "../users/users.module";
import type { CreateVersementDto } from "./dto/create-versement.dto";
import { VersementsController } from "./versements.controller";
import { VersementsModule } from "./versements.module";

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 });

// Lot 1b (2026-12-18) : idempotence de POST /versements par identifiant
// client. Vraies transactions concurrentes (aucun rollback global) : base
// dédiée sur le serveur jetable, détruite en fin de fichier, jamais la base
// de dev (même principe que preavis-reparation-concurrence).
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";
const NOM_BASE = `appli_immo_versements_idempotence_${randomBytes(6).toString("hex")}`;
const DOSSIER_MIGRATIONS = path.resolve(__dirname, "../../../../packages/db/migrations");

describe.skipIf(!SERVEUR_JETABLE)("POST /versements : idempotence par identifiant client (base dédiée)", () => {
  const admin = createDbClient(URL_SERVEUR.toString()).$client;
  let db: Database;
  let moduleRef: TestingModule;
  let requestContext: RequestContextService;
  let contexte: { utilisateurId: string; organisationId: string };
  let bienId: string;

  const avecContexte = <T>(fn: () => Promise<T>, ctx = contexte): Promise<T> => requestContext.executerAvecContexte(ctx, fn);

  // Envoie la requête comme le ferait l'API : code HTTP compris.
  async function envoyer(dto: CreateVersementDto, ctx = contexte) {
    let code: number = HttpStatus.CREATED;
    const reponse = {
      status: (valeur: number) => {
        code = valeur;
        return reponse;
      }
    } as unknown as Response;
    const versement = await avecContexte(() => moduleRef.get(VersementsController).ajouter(dto, reponse), ctx);
    return { code, versement };
  }

  // Bail actif depuis le 01/01/2025 : l'activation crée l'échéance de
  // janvier 2025 (700,00 €, impayée).
  async function echeanceImpayee(): Promise<string> {
    return avecContexte(async () => {
      const appartement = await moduleRef.get(AppartementsService).create({
        bienId,
        numero: `V-${randomUUID().slice(0, 6)}`,
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel"
      });
      const bail = await moduleRef.get(BauxService).create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut: "2025-01-01",
        loyerMensuel: "700.00",
        jourEcheance: 1
      });
      await moduleRef.get(BauxService).activer(bail.id);
      const [echeance] = await db.select().from(paiements).where(eq(paiements.bailId, bail.id)).orderBy(paiements.dateEcheance).limit(1);
      return echeance!.id;
    });
  }

  const versementsDe = (paiementId: string) => db.select().from(versements).where(eq(versements.paiementId, paiementId));
  const statutDe = async (paiementId: string) => (await db.select().from(paiements).where(eq(paiements.id, paiementId)))[0]!.statut;
  const saisie = (paiementId: string, identifiantClient: string | undefined, montant = "300.00"): CreateVersementDto => ({
    paiementId,
    montant,
    mode: "virement",
    dateVersement: "2025-01-05",
    ...(identifiantClient !== undefined && { identifiantClient })
  });

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${NOM_BASE}"`);
    const urlBase = new URL(URL_SERVEUR.toString());
    urlBase.pathname = `/${NOM_BASE}`;
    db = createDbClient(urlBase.toString());
    await migrate(db, { migrationsFolder: DOSSIER_MIGRATIONS });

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
        VersementsModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .compile();
    requestContext = moduleRef.get(RequestContextService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Versements idempotence" }).returning();
    const [utilisateur] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `versements-idempotence-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Idempotence",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    contexte = { utilisateurId: utilisateur!.id, organisationId: organisation!.id };
    const bien = await avecContexte(() =>
      moduleRef.get(BienService).create(contexte.utilisateurId, {
        type: "maison",
        proprietaireType: "personne_physique",
        nomProprietaire: "Propriétaire Idempotence",
        adresse: "1 rue du Double Clic",
        codePostal: "69001",
        ville: "Lyon"
      })
    );
    bienId = bien.id;
  });

  afterAll(async () => {
    await moduleRef?.close();
    await db?.$client.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE IF EXISTS "${NOM_BASE}" WITH (FORCE)`);
    await admin.end();
  });

  it("rejeu identique : 201 puis 200, le même versement, une seule ligne, statut inchangé", async () => {
    const paiementId = await echeanceImpayee();
    const identifiant = randomUUID();
    const premier = await envoyer(saisie(paiementId, identifiant));
    expect(premier.code).toBe(HttpStatus.CREATED);
    expect(await statutDe(paiementId)).toBe("partiel");

    // Montant écrit autrement (virgule, sans décimales) : même contenu.
    const rejeu = await envoyer(saisie(paiementId, identifiant, "300"));
    expect(rejeu.code).toBe(HttpStatus.OK);
    expect(rejeu.versement).toEqual(premier.versement);
    expect(await versementsDe(paiementId)).toHaveLength(1);
    expect(await statutDe(paiementId)).toBe("partiel");
  });

  it("rejeu avec un autre contenu : 409 clair, rien n'est écrit", async () => {
    const paiementId = await echeanceImpayee();
    const identifiant = randomUUID();
    await envoyer(saisie(paiementId, identifiant));

    for (const autre of [
      saisie(paiementId, identifiant, "300.01"),
      { ...saisie(paiementId, identifiant), mode: "cheque" as const },
      { ...saisie(paiementId, identifiant), dateVersement: "2025-01-06" },
      { ...saisie(paiementId, identifiant), referenceRapprochement: "VIR LOYER" }
    ]) {
      await expect(envoyer(autre)).rejects.toThrow(ConflictException);
    }
    await expect(envoyer(saisie(paiementId, identifiant, "300.01"))).rejects.toThrow(
      "Ce versement a déjà été enregistré avec d'autres informations. Rechargez l'écran pour voir ce qui a été enregistré avant de recommencer."
    );
    const autreEcheance = await echeanceImpayee();
    await expect(envoyer(saisie(autreEcheance, identifiant))).rejects.toThrow(ConflictException);
    expect(await versementsDe(paiementId)).toHaveLength(1);
    expect(await versementsDe(autreEcheance)).toHaveLength(0);
  });

  it("deux requêtes simultanées avec le même identifiant : un seul versement, les deux reçoivent le même", async () => {
    const paiementId = await echeanceImpayee();
    const identifiant = randomUUID();
    const issues = await Promise.all([1, 2, 3].map(() => envoyer(saisie(paiementId, identifiant))));

    expect(new Set(issues.map((issue) => issue.versement.id)).size).toBe(1);
    expect(issues.map((issue) => issue.code).sort()).toEqual([HttpStatus.OK, HttpStatus.OK, HttpStatus.CREATED]);
    expect(await versementsDe(paiementId)).toHaveLength(1);
    expect(await statutDe(paiementId)).toBe("partiel");
  });

  it("même identifiant envoyé en même temps sur deux échéances de baux différents : un seul versement, l'autre 409", async () => {
    const [premiere, seconde] = [await echeanceImpayee(), await echeanceImpayee()];
    const identifiant = randomUUID();
    const issues = await Promise.allSettled([envoyer(saisie(premiere, identifiant)), envoyer(saisie(seconde, identifiant))]);

    expect(issues.filter((issue) => issue.status === "fulfilled")).toHaveLength(1);
    const refus = issues.find((issue) => issue.status === "rejected");
    expect(refus?.status === "rejected" && refus.reason).toBeInstanceOf(ConflictException);
    expect((await versementsDe(premiere)).length + (await versementsDe(seconde)).length).toBe(1);
  });

  it("identifiant déjà utilisé par une autre organisation : 409, le versement de l'autre n'est jamais rendu", async () => {
    const paiementId = await echeanceImpayee();
    const identifiant = randomUUID();
    await envoyer(saisie(paiementId, identifiant));
    const autreOrganisation = { ...contexte, organisationId: randomUUID() };
    await expect(envoyer(saisie(paiementId, identifiant), autreOrganisation)).rejects.toThrow(ConflictException);
    expect(await versementsDe(paiementId)).toHaveLength(1);
  });

  it("sans identifiant client : chaque requête crée un versement (comportement inchangé)", async () => {
    const paiementId = await echeanceImpayee();
    await envoyer(saisie(paiementId, undefined, "100.00"));
    await envoyer(saisie(paiementId, undefined, "100.00"));
    expect(await versementsDe(paiementId)).toHaveLength(2);
  });
});
