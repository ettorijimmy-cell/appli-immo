import type postgres from "postgres";

// Garde contre la demi-transaction (décision 31 du 2026-12-17).
//
// Défaut de `postgres` 3.4.9 (corrigé en version 4) : quand la connexion
// d'une transaction est coupée, `begin()` est bien rejeté, mais le code de
// la transaction continue. Sa requête suivante part alors sur la connexion
// rouverte, HORS transaction, et reste enregistrée. De même, le `rollback`
// ou le `commit` envoyé par la bibliothèque à la fin de ce code peut tomber
// sur la transaction d'une autre requête, qui a repris la connexion.
//
// Ici, dès que la transaction est terminée (code fini, validée, rejetée)
// ou que sa connexion est perdue :
//  - toute requête émise par son code échoue (TransactionInterrompueError) ;
//  - connexion perdue : la bibliothèque n'envoie plus ni `rollback` ni
//    `commit` (le serveur a déjà tout annulé).

export class TransactionInterrompueError extends Error {
  readonly code = "TRANSACTION_INTERROMPUE";

  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "TransactionInterrompueError";
  }
}

/** Reçoit les messages d'erreur de la garde (Logger Nest côté backend). */
export type JournalErreur = (message: string) => void;

interface EtatTransaction {
  terminee: boolean;
  connexionPerdue: boolean;
  cause: unknown;
}

type ClientSql = postgres.Sql;
type TransactionSql = postgres.TransactionSql;
type Traitement = (sql: TransactionSql) => unknown;

const CODES_CONNEXION = new Set([
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  "CONNECT_TIMEOUT"
]);

/**
 * Vrai seulement si l'erreur annonce la fin de la connexion : code de la
 * bibliothèque, erreur de socket (appel système) ou erreur FATAL du serveur
 * (arrêt demandé, délai d'inactivité). Une erreur SQL ordinaire répond
 * faux : la connexion vit toujours, le `rollback` doit partir.
 */
export function estPerteDeConnexion(erreur: unknown): boolean {
  if (typeof erreur !== "object" || erreur === null) {
    return false;
  }
  const { code, syscall, severity } = erreur as { code?: unknown; syscall?: unknown; severity?: unknown };
  return (
    (typeof code === "string" && CODES_CONNEXION.has(code)) ||
    typeof syscall === "string" ||
    severity === "FATAL" ||
    severity === "PANIC"
  );
}

// Début du texte SQL seulement : les valeurs sont des paramètres ($1, $2),
// jamais dans ce texte ; coupé court pour rester lisible.
function resumerRequete(args: unknown[]): string {
  const [premier] = args;
  const texte = typeof premier === "string" ? premier : Array.isArray(premier) ? premier.join("?") : "requête";
  const uneLigne = texte.replace(/\s+/g, " ").trim();
  return uneLigne.length > 80 ? `${uneLigne.slice(0, 80)}…` : uneLigne;
}

function garderSql(sql: TransactionSql, etat: EtatTransaction, journal: JournalErreur): TransactionSql {
  const exigerOuverte = (args: unknown[]) => {
    if (!etat.terminee && !etat.connexionPerdue) {
      return;
    }
    const raison = etat.connexionPerdue ? "la connexion à la base a été perdue" : "la transaction est déjà terminée";
    journal(
      `Requête bloquée : ${raison}, elle serait partie hors transaction. Rien n'a été enregistré par cette requête : ${resumerRequete(args)}`
    );
    throw new TransactionInterrompueError(`Transaction interrompue : ${raison}.`, etat.cause);
  };
  // `Promise.prototype.then` et non `requete.catch` : celui de la
  // bibliothèque lance la requête, avant que l'appelant l'ait réglée
  // (`.values()`). Posé avant tout code de l'appelant, donc exécuté en
  // premier quand la requête échoue.
  const surveiller = (requete: unknown) => {
    if (requete instanceof Promise) {
      void Promise.prototype.then.call(requete, undefined, (erreur: unknown) => {
        if (estPerteDeConnexion(erreur)) {
          etat.connexionPerdue = true;
          etat.cause ??= erreur;
        }
      });
    }
    return requete;
  };

  return new Proxy(sql, {
    apply(cible, soi, args: unknown[]) {
      exigerOuverte(args);
      return surveiller(Reflect.apply(cible, soi, args));
    },
    get(cible, cle, recepteur) {
      const valeur: unknown = Reflect.get(cible, cle, recepteur);
      if (cle === "unsafe" || cle === "file") {
        return (...args: unknown[]) => {
          exigerOuverte(args);
          return surveiller(Reflect.apply(valeur as (...a: unknown[]) => unknown, cible, args));
        };
      }
      if (cle === "savepoint") {
        // async : un refus est une promesse rejetée, jamais une exception
        // immédiate, comme `savepoint` lui-même.
        return async (...args: unknown[]) => {
          exigerOuverte(["savepoint"]);
          const traitement = args.pop() as Traitement;
          return executerPortee(
            (interne) => Reflect.apply(valeur as (...a: unknown[]) => Promise<unknown>, cible, [...args, interne]),
            traitement,
            etat,
            journal
          );
        };
      }
      return valeur;
    }
  });
}

