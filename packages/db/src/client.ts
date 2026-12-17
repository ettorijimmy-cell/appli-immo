import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { garderTransactions, type JournalErreur } from "./garde-transaction";
import * as schema from "./schema";

// Postgres de dev local (docker-compose.yml à la racine) — port 5433 pour
// ne jamais entrer en conflit avec un Postgres déjà présent sur 5432.
export const DEFAULT_DEV_DATABASE_URL = "postgres://postgres:postgres@localhost:5433/appli_immo_dev";

export interface OptionsClient {
  /** Nombre maximal de connexions (10 par défaut, valeur de `postgres`). */
  max?: number;
  /** Messages de la garde des transactions ; console.error par défaut. */
  journalErreur?: JournalErreur;
}

// Transactions gardées (décision 31) : après une coupure de la base, aucune
// requête d'une transaction rejetée ne part hors transaction. Voir
// garde-transaction.ts.
export function createDbClient(connectionString: string, options: OptionsClient = {}) {
  const client = garderTransactions(
    postgres(connectionString, options.max === undefined ? {} : { max: options.max }),
    options.journalErreur ?? ((message) => console.error(message))
  );
  return drizzle(client, { schema });
}

export type Database = ReturnType<typeof createDbClient>;
