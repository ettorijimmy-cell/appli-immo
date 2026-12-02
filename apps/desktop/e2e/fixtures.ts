import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { expect, request as requestPlaywright, test as base, type APIRequestContext } from "@playwright/test";
import { MESSAGE_ECHEC_POWERSYNC_SIMULE, simulerApiElectron } from "./api-electron-simulee";
import { CLE_JETON, cheminEtatConnexion, URL_BACKEND_E2E, URL_RENDERER_E2E } from "./environnement";

// Erreur console émise par AuthContext.tsx (synchroniserPowerSync) quand
// window.api.powersync.connect rejette — attendue à chaque chargement d'une
// page connectée, puisque la simulation rejette toujours. C'est la SEULE
// erreur tolérée par défaut, et seulement avec le message de la simulation :
// une autre erreur PowerSync (ex. 500 sur /powersync/credentials) échoue.
const ERREUR_POWERSYNC_ATTENDUE = `Connexion PowerSync échouée (l'application reste utilisable) : Error: ${MESSAGE_ECHEC_POWERSYNC_SIMULE}`;

export interface ErreurConsoleAttendue {
  /** Texte exact (expression régulière) de la ligne console. */
  texte: RegExp;
  /** Adresse de la ressource ou du script à l'origine de la ligne. */
  url?: RegExp;
}

/**
 * Valeur à passer à `test.use({ erreursConsoleAttendues: … })`. Playwright
 * lit un tableau de deux éléments comme `[valeur, options]` (constaté : deux
 * erreurs attendues donnaient « erreursConsoleAttendues.some is not a
 * function ») : la liste est donc toujours enveloppée dans cette forme.
 */
export function erreursAttendues(...erreurs: ErreurConsoleAttendue[]): [ErreurConsoleAttendue[], { scope: "test" }] {
  return [erreurs, { scope: "test" }];
}

function estErreurPowerSyncAttendue(texte: string): boolean {
  return texte === ERREUR_POWERSYNC_ATTENDUE || texte.startsWith(`${ERREUR_POWERSYNC_ATTENDUE}\n`);
}

interface Options {
  /** Erreurs console propres à un test (ex. le 401 d'une connexion refusée), déclarées par test.use(). */
  erreursConsoleAttendues: ErreurConsoleAttendue[];
}

interface Fixtures {
  sansErreurConsole: void;
  /** Client de l'API du backend de test, authentifié avec le jeton du global setup. */
  api: APIRequestContext;
  /** Suffixe unique, pour que les données créées par un test ne se confondent avec aucune autre. */
  suffixe: string;
}

export const test = base.extend<Options & Fixtures>({
  erreursConsoleAttendues: [[], { option: true }],

  context: async ({ context }, use) => {
    await simulerApiElectron(context);
    // Seuls le renderer et le backend de test sont joignables : toute autre
    // requête (production, service externe) est bloquée et fait échouer le
    // test.
    const requetesBloquees: string[] = [];
    await context.route("**/*", async (route) => {
      const url = route.request().url();
      if (url.startsWith(`${URL_RENDERER_E2E}/`) || url.startsWith(`${URL_BACKEND_E2E}/`)) {
        await route.continue();
        return;
      }
      requetesBloquees.push(url);
      await route.abort("blockedbyclient");
    });
    await use(context);
    expect(requetesBloquees, "requêtes hors renderer et backend de test").toEqual([]);
  },

  // Sur le modèle de apps/mobile-web/test-harness/fixtures.ts : toute erreur
  // console ou exception de page fait échouer le test (une boucle de rendu
  // React ne part que sur console.error).
  sansErreurConsole: [
    async ({ page, erreursConsoleAttendues }, use) => {
      const erreurs: string[] = [];
      page.on("console", (message) => {
        if (message.type() !== "error") return;
        const texte = message.text();
        if (estErreurPowerSyncAttendue(texte)) return;
        const url = message.location().url;
        const attendue = erreursConsoleAttendues.some(
          (erreur) => erreur.texte.test(texte) && (erreur.url === undefined || erreur.url.test(url))
        );
        if (!attendue) erreurs.push(url ? `${texte} (${url})` : texte);
      });
      page.on("pageerror", (erreur) => erreurs.push(erreur.message));
      await use();
      expect(erreurs, "erreurs relevées dans la console du navigateur").toEqual([]);
    },
    { auto: true }
  ],

  // Playwright exige un premier paramètre déstructuré, même sans fixture utilisée.
  // eslint-disable-next-line no-empty-pattern
  api: async ({}, use) => {
    const api = await requestPlaywright.newContext({
      baseURL: URL_BACKEND_E2E,
      extraHTTPHeaders: { Authorization: `Bearer ${jetonDuGlobalSetup()}` }
    });
    await use(api);
    await api.dispose();
  },

  // eslint-disable-next-line no-empty-pattern -- même raison que pour api.
  suffixe: async ({}, use) => {
    await use(`${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`);
  }
});

function jetonDuGlobalSetup(): string {
  const etat = JSON.parse(readFileSync(cheminEtatConnexion(), "utf8")) as {
    origins: { origin: string; localStorage: { name: string; value: string }[] }[];
  };
  const jeton = etat.origins
    .find((origine) => origine.origin === URL_RENDERER_E2E)
    ?.localStorage.find((entree) => entree.name === CLE_JETON)?.value;
  if (!jeton) {
    throw new Error("Jeton absent de l'état de connexion du global setup.");
  }
  return jeton;
}

/**
 * Date du jour décalée de `jours`, au format AAAA-MM-JJ, en heure de Paris
 * (comme le backend et l'interface). Les tests n'écrivent jamais de date en
 * dur : le backend calcule échéances et délais à partir d'aujourd'hui.
 */
export function dateRelative(jours: number): string {
  // Jour de Paris d'abord, puis calcul en jours calendaires (midi UTC) :
  // aucun décalage d'un jour autour de minuit ni au changement d'heure.
  const aujourdhui = new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Paris" }).format(new Date());
  const date = new Date(`${aujourdhui}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + jours);
  return date.toISOString().slice(0, 10);
}

export { expect };
