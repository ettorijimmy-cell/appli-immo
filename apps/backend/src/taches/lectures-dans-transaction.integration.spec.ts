import { randomBytes, randomUUID } from "crypto";
import path from "path";
import { BadRequestException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  bailLocataires,
  bilanRegularisationCharges,
  candidat,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  depense,
  locataires,
  organisations,
  paiements,
  tache,
  utilisateurs,
  versements,
  type Database
} from "db";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppartementsModule } from "../appartements/appartements.module";
import { AppartementsService } from "../appartements/appartements.service";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { BauxModule } from "../baux/baux.module";
import { BauxService } from "../baux/baux.service";
import { BienModule } from "../bien/bien.module";
import { BienService } from "../bien/bien.service";
import { CandidatsModule } from "../candidats/candidats.module";
import { CandidatsService } from "../candidats/candidats.service";
import { CommonModule } from "../common/common.module";
import { EncryptionModule } from "../crypto/encryption.module";
import { DATABASE_CONNECTION, DatabaseModule } from "../database/database.module";
import { BoiteMailDedieeService } from "../messagerie/boite-mail-dediee.service";
import { SmtpEnvoiService } from "../messagerie/smtp-envoi.service";
import { ModelesCourrierModule } from "../modeles-courrier/modeles-courrier.module";
import { ModelesCourrierService } from "../modeles-courrier/modeles-courrier.service";
import { PaiementsModule } from "../paiements/paiements.module";
import { PaiementsService } from "../paiements/paiements.service";
import { UsersModule } from "../users/users.module";
import { TachesJobService } from "./taches-job.service";
import { TachesModule } from "./taches.module";
import { TachesService } from "./taches.service";

vi.setConfig({ testTimeout: 15000, hookTimeout: 120000 });

// Décision 32 du 2026-12-17 : les lectures faites pendant une transaction
// passent par elle. Le client n'a ici qu'UNE connexion, tenue par la
// transaction : une lecture par une autre connexion l'attendrait sans fin
// (le test dépasserait son délai). Base dédiée sur le serveur jetable,
// même principe que envoi-courrier-revision-concurrence.integration.spec.ts.
//
// Appels sans utilisateur en contexte : les traces d'audit, écrites
// volontairement hors de la transaction, ne sont pas concernées ici.
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";
const NOM_BASE = `appli_immo_lectures_tx_${randomBytes(6).toString("hex")}`;
const DOSSIER_MIGRATIONS = path.resolve(__dirname, "../../../../packages/db/migrations");

process.env["QUITTANCE_DOCUMENT_DOCX_TEMPLATE_PATH"] = path.join(
  __dirname,
  "..",
  "quittance-document-docx",
  "__fixtures__",
  "modele-quittance-test.docx"
);

