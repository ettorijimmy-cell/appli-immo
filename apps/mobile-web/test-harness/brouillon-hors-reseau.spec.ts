import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  boutonEtat,
  brouillonsEnregistres,
  connecter,
  contextesEnregistres,
  signerLesDeuxCartes,
  simulerBackend
} from "./outils-brouillon";

// Sans réseau (chantier B, commit 5) : un état des lieux ouvert une fois
// avec du réseau s'ouvre ensuite sans réseau (décision 9) ; signature et
// envoi au locataire exigent du réseau ; les observations de la signature
// sont gardées sur le téléphone ; une saisie d'une phase dépassée est
// signalée. Vraie page, vrai IndexedDB de Chromium, backend simulé.

function bandeau(page: Page): ReturnType<Page["getByTestId"]> {
  return page.getByTestId("bandeau-envoi");
}

async function suivant(page: Page, etapeAttendue: string): Promise<void> {
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText(etapeAttendue)).toBeVisible();
}

async function allerALaSignature(page: Page): Promise<void> {
  for (const etape of ["Séjour 2/8", "Cuisine 3/8", "Compteurs 4/8", "Clés 5/8", "Équipements divers 6/8", "Récapitulatif 7/8", "Signature 8/8"]) {
    await suivant(page, etape);
  }
}

test("ouvert une fois avec du réseau : s'ouvre ensuite sans réseau, la saisie est gardée puis envoyée", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect.poll(async () => (await contextesEnregistres(page)).length).toBe(1);
  await expect(page.getByTestId("donnees-hors-reseau")).toHaveCount(0);

  backend.coupureTotale = true;
  await page.reload();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(page.getByTestId("donnees-hors-reseau")).toContainText("Sans réseau");

  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  await expect(bandeau(page)).toHaveText(/en attente d'envoi : 1 étape/);

  backend.coupureTotale = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(bandeau(page)).toHaveText(/Tout est envoyé/);
  await expect(page.getByTestId("donnees-hors-reseau")).toHaveCount(0);
  expect(backend.patchs.map((p) => p.segment)).toEqual(["piece-entree"]);
});

test("ouvert depuis une copie plus ancienne qu'un envoi accepté : la saisie acceptée reste affichée", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect.poll(async () => (await contextesEnregistres(page)).length).toBe(1);

  // L'entrée part avec la file, puis le réseau tombe avant la relecture :
  // la copie du téléphone ne contient pas l'entrée acceptée.
  backend.coupure = true;
  await boutonEtat(page, "TB").click();
  await suivant(page, "Séjour 2/8");
  backend.coupure = false;
  backend.coupureApres = 1;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => backend.patchs.length).toBe(1);

  backend.coupureTotale = true;
  await page.reload();
  await expect(page.getByTestId("donnees-hors-reseau")).toBeVisible();
  if (await page.getByText("Séjour 2/8").isVisible()) {
    await page.getByRole("button", { name: "Précédent" }).click();
  }
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(boutonEtat(page, "TB")).toHaveClass(/bg-indigo-700/);
});

test("jamais ouvert sur ce téléphone et sans réseau : il faut l'ouvrir une fois avec du réseau", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  backend.coupureTotale = true;
  await page.goto("/test-harness/remise.html");
  await expect(page.getByRole("alert")).toContainText("ouvrez-le une fois avec du réseau avant la visite");
  await expect(page.getByText("Entrée 1/8")).toHaveCount(0);
});

test("la copie locale n'est jamais relue pour un autre compte", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await expect.poll(async () => (await contextesEnregistres(page)).length).toBe(1);

  await page.evaluate((jeton) => localStorage.setItem("appli-immo-mobile:access-token", jeton), jetonAutreCompte());
  backend.coupureTotale = true;
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("ouvrez-le une fois avec du réseau avant la visite");
});

