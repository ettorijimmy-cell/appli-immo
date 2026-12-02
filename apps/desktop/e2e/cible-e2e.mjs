// Garde-fou partagé des tests d'interface du desktop : la SEULE base
// acceptée est le Postgres jetable de docker-compose.e2e.yml (localhost,
// port 5434, base *_e2e). Appelé par scripts/test-e2e-desktop-clean.mjs
// avant toute commande (docker, migrations, seed), puis par
// playwright.config.ts avant de lancer le backend : un `playwright test`
// lancé à la main sans le lanceur est refusé de la même façon.
//
// Pourquoi c'est vital : le backend, les migrations et `seed:user` se
// replient en silence sur DEFAULT_DEV_DATABASE_URL (base de dev, 5433)
// quand DATABASE_URL est absente (packages/db/src/client.ts).

export const DATABASE_URL_E2E = "postgres://postgres:postgres@localhost:5434/appli_immo_e2e";

// Ports dédiés : jamais 3000 (backend de dev) ni 5173 (renderer de dev),
// pour qu'un `pnpm dev` ouvert en parallèle ne soit jamais pris pour le
// serveur de test (reuseExistingServer est de toute façon à false).
export const PORT_BACKEND_E2E = 3100;
export const PORT_RENDERER_E2E = 5180;

const HOTES_LOCAUX = new Set(["localhost", "127.0.0.1"]);

/**
 * Lève une erreur si `url` n'est pas le Postgres jetable des tests
 * d'interface. Ne se connecte à rien.
 * @param {string | undefined} url
 */
export function verifierCibleE2e(url) {
  if (!url) {
    throw new Error("DATABASE_URL absente : refus (le backend se replierait sur la base de dev).");
  }
  let cible;
  try {
    cible = new URL(url);
  } catch {
    throw new Error("DATABASE_URL illisible : refus.");
  }
  const ecarts = [];
  if (cible.protocol !== "postgres:" && cible.protocol !== "postgresql:") ecarts.push("protocole");
  if (!HOTES_LOCAUX.has(cible.hostname)) ecarts.push(`hôte ${cible.hostname}`);
  if (cible.port !== "5434") ecarts.push(`port ${cible.port || "(défaut)"}`);
  if (!/^\/[a-z0-9_]+_e2e$/.test(cible.pathname)) ecarts.push(`base ${cible.pathname.slice(1) || "(vide)"}`);
  if (ecarts.length > 0) {
    throw new Error(
      `Refus : la base cible n'est pas le Postgres jetable des tests d'interface (localhost:5434, base *_e2e) — ${ecarts.join(", ")}. ` +
        "Aucune commande lancée."
    );
  }
}
