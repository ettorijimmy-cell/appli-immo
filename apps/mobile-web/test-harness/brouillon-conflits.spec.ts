import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { boutonEtat, brouillonsEnregistres, connecter, SELECTIONNE, simulerBackend, type Backend } from "./outils-brouillon";

// Conflits (chantier B, commit 4 ; décision 13) : une étape modifiée
// ailleurs (desktop) depuis la saisie du téléphone n'est jamais écrasée en
// silence ; rien ne part tant que l'utilisateur n'a pas choisi. Vraie page,
// vrai IndexedDB de Chromium, backend simulé par page.route().

function choix(page: Page): ReturnType<Page["getByTestId"]> {
  return page.getByTestId("choix-conflits");
}

function bandeau(page: Page): ReturnType<Page["getByTestId"]> {
  return page.getByTestId("bandeau-envoi");
}

// Modification faite « ailleurs » (sur le desktop) : nouvelle version de
// la ligne côté serveur.
function modifierAilleurs(backend: Backend, piece: "entree" | "sejour"): void {
  const avant = backend.pieces[piece];
  backend.pieces[piece] = { id: `piece-${piece}`, etatDesLieuxId: "edl-1", version: (avant?.version ?? 0) + 10 };
}

async function suivant(page: Page, etapeAttendue: string): Promise<void> {
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText(etapeAttendue)).toBeVisible();
}

test("saisie reprise alors que l'étape a été modifiée ailleurs : choix demandé, « Suivant » bloqué", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  await boutonEtat(page, "TB").click();
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);
  modifierAilleurs(backend, "entree");

  await page.reload();
  await expect(choix(page)).toContainText("« Entrée » a changé sur le serveur");
  await expect(boutonEtat(page, "TB")).toHaveClass(SELECTIONNE);
  await expect(page.getByRole("button", { name: "Suivant" })).toBeDisabled();
  expect(backend.patchs).toEqual([]);
});

test("« Reprendre la version enregistrée » : la saisie du téléphone est abandonnée, l'écran repart du serveur", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  await boutonEtat(page, "TB").click();
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);
  modifierAilleurs(backend, "entree");
  await page.reload();
  await expect(choix(page)).toBeVisible();

  await page.getByRole("button", { name: "Reprendre la version enregistrée" }).click();
  await expect(choix(page)).toHaveCount(0);
  await expect(boutonEtat(page, "TB")).not.toHaveClass(SELECTIONNE);
  await expect(page.getByRole("button", { name: "Suivant" })).toBeEnabled();
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(0);
  expect(backend.patchs).toEqual([]);
});

test("étapes en file, modifiées ailleurs entre-temps : rien ne part avant le choix ; « Garder ma saisie » les envoie", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  await suivant(page, "Cuisine 3/8");
  // « en attente d'envoi » et non « 2 étapes » seul : ce dernier se lit
  // aussi pendant un essai d'envoi en cours (« Envoi en cours… »), qui
  // relirait le serveur AVANT la modification d'ailleurs (CI 245).
  await expect(bandeau(page)).toHaveText(/en attente d'envoi : 2 étapes/);

  modifierAilleurs(backend, "entree");
  backend.coupure = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(choix(page)).toContainText("« Entrée » a changé sur le serveur");
  expect(backend.patchs).toEqual([]);

  await page.getByRole("button", { name: "Garder ma saisie du téléphone" }).click();
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree", "piece-sejour"]);
  await expect(choix(page)).toHaveCount(0);
});

test("pas de faux conflit : nos propres envois acceptés ne sont jamais pris pour une modification d'ailleurs", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  // Deux étapes en file ; au retour du réseau, l'entrée est acceptée (sa
  // version monte sur le serveur) puis le réseau retombe aussitôt : les
  // données ne sont pas relues.
  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  await boutonEtat(page, "M").click();
  await suivant(page, "Cuisine 3/8");
  backend.coupure = false;
  backend.coupureApres = 1;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(bandeau(page)).toHaveText(/en attente d'envoi : 1 étape/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);

  // L'entrée, déjà acceptée, repart en file sans retouche, derrière le séjour.
  await page.getByRole("button", { name: "Précédent" }).click();
  await page.getByRole("button", { name: "Précédent" }).click();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  backend.coupureApres = null;
  await suivant(page, "Séjour 2/8");

  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  await expect(choix(page)).toHaveCount(0);
  expect(backend.patchs.map((p) => p.segment).sort()).toEqual(["piece-entree", "piece-entree", "piece-sejour"]);
});

test("données relues pendant qu'une étape est affichée : la saisie part de ce qui est affiché, conflit relevé", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  // Entrée en file ; le séjour est affiché (sans saisie) quand le réseau
  // revient et que les données sont relues, séjour modifié ailleurs.
  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  modifierAilleurs(backend, "sejour");
  backend.coupure = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);

  // L'écran montre toujours l'ancien séjour : la saisie faite dessus ne
  // doit pas écraser la version modifiée ailleurs sans choix.
  await boutonEtat(page, "M").click();
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(choix(page)).toContainText("« Séjour » a changé sur le serveur");
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);

  // Choix fait : ce qui est affiché part, sans nouveau conflit.
  await page.getByRole("button", { name: "Garder ma saisie du téléphone" }).click();
  await suivant(page, "Cuisine 3/8");
  await expect(choix(page)).toHaveCount(0);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree", "piece-sejour"]);
});

test("même cas sans rien toucher à l'étape affichée : conflit, puis « Garder » envoie ce qui est affiché", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  modifierAilleurs(backend, "sejour");
  backend.coupure = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);

  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(choix(page)).toContainText("« Séjour » a changé sur le serveur");
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);

  await page.getByRole("button", { name: "Garder ma saisie du téléphone" }).click();
  await suivant(page, "Cuisine 3/8");
  await expect(choix(page)).toHaveCount(0);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree", "piece-sejour"]);
});

test("envoi accepté par le serveur mais réponse perdue (rechargement) : choix demandé, jamais d'écrasement silencieux", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  await expect(bandeau(page)).toHaveText(/^Enregistré sur le téléphone, en attente d'envoi : 1 étape/);

  // Le serveur enregistre l'entrée, mais sa réponse n'arrive jamais : la
  // page est rechargée avant.
  let liberer = (): void => undefined;
  backend.retenirProchainPatch = new Promise<void>((resolve) => {
    liberer = resolve;
  });
  backend.coupure = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => backend.patchs.length).toBe(1);
  await page.reload();

  // Le téléphone ne sait pas que l'entrée est arrivée ; le serveur a
  // changé depuis sa saisie : le choix est demandé, sans prétendre que
  // c'est forcément l'ordinateur.
  await expect(choix(page)).toContainText("« Entrée » a changé sur le serveur depuis votre saisie sur ce téléphone");
  await expect(choix(page)).toContainText("réponse");
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);

  await page.getByRole("button", { name: "Garder ma saisie du téléphone" }).click();
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree", "piece-entree"]);
  liberer();
});

test("étape refusée au moment de l'envoi : « Abandonner ma saisie de cette étape » et la file repart", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  await suivant(page, "Cuisine 3/8");
  backend.coupure = false;
  backend.prochaineReponse = { status: 409, message: "Entrée signée entre-temps" };
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(bandeau(page)).toContainText("Envoi refusé pour « Entrée »");

  await page.getByRole("button", { name: "Abandonner ma saisie de cette étape" }).click();
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-sejour"]);
});
