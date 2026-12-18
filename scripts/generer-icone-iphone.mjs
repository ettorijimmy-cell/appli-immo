// Génère apps/mobile-web/public/apple-touch-icon.png (180 × 180, opaque)
// à partir de apps/mobile-web/public/icone.svg — lot 6, défaut O1 de
// l'audit du 2026-12-14.
//
// Aucune dépendance ajoutée : le rendu passe par le Chromium de
// Playwright, déjà installé pour les tests de apps/mobile-web.
//
// Pourquoi un PNG : l'iPhone n'utilise pas l'icône SVG du manifeste pour
// l'écran d'accueil ; il lit <link rel="apple-touch-icon">, en PNG.
// Pourquoi opaque : iOS arrondit lui-même les coins ; une icône aux coins
// transparents y apparaîtrait avec des coins noirs. Le fond de la page est
// donc la couleur de fond de l'icône (#4338ca), qui remplit les coins
// arrondis du SVG.
//
// Usage (racine du dépôt) : node scripts/generer-icone-iphone.mjs
// À relancer à chaque changement de icone.svg (logo définitif).
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const racine = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dossierPublic = resolve(racine, "apps/mobile-web/public");
const svg = readFileSync(resolve(dossierPublic, "icone.svg"), "utf8");
const TAILLE = 180;
const FOND = "#4338ca";

const require = createRequire(resolve(racine, "apps/mobile-web/package.json"));
const { chromium } = require("@playwright/test");

const pageHtml = `<!DOCTYPE html><html><head><style>
  html, body { margin: 0; padding: 0; background: ${FOND}; }
  img { display: block; width: ${TAILLE}px; height: ${TAILLE}px; }
</style></head><body><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}" alt=""></body></html>`;

const navigateur = await chromium.launch();
try {
  const page = await navigateur.newPage({ viewport: { width: TAILLE, height: TAILLE }, deviceScaleFactor: 1 });
  await page.setContent(pageHtml);
  await page.locator("img").evaluate((img) => (img.complete ? null : new Promise((ok) => (img.onload = ok))));
  const png = await page.screenshot({ type: "png", omitBackground: false, clip: { x: 0, y: 0, width: TAILLE, height: TAILLE } });
  const sortie = resolve(dossierPublic, "apple-touch-icon.png");
  writeFileSync(sortie, png);
  console.log(`Écrit : ${sortie} (${png.length} octets, ${TAILLE} × ${TAILLE})`);
} finally {
  await navigateur.close();
}
