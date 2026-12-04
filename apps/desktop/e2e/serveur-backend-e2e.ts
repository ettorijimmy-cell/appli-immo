import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PlaywrightTestConfig } from "@playwright/test";
import { PORT_BACKEND_E2E, verifierCibleE2e } from "./cible-e2e.mjs";
import { dossierEtatE2e, URL_BACKEND_E2E } from "./environnement";

type ServeurWeb = Exclude<NonNullable<PlaywrightTestConfig["webServer"]>, unknown[]>;

// Backend RÉEL des tests d'interface (apps/backend/dist, construit par le
// lanceur), contre le Postgres jetable (5434, base *_e2e). Partagé par
// playwright.config.ts (renderer dans Chromium) et
// playwright.electron.config.ts (essai Electron).
export function serveurBackendE2e(): ServeurWeb {
  // Garde-fou, avant de lancer quoi que ce soit : refus si DATABASE_URL
  // n'est pas le Postgres jetable (le backend se replierait sinon sur la
  // base de dev).
  verifierCibleE2e(process.env["DATABASE_URL"]);
  const databaseUrl = process.env["DATABASE_URL"] as string;

  const dossierEtat = dossierEtatE2e();
  // Dossier courant du backend de test : vide, donc aucun .env lu
  // (@nestjs/config lit .env dans le dossier courant) — ni clé Google, ni
  // stockage objet, ni Gotenberg de apps/backend/.env.
  const dossierBackend = join(dossierEtat, "backend");
  mkdirSync(join(dossierBackend, "documents"), { recursive: true });
  mkdirSync(join(dossierBackend, "sauvegardes"), { recursive: true });

  // Clés de test générées à chaque chargement de la configuration : jamais
  // un vrai secret, jamais écrites sur disque. Seul le processus principal
  // de Playwright lance le backend ; les valeurs recalculées dans les
  // workers ne servent à rien.
  const cle = (octets: number, encodage: BufferEncoding): string => randomBytes(octets).toString(encodage);

  const envBackend: Record<string, string> = {
    NODE_ENV: "test",
    PORT: String(PORT_BACKEND_E2E),
    DATABASE_URL: databaseUrl,
    JWT_SECRET: cle(48, "base64url"),
    ENCRYPTION_KEY: cle(32, "base64"),
    // Le jeton PowerSync est émis normalement ; la connexion échoue : simulée
    // dans Chromium (e2e/api-electron-simulee.ts), réelle mais vers une
    // adresse injoignable dans l'essai Electron.
    POWERSYNC_JWT_SECRET: cle(32, "base64url"),
    POWERSYNC_JWT_KID: "e2e",
    POWERSYNC_URL: "http://127.0.0.1:9/powersync-e2e-injoignable",
    GOTENBERG_URL: "",
    GOOGLE_CLIENT_ID: "",
    GOOGLE_CLIENT_SECRET: "",
    GOOGLE_REDIRECT_URI: "",
    OBJECT_STORAGE_ACCESS_KEY: "",
    OBJECT_STORAGE_SECRET_KEY: "",
    OBJECT_STORAGE_BUCKET_NAME: "",
    DOCUMENTS_STORAGE_DIR: join(dossierBackend, "documents"),
    BACKUPS_DIR: join(dossierBackend, "sauvegardes"),
    // Le mot de passe du compte de test ne sert qu'aux tests : retiré de
    // l'environnement des serveurs.
    E2E_MOT_DE_PASSE: ""
  };

  return {
    // Backend compilé (apps/backend/dist, construit par le lanceur).
    command: `node "${resolve(__dirname, "../../backend/dist/main.js")}"`,
    cwd: dossierBackend,
    url: `${URL_BACKEND_E2E}/health`,
    env: envBackend,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe"
  };
}
