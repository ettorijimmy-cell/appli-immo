import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  boutonEtat,
  brouillonsEnregistres,
  connecter,
  SELECTIONNE,
  signerLesDeuxCartes,
  simulerBackend
} from "./outils-brouillon";

// File d'envoi du brouillon local (chantier B, commit 2) : sans réseau, une
// étape est gardée dans le téléphone et le parcours avance ; au retour du
// réseau, les étapes partent dans l'ordre, une seule fois chacune. Vraie
// page, vrai IndexedDB de Chromium, backend simulé par page.route().

const BANDEAU = "bandeau-envoi";

function bandeau(page: Page): ReturnType<Page["getByTestId"]> {
  return page.getByTestId(BANDEAU);
}

async function suivant(page: Page, etapeAttendue: string): Promise<void> {
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText(etapeAttendue)).toBeVisible();
}

async function retourDuReseau(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
}

test("file : réseau coupé, l'étape est gardée sur le téléphone, le parcours avance et le bandeau le dit", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect(bandeau(page)).toHaveCount(0);

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");

  await expect(bandeau(page)).toHaveText(/Enregistré sur le téléphone, en attente d'envoi : 1 étape/);
  expect(backend.patchs).toEqual([]);
  const [brouillon] = await brouillonsEnregistres(page);
  expect(Object.keys(brouillon?.envois ?? {})).toEqual(["piece-entree-"]);
});

test("file : au retour du réseau, envoi dans l'ordre et une seule fois, bandeau « Tout est envoyé », brouillon effacé", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  await boutonEtat(page, "M").click();
  await suivant(page, "Cuisine 3/8");
  await expect(bandeau(page)).toHaveText(/en attente d'envoi : 2 étapes/);

  backend.coupure = false;
  await retourDuReseau(page);
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree", "piece-sejour"]);
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(0);
  await expect(bandeau(page)).toHaveCount(0, { timeout: 10_000 });
});

test("file : avec des étapes en attente, la suivante est mise en file derrière elles (ordre gardé) même si le réseau revient", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await suivant(page, "Séjour 2/8");
  backend.coupure = false;
  await suivant(page, "Cuisine 3/8");
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree", "piece-sejour"]);
});

test("file : seule la dernière version d'une étape part", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  await page.getByRole("button", { name: "Précédent" }).click();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "TB")).toHaveClass(SELECTIONNE);
  await boutonEtat(page, "M").click();
  await suivant(page, "Séjour 2/8");
  await expect(bandeau(page)).toHaveText(/en attente d'envoi : 1 étape/);

  backend.coupure = false;
  await retourDuReseau(page);
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.patchs).toHaveLength(1);
  const corps = backend.patchs[0]?.corps as Record<string, { etatEntree?: string }>;
  expect(Object.values(corps).find((element) => element?.etatEntree)?.etatEntree).toBe("M");
});

// Le réseau revient pendant un essai d'envoi qui n'a pas encore échoué :
// l'appel n'est pas perdu, un nouvel essai suit la fin du premier (sans
// attendre l'essai périodique de 30 s).
test("file : réseau revenu pendant un essai d'envoi encore en cours, nouvel essai aussitôt après", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  await expect(bandeau(page)).toHaveText(/^Enregistré sur le téléphone, en attente d'envoi : 1 étape/);

  // Un essai de la file démarre, réseau encore coupé, et tarde à échouer.
  let liberer = (): void => undefined;
  backend.retenirProchainEchec = new Promise<void>((resolve) => {
    liberer = resolve;
  });
  await retourDuReseau(page);
  await expect.poll(() => backend.echecsRetenus).toBe(1);
  await expect(bandeau(page)).toHaveText(/^Envoi en cours…/);

  // Le réseau revient pendant cet essai.
  backend.coupure = false;
  await retourDuReseau(page);
  liberer();

  await expect(bandeau(page)).toHaveText(/Tout est envoyé/, { timeout: 5_000 });
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);
});

// Une étape acceptée dont les données n'ont pas pu être rechargées (réseau
// perdu juste après) : y revenir montre ce qui a été accepté, jamais
// l'ancien état du serveur, qui serait renvoyé par-dessus au « Suivant ».
test("file : étape acceptée puis réseau perdu, y revenir montre la saisie acceptée et la renvoie telle quelle", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  await boutonEtat(page, "M").click();
  await suivant(page, "Cuisine 3/8");

  backend.coupure = false;
  backend.coupureApres = 1;
  await retourDuReseau(page);
  await expect(bandeau(page)).toHaveText(/en attente d'envoi : 1 étape/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);

  await page.getByRole("button", { name: "Précédent" }).click();
  await page.getByRole("button", { name: "Précédent" }).click();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "TB")).toHaveClass(SELECTIONNE);

  backend.coupureApres = null;
  await suivant(page, "Séjour 2/8");
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  const entrees = backend.patchs.filter((p) => p.segment === "piece-entree");
  expect(entrees).toHaveLength(2);
  expect(entrees[1]?.corps).toEqual(entrees[0]?.corps);
});

