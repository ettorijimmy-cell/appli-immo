import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { PORT_BACKEND_E2E, verifierCibleE2e } from "./e2e/cible-e2e.mjs";
import { cheminEtatConnexion, dossierEtatE2e, URL_BACKEND_E2E, URL_RENDERER_E2E } from "./e2e/environnement";

// Tests d'interface du desktop : le renderer servi par Vite dans Chromium,
// contre le backend RÉEL et le Postgres jetable des tests (5434, base
// *_e2e). Electron n'est jamais lancé (voir e2e/vite.renderer.config.ts).
// À lancer par `pnpm test:e2e:desktop:clean` (scripts/test-e2e-desktop-clean.mjs),
// qui prépare la base et le compte de test.

// Garde-fou, avant de lancer quoi que ce soit : refus si DATABASE_URL n'est
// pas le Postgres jetable (le backend se replierait sinon sur la base de dev).
verifierCibleE2e(process.env["DATABASE_URL"]);
const databaseUrl = process.env["DATABASE_URL"] as string;

const dossierEtat = dossierEtatE2e();
// Dossier courant du backend de test : vide, donc aucun .env lu
// (@nestjs/config lit .env dans le dossier courant) — ni clé Google, ni
// stockage objet, ni Gotenberg de apps/backend/.env.
const dossierBackend = join(dossierEtat, "backend");
mkdirSync(join(dossierBackend, "documents"), { recursive: true });
mkdirSync(join(dossierBackend, "sauvegardes"), { recursive: true });

// Clés de test générées à chaque chargement de la configuration : jamais un
// vrai secret, jamais écrites sur disque. Seul le processus principal de
// Playwright lance le backend ; les valeurs recalculées dans les workers ne
// servent à rien.
const cle = (octets: number, encodage: BufferEncoding): string => randomBytes(octets).toString(encodage);

const envBackend: Record<string, string> = {
  NODE_ENV: "test",
  PORT: String(PORT_BACKEND_E2E),
  DATABASE_URL: databaseUrl,
  JWT_SECRET: cle(48, "base64url"),
  ENCRYPTION_KEY: cle(32, "base64"),
  // Le jeton PowerSync est émis normalement ; la connexion, elle, est
  // simulée en échec (e2e/api-electron-simulee.ts) : l'adresse n'est jamais
  // contactée.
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

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts/,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  // Une seule base partagée : un test à la fois, dans l'ordre.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: !!process.env["CI"],
  reporter: "list",
  globalSetup: "./e2e/global-setup.ts",
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1280, height: 800 },
    baseURL: URL_RENDERER_E2E,
    storageState: cheminEtatConnexion(),
    locale: "fr-FR",
    timezoneId: "Europe/Paris",
    trace: "retain-on-failure"
  },
  webServer: [
    {
      // Backend compilé (apps/backend/dist, construit par le lanceur).
      command: `node "${resolve(__dirname, "../backend/dist/main.js")}"`,
      cwd: dossierBackend,
      url: `${URL_BACKEND_E2E}/health`,
      env: envBackend,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe"
    },
    {
      command: "pnpm exec vite --config e2e/vite.renderer.config.ts",
      cwd: __dirname,
      url: URL_RENDERER_E2E,
      env: { VITE_API_URL: URL_BACKEND_E2E, E2E_MOT_DE_PASSE: "" },
      reuseExistingServer: false,
      timeout: 60_000
    }
  ]
});
