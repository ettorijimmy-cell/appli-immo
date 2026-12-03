// Lance les tests d'interface du desktop (apps/desktop/e2e, Playwright sur le
// renderer servi par Vite, backend réel) contre un Postgres jetable
// (docker-compose.e2e.yml, port 5434, base appli_immo_e2e), jamais contre
// la base de dev (5433) ni la production. Modèle :
// scripts/test-integration-clean.mjs (down -v avant ET après, dans un
// finally). Utilisé tel quel en local (`pnpm test:e2e:desktop:clean`) et
// en CI (job e2e-desktop de .github/workflows/ci.yml).
//
// Electron n'est JAMAIS lancé : le renderer tourne dans Chromium
// (Playwright), window.api est simulé (apps/desktop/e2e/api-electron-simulee.ts).
// %APPDATA%\Briky (clé et base locale PowerSync) n'est donc jamais ouvert.
//
// Compte de test : email et mot de passe aléatoires, générés à chaque
// lancement. Le mot de passe n'est jamais écrit sur disque ni affiché :
// transmis à `seed:user` par son entrée standard, puis à Playwright par une
// variable d'environnement du seul processus enfant.
//
// Arguments supplémentaires transmis à `playwright test` (ex. --grep).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DATABASE_URL_E2E, verifierCibleE2e } from "../apps/desktop/e2e/cible-e2e.mjs";
import { refusHoraireE2e } from "../apps/desktop/e2e/garde-fou-horaire-e2e.mjs";

// Garde-fou horaire, AVANT toute commande : pas de lancement de 00:55 à
// 01:10, de 02:55 à 03:10 ni de 03:55 à 04:10 (heure locale, UTC en CI), à
// cause des jobs @Cron de 1 h, 3 h et 4 h du backend (voir
// apps/desktop/e2e/garde-fou-horaire-e2e.mjs).
const refusHoraire = refusHoraireE2e(new Date());
if (refusHoraire) {
  console.error(refusHoraire);
  process.exit(1);
}

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const composeFile = join(rootDir, "docker-compose.e2e.yml");
const dossierDesktop = join(rootDir, "apps", "desktop");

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

function executer(commande, args, { cwd = rootDir, env = envEtapes, shell = true } = {}) {
  // Affiche la commande et ses arguments, jamais l'environnement.
  console.log(`$ ${commande} ${args.join(" ")}`);
  const resultat = spawnSync(commande, args, { cwd, env, stdio: "inherit", shell });
  if (resultat.error) {
    throw resultat.error;
  }
  return resultat.status ?? 1;
}

// Email en argument (il n'est pas secret), mot de passe SEUL sur l'entrée
// standard : seed-user.ts pose deux questions avec readline et, sur une
// entrée non interactive, la seconde ligne arrive avant la seconde question
// et se perd — le script sortait alors en code 0 sans rien créer (constaté
// au premier essai). La confirmation est donc exigée, pas seulement le code
// de sortie. La sortie est relue puis réaffichée : elle ne contient que
// l'invite et l'email.
function creerCompteDeTest(email, motDePasse) {
  const args = ["--filter", "backend", "seed:user", `--email=${email}`];
  console.log(`$ pnpm ${args.join(" ")}  (mot de passe sur l'entrée standard)`);
  const resultat = spawnSync("pnpm", args, {
    cwd: rootDir,
    env: envEtapes,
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

function exigerSucces(code, etape) {
  if (code !== 0) {
    throw new Error(`${etape} : échec (code ${code}).`);
  }
}

function arreterConteneur() {
  executer("docker", ["compose", "-f", composeFile, "down", "-v"]);
}

const dossierEtat = mkdtempSync(join(tmpdir(), "appli-immo-e2e-"));
let codeSortieTests;
try {
  arreterConteneur();

  // Build du backend et de ses dépendances (core, db) : le backend de test
  // tourne depuis apps/backend/dist, le renderer importe core/dist.
  exigerSucces(executer("pnpm", ["turbo", "run", "build", "--filter=backend..."]), "Build du backend");

  exigerSucces(executer("docker", ["compose", "-f", composeFile, "up", "-d", "--wait"]), "docker compose up");
  exigerSucces(executer("pnpm", ["--filter", "db", "db:migrate"]), "Migrations Drizzle");
  exigerSucces(executer("pnpm", ["seed:inventaire-meuble"]), "Seed inventaire meublé");
  // Le tableau de bord appelle plusieurs routes d'alertes en parallèle :
  // même raison que pour l'intégration (premier accès concurrent).
  exigerSucces(executer("pnpm", ["seed:parametres-alertes"]), "Seed paramètres d'alertes");

  const email = `e2e-${randomBytes(6).toString("hex")}@exemple.test`;
  const motDePasse = randomBytes(24).toString("base64url");
  creerCompteDeTest(email, motDePasse);

  // Playwright est lancé directement par node, SANS shell : les arguments
  // supplémentaires arrivent intacts (`--grep "Remise des clés"` restait
  // découpé en deux arguments par `pnpm … test:e2e` sous shell: true, et
  // lançait d'autres tests).
  const cliPlaywright = createRequire(join(dossierDesktop, "package.json")).resolve("@playwright/test/cli");
  codeSortieTests = executer(process.execPath, [cliPlaywright, "test", ...process.argv.slice(2)], {
    cwd: dossierDesktop,
    env: { ...envEtapes, E2E_EMAIL: email, E2E_MOT_DE_PASSE: motDePasse, E2E_DOSSIER_ETAT: dossierEtat },
    shell: false
  });
} finally {
  arreterConteneur();
  // Jeton de session (storageState), documents et sauvegardes du backend de
  // test : tout vit dans ce dossier temporaire, supprimé ici.
  rmSync(dossierEtat, { recursive: true, force: true });
}

process.exit(codeSortieTests);
