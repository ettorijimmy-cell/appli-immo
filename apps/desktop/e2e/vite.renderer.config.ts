import { resolve } from "node:path";
import { defineConfig } from "vite";
import electronViteConfig from "../electron.vite.config";
import { PORT_RENDERER_E2E } from "./cible-e2e.mjs";

// Renderer SEUL, servi par Vite pour les tests d'interface. Jamais
// `electron-vite dev --rendererOnly` : malgré son nom, cette commande lance
// quand même Electron (node_modules/electron-vite, startElectron appelé
// sans condition), qui ouvrirait %APPDATA%\Briky.
//
// Reprend telle quelle la section renderer de electron.vite.config.ts
// (alias, plugin React, CSP de dev dont connect-src suit VITE_API_URL) :
// aucune configuration dupliquée. Lancé depuis apps/desktop (les chemins de
// electron.vite.config.ts sont relatifs au dossier courant).
const renderer = electronViteConfig.renderer;
if (!renderer || typeof renderer === "function") {
  throw new Error("electron.vite.config.ts : section renderer introuvable.");
}

export default defineConfig({
  ...renderer,
  // Mode explicite : jamais le .env.production (URL du backend de
  // production) ; VITE_API_URL vient de playwright.config.ts.
  mode: "development",
  root: resolve(__dirname, "../src/renderer"),
  server: { port: PORT_RENDERER_E2E, strictPort: true, host: "localhost" }
});
