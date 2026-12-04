import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

// Dossier userData de TEST pour l'essai Electron (décision de Jimmy du
// 2026-12-04, 17 h 13). Lancé par scripts/test-e2e-desktop-electron-clean.mjs,
// Electron reçoit BRIKY_E2E_USER_DATA_DIR : un dossier vide, créé par le
// lanceur sous le dossier temporaire du système, que main/index.ts utilise
// à la place de %APPDATA%\Briky (base locale PowerSync, clé chiffrée,
// profil Chromium) et sous lequel il place aussi le dossier temporaire des
// .docx. Sans la variable, rien ne change.
//
// Fonction pure (aucun accès disque : le contenu du dossier est lu par
// l'appelant), testée dans dossier-test.test.ts. Le moindre doute lève une
// erreur : main/index.ts refuse alors de démarrer, avant toute fenêtre.

export const VARIABLE_DOSSIER_TEST = "BRIKY_E2E_USER_DATA_DIR";
export const PREFIXE_DOSSIER_TEST = "briky-e2e-";

export interface EntreeDossierTest {
  /** Valeur de BRIKY_E2E_USER_DATA_DIR (undefined : variable absente). */
  valeur: string | undefined;
  /** app.isPackaged. */
  isPackaged: boolean;
  /** os.tmpdir(). */
  dossierTemporaireSysteme: string;
  /**
   * userData par défaut (%APPDATA%\Briky), calculé par l'appelant comme
   * appData + nom de l'application, jamais par app.getPath("userData")
   * (qui créerait le dossier).
   */
  userDataParDefaut: string;
  /** Contenu du dossier (noms des entrées), null s'il n'existe pas. */
  contenuDossier: readonly string[] | null;
}

// Windows : chemins insensibles à la casse.
function normaliser(chemin: string): string {
  const absolu = resolve(chemin);
  return process.platform === "win32" ? absolu.toLowerCase() : absolu;
}

// `a` est `b`, ou l'un contient l'autre.
function memeOuImbrique(a: string, b: string): boolean {
  const dansB = (enfant: string, parent: string): boolean => {
    const chemin = relative(parent, enfant);
    return chemin === "" || (!chemin.startsWith("..") && !isAbsolute(chemin));
  };
  return dansB(a, b) || dansB(b, a);
}

/**
 * Dossier userData de test, ou null si la variable est absente. Lève une
 * erreur (démarrage refusé) dans tous les autres cas douteux :
 * 1. application packagée (un installeur n'accepte jamais la variable) ;
 * 2. chemin non absolu ;
 * 3. chemin qui n'est pas DIRECTEMENT sous le dossier temporaire du système
 *    (aucun segment « .. ») ;
 * 4. nom qui ne commence pas par « briky-e2e- » ;
 * 5. chemin égal au userData par défaut, contenu dans lui, ou qui le
 *    contient ;
 * 6. dossier absent ou non vide (le lanceur le crée vide).
 */
export function dossierUserDataDeTest(entree: EntreeDossierTest): string | null {
  const { valeur } = entree;
  if (valeur === undefined) {
    return null;
  }
  const refus = (raison: string): Error => new Error(`${VARIABLE_DOSSIER_TEST} refusée : ${raison}`);
  if (entree.isPackaged) {
    throw refus("application packagée.");
  }
  if (valeur === "" || !isAbsolute(valeur)) {
    throw refus("un chemin absolu est exigé.");
  }
  if (valeur.split(/[\\/]/).includes("..")) {
    throw refus("segment « .. » interdit.");
  }
  const dossier = resolve(valeur);
  if (normaliser(dirname(dossier)) !== normaliser(entree.dossierTemporaireSysteme)) {
    throw refus("le dossier doit être directement sous le dossier temporaire du système.");
  }
  if (!basename(dossier).startsWith(PREFIXE_DOSSIER_TEST)) {
    throw refus(`le nom du dossier doit commencer par « ${PREFIXE_DOSSIER_TEST} ».`);
  }
  if (memeOuImbrique(normaliser(dossier), normaliser(entree.userDataParDefaut))) {
    throw refus("le dossier touche le userData par défaut.");
  }
  if (entree.contenuDossier === null) {
    throw refus("dossier absent.");
  }
  if (entree.contenuDossier.length > 0) {
    throw refus("le dossier n'est pas vide.");
  }
  return dossier;
}
