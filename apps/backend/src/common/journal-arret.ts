import { Logger } from "@nestjs/common";

// Message clair quand le processus s'arrête sur une exception non rattrapée
// (décision 31 du 2026-12-17). L'arrêt n'est PAS empêché : ignorer
// l'exception de `postgres` laissait une connexion définitivement muette
// (docs/backlog.md, « Coupure de la base en pleine transaction »), un
// processus relancé est plus sain.

// Pile d'une exception née dans la bibliothèque `postgres` (pnpm :
// node_modules/postgres/cjs/src/connection.js ou .../src/connection.js).
const FICHIER_POSTGRES = /[\\/]node_modules[\\/]postgres[\\/]/;

export function messageArret(erreur: unknown): string {
  const detail = erreur instanceof Error ? `${erreur.name} : ${erreur.message}` : String(erreur);
  const pile = erreur instanceof Error ? (erreur.stack ?? "") : "";
  return FICHIER_POSTGRES.test(pile)
    ? `Arrêt du processus : la connexion à la base a été coupée et la bibliothèque postgres a levé une exception non rattrapée (${detail}). Les transactions en cours sont annulées par la base ; le conteneur doit être relancé.`
    : `Arrêt du processus : exception non rattrapée (${detail}). Le conteneur doit être relancé.`;
}

/**
 * `uncaughtExceptionMonitor` et jamais `uncaughtException` : le premier
 * observe seulement, Node affiche la pile et s'arrête ensuite comme
 * avant (code 1). Couvre aussi les promesses rejetées non gérées.
 */
export function journaliserArretProcessus(processus: Pick<NodeJS.Process, "on"> = process): void {
  const logger = new Logger("ArretProcessus");
  processus.on("uncaughtExceptionMonitor", (erreur: unknown) => {
    logger.error(messageArret(erreur));
  });
}
