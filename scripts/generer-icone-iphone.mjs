// Génère les icônes de l'appli mobile depuis le logo de l'application
// desktop Briky : apps/desktop/build/icon.ico (icône de l'installeur et de
// la fenêtre, electron-builder.yml), sa plus grande image (256 × 256).
//
//   apps/mobile-web/public/apple-touch-icon.png  180 × 180, opaque, fond blanc
//   apps/mobile-web/public/icone-192.png         192 × 192, fond transparent
//                                                (icône du manifeste et de l'onglet)
//
// Aucune dépendance ajoutée : l'.ico est lu ici (ses images sont des PNG),
// le redimensionnement passe par le Chromium de Playwright, déjà installé
// pour les tests de apps/mobile-web.
//
// Pourquoi un PNG pour l'iPhone : il n'utilise pas les icônes du manifeste
// pour l'écran d'accueil ; il lit <link rel="apple-touch-icon">.
// Pourquoi opaque : iOS arrondit lui-même les coins ; une icône aux coins
// transparents y apparaîtrait avec des coins noirs. Fond blanc : le logo
// (B vert, mur bleu nuit, maison blanche) est dessiné pour un fond clair ;
// sa maison blanche se fond dans le blanc comme dans l'installeur.
// Marge : le logo occupe 160 px sur 180, pour rester hors des coins arrondis.
//
// Usage (racine du dépôt) : node scripts/generer-icone-iphone.mjs
// À relancer à chaque changement du logo (apps/desktop/build/icon.ico).
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const racine = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dossierPublic = resolve(racine, "apps/mobile-web/public");
const cheminLogo = resolve(racine, "apps/desktop/build/icon.ico");

/** Plus grande image PNG contenue dans un fichier .ico. */
function plusGrandeImageIco(ico) {
  if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) throw new Error(`${cheminLogo} n'est pas un .ico`);
  let meilleure = null;
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const entree = 6 + 16 * i;
    const largeur = ico[entree] || 256;
    const taille = ico.readUInt32LE(entree + 8);
    const debut = ico.readUInt32LE(entree + 12);
    const image = ico.subarray(debut, debut + taille);
    const estPng = image.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (estPng && (!meilleure || largeur > meilleure.largeur)) meilleure = { largeur, image };
  }
  if (!meilleure) throw new Error(`${cheminLogo} : aucune image PNG`);
  return meilleure;
}

const logo = plusGrandeImageIco(readFileSync(cheminLogo));
console.log(`Logo : ${cheminLogo}, image de ${logo.largeur} × ${logo.largeur}`);
const logoDataUrl = `data:image/png;base64,${logo.image.toString("base64")}`;

const ICONES = [
  { fichier: "apple-touch-icon.png", taille: 180, logo: 160, fond: "#ffffff" },
  { fichier: "icone-192.png", taille: 192, logo: 192, fond: null }
];

const require = createRequire(resolve(racine, "apps/mobile-web/package.json"));
const { chromium } = require("@playwright/test");

const navigateur = await chromium.launch();
try {
  for (const icone of ICONES) {
    const page = await navigateur.newPage({
      viewport: { width: icone.taille, height: icone.taille },
      deviceScaleFactor: 1
    });
    await page.setContent(`<!DOCTYPE html><html><head><style>
      html, body { margin: 0; padding: 0; background: ${icone.fond ?? "transparent"}; }
      body { width: ${icone.taille}px; height: ${icone.taille}px; display: flex; align-items: center; justify-content: center; }
      img { display: block; width: ${icone.logo}px; height: ${icone.logo}px; }
    </style></head><body><img src="${logoDataUrl}" alt=""></body></html>`);
    await page.locator("img").evaluate((img) => (img.complete ? null : new Promise((ok) => (img.onload = ok))));
    const png = await page.screenshot({
      type: "png",
      omitBackground: icone.fond === null,
      clip: { x: 0, y: 0, width: icone.taille, height: icone.taille }
    });
    const sortie = resolve(dossierPublic, icone.fichier);
    writeFileSync(sortie, png);
    console.log(`Écrit : ${sortie} (${png.length} octets, ${icone.taille} × ${icone.taille})`);
    await page.close();
  }
} finally {
  await navigateur.close();
}