test("file : une erreur serveur (5xx) est gardée et rejouée", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.prochaineReponse = { status: 503 };
  await suivant(page, "Séjour 2/8");
  await expect(bandeau(page)).toHaveText(/en attente d'envoi : 1 étape/);
  await retourDuReseau(page);
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);
});

test("file : réouverture avec des étapes en attente, elles partent d'elles-mêmes à l'ouverture", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await suivant(page, "Séjour 2/8");
  await suivant(page, "Cuisine 3/8");
  await expect.poll(async () => Object.keys((await brouillonsEnregistres(page))[0]?.envois ?? {}).length).toBe(2);
  // File au repos (aucun envoi en route) avant de rendre le réseau : sinon
  // un envoi lancé par « Suivant » pourrait aboutir pendant le
  // rechargement, réponse perdue (cas traité à part, brouillon-conflits).
  await expect(bandeau(page)).toHaveText(/^Enregistré sur le téléphone, en attente d'envoi : 2 étapes/);

  backend.coupure = false;
  await page.reload();
  await expect(page.getByText("Cuisine 3/8")).toBeVisible();
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree", "piece-sejour"]);
});

test("file : refus du serveur au moment de l'envoi, file arrêtée, saisie gardée, bandeau explicite ; corriger l'étape relance l'envoi", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  await suivant(page, "Cuisine 3/8");

  backend.coupure = false;
  backend.prochaineReponse = { status: 409, message: "Champ figé par la signature" };
  await retourDuReseau(page);
  await expect(bandeau(page)).toContainText("Envoi refusé pour « Entrée » : Champ figé par la signature");
  expect(backend.patchs).toEqual([]);
  const [brouillon] = await brouillonsEnregistres(page);
  expect(brouillon?.refus?.cleEtape).toBe("piece-entree-");
  expect(Object.keys(brouillon?.envois ?? {}).sort()).toEqual(["piece-entree-", "piece-sejour-"]);

  // Un nouvel événement réseau ne renvoie rien tant que l'étape n'est pas corrigée.
  await retourDuReseau(page);
  await expect(bandeau(page)).toContainText("Envoi refusé");
  expect(backend.patchs).toEqual([]);

  await page.getByRole("button", { name: "Précédent" }).click();
  await page.getByRole("button", { name: "Précédent" }).click();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await boutonEtat(page, "B").click();
  await suivant(page, "Séjour 2/8");
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree", "piece-sejour"]);
});

test("file : « Réessayer l'envoi » après un refus relance la file", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await suivant(page, "Séjour 2/8");
  backend.coupure = false;
  backend.prochaineReponse = { status: 409, message: "Conflit passager" };
  await retourDuReseau(page);
  await expect(bandeau(page)).toContainText("Envoi refusé");

  await page.getByRole("button", { name: "Réessayer l'envoi" }).click();
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);
});

test("file : jeton expiré (401) au moment de l'envoi, rien n'est perdu", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  backend.coupure = false;
  backend.prochaineReponse = { status: 401, message: "Unauthorized" };
  await retourDuReseau(page);

  await expect.poll(async () => page.evaluate(() => localStorage.getItem("appli-immo-mobile:access-token"))).toBeNull();
  const [brouillon] = await brouillonsEnregistres(page);
  expect(Object.keys(brouillon?.envois ?? {})).toEqual(["piece-entree-"]);
  expect(Object.keys(brouillon?.saisies ?? {})).toEqual(["piece-entree-"]);
  expect(brouillon?.refus).toBeNull();
});

test("file : signature impossible tant qu'une étape attend d'être envoyée @chromium", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  backend.coupure = true;
  await suivant(page, "Séjour 2/8");
  for (const etape of ["Cuisine 3/8", "Compteurs 4/8", "Clés 5/8", "Équipements divers 6/8", "Récapitulatif 7/8", "Signature 8/8"]) {
    await suivant(page, etape);
  }
  await expect(page.getByText(/Signature impossible tant que des étapes attendent d'être envoyées/)).toBeVisible();

  // Cartes complètes : seul l'envoi en attente bloque encore « Terminer ».
  await signerLesDeuxCartes(page);
  await expect(page.getByRole("button", { name: "Terminer" })).toBeDisabled();

  backend.coupure = false;
  await retourDuReseau(page);
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  await expect(page.getByText(/Signature impossible/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Terminer" })).toBeEnabled();
});

test("connexion : avertit quand des saisies attendent d'être envoyées depuis ce téléphone", async ({ page }) => {
  const backend = await simulerBackend(page);
  await page.goto("/test-harness/connexion.html");
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeVisible();
  await expect(page.getByText(/attendent d'être envoyées/)).toHaveCount(0);

  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  backend.coupure = true;
  await suivant(page, "Séjour 2/8");
  await expect.poll(async () => Object.keys((await brouillonsEnregistres(page))[0]?.envois ?? {}).length).toBe(1);

  await page.goto("/test-harness/connexion.html");
  await expect(
    page.getByText(
      "Des saisies d'état des lieux attendent d'être envoyées depuis ce téléphone (1 étape). Reconnectez-vous avec le même compte : elles partiront à l'ouverture de l'état des lieux."
    )
  ).toBeVisible();
});
