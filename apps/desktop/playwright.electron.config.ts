import { defineConfig } from "@playwright/test";
import { serveurBackendE2e } from "./e2e/serveur-backend-e2e";

// Essai Electron des tests d'interface (décision de Jimmy du 2026-12-04,
// 17 h 13) : la VRAIE application Electron (processus principal, preload,
// renderer buildé), contre le backend réel et le Postgres jetable (5434,
// base *_e2e), avec un userData de test (BRIKY_E2E_USER_DATA_DIR). À
// lancer par `pnpm test:e2e:desktop:electron:clean`
// (scripts/test-e2e-desktop-electron-clean.mjs), qui construit
// l'application, crée puis supprime le dossier de test. Local Windows
// seulement pour l'instant : hors CI.

// Backend de test (garde-fou de cible compris) : e2e/serveur-backend-e2e.ts.
const serveurBackend = serveurBackendE2e();

export default defineConfig({
  testDir: "./e2e-electron",
  testMatch: /.*\.spec\.ts/,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: !!process.env["CI"],
  reporter: "list",
  // Pas de trace : elle enregistrerait le mot de passe du compte de test
  // saisi dans l'écran de connexion (relecture du 2026-12-04).
  use: {
    trace: "off"
  },
  webServer: [serveurBackend]
});
