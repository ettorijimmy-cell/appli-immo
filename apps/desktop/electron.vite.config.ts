import { resolve } from "path";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import type { Plugin } from "vite";

// Repli utilisable UNIQUEMENT en dev (voir garde-fou ci-dessous) — jamais
// silencieusement actif dans un build de production.
const DEFAULT_DEV_API_URL = "http://localhost:3000";
const CSP_PLACEHOLDER = "__CSP__";

// CSP différenciée dev/prod : en dev, le client HMR de Vite a besoin
// d'injecter des styles inline (jamais présent dans le build de
// production, donc sans impact sur la sécurité de l'app livrée). En prod,
// aucun relâchement — voir CLAUDE.md, Règles importantes.
//
// connect-src suit VITE_API_URL (même variable que
// src/renderer/src/lib/api-config.ts) — pas d'origine backend codée en
// dur, pour ne rien avoir à changer ici une fois le backend déployé sur
// Scaleway.
function cspPlugin(): Plugin {
  let isDev = false;
  let apiUrl = DEFAULT_DEV_API_URL;
  return {
    name: "appli-immo-csp",
    configResolved(config) {
      // Plus fiable que ctx.server dans transformIndexHtml, qui ne reflète
      // pas toujours correctement le mode dev sous electron-vite.
      isDev = config.command === "serve";
      const envApiUrl = config.env["VITE_API_URL"] as string | undefined;

      // Échec bruyant plutôt qu'un repli silencieux vers localhost:3000
      // dans un build livré — voir docs/error-log.md.
      if (!isDev && !envApiUrl) {
        throw new Error(
          "VITE_API_URL doit être défini pour un build de production (voir .env.example)."
        );
      }

      apiUrl = envApiUrl ?? DEFAULT_DEV_API_URL;
    },
    transformIndexHtml(html) {
      // img-src 'self' blob: — nécessaire aux vignettes photo de l'état des
      // lieux (2026-08-07) : le contenu vient de /documents/:id/contenu
      // (authentifié, jamais d'URL publique), converti en URL blob: en
      // mémoire par le renderer pour affichage inline. Sans cette
      // directive, default-src 'self' s'applique en repli et bloque le
      // rendu de <img src="blob:...">, silencieusement (pas d'exception
      // JS interceptable, juste une icône cassée) — voir docs/error-log.md,
      // [2026-07-26] CSP bloquait le login Electron, pour le précédent
      // connect-src qui a le même mécanisme de repli. Scope volontairement
      // minimal : blob: uniquement, jamais d'origine distante. Même
      // directive en dev et en prod — l'affichage des vignettes est une
      // fonctionnalité du produit, pas une commodité de développement.
      //
      // object-src 'self' blob: + frame-src 'self' blob: — même mécanisme,
      // pour l'aperçu inline des documents (PDF) dans DocumentApercuModal
      // (<embed src="blob:..." type="application/pdf">,
      // documents/DocumentApercuModal.tsx, 2026-08-24). object-src régit
      // <object>/<embed>/<applet> — sans directive explicite, default-src
      // 'self' s'applique en repli et bloque le chargement ("Loading plugin
      // data... violates... default-src"). frame-src s'est révélé
      // NÉCESSAIRE EN PLUS : le lecteur PDF intégré de Chromium (PDFium)
      // pour <embed type="application/pdf"> ne se contente pas de charger
      // un "plugin" au sens strict — en interne, il navigue une frame
      // dédiée (MimeHandlerView) vers l'URL de la ressource pour la rendre,
      // ce qui est gouverné par frame-src, pas object-src (constaté par le
      // test réel : object-src seul laissait encore l'erreur Electron
      // "Failed to load URL... ERR_BLOCKED_BY_CSP" — un échec de
      // NAVIGATION, distinct du rejet de ressource résolu par object-src).
      // Aucune balise <iframe> n'est utilisée dans notre propre code, mais
      // frame-src reste nécessaire pour cette navigation interne au
      // navigateur. Même contenu que img-src ci-dessus (blob authentifié
      // généré en mémoire par le renderer depuis /documents/:id/contenu,
      // jamais une origine distante) : scope minimal identique, blob:
      // uniquement. N'affaiblit rien d'autre — script-src reste 'self'
      // strict (jamais blob: ni unsafe-inline/unsafe-eval, la protection
      // qui compte contre l'injection de code), connect-src reste scopé à
      // l'API applicative.
      const csp = isDev
        ? `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; object-src 'self' blob:; frame-src 'self' blob:; connect-src 'self' ${apiUrl}`
        : `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; object-src 'self' blob:; frame-src 'self' blob:; connect-src 'self' ${apiUrl}`;
      // Recherche d'un placeholder littéral, pas une regex sur la balise :
      // insensible à toute mise en forme HTML environnante. Échec bruyant
      // si absent plutôt qu'un remplacement silencieusement ignoré (cause
      // du bug précédent — voir docs/error-log.md).
      if (!html.includes(CSP_PLACEHOLDER)) {
        throw new Error(
          `${CSP_PLACEHOLDER} introuvable dans index.html : la CSP ne serait pas appliquée.`
        );
      }
      return html.replaceAll(CSP_PLACEHOLDER, csp);
    }
  };
}

export default defineConfig({
  // Une seule entrée (src/main/index.ts, mode « lib » par défaut
  // d'electron-vite : format cjs, "electron" et modules Node externes).
  // L'entrée séparée du worker PowerSync et la liste externe écrite à la
  // main ont été retirées avec PowerSync (2026-12-12, voir
  // docs/integrations.md, « PowerSync — retiré »).
  main: {
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    // Lit le .env à la racine du monorepo (un seul fichier .env pour tout
    // le projet, voir .env.example) plutôt que d'en exiger un séparé ici.
    envDir: resolve("../.."),
    resolve: {
      alias: {
        "@renderer": resolve("src/renderer/src")
      }
    },
    plugins: [react(), cspPlugin()]
  }
});
