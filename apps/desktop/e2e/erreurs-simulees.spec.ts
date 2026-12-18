import type { Page, Route } from "@playwright/test";
import {
  creerBailActif,
  creerEcheanceLoyer,
  creerLogement,
  jourDuMois,
  ligneDePaiement,
  lire,
  ouvrirRevenus,
  type Logement,
  type PaiementApi,
  type VersementApi
} from "./donnees";
import { CLE_JETON } from "./environnement";
import { erreursAttendues, expect, test } from "./fixtures";

// Parcours 11 (2/2) : cas d'erreur simulés. Une seule requête précise est
// détournée par page.route() (méthode et chemin exacts) ; le backend de
// test n'est jamais modifié. Chaque test n'accepte dans la console que la
// ligne d'erreur de CETTE requête.

// Réponse simulée d'une autre origine que le renderer : sans en-tête CORS,
// Chromium la refuserait et l'écran verrait une erreur réseau, pas le
// statut voulu (la requête préalable OPTIONS part, elle, au vrai backend).
function reponseSimulee(route: Route, status: number, corps: unknown): Promise<void> {
  return route.fulfill({
    status,
    contentType: "application/json",
    headers: { "Access-Control-Allow-Origin": "*" },
    body: JSON.stringify(corps)
  });
}

// Détourne les `fois` prochaines requêtes `methode` sur le chemin exact
// `chemin` (toutes si `fois` est Infinity) ; ensuite, et pour toute autre
// méthode, la requête part au vrai backend. La requête préalable CORS
// (OPTIONS) d'une requête détournée est servie ici : sinon elle consomme
// le détournement ou part au backend pendant que la requête est simulée.
async function detourner(
  page: Page,
  methode: string,
  chemin: string,
  traiter: (route: Route) => Promise<void>,
  fois = 1
): Promise<{ appels: () => number }> {
  let appels = 0;
  await page.route(
    (url) => url.pathname === chemin,
    async (route) => {
      const methodeRequete = route.request().method();
      if (methodeRequete === "OPTIONS" && appels < fois) {
        await route.fulfill({
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": methode,
            "Access-Control-Allow-Headers": "Authorization, Content-Type"
          }
        });
        return;
      }
      if (methodeRequete !== methode || appels >= fois) {
        await route.fallback();
        return;
      }
      appels += 1;
      await traiter(route);
    }
  );
  return { appels: () => appels };
}

