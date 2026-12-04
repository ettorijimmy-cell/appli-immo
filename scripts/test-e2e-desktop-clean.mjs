// Lance les tests d'interface du desktop (apps/desktop/e2e, Playwright sur le
// renderer servi par Vite, backend réel) contre un Postgres jetable
// (docker-compose.e2e.yml, port 5434, base appli_immo_e2e). Utilisé tel
// quel en local (`pnpm test:e2e:desktop:clean`) et en CI (job e2e-desktop
// de .github/workflows/ci.yml). Étapes et garde-fous :
// scripts/lanceur-e2e-desktop.mjs.
//
// Electron n'est JAMAIS lancé ici : le renderer tourne dans Chromium
// (Playwright), window.api est simulé (apps/desktop/e2e/api-electron-simulee.ts).
// %APPDATA%\Briky (clé et base locale PowerSync) n'est donc jamais ouvert.
// L'essai Electron a son propre point d'entrée :
// scripts/test-e2e-desktop-electron-clean.mjs.
//
// Arguments supplémentaires transmis à `playwright test` (ex. --grep).
import { lancerTestsE2eDesktop } from "./lanceur-e2e-desktop.mjs";

process.exit(lancerTestsE2eDesktop({ electron: false, argsPlaywright: process.argv.slice(2) }));
