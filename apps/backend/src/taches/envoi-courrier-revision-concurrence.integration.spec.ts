import { randomBytes, randomUUID } from "crypto";
import path from "path";
import { BadRequestException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  baux,
  createDbClient,
  DEFAULT_DEV_DATABASE_URL,
  locataires,
  organisations,
  revisionLoyer,
  tache,
  utilisateurs,
  type Database
} from "db";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import { SmtpEnvoiService } from "../messagerie/smtp-envoi.service";
import { ModelesCourrierModule } from "../modeles-courrier/modeles-courrier.module";
import { ModelesCourrierService } from "../modeles-courrier/modeles-courrier.service";
import { PaiementsModule } from "../paiements/paiements.module";
import { UsersModule } from "../users/users.module";
import { TachesModule } from "./taches.module";
import { TachesService } from "./taches.service";

vi.setConfig({ testTimeout: 60000, hookTimeout: 120000 });

// Défaut R2 de l'audit du 2026-12-14, en VRAI parallèle : l'envoi du
// courrier de révision verrouille la tâche (FOR UPDATE) du début de
// l'envoi jusqu'au passage à « fait », dans une seule transaction ;
// « Corriger le loyer » prend le même verrou. Base dédiée créée sur le
// serveur jetable (même principe que
// paiements/echeances-verrou-bail-concurrence.integration.spec.ts),
// ignorée contre la base de dev. SMTP simulé : jamais d'envoi réel ; le
// double peut retenir l'envoi « en vol » pour forcer l'entrelacement.
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";
const NOM_BASE = `appli_immo_envoi_courrier_${randomBytes(6).toString("hex")}`;
const DOSSIER_MIGRATIONS = path.resolve(__dirname, "../../../../packages/db/migrations");

const AVERTISSEMENT_DEJA_ENVOYE =
  "Un courrier de révision a déjà été envoyé avec 186,19 € : pensez à informer le locataire du bon montant.";

