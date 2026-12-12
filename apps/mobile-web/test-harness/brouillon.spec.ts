import { expect, test } from "./fixtures";
import {
  boutonEtat,
  brouillonsEnregistres,
  CLE_JETON,
  connecter,
  jetonPour,
  SELECTIONNE,
  simulerBackend,
  type LigneCleEnvoyee
} from "./outils-brouillon";

// Brouillon local de l'état des lieux (chantier B, commit 1) : la vraie page
// et le vrai parcours dans Chromium, avec le vrai IndexedDB du navigateur.
// Backend simulé par page.route(). Chaque test a son propre contexte, donc
// un stockage local vide au départ.

test("brouillon : une saisie non envoyée revient après un rechargement, à la même étape", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();

  await boutonEtat(page, "TB").click();
  await expect(boutonEtat(page, "TB")).toHaveClass(SELECTIONNE);
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);

  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "TB")).toHaveClass(SELECTIONNE);
  expect(backend.patchs).toEqual([]);
});

test("brouillon : après une étape envoyée, la reprise se fait à l'étape en cours avec sa saisie", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  await boutonEtat(page, "B").click();
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
  await boutonEtat(page, "M").click();
  await expect.poll(async () => (await brouillonsEnregistres(page))[0]?.indexEtape).toBe(1);

  await page.reload();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
  await expect(boutonEtat(page, "M")).toHaveClass(SELECTIONNE);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);
  const [brouillon] = await brouillonsEnregistres(page);
  expect(Object.keys(brouillon?.saisies ?? {})).toEqual(["piece-sejour-"]);
});

test("brouillon : une fois l'étape confirmée par le serveur, il est effacé et le parcours repart comme avant", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  await boutonEtat(page, "TB").click();
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
  expect(backend.patchs).toHaveLength(1);
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(0);

  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
});

test("brouillon : une erreur de validation du serveur ne perd pas la saisie et n'est jamais mise en file", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  await boutonEtat(page, "P").click();
  backend.prochaineReponse = { status: 400, message: "Valeur refusée par le serveur" };
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByRole("alert")).toHaveText("Valeur refusée par le serveur");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect.poll(async () => Object.keys((await brouillonsEnregistres(page))[0]?.envois ?? {})).toEqual([]);

  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "P")).toHaveClass(SELECTIONNE);
  expect(backend.patchs).toEqual([]);
});

test("brouillon : rattaché au compte, jamais restitué sous un autre utilisateur ni effacé par lui", async ({ page }) => {
  await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");

  await boutonEtat(page, "TB").click();
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
  await boutonEtat(page, "M").click();
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);

  await page.evaluate(({ cle, jeton }) => localStorage.setItem(cle, jeton), {
    cle: CLE_JETON,
    jeton: jetonPour("utilisateur-2")
  });
  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "TB")).not.toHaveClass(SELECTIONNE);

  const brouillons = await brouillonsEnregistres(page);
  expect(brouillons.map((b) => b.cle)).toEqual(["utilisateur-1:edl-1"]);
});

// Une ligne de clé sans id est toujours insérée par le serveur : une saisie
// déjà acceptée ne doit jamais repartir, même si l'on a tapé pendant
// l'envoi (sinon doublons dans le document).
test("brouillon : une étape acceptée par le serveur n'est jamais renvoyée depuis le téléphone (clés sans doublon)", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  for (const suivante of ["Séjour 2/8", "Cuisine 3/8", "Compteurs 4/8", "Clés 5/8"]) {
    await page.getByRole("button", { name: "Suivant" }).click();
    await expect(page.getByText(suivante)).toBeVisible();
  }

  await page.getByRole("spinbutton").first().fill("2");
  let liberer: () => void = () => undefined;
  backend.retenirProchainPatch = new Promise<void>((resolve) => {
    liberer = resolve;
  });
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByRole("button", { name: "Envoi…" })).toBeVisible();
  await page.getByRole("spinbutton").nth(1).fill("3");
  liberer();
  await expect(page.getByText("Équipements divers 6/8")).toBeVisible();

  await page.getByRole("button", { name: "Précédent" }).click();
  await expect(page.getByText("Clés 5/8")).toBeVisible();
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Équipements divers 6/8")).toBeVisible();

  const envoisCles = backend.patchs.filter((p) => p.segment === "cles");
  expect(envoisCles).toHaveLength(2);
  const second = (envoisCles[1]?.corps as { lignes: LigneCleEnvoyee[] }).lignes;
  expect(second.every((l) => typeof l.id === "string")).toBe(true);
  expect(backend.cles).toHaveLength(6);
});

// Option A (2026-12-12) : chaque ligne neuve part avec un UUID v7 créé par
// le téléphone ; renvoyer le même envoi met à jour les mêmes lignes.
test("clés : chaque ligne neuve part avec un identifiant UUID v7 créé par le téléphone", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  for (const suivante of ["Séjour 2/8", "Cuisine 3/8", "Compteurs 4/8", "Clés 5/8"]) {
    await page.getByRole("button", { name: "Suivant" }).click();
    await expect(page.getByText(suivante)).toBeVisible();
  }
  await page.getByRole("button", { name: "+ Ajouter une autre clé" }).click();
  await page.getByPlaceholder("Autre clé (libellé)").fill("Cadenas");
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Équipements divers 6/8")).toBeVisible();

  const [envoi] = backend.patchs.filter((p) => p.segment === "cles");
  const lignes = (envoi?.corps as { lignes: LigneCleEnvoyee[] }).lignes;
  expect(lignes).toHaveLength(7);
  const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  expect(lignes.every((l) => UUID_V7.test(l.id ?? ""))).toBe(true);
  expect(new Set(lignes.map((l) => l.id)).size).toBe(7);
});

test("brouillon : sans compte identifiable, rien n'est gardé sur le téléphone", async ({ page }) => {
  await simulerBackend(page);
  await page.goto("/test-harness/remise.html");
  await boutonEtat(page, "TB").click();
  await expect(boutonEtat(page, "TB")).toHaveClass(SELECTIONNE);
  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "TB")).not.toHaveClass(SELECTIONNE);
  expect(await brouillonsEnregistres(page)).toEqual([]);
});
