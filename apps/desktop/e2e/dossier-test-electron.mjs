// Garde-fou de la SEULE suppression faite par le lanceur de l'essai
// Electron (scripts/test-e2e-desktop-electron-clean.mjs ; décision de Jimmy
// du 2026-12-04, 17 h 13) : le dossier userData de test, créé par le
// lanceur, n'est supprimé qu'après cette revérification de son chemin.
// Mêmes règles de chemin que src/main/dossier-test.ts (côté Electron).
// Fonction pure : le lanceur vérifie en plus, sur le disque, que c'est un
// vrai dossier (pas un lien).
import { basename, dirname, isAbsolute, resolve } from "node:path";

export const PREFIXE_DOSSIER_TEST_ELECTRON = "briky-e2e-";

function normaliser(chemin) {
  const absolu = resolve(chemin);
  return process.platform === "win32" ? absolu.toLowerCase() : absolu;
}

/**
 * Raison du refus de supprimer `chemin`, ou null si la suppression est
 * permise : chemin absolu, sans « .. », directement sous le dossier
 * temporaire du système, nom commençant par « briky-e2e- ».
 * @param {string} chemin
 * @param {string} dossierTemporaireSysteme os.tmpdir()
 * @returns {string | null}
 */
export function refusSuppressionDossierTest(chemin, dossierTemporaireSysteme) {
  if (!chemin || !isAbsolute(chemin)) {
    return "un chemin absolu est exigé.";
  }
  if (chemin.split(/[\\/]/).includes("..")) {
    return "segment « .. » interdit.";
  }
  if (normaliser(dirname(resolve(chemin))) !== normaliser(dossierTemporaireSysteme)) {
    return "le dossier doit être directement sous le dossier temporaire du système.";
  }
  if (!basename(resolve(chemin)).startsWith(PREFIXE_DOSSIER_TEST_ELECTRON)) {
    return `le nom du dossier doit commencer par « ${PREFIXE_DOSSIER_TEST_ELECTRON} ».`;
  }
  return null;
}
