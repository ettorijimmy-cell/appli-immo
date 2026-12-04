// Lanceur commun des tests d'interface du desktop, contre un Postgres
// jetable (docker-compose.e2e.yml, port 5434, base appli_immo_e2e), jamais
// contre la base de dev (5433) ni la production. Modèle :
// scripts/test-integration-clean.mjs (down -v avant ET après, dans un
// finally). Deux points d'entrée :
// - scripts/test-e2e-desktop-clean.mjs : parcours dans Chromium (renderer
//   servi par Vite, window.api simulé), en local et en CI ;
// - scripts/test-e2e-desktop-electron-clean.mjs : essai Electron (vraie
//   application buildée, userData de test), local Windows seulement.
//
// Compte de test : email et mot de passe aléatoires, générés à chaque
// lancement. Le mot de passe n'est jamais écrit sur disque ni affiché :
// transmis à `seed:user` par son entrée standard, puis à Playwright par une
// variable d'environnement du seul processus enfant.
//
// Arguments supplémentaires transmis à `playwright test` (ex. --grep).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DATABASE_URL_E2E, PORT_BACKEND_E2E, verifierCibleE2e } from "../apps/desktop/e2e/cible-e2e.mjs";
import {
  PREFIXE_DOSSIER_TEST_ELECTRON,
  refusSuppressionDossierTest
} from "../apps/desktop/e2e/dossier-test-electron.mjs";
import { refusHoraireE2e } from "../apps/desktop/e2e/garde-fou-horaire-e2e.mjs";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const composeFile = join(rootDir, "docker-compose.e2e.yml");
const dossierDesktop = join(rootDir, "apps", "desktop");

// Build de l'essai Electron : dossier dédié (jamais out/, le build de
// `pnpm start` / de l'installeur), ignoré par git.
export const DOSSIER_BUILD_ELECTRON_E2E = join(dossierDesktop, "build-e2e-electron");
const URL_BACKEND_E2E = `http://localhost:${PORT_BACKEND_E2E}`;

function executer(commande, args, { cwd = rootDir, env, shell = true } = {}) {
  // Environnement TOUJOURS explicite : sans DATABASE_URL, les migrations,
  // seeds et le backend se replieraient sur la base de dev (5433).
  if (!env) {
    throw new Error(`executer(${commande}) : environnement absent, refus.`);
  }
  // Affiche la commande et ses arguments, jamais l'environnement.
  console.log(`$ ${commande} ${args.join(" ")}`);
  const resultat = spawnSync(commande, args, { cwd, env, stdio: "inherit", shell });
  if (resultat.error) {
    throw resultat.error;
  }
  return resultat.status ?? 1;
}

function exigerSucces(code, etape) {
  if (code !== 0) {
    throw new Error(`${etape} : échec (code ${code}).`);
  }
}

// Email en argument (il n'est pas secret), mot de passe SEUL sur l'entrée
// standard : seed-user.ts pose deux questions avec readline et, sur une
// entrée non interactive, la seconde ligne arrive avant la seconde question
// et se perd — le script sortait alors en code 0 sans rien créer (constaté
// au premier essai). La confirmation est donc exigée, pas seulement le code
// de sortie. La sortie est relue puis réaffichée : elle ne contient que
// l'invite et l'email.
function creerCompteDeTest(email, motDePasse, env) {
  const args = ["--filter", "backend", "seed:user", `--email=${email}`];
  console.log(`$ pnpm ${args.join(" ")}  (mot de passe sur l'entrée standard)`);
  const resultat = spawnSync("pnpm", args, {
    cwd: rootDir,
    env,
    shell: true,
    input: `${motDePasse}\n`,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "inherit"]
  });
  if (resultat.error) {
    throw resultat.error;
  }
  const sortie = resultat.stdout ?? "";
  process.stdout.write(sortie);
  if (resultat.status !== 0 || !sortie.includes(`Utilisateur ${email} créé.`)) {
    throw new Error(`Création du compte de test : échec (code ${resultat.status}, confirmation absente).`);
  }
}

// URL du backend de PRODUCTION lue dans .env.production (versionné), pour
// vérifier qu'elle n'est jamais dans le build de l'essai Electron. Jamais
// affichée.
function urlBackendProduction() {
  try {
    const ligne = readFileSync(join(rootDir, ".env.production"), "utf8")
      .split(/\r?\n/)
      .find((l) => l.startsWith("VITE_API_URL="));
    return ligne ? ligne.slice("VITE_API_URL=".length).trim() : null;
  } catch {
    return null;
  }
}

function lireFichiersTexte(dossier) {
  const contenus = [];
  for (const entree of readdirSync(dossier, { withFileTypes: true })) {
    const chemin = join(dossier, entree.name);
    if (entree.isDirectory()) {
      contenus.push(...lireFichiersTexte(chemin));
    } else if (/\.(js|html)$/.test(entree.name)) {
      contenus.push(readFileSync(chemin, "utf8"));
    }
  }
  return contenus;
}