test.describe("500 à l'enregistrement d'un versement", () => {
  test.use({
    erreursConsoleAttendues: erreursAttendues({
      texte: /^Failed to load resource: the server responded with a status of 500 \(Internal Server Error\)$/,
      url: /\/versements$/
    })
  });

  test("message lisible, rien d'enregistré ni d'affiché comme tel, nouvel essai réussi", async ({ page, api, suffixe }) => {
    const logement = await creerLogement(api, suffixe);
    const { bail } = await creerBailActif(api, logement.appartement.id, { loyerMensuel: "641.23", dateDebut: jourDuMois(-2, 1) });
    const dateEcheance = jourDuMois(0, 5);
    const echeance = await creerEcheanceLoyer(api, bail.id, "641.23", dateEcheance);

    await ouvrirRevenus(page);
    const ligne = ligneDePaiement(page, logement.numeroAppartement, dateEcheance);
    await expect(ligne).toHaveCount(1);
    await ligne.getByRole("button", { name: "Versements" }).click();
    await expect(page.getByText("Aucun versement pour le moment.")).toBeVisible();
    await page.getByRole("button", { name: "+ Ajouter un versement" }).click();
    await expect(page.getByLabel("Montant", { exact: true })).toHaveValue("641.23");
    const ajouter = page.getByRole("button", { name: "Ajouter", exact: true });

    // Premier envoi : le serveur répond 500 (message générique de NestJS).
    const panne = await detourner(page, "POST", "/versements", (route) =>
      reponseSimulee(route, 500, { statusCode: 500, message: "Internal server error" })
    );
    await ajouter.click();
    await expect(page.getByRole("alert")).toHaveText("Impossible d'ajouter le versement");
    expect(panne.appels()).toBe(1);
    // Rien d'affiché comme enregistré : formulaire toujours ouvert, liste
    // vide, statut inchangé. La requête simulée n'atteint jamais le
    // backend : la lecture par l'API prouve surtout que l'écran ne relance
    // pas l'envoi tout seul (une relance partirait au vrai backend).
    await expect(ajouter).toBeVisible();
    await expect(page.getByText("Aucun versement pour le moment.")).toBeVisible();
    await expect(ligne.getByRole("cell").nth(5)).toHaveText("impaye");
    expect(await lire<VersementApi[]>(api, `/versements?paiementId=${echeance.id}`)).toEqual([]);
    expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({ statut: "impaye" });

    // Nouvel essai (le détournement ne valait qu'une fois) : enregistré.
    await ajouter.click();
    await expect(ajouter).toBeHidden();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(ligne.getByRole("cell").nth(4)).toHaveText("641.23 € (reçu 641.23 €)");
    await expect(ligne.getByRole("cell").nth(5)).toHaveText("paye");
    expect(panne.appels()).toBe(1);
    const versements = await lire<VersementApi[]>(api, `/versements?paiementId=${echeance.id}`);
    // La date proposée par défaut n'est pas vérifiée : elle est calculée en
    // UTC (FinancesListView, défaut connu, backlog « dates UTC ») et
    // vaudrait la veille entre minuit et 1-2 h, heure de Paris.
    expect(versements).toEqual([expect.objectContaining({ montant: "641.23", mode: "virement", archivedAt: null })]);
    expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({ montant: "641.23", statut: "paye" });
  });
});