describe.skipIf(!SERVEUR_JETABLE)("Envoi du courrier de révision : verrou de la tâche en vrai parallèle (base dédiée)", () => {
  const admin = createDbClient(URL_SERVEUR.toString()).$client;
  let db: Database;
  // Seconde connexion : celle qui tient le verrou de la tâche.
  let autre: Database;
  let moduleRef: TestingModule;
  let requestContext: RequestContextService;
  let contexte: { utilisateurId: string; organisationId: string };
  let bienId: string;

  // SMTP simulé : note chaque envoi ; si `retenir` est posé, l'envoi attend
  // qu'on le relâche (e-mail « en vol », tâche verrouillée).
  const envois: { destinataire: string; corps: string }[] = [];
  let retenue: { relacher: () => void; entre: Promise<void>; signalerEntree: () => void; porte: Promise<void> } | null = null;
  const smtpDouble = {
    envoyerEmail: async (_organisationId: string, destinataire: string, _objet: string, corps: string) => {
      envois.push({ destinataire, corps });
      if (retenue) {
        retenue.signalerEntree();
        await retenue.porte;
      }
      return null;
    }
  };

  function retenirLEnvoi() {
    let relacher!: () => void;
    const porte = new Promise<void>((resolve) => {
      relacher = resolve;
    });
    let signalerEntree!: () => void;
    const entre = new Promise<void>((resolve) => {
      signalerEntree = resolve;
    });
    retenue = { relacher, porte, entre, signalerEntree };
    return retenue;
  }

  function avecContexte<T>(fn: () => Promise<T>): Promise<T> {
    return requestContext.executerAvecContexte(contexte, fn);
  }

  // Un appel est-il bloqué sur un verrou ? (base dédiée : seules les
  // connexions de ce fichier y sont.)
  async function attendreUnBlocage(): Promise<boolean> {
    for (let i = 0; i < 60; i++) {
      const lignes = await admin.unsafe(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = '${NOM_BASE}' AND wait_event_type = 'Lock'`
      );
      if ((lignes[0] as { n: number } | undefined)?.n) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  // Bail actif à 186,19 € après une révision appliquée par erreur (800 →
  // 186,19, au lieu de 816,19), tâche « en cours » : courrier prêt à
  // partir, annonçant 186,19 €.
  async function revisionEnCours(): Promise<{ bailId: string; tacheId: string }> {
    return avecContexte(async () => {
      const appartement = await moduleRef.get(AppartementsService).create({
        bienId,
        numero: `E-${randomUUID().slice(0, 6)}`,
        type: "T2",
        nombrePiecesPrincipales: 2,
        modeChauffage: "individuel",
        modeEauChaude: "individuel",
        loyerReference: "800.00"
      });
      const bauxService = moduleRef.get(BauxService);
      const bail = await bauxService.create({
        appartementId: appartement.id,
        typeBail: "vide",
        dateDebut: "1998-06-15",
        loyerMensuel: "800.00",
        jourEcheance: 5
      });
      await bauxService.activer(bail.id);
      const [locataire] = await db
        .insert(locataires)
        .values({ nom: "Durand", prenom: "Léa", email: "lea.durand@example.com", organisationId: contexte.organisationId })
        .returning();
      const [tacheRow] = await db
        .insert(tache)
        .values({
          type: "revision_loyer",
          statut: "en_cours",
          origine: "planifiee",
          bailId: bail.id,
          appartementId: appartement.id,
          locataireId: locataire!.id,
          dateEcheance: "1999-06-15",
          periodeRecurrence: "1999",
          organisationId: contexte.organisationId,
          metadata: {
            trimestreReference: 1,
            anneeReference: 1999,
            indiceReferenceValeur: "145.17",
            indicePrecedentValeur: "142.29",
            notificationObjet: "Révision de votre loyer",
            notificationCorps: "Nouveau loyer : 186.19 €.",
            notificationLoyerApres: "186.19"
          }
        })
        .returning();
      await db.insert(revisionLoyer).values({
        bailId: bail.id,
        tacheId: tacheRow!.id,
        nature: "indexation",
        dateEffet: "1999-06-20",
        loyerAvant: "800.00",
        loyerApres: "186.19",
        trimestreReference: 1,
        anneeReference: 1999,
        indiceReferenceValeur: "145.17",
        indicePrecedentValeur: "142.29",
        organisationId: contexte.organisationId
      });
      await db.update(baux).set({ loyerMensuel: "186.19" }).where(eq(baux.id, bail.id));
      return { bailId: bail.id, tacheId: tacheRow!.id };
    });
  }

  async function statutTache(tacheId: string) {
    const [ligne] = await db.select().from(tache).where(eq(tache.id, tacheId));
    return { statut: ligne!.statut, metadata: ligne!.metadata as Record<string, unknown> };
  }

  function envoyer(tacheId: string) {
    return avecContexte(() => moduleRef.get(TachesService).envoyerNotification(tacheId));
  }

  function corriger(bailId: string) {
    return avecContexte(() =>
      moduleRef.get(BauxService).corrigerLoyer(bailId, { nouveauLoyer: "816.19", motif: "Faute de frappe : 186,19 au lieu de 816,19" })
    );
  }

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${NOM_BASE}"`);
    const urlBase = new URL(URL_SERVEUR.toString());
    urlBase.pathname = `/${NOM_BASE}`;
    db = createDbClient(urlBase.toString());
    autre = createDbClient(urlBase.toString());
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
        TachesModule
      ]
    })
      .overrideProvider(DATABASE_CONNECTION)
      .useValue(db)
      .overrideProvider(SmtpEnvoiService)
      .useValue(smtpDouble)
      .compile();
    requestContext = moduleRef.get(RequestContextService);

    const [organisation] = await db.insert(organisations).values({ type: "particulier", nom: "Envoi courrier concurrence" }).returning();
    const [utilisateur] = await db
      .insert(utilisateurs)
      .values({
        organisationId: organisation!.id,
        email: `envoi-courrier-${randomUUID()}@example.com`,
        nom: "Test",
        prenom: "Envoi",
        motDePasseHash: "peu-importe-pour-ce-test",
        statut: "actif"
      })
      .returning();
    contexte = { utilisateurId: utilisateur!.id, organisationId: organisation!.id };
    bienId = (
      await avecContexte(() =>
        moduleRef.get(BienService).create(contexte.utilisateurId, {
          type: "maison",
          proprietaireType: "personne_physique",
          nomProprietaire: "Propriétaire Envoi",
          adresse: "1 rue du Courrier",
          codePostal: "69001",
          ville: "Lyon"
        })
      )
    ).id;
    await moduleRef.get(ModelesCourrierService).upsertModeleCourrier({
      code: "revision_loyer",
      nom: "Révision annuelle du loyer",
      canal: "email",
      objet: "Révision de votre loyer — {{libelleBien}}",
      corps: "Nouveau loyer : {{loyerApres}} € (au lieu de {{loyerAvant}} €) à compter du {{dateEffet}}.",
      variablesRequises: ["libelleBien", "loyerAvant", "loyerApres", "dateEffet"],
      organisationId: contexte.organisationId
    });
  });

  beforeEach(() => {
    envois.length = 0;
    retenue = null;
  });

  afterAll(async () => {
    await moduleRef?.close();
    await db?.$client.end({ timeout: 5 });
    await autre?.$client.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE IF EXISTS "${NOM_BASE}" WITH (FORCE)`);
    await admin.end();
  });

  it("double envoi simultané : un seul e-mail, le second attend le verrou puis est refusé", async () => {
    const { tacheId } = await revisionEnCours();
    const enVol = retenirLEnvoi();
    const premier = envoyer(tacheId);
    await enVol.entre;
    const second = envoyer(tacheId).catch((e: unknown) => e);
    expect(await attendreUnBlocage()).toBe(true);
    enVol.relacher();

    expect((await premier).statut).toBe("fait");
    const refus = await second;
    expect(refus).toBeInstanceOf(BadRequestException);
    expect((refus as Error).message).toBe("Cette tâche ne peut plus être envoyée (statut actuel : 'fait').");
    expect(envois).toHaveLength(1);
  });

  it("double envoi sans entrelacement forcé, cinq essais : toujours un seul e-mail", async () => {
    for (let essai = 0; essai < 5; essai++) {
      envois.length = 0;
      const { tacheId } = await revisionEnCours();
      const resultats = await Promise.allSettled([envoyer(tacheId), envoyer(tacheId)]);
      expect(resultats.filter((r) => r.status === "fulfilled"), `essai ${essai}`).toHaveLength(1);
      expect(envois, `essai ${essai}`).toHaveLength(1);
      expect((await statutTache(tacheId)).statut, `essai ${essai}`).toBe("fait");
    }
  });

  it("correction pendant l'envoi : elle attend la fin de l'envoi, voit la tâche « fait » et avertit", async () => {
    const { bailId, tacheId } = await revisionEnCours();
    const enVol = retenirLEnvoi();
    const envoi = envoyer(tacheId);
    await enVol.entre;
    const correction = corriger(bailId);
    expect(await attendreUnBlocage()).toBe(true);
    enVol.relacher();

    expect((await envoi).statut).toBe("fait");
    expect((await correction).messageCourrier).toBe(AVERTISSEMENT_DEJA_ENVOYE);
    // L'e-mail parti annonçait l'ancien montant ; le courrier enregistré
    // n'est pas réécrit après coup.
    expect(envois).toEqual([{ destinataire: "lea.durand@example.com", corps: "Nouveau loyer : 186.19 €." }]);
    expect((await statutTache(tacheId)).metadata.notificationCorps).toBe("Nouveau loyer : 186.19 €.");
  });

  it("envoi pendant une correction : il attend le verrou, relit le courrier et envoie le courrier corrigé", async () => {
    const { tacheId } = await revisionEnCours();
    let relacher!: () => void;
    const relache = new Promise<void>((resolve) => {
      relacher = resolve;
    });
    let signalerVerrou!: () => void;
    const verrouPris = new Promise<void>((resolve) => {
      signalerVerrou = resolve;
    });
    // Ce que fait « Corriger le loyer » sous son verrou : courrier réécrit.
    const correction = autre.transaction(async (tx) => {
      const [ligne] = await tx.select().from(tache).where(eq(tache.id, tacheId)).for("update");
      signalerVerrou();
      await relache;
      await tx
        .update(tache)
        .set({
          metadata: {
            ...(ligne!.metadata as Record<string, unknown>),
            notificationCorps: "Nouveau loyer : 816.19 €.",
            notificationLoyerApres: "816.19"
          }
        })
        .where(eq(tache.id, tacheId));
    });
    await verrouPris;
    const envoi = envoyer(tacheId);
    expect(await attendreUnBlocage()).toBe(true);
    expect(envois).toHaveLength(0);
    relacher();
    await correction;

    expect((await envoi).statut).toBe("fait");
    expect(envois).toEqual([{ destinataire: "lea.durand@example.com", corps: "Nouveau loyer : 816.19 €." }]);
  });

  it("envoi et correction simultanés sans entrelacement forcé, cinq essais : jamais un courrier faux sans avertissement", async () => {
    for (let essai = 0; essai < 5; essai++) {
      envois.length = 0;
      const { bailId, tacheId } = await revisionEnCours();
      const [envoi, correction] = await Promise.all([envoyer(tacheId), corriger(bailId)]);
      expect(envoi.statut, `essai ${essai}`).toBe("fait");
      expect(envois, `essai ${essai}`).toHaveLength(1);
      if (envois[0]!.corps.includes("186.19")) {
        // Envoi d'abord : la correction l'a vu et avertit.
        expect(correction.messageCourrier, `essai ${essai}`).toBe(AVERTISSEMENT_DEJA_ENVOYE);
      } else {
        // Correction d'abord : le courrier corrigé est parti.
        expect(envois[0]!.corps, `essai ${essai}`).toContain("816.19");
        expect(correction.messageCourrier, `essai ${essai}`).toBe("Le courrier de révision en attente a été mis à jour : 816,19 €.");
      }
    }
  });
});