// Build de l'application Electron pour l'essai : mode « e2e » (ni .env.production
// ni .env.development lus), VITE_API_URL du backend de test imposée par
// l'environnement (priorité sur tout fichier .env), puis vérification du
// renderer construit : l'URL du backend de test y est, celle de la
// production n'y est pas. Refus de lancer quoi que ce soit sinon.
function construireElectronE2e(env) {
  exigerSucces(
    executer("pnpm", ["exec", "electron-vite", "build", "--mode", "e2e", "--outDir", "build-e2e-electron"], {
      cwd: dossierDesktop,
      env: { ...env, VITE_API_URL: URL_BACKEND_E2E }
    }),
    "Build Electron de l'essai"
  );
  const dossierRenderer = join(DOSSIER_BUILD_ELECTRON_E2E, "renderer");
  // CSP exacte : la fenêtre ne peut joindre que le backend de test, dès le
  // premier chargement (aucune autre origine dans connect-src).
  const html = readFileSync(join(dossierRenderer, "index.html"), "utf8");
  if (!html.includes(`connect-src 'self' ${URL_BACKEND_E2E}" />`)) {
    throw new Error(`Build Electron : la CSP n'est pas « connect-src 'self' ${URL_BACKEND_E2E} » : refus.`);
  }
  // Le code (fichiers .js) vise le backend de test, sans le repli de dev
  // (localhost:3000) ni l'URL de production.
  const code = lireFichiersTexte(join(dossierRenderer, "assets")).join("\n");
  if (!code.includes(URL_BACKEND_E2E)) {
    throw new Error(`Build Electron : ${URL_BACKEND_E2E} absente du code du renderer : refus.`);
  }
  if (code.includes("localhost:3000")) {
    throw new Error("Build Electron : le repli localhost:3000 est dans le code du renderer : refus.");
  }
  const production = urlBackendProduction();
  if (production && (code.includes(production) || html.includes(production))) {
    throw new Error("Build Electron : l'URL du backend de production est dans le renderer construit : refus.");
  }
}