describe.skipIf(!SERVEUR_JETABLE)("Lectures pendant une transaction, une seule connexion (base dédiée)", () => {
  const admin = createDbClient(URL_SERVEUR.toString()).$client;
  let db: Database;
  let moduleRef: TestingModule;
  let organisationId: string;
  let utilisateurId: string;
  let bienId: string;
  let appartementId: string;
  let bailId: string;
  let locataireId: string;

  const envois: { destinataire: string; pieceJointe: string | undefined }[] = [];
  // SMTP simulé ; lit la boîte par l'exécuteur reçu, comme le vrai service.
  const smtpDouble = {
    envoyerEmail: async (
      organisation: string,
      destinataire: string,
      _objet: string,
      _corps: string,
      pieceJointe?: { nomFichier: string },
      _classification?: unknown,
      executeur?: Pick<Database, "select">
    ) => {
      await moduleRef.get(BoiteMailDedieeService, { strict: false }).trouverActive(organisation, executeur);
      envois.push({ destinataire, pieceJointe: pieceJointe?.nomFichier });
      return null;
    }
  };

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${NOM_BASE}"`);
    const urlBase = new URL(URL_SERVEUR.toString());
    urlBase.pathname = `/${NOM_BASE}`;
    db = createDbClient(urlBase.toString(), { max: 1 });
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
        BienModule,
        AppartementsModule,
        BauxModule,
        PaiementsModule,
        ModelesCourrierModule,
        CandidatsModule,
        TachesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .overrideProvider(SmtpEnvoiService)
      .useValue(smtpDouble)
      .compile();

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Lectures tx" }).returning();
    organisationId = organisation!.id;
    const [utilisateur] = await db
      .insert(utilisateurs)
      .values({
        organisationId,
        email: `lectures-tx-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Lectures",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    utilisateurId = utilisateur!.id;
    bienId = (
      await moduleRef.get(BienService).create(utilisateurId, {
        type: "maison",
        proprietaireType: "personne_physique",
        nomProprietaire: "Propriétaire Lectures",
        adresse: "1 rue de la Connexion",
        codePostal: "69001",
        ville: "Lyon"
      })
    ).id;
    appartementId = (
      await moduleRef.get(AppartementsService).create({
        bienId,
        numero: "1",
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel",
        loyerReference: "700.00"
      })
    ).id;
    const bail = await moduleRef.get(BauxService).create({
      appartementId,
      typeBail: "vide",
      dateDebut: "2024-03-15",
      loyerMensuel: "700.00",
      provisionsCharges: "80.00",
      jourEcheance: 5
    });
    bailId = bail.id;
    await moduleRef.get(BauxService).activer(bailId);
    const [locataire] = await db
      .insert(locataires)
      .values({ nom: "Durand", prenom: "Léa", email: "lea.durand@example.com", organisationId })
      .returning();
    locataireId = locataire!.id;
    await db.insert(bailLocataires).values({ bailId, locataireId, role: "titulaire" });
    await moduleRef.get(ModelesCourrierService).upsertModeleCourrier({
      code: "regularisation_charges",
      nom: "Régularisation des charges",
      canal: "email",
      objet: "Régularisation — {{libelleBien}}",
      corps: "{{nomLocataire}} : {{montant}} € du {{periodeDebut}} au {{periodeFin}}.",
      variablesRequises: ["nomLocataire", "libelleBien", "montant", "periodeDebut", "periodeFin"],
      organisationId
    });
  });

  afterAll(async () => {
    await moduleRef?.close();
    await db?.$client.end({ timeout: 1 });
    await admin.unsafe(`DROP DATABASE IF EXISTS "${NOM_BASE}" WITH (FORCE)`);
    await admin.end();
  });

  it("conversion d'un candidat en locataire", async () => {
    const [ligne] = await db.insert(candidat).values({ nom: "Martin", prenom: "Zoé", organisationId }).returning();
    const resultat = await moduleRef.get(CandidatsService).convertirEnLocataire(utilisateurId, ligne!.id);
    expect(resultat.locataire).toMatchObject({ nom: "Martin", prenom: "Zoé" });
    expect(resultat.candidat.statut).toBe("converti");
  });

  it("envoi d'une quittance par e-mail (document, destinataire et boîte mail lus dans la transaction)", async () => {
    const [paiement] = await db
      .insert(paiements)
      .values({
        bailId,
        type: "loyer",
        statut: "paye",
        montant: "780.00",
        dateEcheance: "2024-05-05",
        loyerHorsCharges: "700.00",
        charges: "80.00"
      })
      .returning();
    await db.insert(versements).values({ paiementId: paiement!.id, montant: "780.00", dateVersement: "2024-05-05", mode: "virement" });
    const [ligne] = await db
      .insert(tache)
      .values({
        type: "quittance_mensuelle",
        statut: "a_faire",
        origine: "planifiee",
        bailId,
        appartementId,
        locataireId,
        paiementId: paiement!.id,
        organisationId,
        metadata: { notificationObjet: "Quittance", notificationCorps: "Voici votre quittance." }
      })
      .returning();

    const resultat = await moduleRef.get(TachesService).envoyerNotification(ligne!.id);

    expect(resultat.statut).toBe("fait");
    expect(envois).toEqual([{ destinataire: "lea.durand@example.com", pieceJointe: `quittance-${paiement!.id}.docx` }]);
  });

  it("envoi refusé d'une quittance incomplète : liste exacte des champs manquants, aucun e-mail, tâche inchangée", async () => {
    const envoisAvant = envois.length;
    // Échéance saisie à la main (« Nouveau paiement ») : un seul montant.
    const paiement = await moduleRef
      .get(PaiementsService)
      .create({ bailId, type: "loyer", montant: "500.00", dateEcheance: "2024-06-05" });
    await db.insert(versements).values({ paiementId: paiement.id, montant: "500.00", dateVersement: "2024-06-05", mode: "virement" });
    await db.update(paiements).set({ statut: "paye" }).where(eq(paiements.id, paiement.id));
    const [ligne] = await db
      .insert(tache)
      .values({
        type: "quittance_mensuelle",
        statut: "a_faire",
        origine: "planifiee",
        bailId,
        appartementId,
        locataireId,
        paiementId: paiement.id,
        organisationId,
        metadata: { notificationObjet: "Quittance", notificationCorps: "Voici votre quittance." }
      })
      .returning();

    const erreur: unknown = await moduleRef
      .get(TachesService)
      .envoyerNotification(ligne!.id)
      .catch((err: unknown) => err);

    expect(erreur).toBeInstanceOf(BadRequestException);
    expect((erreur as BadRequestException).getResponse()).toEqual({
      message: "Génération impossible : champs obligatoires manquants",
      champsManquants: [
        "Montant du loyer hors charges (échéance saisie à la main, ou antérieure au 31/08/2026)",
        "Montant des charges (échéance saisie à la main, ou antérieure au 31/08/2026)"
      ]
    });
    expect(envois).toHaveLength(envoisAvant);
    const [apres] = await db.select().from(tache).where(eq(tache.id, ligne!.id));
    expect(apres).toEqual(ligne);

    // « Compléter loyer / charges » (décision 41) : le même envoi part. Sans
    // charges, pour ne pas changer les provisions du bilan testé plus bas
    // (base partagée par les tests de ce fichier).
    await moduleRef.get(PaiementsService).completerDetail(paiement.id, { charges: "0.00" });
    expect((await moduleRef.get(TachesService).envoyerNotification(ligne!.id)).statut).toBe("fait");
    expect(envois).toHaveLength(envoisAvant + 1);
    expect(envois.at(-1)).toEqual({ destinataire: "lea.durand@example.com", pieceJointe: `quittance-${paiement.id}.docx` });
  });

  it("bilan de régularisation : calcul, tâche et courrier, enregistrés ensemble", async () => {
    await db.insert(depense).values({
      categorie: "charges_copropriete",
      montant: "500.00",
      dateDepense: "2024-06-01",
      libelle: "Charges de copropriété",
      appartementId,
      bienId,
      organisationId,
      recuperable: true
    });

    const resultat = await moduleRef.get(TachesJobService).declencherRegularisationManuelle(bailId, "2024-03-15", "2025-03-14");

    expect(resultat).toMatchObject({ chargesReelles: "500.00", sens: "faveur_proprietaire", tacheCreee: true });
    const [ligne] = await db.select().from(tache).where(eq(tache.id, resultat.tacheId!));
    expect(ligne!.metadata).toMatchObject({
      notificationObjet: "Régularisation — 1 rue de la Connexion — n°1",
      // Décision 36 : format français dans le courrier, montants bruts dans
      // les données de la tâche.
      notificationCorps: "Léa Durand : 420,00 € du 15/03/2024 au 14/03/2025.",
      solde: "420.00"
    });
    expect(await db.select().from(bilanRegularisationCharges).where(eq(bilanRegularisationCharges.bailId, bailId))).toHaveLength(1);
  });

  it("modèle de courrier illisible : le bilan et la tâche sont quand même enregistrés, notification indisponible", async () => {
    await db.insert(depense).values({
      categorie: "charges_copropriete",
      montant: "300.00",
      dateDepense: "2025-06-01",
      libelle: "Charges de copropriété",
      appartementId,
      bienId,
      organisationId,
      recuperable: true
    });
    // Vraie erreur SQL pendant la lecture du modèle, dans la transaction.
    const lecture = vi
      .spyOn(moduleRef.get(ModelesCourrierService), "findByCode")
      .mockImplementation(async (_code, executeur) => {
        await (executeur as Database).execute("select * from table_inexistante");
        return null;
      });
    try {
      const resultat = await moduleRef.get(TachesJobService).declencherRegularisationManuelle(bailId, "2025-03-15", "2026-03-14");
      expect(resultat).toMatchObject({ chargesReelles: "300.00", tacheCreee: true });
      const [ligne] = await db.select().from(tache).where(eq(tache.id, resultat.tacheId!));
      expect(ligne!.metadata).toMatchObject({ notificationIndisponible: true, solde: "300.00" });
    } finally {
      lecture.mockRestore();
    }
  });
});
