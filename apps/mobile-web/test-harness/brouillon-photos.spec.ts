import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { connecter, photosEnregistrees, simulerBackend } from "./outils-brouillon";

// Photos du brouillon local (chantier B, commit 3 ; décisions 11 et 12) :
// gardées sur le téléphone en taille d'origine, envoyées avec un
// identifiant client, jamais en double au rejeu. Vraie page, vrai IndexedDB
// de Chromium, backend simulé par page.route().

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Contenu binaire quelconque : seule la taille d'origine compte ici.
const PHOTO = Buffer.alloc(300_000, 7);

async function prendrePhoto(page: Page): Promise<void> {
  await page.getByTestId("photo-fichier").setInputFiles({ name: "entree.jpg", mimeType: "image/jpeg", buffer: PHOTO });
}

function bandeau(page: Page): ReturnType<Page["getByTestId"]> {
  return page.getByTestId("bandeau-envoi");
}

// Taille du fichier reçu par le backend simulé. Sous WebKit, Playwright
// ne transmet pas le contenu d'un fichier envoyé en multipart à
// page.route() (seulement les en-têtes des parties, constaté le
// 2026-12-13) : vérifié sous Chromium seulement ; sous WebKit, la taille
// gardée dans IndexedDB l'est (photosEnregistrees).
function verifierTailleRecue(octets: number | undefined, nomNavigateur: string): void {
  if (nomNavigateur === "chromium") {
    expect(octets).toBe(PHOTO.length);
  }
}

test("photo avec réseau : envoyée tout de suite, en taille d'origine, avec un identifiant client v7 ; rien ne reste", async ({
  page,
  browserName
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();

  await prendrePhoto(page);
  await expect(page.getByRole("button", { name: "+ Photo (1)" })).toBeVisible();
  expect(backend.photos).toHaveLength(1);
  expect(backend.photos[0]?.identifiantClient).toMatch(UUID_V7);
  expect(backend.photos[0]?.pieceType).toBe("entree");
  verifierTailleRecue(backend.photos[0]?.octets, browserName);
  await expect.poll(async () => (await photosEnregistrees(page)).length).toBe(0);
  await expect(bandeau(page)).toHaveCount(0);
});

test("photo sans réseau : gardée sur le téléphone, survit au rechargement, part une fois au retour du réseau", async ({
  page,
  browserName
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();

  backend.coupure = true;
  await prendrePhoto(page);
  await expect(page.getByRole("button", { name: "+ Photo (1)" })).toBeVisible();
  await expect(bandeau(page)).toHaveText(/en attente d'envoi : 1 photo/);
  const [gardee] = await photosEnregistrees(page);
  expect(gardee?.taille).toBe(PHOTO.length);

  await page.reload();
  await expect(bandeau(page)).toHaveText(/en attente d'envoi : 1 photo/);

  backend.coupure = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  expect(backend.photos).toHaveLength(1);
  expect(backend.photos[0]?.identifiantClient).toBe(gardee?.identifiantClient);
  verifierTailleRecue(backend.photos[0]?.octets, browserName);
  await expect.poll(async () => (await photosEnregistrees(page)).length).toBe(0);
});

test("photo : un échec serveur (503) est rejoué avec le même identifiant client", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();

  backend.prochaineReponsePhoto = { status: 503 };
  await prendrePhoto(page);
  await expect(bandeau(page)).toHaveText(/en attente d'envoi : 1 photo/);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);

  expect(backend.tentativesPhotos).toHaveLength(2);
  expect(backend.tentativesPhotos[0]?.identifiantClient).toMatch(UUID_V7);
  expect(backend.tentativesPhotos[1]?.identifiantClient).toBe(backend.tentativesPhotos[0]?.identifiantClient);
  expect(backend.photos).toHaveLength(1);
});

test("photo refusée par le serveur à l'envoi : message affiché, rien n'est gardé (comme avant)", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();

  backend.prochaineReponsePhoto = { status: 409, message: "État des lieux signé : plus aucune photo." };
  await prendrePhoto(page);
  await expect(page.getByRole("alert")).toHaveText("État des lieux signé : plus aucune photo.");
  await expect.poll(async () => (await photosEnregistrees(page)).length).toBe(0);
  await expect(bandeau(page)).toHaveCount(0);
});

test("photo : téléphone presque plein, avertissement affiché, la photo est tout de même gardée et envoyée", async ({
  page
}) => {
  await page.addInitScript(() => {
    const Mo = 1024 * 1024;
    // Sur le prototype : sous WebKit, une propriété posée sur l'objet
    // navigator.storage lui-même n'est pas vue par l'application.
    Object.defineProperty(StorageManager.prototype, "estimate", {
      value: () => Promise.resolve({ quota: 60 * Mo, usage: 55 * Mo })
    });
  });
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();

  await prendrePhoto(page);
  await expect(page.getByText(/Espace du téléphone presque plein/)).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Photo (1)" })).toBeVisible();
  expect(backend.photos).toHaveLength(1);
});

test("signature impossible tant qu'une photo attend d'être envoyée", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();

  backend.coupure = true;
  await prendrePhoto(page);
  await expect(bandeau(page)).toHaveText(/1 photo/);
  for (const etape of ["Séjour 2/8", "Cuisine 3/8", "Compteurs 4/8", "Clés 5/8", "Équipements divers 6/8", "Récapitulatif 7/8", "Signature 8/8"]) {
    await page.getByRole("button", { name: "Suivant" }).click();
    await expect(page.getByText(etape)).toBeVisible();
  }
  await expect(page.getByText(/Signature impossible tant que des étapes attendent d'être envoyées/)).toBeVisible();
  // Les 6 étapes de saisie, plus la photo (récapitulatif et signature
  // n'envoient rien).
  await expect(bandeau(page)).toHaveText(/6 étapes et 1 photo/);
  await expect(page.getByRole("button", { name: "Terminer" })).toBeDisabled();
});
