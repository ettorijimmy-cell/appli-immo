import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { _electron as electron, expect, test, type ElectronApplication } from "@playwright/test";
import { CLE_JETON, compteDeTest, URL_BACKEND_E2E } from "../e2e/environnement";

// Essai Electron (décision de Jimmy du 2026-12-04, 17 h 13) : test de fumée
// de la VRAIE application (processus principal, preload, renderer buildé
// chargé en file://), contre le backend réel et le Postgres jetable, avec un
// userData de test (BRIKY_E2E_USER_DATA_DIR, src/main/dossier-test.ts). À
// lancer par `pnpm test:e2e:desktop:electron:clean`, jamais directement.
// Aucun .docx n'est ouvert (Word se lancerait).

function lire(nom: string): string {
  const valeur = process.env[nom];
  if (!valeur) {
    throw new Error(`${nom} absente : lancer par « pnpm test:e2e:desktop:electron:clean », jamais directement.`);
  }
  return valeur;
}

// Lignes du processus principal (stdout et stderr d'Electron) tolérées.
// Toute autre ligne qui ressemble à une erreur fait échouer le test : la
// liste est explicite, jamais « toute erreur PowerSync ».
const LIGNE_ECHEC_POWERSYNC = "[PowerSync]: Sync error [TypeError: fetch failed] {";
const LIGNES_PRINCIPAL_TOLEREES: RegExp[] = [
  // Sonde écrite par le test lui-même (contrôle de la lecture de la sortie).
  /^\[e2e\] sonde de la sortie du processus principal$/,
  // Échec ATTENDU de la synchronisation PowerSync : le backend de test émet
  // un jeton vers http://127.0.0.1:9 (serveur-backend-e2e.ts), port que
  // fetch refuse (« bad port »). Le SDK journalise l'erreur et réessaie en
  // arrière-plan, sans bloquer l'application (constaté le 2026-12-04).
  /^\[PowerSync\]: Sync error \[TypeError: fetch failed\] \{$/,
  /^\s+\[cause\]: Error: bad port$/,
  /^\s+at makeNetworkError \(node:internal\/deps\/undici\/undici:\d+:\d+\)$/
];

// Erreurs console du renderer tolérées : même règle.
const ERREURS_RENDERER_TOLEREES: RegExp[] = [];

// Codes couleur ANSI (ESC [ … m), construits sans caractère de contrôle
// littéral dans l'expression.
const CODES_COULEUR_ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function ressembleAUneErreur(ligne: string): boolean {
  return /error|erreur|échec|failed|exception|uncaught/i.test(ligne);
}

// Instantané de %APPDATA%\Briky, en LECTURE SEULE (readdir et stat
// seulement) : chemin relatif, type, taille et date de modification de
// chaque entrée. « absent » si le dossier n'existe pas.
function instantane(dossier: string): string[] {
  if (!existsSync(dossier)) {
    return ["absent"];
  }
  const lignes: string[] = [];
  const parcourir = (courant: string): void => {
    for (const entree of readdirSync(courant, { withFileTypes: true })) {
      const chemin = join(courant, entree.name);
      const infos = statSync(chemin);
      const type = entree.isDirectory() ? "d" : "f";
      lignes.push(`${type} ${relative(dossier, chemin)} ${infos.size} ${infos.mtimeMs}`);
      if (entree.isDirectory()) {
        parcourir(chemin);
      }
    }
  };
  parcourir(dossier);
  return lignes.sort();
}

test("essai Electron : userData de test, vrai preload, connexion, Finances, PowerSync en échec sans blocage, %APPDATA%\\Briky intact", async () => {
  const dossierTest = lire("BRIKY_E2E_USER_DATA_DIR");
  const dossierBuild = lire("E2E_ELECTRON_BUILD");
  const appdataBriky = join(lire("APPDATA"), "Briky");
  const { email, motDePasse } = compteDeTest();

  const avant = instantane(appdataBriky);
  expect(readdirSync(dossierTest), "dossier de test vide au départ").toEqual([]);

  // Environnement d'Electron : celui du lanceur, sans le mot de passe du
  // compte de test ni la base (inutiles au desktop), avec le dossier de test.
  const env: Record<string, string> = {};
  for (const [cle, valeur] of Object.entries(process.env)) {
    if (valeur !== undefined && !["E2E_MOT_DE_PASSE", "DATABASE_URL", "ELECTRON_RENDERER_URL"].includes(cle)) {
      env[cle] = valeur;
    }
  }
  env["BRIKY_E2E_USER_DATA_DIR"] = dossierTest;

  const lignesPrincipal: string[] = [];
  const erreursRenderer: string[] = [];
  const requetesBloquees: string[] = [];
  let application: ElectronApplication | null = null;
  try {
    application = await electron.launch({ args: [join(dossierBuild, "main", "index.js")], env });
    // Sortie du processus principal (stdout et stderr) : lue seulement à
    // partir d'ici. Ce qu'il écrit pendant le lancement lui-même n'arrive
    // pas jusqu'au test (constaté) ; le démarrage est contrôlé par ses
    // effets (chemins, fichiers créés). La sonde ci-dessous prouve que la
    // lecture fonctionne pour la suite.
    const processus = application.process();
    for (const flux of [processus.stdout, processus.stderr]) {
      // Une ligne peut arriver en plusieurs morceaux : seules les lignes
      // complètes sont gardées, sans \r ni codes couleur ANSI (Node colore
      // en gris les lignes de pile, constaté).
      let reste = "";
      flux?.on("data", (morceau: Buffer) => {
        const lignes = (reste + morceau.toString("utf8")).split("\n");
        reste = lignes.pop() ?? "";
        lignesPrincipal.push(
          ...lignes
            .map((ligne) => ligne.replace(CODES_COULEUR_ANSI, "").replace(/\r$/, ""))
            .filter((ligne) => ligne.trim() !== "")
        );
      });
    }
    await application.evaluate(() => console.error("[e2e] sonde de la sortie du processus principal"));
    await expect.poll(() => lignesPrincipal).toContain("[e2e] sonde de la sortie du processus principal");

    // 1. Chemins : userData et temp dans le dossier de test.
    const chemins = await application.evaluate(({ app }) => ({
      userData: app.getPath("userData"),
      temp: app.getPath("temp"),
      derives: [app.getPath("sessionData"), app.getPath("logs"), app.getPath("crashDumps")],
      isPackaged: app.isPackaged
    }));
    expect(chemins.isPackaged).toBe(false);
    expect(chemins.userData).toBe(dossierTest);
    expect(chemins.temp).toBe(join(dossierTest, "temp"));
    // Chemins dérivés de userData (profil, journaux, rapports de plantage) :
    // tous sous le dossier de test.
    for (const chemin of chemins.derives) {
      expect(chemin === dossierTest || chemin.startsWith(`${dossierTest}\\`), chemin).toBe(true);
    }

    const fenetre = await application.firstWindow();
    fenetre.on("console", (message) => {
      if (message.type() === "error") {
        erreursRenderer.push(message.text());
      }
    });
    fenetre.on("pageerror", (erreur) => erreursRenderer.push(`pageerror : ${erreur.message}`));
    // Seuls le renderer buildé (file://) et le backend de test sont
    // joignables depuis la fenêtre ; toute autre requête est bloquée et fait
    // échouer le test.
    await fenetre.context().route("**/*", async (route) => {
      const url = route.request().url();
      if (url.startsWith("file://") || url.startsWith(`${URL_BACKEND_E2E}/`) || url.startsWith("devtools://")) {
        await route.continue();
        return;
      }
      requetesBloquees.push(url);
      await route.abort("blockedbyclient");
    });

    // 2. Renderer buildé et VRAI preload (pas la simulation des parcours).
    expect(fenetre.url()).toMatch(/^file:\/\//);
    const pont = await fenetre.evaluate(() => {
      const fenetreApp = window as unknown as {
        api?: { powersync?: { connect?: unknown } };
        __appelsApiElectron?: unknown;
      };
      return {
        connect: typeof fenetreApp.api?.powersync?.connect,
        simulation: fenetreApp.__appelsApiElectron !== undefined
      };
    });
    expect(pont).toEqual({ connect: "function", simulation: false });

    // 3. Connexion par l'écran.
    await fenetre.getByLabel("Email").fill(email);
    await fenetre.getByLabel("Mot de passe").fill(motDePasse);
    await fenetre.getByRole("button", { name: "Se connecter" }).click();
    await expect(fenetre.getByRole("heading", { level: 1, name: "Tableau de bord" })).toBeVisible();
    expect(await fenetre.evaluate((cle) => localStorage.getItem(cle), CLE_JETON)).not.toBeNull();

    // 4. PowerSync : la connexion vise une adresse injoignable ; la base
    // locale chiffrée et sa clé sont créées dans le dossier de test.
    await expect
      .poll(() => ["powersync-key.enc", "powersync.db"].filter((nom) => existsSync(join(dossierTest, nom))), {
        timeout: 30_000
      })
      .toEqual(["powersync-key.enc", "powersync.db"]);
    // La synchronisation a été tentée par le vrai processus principal, et
    // elle échoue (adresse injoignable).
    await expect.poll(() => lignesPrincipal, { timeout: 30_000 }).toContain(LIGNE_ECHEC_POWERSYNC);

    // 5. L'application reste utilisable : Finances (onglet Comptabilité par
    // défaut), puis la liste des paiements (Transactions).
    const sidebar = fenetre.getByRole("navigation", { name: "Navigation principale" });
    await sidebar.getByRole("link", { name: "Finances" }).click();
    await expect(fenetre.getByRole("heading", { level: 1, name: "Comptabilité" })).toBeVisible();
    await fenetre.getByRole("button", { name: "Transactions", exact: true }).click();
    await expect(fenetre.getByRole("heading", { level: 1, name: "Finances" })).toBeVisible();

    // 6. Déconnexion, puis fermeture propre.
    await fenetre.getByRole("button", { name: "Se déconnecter" }).click();
    await expect(fenetre.getByRole("button", { name: "Se connecter" })).toBeVisible();
    await application.close();
    application = null;
    expect(processus.exitCode, "code de sortie d'Electron").toBe(0);
  } finally {
    if (application !== null) {
      await application.close();
    }
  }

  // 7. %APPDATA%\Briky intact (lecture seule).
  expect(instantane(appdataBriky), "%APPDATA%\\Briky modifié pendant l'essai").toEqual(avant);

  expect(requetesBloquees, "requêtes hors renderer et backend de test").toEqual([]);
  const erreursPrincipal = lignesPrincipal.filter(
    (ligne) => ressembleAUneErreur(ligne) && !LIGNES_PRINCIPAL_TOLEREES.some((motif) => motif.test(ligne))
  );
  expect(erreursPrincipal, "lignes d'erreur du processus principal non listées").toEqual([]);
  const erreursNonListees = erreursRenderer.filter(
    (erreur) => !ERREURS_RENDERER_TOLEREES.some((motif) => motif.test(erreur))
  );
  expect(erreursNonListees, "erreurs console du renderer non listées").toEqual([]);
});
