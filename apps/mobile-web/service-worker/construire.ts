import { createHash } from "node:crypto";

// Remplit le modèle du service worker (sw-modele.js) au build : liste des
// fichiers de l'appli à garder et version. La version dépend de la liste
// (noms à empreinte) et du modèle : tout changement de l'appli ou du
// service worker donne un nouveau cache, l'ancien est effacé à
// l'activation.

const MARQUE_FICHIERS = "/*__FICHIERS__*/ []";
const MARQUE_VERSION = "__VERSION__";

// Jamais gardés : le service worker lui-même et la page (gardée à part,
// sous l'adresse de la portée, voir sw-modele.js).
const EXCLUS = new Set(["sw.js", "index.html"]);

export function fichiersAGarder(fichiers: readonly string[]): string[] {
  return [...new Set(fichiers)]
    .map((f) => f.replace(/\\/g, "/"))
    .filter((f) => !EXCLUS.has(f) && !f.endsWith(".map"))
    .sort();
}

export function construireServiceWorker(modele: string, fichiers: readonly string[]): string {
  if (!modele.includes(MARQUE_FICHIERS) || !modele.includes(MARQUE_VERSION)) {
    // Échec bruyant plutôt qu'un service worker qui ne garderait rien.
    throw new Error("sw-modele.js : marque __FICHIERS__ ou __VERSION__ introuvable.");
  }
  const liste = fichiersAGarder(fichiers);
  const version = createHash("sha256").update(modele).update(JSON.stringify(liste)).digest("hex").slice(0, 16);
  return modele.replace(MARQUE_FICHIERS, JSON.stringify(liste)).replaceAll(MARQUE_VERSION, version);
}