// La SEULE suppression de l'essai Electron : le dossier de test créé par ce
// lanceur (chemin capturé à la création), après revérification du chemin
// et du fait que c'est un vrai dossier (pas un lien). Refus affiché sinon,
// rien n'est supprimé.
function supprimerDossierTest(chemin) {
  const refus = refusSuppressionDossierTest(chemin, tmpdir());
  if (refus) {
    console.error(`Dossier de test NON supprimé (${refus}) : ${chemin}`);
    return;
  }
  let infos;
  try {
    infos = lstatSync(chemin);
  } catch {
    return; // déjà absent
  }
  if (!infos.isDirectory() || infos.isSymbolicLink()) {
    console.error(`Dossier de test NON supprimé (pas un vrai dossier) : ${chemin}`);
    return;
  }
  // Aucun lien ni jonction dans l'arbre (libuv les signale comme liens) :
  // rien ne doit pouvoir mener la suppression hors du dossier.
  const lien = premierLien(chemin);
  if (lien !== null) {
    console.error(`Dossier de test NON supprimé (lien ou jonction : ${lien}) : ${chemin}`);
    return;
  }
  // Nouvelles tentatives : un Electron qui se ferme peut encore verrouiller
  // quelques fichiers un court instant.
  rmSync(chemin, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  console.log(`Dossier de test supprimé : ${chemin}`);
}

function premierLien(dossier) {
  for (const entree of readdirSync(dossier, { withFileTypes: true })) {
    const chemin = join(dossier, entree.name);
    const infos = lstatSync(chemin);
    if (infos.isSymbolicLink()) {
      return chemin;
    }
    if (infos.isDirectory()) {
      const dansSousDossier = premierLien(chemin);
      if (dansSousDossier !== null) {
        return dansSousDossier;
      }
    }
  }
  return null;
}

// Étape de nettoyage isolée : son échec est affiché et n'empêche jamais les
// suivantes (le dossier de test doit être supprimé même si l'arrêt du
// conteneur échoue).
function nettoyer(etape, action) {
  try {
    action();
  } catch (erreur) {
    console.error(`Nettoyage « ${etape} » : échec : ${erreur instanceof Error ? erreur.message : String(erreur)}`);
  }
}

/**
 * @param {{ electron: boolean, argsPlaywright: string[] }} options
 * @returns {number} code de sortie des tests
 */
export function lancerTestsE2eDesktop({ electron, argsPlaywright }) {
  // Garde-fou horaire, AVANT toute commande : pas de lancement de 00:55 à
  // 01:10, de 02:55 à 03:10 ni de 03:55 à 04:10 (heure locale, UTC en CI), à
  // cause des jobs @Cron de 1 h, 3 h et 4 h du backend (voir
  // apps/desktop/e2e/garde-fou-horaire-e2e.mjs).
  const refusHoraire = refusHoraireE2e(new Date());
  if (refusHoraire) {
    console.error(refusHoraire);
    return 1;
  }
  if (electron && process.platform !== "win32") {
    console.error("Essai Electron : local Windows seulement pour l'instant (décision du 2026-12-04).");
    return 1;
  }

  // Garde-fou, AVANT toute commande : la cible doit être le Postgres jetable
  // (localhost:5434, base *_e2e), et le fichier compose doit bien publier ce
  // port et cette base (une modification future de l'un sans l'autre est
  // refusée ici, pas découverte après coup).
  verifierCibleE2e(DATABASE_URL_E2E);
  const compose = readFileSync(composeFile, "utf8");
  if (!compose.includes('"5434:5432"') || !compose.includes("POSTGRES_DB: appli_immo_e2e")) {
    throw new Error("docker-compose.e2e.yml ne publie pas localhost:5434 / appli_immo_e2e : refus, aucune commande lancée.");
  }

  // Variables communes à toutes les étapes. GOTENBERG_URL vide : voir
  // scripts/test-integration-clean.mjs (une clé vide l'emporte sur un .env).
  const envEtapes = { ...process.env, DATABASE_URL: DATABASE_URL_E2E, GOTENBERG_URL: "" };
  const arreterConteneur = () => executer("docker", ["compose", "-f", composeFile, "down", "-v"], { env: envEtapes });

  const dossierEtat = mkdtempSync(join(tmpdir(), "appli-immo-e2e-"));
  let dossierUserData = null;
  let codeSortieTests;
  try {
    arreterConteneur();

    // Build du backend et de ses dépendances (core, db) : le backend de test
    // tourne depuis apps/backend/dist, le renderer importe core/dist.
    exigerSucces(executer("pnpm", ["turbo", "run", "build", "--filter=backend..."], { env: envEtapes }), "Build du backend");
    if (electron) {
      construireElectronE2e(envEtapes);
    }

    exigerSucces(
      executer("docker", ["compose", "-f", composeFile, "up", "-d", "--wait"], { env: envEtapes }),
      "docker compose up"
    );
    exigerSucces(executer("pnpm", ["--filter", "db", "db:migrate"], { env: envEtapes }), "Migrations Drizzle");
    exigerSucces(executer("pnpm", ["seed:inventaire-meuble"], { env: envEtapes }), "Seed inventaire meublé");
    // Le tableau de bord appelle plusieurs routes d'alertes en parallèle :
    // même raison que pour l'intégration (premier accès concurrent).
    exigerSucces(executer("pnpm", ["seed:parametres-alertes"], { env: envEtapes }), "Seed paramètres d'alertes");

    const email = `e2e-${randomBytes(6).toString("hex")}@exemple.test`;
    const motDePasse = randomBytes(24).toString("base64url");
    creerCompteDeTest(email, motDePasse, envEtapes);

    const envTests = { ...envEtapes, E2E_EMAIL: email, E2E_MOT_DE_PASSE: motDePasse, E2E_DOSSIER_ETAT: dossierEtat };
    const argsConfig = [];
    if (electron) {
      // Dossier userData de test : vide, directement sous le temp du
      // système, préfixe briky-e2e- (src/main/dossier-test.ts le revérifie
      // au démarrage d'Electron).
      dossierUserData = mkdtempSync(join(tmpdir(), PREFIXE_DOSSIER_TEST_ELECTRON));
      envTests.BRIKY_E2E_USER_DATA_DIR = dossierUserData;
      envTests.E2E_ELECTRON_BUILD = DOSSIER_BUILD_ELECTRON_E2E;
      argsConfig.push("--config", "playwright.electron.config.ts");
    }

    // Playwright est lancé directement par node, SANS shell : les arguments
    // supplémentaires arrivent intacts (`--grep "Remise des clés"` restait
    // découpé en deux arguments par `pnpm … test:e2e` sous shell: true, et
    // lançait d'autres tests).
    const cliPlaywright = createRequire(join(dossierDesktop, "package.json")).resolve("@playwright/test/cli");
    codeSortieTests = executer(process.execPath, [cliPlaywright, "test", ...argsConfig, ...argsPlaywright], {
      cwd: dossierDesktop,
      env: envTests,
      shell: false
    });
  } finally {
    nettoyer("arrêt du conteneur", arreterConteneur);
    // Jeton de session (storageState), documents et sauvegardes du backend
    // de test : tout vit dans ce dossier temporaire, supprimé ici.
    nettoyer("dossier d'état", () => rmSync(dossierEtat, { recursive: true, force: true }));
    if (dossierUserData !== null) {
      nettoyer("dossier userData de test", () => supprimerDossierTest(dossierUserData));
    }
  }
  return codeSortieTests;
}