/**
 * Exécute le code d'une transaction (ou d'un point de sauvegarde). Si la
 * connexion est perdue, l'appelant reçoit l'erreur tout de suite et la
 * fonction rendue à la bibliothèque ne se termine jamais : c'est ce qui
 * l'empêche d'envoyer son `rollback` ou son `commit` sur une connexion
 * qui n'est plus celle de cette transaction.
 */
function executerPortee(
  ouvrir: (traitement: Traitement) => Promise<unknown>,
  traitement: Traitement,
  etat: EtatTransaction,
  journal: JournalErreur,
  auTerme: () => void = () => {}
): Promise<unknown> {
  return new Promise((resoudre, rejeter) => {
    ouvrir(async (sql) => {
      let issue: { reussie: true; valeur: unknown } | { reussie: false; erreur: unknown };
      try {
        const resultat = await traitement(garderSql(sql, etat, journal));
        // La bibliothèque accepte aussi un tableau de requêtes.
        issue = { reussie: true, valeur: Array.isArray(resultat) ? await Promise.all(resultat) : resultat };
      } catch (erreur) {
        issue = { reussie: false, erreur };
      }
      auTerme();
      if (etat.connexionPerdue) {
        rejeter(
          issue.reussie
            ? new TransactionInterrompueError("Transaction interrompue : la connexion à la base a été perdue.", etat.cause)
            : issue.erreur
        );
        return new Promise(() => {});
      }
      if (!issue.reussie) {
        throw issue.erreur;
      }
      return issue.valeur;
    }).then(resoudre, rejeter);
  });
}

/**
 * Remplace `client.begin` par sa version gardée. Drizzle ouvre toutes ses
 * transactions par là (`db.transaction`).
 */
export function garderTransactions(client: ClientSql, journal: JournalErreur): ClientSql {
  const beginOrigine = client.begin.bind(client) as (...args: unknown[]) => Promise<unknown>;

  const beginGarde = async (...args: unknown[]): Promise<unknown> => {
    const traitement = args.pop() as Traitement;
    const etat: EtatTransaction = { terminee: false, connexionPerdue: false, cause: undefined };
    const ouvrir = async (interne: Traitement) => {
      try {
        return await beginOrigine(...args, interne);
      } catch (erreur) {
        // Coupure pendant que le code attendait autre chose (aucune requête
        // en cours) : `begin` est rejeté, le code de la transaction tourne
        // encore.
        if (!etat.terminee && estPerteDeConnexion(erreur)) {
          etat.connexionPerdue = true;
          etat.cause ??= erreur;
        }
        throw erreur;
      }
    };
    // Terminée dès la fin du code, avant le COMMIT ou le ROLLBACK : une
    // requête oubliée en route (Promise.all dont une branche a échoué)
    // partirait après lui, hors transaction.
    return executerPortee(ouvrir, traitement, etat, journal, () => {
      etat.terminee = true;
    });
  };

  client.begin = beginGarde as ClientSql["begin"];
  return client;
}
