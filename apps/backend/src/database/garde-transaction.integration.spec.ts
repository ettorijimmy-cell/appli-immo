import { randomBytes } from "crypto";
import { createDbClient, DEFAULT_DEV_DATABASE_URL, TransactionInterrompueError, type Database } from "db";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30000, hookTimeout: 60000 });

// Garde contre la demi-transaction (décision 31 du 2026-12-17,
// packages/db/src/garde-transaction.ts), avec de VRAIES coupures de
// connexion (pg_terminate_backend). Base dédiée sur le serveur jetable,
// jamais la base de dev (même principe que
// taches/envoi-courrier-revision-concurrence.integration.spec.ts).
//
// Une seule connexion par client : après la coupure, elle est rouverte par
// la requête suivante, et c'est là que partait la demi-transaction. Une
// exception non rattrapée de `postgres` ferait échouer le lancement.
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";
const NOM_BASE = `appli_immo_garde_transaction_${randomBytes(6).toString("hex")}`;

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

function porte() {
  let ouvrir!: () => void;
  const ouverte = new Promise<void>((resolve) => {
    ouvrir = resolve;
  });
  return { ouvrir, ouverte };
}

describe.skipIf(!SERVEUR_JETABLE)("Garde contre la demi-transaction (coupures réelles, base dédiée)", () => {
  const admin = createDbClient(URL_SERVEUR.toString()).$client;
  const journal = vi.fn<(message: string) => void>();
  let temoin: Database;
  let db: Database;

  const inserer = (executeur: Pick<Database, "execute">, i: number) => executeur.execute(sql`insert into essai values (${i})`);
  const lignes = async () => (await temoin.execute<{ i: number }>(sql`select i from essai order by i`)).map((l) => l.i);

  async function pidDe(tx: Transaction): Promise<number> {
    const [ligne] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    return ligne!.pid;
  }

  // Coupe la connexion et attend que le serveur l'ait vraiment fermée.
  async function couper(pid: number): Promise<void> {
    await admin.unsafe("select pg_terminate_backend($1)", [pid]);
    await vi.waitFor(async () => {
      expect(await admin.unsafe("select 1 from pg_stat_activity where pid = $1", [pid])).toHaveLength(0);
    });
  }

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${NOM_BASE}"`);
    temoin = createDbClient(urlBase(), { max: 1 });
    await temoin.execute(sql`create table essai (i int primary key)`);
  });

  beforeEach(async () => {
    journal.mockClear();
    // Table propre à cette base dédiée, détruite en fin de fichier.
    await temoin.execute(sql`truncate essai`);
    db = createDbClient(urlBase(), { max: 1, journalErreur: journal });
  });

  afterEach(async () => {
    await db.$client.end({ timeout: 1 });
  });

  afterAll(async () => {
    await temoin?.$client.end({ timeout: 5 });
    await admin.unsafe(`DROP DATABASE IF EXISTS "${NOM_BASE}" WITH (FORCE)`);
    await admin.end();
  });

  function urlBase(): string {
    const url = new URL(URL_SERVEUR.toString());
    url.pathname = `/${NOM_BASE}`;
    return url.toString();
  }

  /** Transaction coupée pendant que son code attend autre chose. */
  async function transactionCoupee(suite: (tx: Transaction) => Promise<unknown>) {
    const prete = porte();
    const reprise = porte();
    let pid = 0;
    let codeTermine!: Promise<unknown>;
    const resultat = db
      .transaction(async (tx) => {
        await inserer(tx, 1);
        pid = await pidDe(tx);
        prete.ouvrir();
        await reprise.ouverte;
        codeTermine = suite(tx);
        return codeTermine;
      })
      .catch((e: unknown) => e);
    await prete.ouverte;
    return {
      resultat,
      couper: () => couper(pid),
      reprendre: async () => {
        reprise.ouvrir();
        await vi.waitFor(() => expect(codeTermine).toBeDefined());
        await codeTermine.catch(() => undefined);
        // Laisse partir ce que la bibliothèque enverrait ensuite.
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
  }

  it("coupure pendant une attente, une autre requête rouvre la connexion : la suite de la transaction est refusée, aucune ligne écrite", async () => {
    let refus: unknown;
    const t = await transactionCoupee(async (tx) => {
      refus = await inserer(tx, 2).catch((e: unknown) => e);
      throw refus;
    });
    const enAttente = db.execute(sql`select 42 as n`);
    await t.couper();

    expect(await t.resultat).toMatchObject({ code: "CONNECTION_CLOSED" });
    expect(await enAttente).toEqual([{ n: 42 }]);
    await t.reprendre();

    expect(refus).toBeInstanceOf(TransactionInterrompueError);
    expect(refus).toMatchObject({ code: "TRANSACTION_INTERROMPUE", cause: { code: "CONNECTION_CLOSED" } });
    expect(await lignes()).toEqual([]);
    expect(journal).toHaveBeenCalledTimes(1);
    expect(journal.mock.calls[0]![0]).toMatch(/^Requête bloquée : la connexion à la base a été perdue.*insert into essai values \(\$1\)$/);
    // La connexion sert encore.
    await db.transaction((tx) => inserer(tx, 3));
    expect(await lignes()).toEqual([3]);
  });

  it("coupure pendant une attente, sans autre requête : refusée aussi, et la connexion sert encore ensuite", async () => {
    const t = await transactionCoupee((tx) => inserer(tx, 2));
    await t.couper();
    expect(await t.resultat).toMatchObject({ code: "CONNECTION_CLOSED" });
    await t.reprendre();
    expect(await lignes()).toEqual([]);
    await inserer(db, 3);
    expect(await lignes()).toEqual([3]);
  });

  it("coupure pendant une requête de la transaction : rejetée, une requête émise après l'erreur est refusée", async () => {
    let refus: unknown;
    const pid = porte();
    let numero = 0;
    const resultat = db
      .transaction(async (tx) => {
        await inserer(tx, 1);
        numero = await pidDe(tx);
        pid.ouvrir();
        // Le code rattrape l'erreur et continue.
        await tx.execute(sql`select pg_sleep(20)`).catch(() => undefined);
        refus = await inserer(tx, 2).catch((e: unknown) => e);
      })
      .catch((e: unknown) => e);
    await pid.ouverte;
    const enAttente = db.execute(sql`select 42 as n`).catch((e: unknown) => e);
    await couper(numero);

    expect(await resultat).toBeInstanceOf(Error);
    // Défaut restant de `postgres` 3.4.9, sans effet sur les données : la
    // première requête qui rouvre la connexion reçoit encore l'erreur de la
    // coupure. La suivante passe.
    expect(await enAttente).toMatchObject({ code: "57P01" });
    await vi.waitFor(() => expect(refus).toBeInstanceOf(TransactionInterrompueError));
    expect(await lignes()).toEqual([]);
    await inserer(db, 3);
    expect(await lignes()).toEqual([3]);
  });

  it("le rollback de la transaction coupée n'annule jamais celle qui a repris sa connexion", async () => {
    const t = await transactionCoupee(() => Promise.reject(new Error("erreur métier tardive")));
    const bloc = porte();
    const ecrite = porte();
    const autre = db.transaction(async (tx) => {
      await inserer(tx, 10);
      ecrite.ouvrir();
      await bloc.ouverte;
      await inserer(tx, 11);
    });
    await t.couper();
    await ecrite.ouverte;
    await t.reprendre();
    bloc.ouvrir();
    await autre;
    expect(await lignes()).toEqual([10, 11]);
  });

  it("le commit de la transaction coupée ne valide jamais celle qui a repris sa connexion", async () => {
    const t = await transactionCoupee(() => Promise.resolve("fini"));
    const bloc = porte();
    const ecrite = porte();
    const autre = db
      .transaction(async (tx) => {
        await inserer(tx, 10);
        ecrite.ouvrir();
        await bloc.ouverte;
        throw new Error("annulée");
      })
      .catch((e: unknown) => e);
    await t.couper();
    await ecrite.ouverte;
    await t.reprendre();
    bloc.ouvrir();
    expect(await autre).toMatchObject({ message: "annulée" });
    expect(await t.resultat).toMatchObject({ code: "CONNECTION_CLOSED" });
    expect(await lignes()).toEqual([]);
  });

  it("coupure dans un point de sauvegarde : refusée aussi, aucune ligne écrite", async () => {
    const refus: unknown[] = [];
    const t = await transactionCoupee(async (tx) => {
      refus.push(await tx.transaction((sp) => inserer(sp, 2)).catch((e: unknown) => e));
      refus.push(await inserer(tx, 3).catch((e: unknown) => e));
    });
    const enAttente = db.execute(sql`select 42 as n`);
    await t.couper();
    await enAttente;
    await t.reprendre();
    expect(refus).toHaveLength(2);
    expect(refus.every((r) => r instanceof TransactionInterrompueError)).toBe(true);
    expect(await lignes()).toEqual([]);
  });

  describe("transaction normale, sans coupure", () => {
    it("validée : lignes écrites, valeur rendue, rien au journal", async () => {
      expect(
        await db.transaction(async (tx) => {
          await Promise.all([inserer(tx, 1), inserer(tx, 2)]);
          return "ok";
        })
      ).toBe("ok");
      expect(await lignes()).toEqual([1, 2]);
      expect(journal).not.toHaveBeenCalled();
    });

    it("erreur métier ou erreur SQL : tout est annulé, l'erreur d'origine est rendue, la connexion sert encore", async () => {
      const metier = new Error("refus métier");
      await expect(
        db.transaction(async (tx) => {
          await inserer(tx, 1);
          throw metier;
        })
      ).rejects.toBe(metier);
      await expect(
        db.transaction(async (tx) => {
          await inserer(tx, 1);
          await inserer(tx, 1);
        })
      ).rejects.toMatchObject({ code: "23505" });
      expect(await lignes()).toEqual([]);
      await inserer(db, 3);
      expect(await lignes()).toEqual([3]);
    });

    it("point de sauvegarde en échec rattrapé : le reste de la transaction est validé", async () => {
      await db.transaction(async (tx) => {
        await inserer(tx, 1);
        await expect(tx.transaction((sp) => inserer(sp, 1))).rejects.toMatchObject({ code: "23505" });
        await inserer(tx, 2);
      });
      expect(await lignes()).toEqual([1, 2]);
      expect(journal).not.toHaveBeenCalled();
    });

    it("requête émise après la fin de la transaction : refusée, jamais écrite hors transaction", async () => {
      let retenue!: Transaction;
      await db.transaction(async (tx) => {
        retenue = tx;
        await inserer(tx, 1);
      });
      await expect(inserer(retenue, 2)).rejects.toBeInstanceOf(TransactionInterrompueError);
      expect(await lignes()).toEqual([1]);
      expect(journal.mock.calls[0]![0]).toContain("la transaction est déjà terminée");
    });
  });
});
