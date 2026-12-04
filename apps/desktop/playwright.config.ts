import { defineConfig, devices } from "@playwright/test";
import { cheminEtatConnexion, URL_BACKEND_E2E, URL_RENDERER_E2E } from "./e2e/environnement";
import { serveurBackendE2e } from "./e2e/serveur-backend-e2e";

// Tests d'interface du desktop : le renderer servi par Vite dans Chromium,
// contre le backend RÉEL et le Postgres jetable des tests (5434, base
// *_e2e). Electron n'est jamais lancé (voir e2e/vite.renderer.config.ts).
// À lancer par `pnpm test:e2e:desktop:clean` (scripts/test-e2e-desktop-clean.mjs),
// qui prépare la base et le compte de test.

// Backend de test (garde-fou de cible compris, appliqué ici avant de lancer
// quoi que ce soit) : e2e/serveur-backend-e2e.ts.
const serveurBackend = serveurBackendE2e();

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
    serveurBackend,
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