test.describe("401 en cours de session", () => {
  test.use({
    erreursConsoleAttendues: erreursAttendues({
      texte: /^Failed to load resource: the server responded with a status of 401 \(Unauthorized\)$/,
      url: /\/scis$/
    })
  });

  test("retour à l'écran de connexion, jeton purgé, aucune donnée affichée", async ({
    page,
    api,
    suffixe
  }) => {
    const logement: Logement = await creerLogement(api, suffixe);
    await page.goto("/#/");
    await expect(page.getByRole("heading", { level: 1, name: "Tableau de bord" })).toBeVisible();
    expect(await page.evaluate((cle) => localStorage.getItem(cle), CLE_JETON)).not.toBeNull();

    // Jeton expiré entre-temps : la liste du patrimoine reçoit un 401.
    const expiration = await detourner(page, "GET", "/scis", (route) =>
      reponseSimulee(route, 401, { statusCode: 401, message: "Unauthorized" })
    );
    await page.getByRole("navigation", { name: "Navigation principale" }).getByRole("link", { name: "Patrimoine" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Connexion" })).toBeVisible();
    expect(expiration.appels()).toBe(1);
    await expect(page.getByRole("navigation", { name: "Navigation principale" })).toHaveCount(0);
    expect(await page.evaluate((cle) => localStorage.getItem(cle), CLE_JETON)).toBeNull();
    await expect(page.getByText(logement.nomSci)).toHaveCount(0);
  });
});

// Lot 1b (2026-12-18) : un versement n'est jamais enregistré deux fois.
async function ouvrirFormulaireVersement(page: Page, api: Parameters<typeof creerLogement>[0], suffixe: string) {
  const logement = await creerLogement(api, suffixe);
  const { bail } = await creerBailActif(api, logement.appartement.id, { loyerMensuel: "641.23", dateDebut: jourDuMois(-2, 1) });
  const dateEcheance = jourDuMois(0, 5);
  const echeance = await creerEcheanceLoyer(api, bail.id, "641.23", dateEcheance);
  await ouvrirRevenus(page);
  const ligne = ligneDePaiement(page, logement.numeroAppartement, dateEcheance);
  await expect(ligne).toHaveCount(1);
  await ligne.getByRole("button", { name: "Versements" }).click();
  await expect(page.getByText("Aucun versement pour le moment.")).toBeVisible();
  await page.getByRole("button", { name: "+ Ajouter un versement" }).click();
  await expect(page.getByLabel("Montant", { exact: true })).toHaveValue("641.23");
  return { ligne, echeance, ajouter: page.getByRole("button", { name: "Ajouter", exact: true }) };
}

test.describe("double clic sur « Ajouter »", () => {
  test("un seul versement enregistré", async ({ page, api, suffixe }) => {
    const { ligne, echeance, ajouter } = await ouvrirFormulaireVersement(page, api, suffixe);
    await ajouter.dblclick();
    await expect(ajouter).toBeHidden();
    await expect(ligne.getByRole("cell").nth(4)).toHaveText("641.23 € (reçu 641.23 €)");
    expect(await lire<VersementApi[]>(api, `/versements?paiementId=${echeance.id}`)).toHaveLength(1);
    expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({ statut: "paye" });
  });
});

test.describe("réponse perdue après l'enregistrement d'un versement", () => {
  test.use({
    erreursConsoleAttendues: erreursAttendues({ texte: /^Failed to load resource: net::ERR_FAILED$/, url: /\/versements$/ })
  });

  test("nouvel essai : le versement déjà enregistré est rendu, jamais un second", async ({ page, api, suffixe }) => {
    const { ligne, echeance, ajouter } = await ouvrirFormulaireVersement(page, api, suffixe);

    // Premier envoi : il atteint le vrai backend (versement écrit), puis la
    // réponse est perdue (coupure réseau vue par l'écran).
    let statutPerdu = 0;
    const perte = await detourner(page, "POST", "/versements", async (route) => {
      statutPerdu = (await route.fetch()).status();
      await route.abort("failed");
    });
    await ajouter.click();
    await expect(page.getByRole("alert")).toHaveText("Impossible d'ajouter le versement");
    expect(perte.appels()).toBe(1);
    expect(statutPerdu).toBe(201);
    expect(await lire<VersementApi[]>(api, `/versements?paiementId=${echeance.id}`)).toHaveLength(1);

    // L'utilisateur réessaie : même formulaire, même identifiant, le serveur
    // rend le versement déjà créé.
    await ajouter.click();
    await expect(ajouter).toBeHidden();
    await expect(ligne.getByRole("cell").nth(4)).toHaveText("641.23 € (reçu 641.23 €)");
    await expect(ligne.getByRole("cell").nth(5)).toHaveText("paye");
    expect(await lire<VersementApi[]>(api, `/versements?paiementId=${echeance.id}`)).toHaveLength(1);
  });
});

test.describe("réseau coupé au chargement d'une fiche", () => {
  test.use({
    erreursConsoleAttendues: erreursAttendues({
      texte: /^Failed to load resource: net::ERR_FAILED$/,
      url: /\/appartements\/[0-9a-f-]+$/
    })
  });

  test("fiche appartement : message d'erreur, navigation toujours là, pas d'écran blanc", async ({ page, api, suffixe }) => {
    const logement = await creerLogement(api, suffixe);
    await page.goto("/#/patrimoine");
    await page.getByRole("button", { name: logement.nomSci, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: logement.nomSci })).toBeVisible();
    await page.getByRole("button", { name: logement.nomImmeuble, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: logement.nomImmeuble })).toBeVisible();

    // Coupure durable pour cette ressource (la fiche peut relancer son
    // chargement) : toutes les lectures de cet appartement échouent.
    const coupure = await detourner(
      page,
      "GET",
      `/appartements/${logement.appartement.id}`,
      (route) => route.abort("failed"),
      Infinity
    );
    await page.getByRole("button", { name: logement.numeroAppartement, exact: true }).click();

    await expect(page.getByRole("alert")).toHaveText("Impossible de charger la fiche appartement");
    expect(coupure.appels()).toBeGreaterThanOrEqual(1);
    await expect(page.getByRole("navigation", { name: "Navigation principale" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: `Appartement ${logement.numeroAppartement}` })).toHaveCount(0);
  });
});
