import { defineConfig, mergeConfig, type Plugin } from "vite";
import { fauxBackend } from "./test-harness/appli-construite/faux-backend";
import configuration from "./vite.config";

// Serveur `vite preview` des tests de l'appli construite SEULEMENT
// (playwright.config.ts) : le build reste celui de vite.config.ts, comme
// en production ; ce serveur ajoute le faux backend à la même origine
// (test-harness/appli-construite/faux-backend.ts, et pourquoi).
const fauxBackendE2e: Plugin = {
  name: "appli-immo-mobile-faux-backend-e2e",
  configurePreviewServer(serveur) {
    serveur.middlewares.use((req, res, suite) => {
      fauxBackend(req, res, suite).catch((erreur: unknown) => {
        res.statusCode = 500;
        res.end(String(erreur));
      });
    });
  }
};

export default defineConfig((env) => mergeConfig(configuration(env), { plugins: [fauxBackendE2e] }));