function jetonAutreCompte(): string {
  const base64Url = (objet: unknown): string =>
    Buffer.from(JSON.stringify(objet), "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${base64Url({ alg: "HS256" })}.${base64Url({ sub: "utilisateur-2", email: "u2@exemple.fr" })}.signature`;
}

test("signature : impossible sans réseau, possible au retour du réseau @chromium", async ({ page }) => {
  await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await allerALaSignature(page);
  await signerLesDeuxCartes(page);
  await expect(page.getByRole("button", { name: "Terminer" })).toBeEnabled();

  await page.context().setOffline(true);
  await expect(page.getByText(/Signature impossible sans réseau/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Terminer" })).toBeDisabled();

  await page.context().setOffline(false);
  await expect(page.getByText(/Signature impossible sans réseau/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Terminer" })).toBeEnabled();
});

test("ouvert depuis la copie locale : signature impossible tant que les données n'ont pas été relues", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await allerALaSignature(page);
  await expect.poll(async () => (await contextesEnregistres(page)).length).toBe(1);
  // Une observation gardée : le parcours reprendra à la signature.
  await page.getByLabel("Observations du bailleur (facultatif)").fill("Rayure");
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);

  // Le serveur ne répond plus (le téléphone se croit en ligne) : ouverture
  // depuis la copie, le document ne peut pas être signé sur cette base.
  backend.coupureTotale = true;
  await page.reload();
  await expect(page.getByText("Signature 8/8")).toBeVisible();
  await expect(page.getByText(/Signature impossible sans réseau/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Terminer" })).toBeDisabled();

  // Serveur de nouveau joignable, sans événement « online » (le téléphone
  // se croyait en ligne) : relu au retour au premier plan.
  backend.coupureTotale = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByTestId("donnees-hors-reseau")).toHaveCount(0);
  await expect(page.getByText(/Signature impossible sans réseau/)).toHaveCount(0);
});

test("observations de la signature : gardées sur le téléphone, effacées une fois la signature acquise @chromium", async ({
  page
}) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await allerALaSignature(page);

  await page.getByLabel("Observations du bailleur (facultatif)").fill("Rayure sur la porte d'entrée");
  await page.getByLabel("Réserves du locataire (facultatif)").fill("Peinture à vérifier");
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);

  // Rechargement (l'appareil photo peut en provoquer un sur iPhone).
  await page.reload();
  await expect(page.getByText("Signature 8/8")).toBeVisible();
  await expect(page.getByLabel("Observations du bailleur (facultatif)")).toHaveValue("Rayure sur la porte d'entrée");
  await expect(page.getByLabel("Réserves du locataire (facultatif)")).toHaveValue("Peinture à vérifier");

  await signerLesDeuxCartes(page);
  await page.getByRole("button", { name: "Terminer" }).click();
  await expect(page.getByText("Remise de l'état des lieux d'entrée")).toBeVisible();
  expect(backend.signatures).toEqual([
    expect.objectContaining({
      observationsBailleurEntree: "Rayure sur la porte d'entrée",
      reservesLocataireEntree: "Peinture à vérifier"
    })
  ]);
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(0);
});

test("saisie de l'entrée jamais envoyée, entrée signée ailleurs entre-temps : signalée, abandon au choix", async ({ page }) => {
  const backend = await simulerBackend(page);
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  await boutonEtat(page, "TB").click();
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(1);

  backend.etatDesLieux = { statut: "entree_terminee", entreeSigneeParTous: true };
  await page.reload();
  const choix = page.getByTestId("choix-conflits");
  await expect(choix).toContainText("« Entrée »");
  await expect(choix).toContainText("l'entrée a été signée entre-temps");
  await expect(page.getByRole("button", { name: "Suivant" })).toBeDisabled();

  await page.getByRole("button", { name: "Abandonner cette saisie" }).click();
  await expect(choix).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Suivant" })).toBeEnabled();
  await expect.poll(async () => (await brouillonsEnregistres(page)).length).toBe(0);
  expect(backend.patchs).toEqual([]);
});

test("envoi au locataire : impossible sans réseau", async ({ page }) => {
  const backend = await simulerBackend(page);
  backend.etatDesLieux = { statut: "entree_terminee", entreeSigneeParTous: true, dateEntree: "2026-08-01" };
  await connecter(page, "utilisateur-1");
  await page.goto("/test-harness/remise.html");
  const envoyer = page.getByRole("button", { name: "Envoyer l'état des lieux d'entrée" });
  await expect(envoyer).toBeEnabled();

  await page.context().setOffline(true);
  await expect(envoyer).toBeDisabled();
  await expect(page.getByText(/Envoi au locataire impossible sans réseau/)).toBeVisible();

  await page.context().setOffline(false);
  await expect(envoyer).toBeEnabled();
});
