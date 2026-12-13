import { defineConfig, devices } from "@playwright/test";

// Deux familles de tests navigateur réel :
// - harnais (test-harness/*.spec.ts) : composants et pages servis par le
//   serveur de dev Vite, API simulée par page.route() — existe parce que
//   jsdom/vitest ne reproduit pas fidèlement un <canvas> piloté au doigt
//   (signature_pad) ni IndexedDB ;
// - appli construite (test-harness/appli-construite/*.spec.ts, chantier
//   hors connexion, 2026-12-12) : l'appli construite comme en production (base /mobile/,
//   service worker, manifeste), servie par `vite preview`, en Chromium et
//   en WebKit (moteur de Safari sur iPhone), API simulée par un faux
//   backend servi à la même origine (pas page.route() : sous WebKit, les
//   appels d'une page contrôlée par le service worker lui échappent).
// (Pas « build/ » : ignoré par le .gitignore du dépôt.)
const BUILD = /appli-construite[\\/].*\.spec\.ts/;

export default defineConfig({
  testDir: "./test-harness",
  testMatch: /.*\.spec\.ts/,
  timeout: 30_000,
  fullyParallel: true,
  retries: 0,
  reporter: "list",
  use: {
    trace: "retain-on-failure"
  },
  projects: [
    {
      name: "harnais",
      testIgnore: BUILD,
      use: {
        baseURL: "http://localhost:5174",
        // Pixel 7 (Chromium) plutôt qu'un device iPhone (WebKit par
        // défaut) : le tracé tactile est simulé via le CDP
        // Input.dispatchTouchEvent (tracerAuDoigt, signature.spec.ts), une
        // commande spécifique à Chromium — WebKit/Firefox n'exposent pas
        // newCDPSession().
        ...devices["Pixel 7"]
      }
    },
    {
      // Brouillon hors connexion sous WebKit (moteur de Safari sur
      // iPhone) : IndexedDB y a ses propres limites (un Blob n'y est pas
      // toujours accepté, d'où les photos gardées en ArrayBuffer) et ses
      // propres délais (courses révélées le 2026-12-13). Les tests qui
      // signent au doigt (CDP, Chromium seulement) sont marqués @chromium
      // et exclus ici. Limite de Playwright sous WebKit : page.route() ne
      // voit pas le contenu d'un fichier envoyé en multipart, et
      // l'interception d'une navigation y passe avant le service worker.
      name: "harnais-webkit",
      testMatch: /brouillon[\w-]*\.spec\.ts/,
      grepInvert: /@chromium/,
      use: { baseURL: "http://localhost:5174", ...devices["iPhone 14"] }
    },
    {
      name: "build-chromium",
      testMatch: BUILD,
      use: { baseURL: "http://localhost:5175", ...devices["Pixel 7"] }
    },
    {
      name: "build-webkit",
      testMatch: BUILD,
      use: { baseURL: "http://localhost:5175", ...devices["iPhone 14"] }
    }
  ],
  webServer: [
    {
      command: "pnpm exec vite --port 5174 --strictPort",
      url: "http://localhost:5174/test-harness/signature.html",
      reuseExistingServer: !process.env["CI"],
      timeout: 30_000
    },
    {
      // Build dédié (dist-e2e, jamais dist : le build livré n'est jamais
      // touché par les tests), construit par vite.config.ts comme en
      // production ; servi avec le faux backend à la même origine
      // (vite.config.e2e.ts, test-harness/appli-construite/faux-backend.ts).
      command:
        "pnpm exec vite build --outDir dist-e2e --emptyOutDir && pnpm exec vite preview --config vite.config.e2e.ts --outDir dist-e2e --port 5175 --strictPort",
      url: "http://localhost:5175/mobile/",
      // API relative, comme en production (même origine). Sans cela, Vite
      // lit le .env.production du dépôt (adresse du backend de production,
      // prévue pour l'installeur desktop) : l'appli testée appellerait la
      // production. Une variable vide l'emporte sur les fichiers .env.
      env: { VITE_API_URL: "" },
      // Jamais réutilisé : un serveur déjà lancé servirait un build
      // périmé (vu le 2026-12-13 : tests passés sur un ancien sw.js).
      reuseExistingServer: false,
      timeout: 120_000
    }
  ]
});
