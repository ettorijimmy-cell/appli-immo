import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import { boutonEtat, brouillonsEnregistres, CLE_JETON, contextesEnregistres } from "../outils-brouillon";
import { PREFIXE_CONTROLE, type SessionFausse } from "./faux-backend";

// Bouton « Se déconnecter » de l'appli mobile (décision 58). Appli
// construite comme en production (service worker, base /mobile/), faux
// backend à la même origine, en Chromium et en WebKit. Connexion par
// l'écran (jamais un jeton injecté : il reviendrait à chaque chargement).

const ACCUEIL = "/mobile/";

function compteDuTest(nom: string): string {
  return `${nom}-${test.info().testId}@exemple.fr`;
}

function fauxBackend(request: APIRequestContext, compte: string) {
  const adresse = `${PREFIXE_CONTROLE}${encodeURIComponent(compte)}`;
  return {
    async regler(changements: Partial<Pick<SessionFausse, "coupure">>): Promise<void> {
      expect((await request.post(adresse, { data: changements })).ok()).toBe(true);
    },
    async lire(): Promise<SessionFausse> {
      return (await (await request.get(adresse)).json()) as SessionFausse;
    }
  };
}

function bailDeLaListe(page: Page): ReturnType<Page["getByRole"]> {
  return page.getByRole("button", { name: /Résidence Test \/ n°12/ });
}

async function seConnecter(page: Page, compte: string): Promise<void> {
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeVisible();
  await page.getByLabel("Email").fill(compte);
  await page.getByLabel("Mot de passe").fill("mot-de-passe-de-test");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(bailDeLaListe(page)).toBeVisible();
}

async function demanderDeconnexion(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Se déconnecter", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Confirmer la déconnexion" });
  await expect(confirmation).toContainText("seront effacés");
  await confirmation.getByRole("button", { name: "Oui, se déconnecter" }).click();
}

// Étape d'entrée saisie ; selon le faux backend, envoyée ou laissée en file.
async function ouvrirEtSaisir(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await bailDeLaListe(page).click();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect.poll(async () => (await contextesEnregistres(page)).length).toBe(1);
  await boutonEtat(page, "TB").click();
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
}

async function etapesEnFile(page: Page): Promise<number> {
  return (await brouillonsEnregistres(page)).reduce((n, b) => n + Object.keys(b.envois).length, 0);
}

async function adressesEnCache(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const adresses: string[] = [];
    for (const nom of await caches.keys()) {
      const cache = await caches.open(nom);
      for (const requete of await cache.keys()) {
        adresses.push(new URL(requete.url).pathname);
      }
    }
    return adresses;
  });
}

test("déconnexion : données du compte effacées, écran de connexion, appli gardée en cache ; reconnexion ensuite", async ({
  page,
  request
}) => {
  const compte = compteDuTest("deco");
  const backend = fauxBackend(request, compte);
  await page.goto(ACCUEIL);
  await seConnecter(page, compte);
  await ouvrirEtSaisir(page);
  await expect(page.getByTestId("bandeau-envoi")).toHaveCount(0);
  await expect.poll(() => etapesEnFile(page)).toBe(0);
  expect((await backend.lire()).patchs.map((p) => p.segment)).toEqual(["piece-entree"]);
  // Gardé sur le téléphone : la copie d'ouverture (liste « Gardés sur ce
  // téléphone »).
  expect(await contextesEnregistres(page)).toHaveLength(1);

  await page.goto(ACCUEIL);
  // Annuler : rien ne se passe.
  await page.getByRole("button", { name: "Se déconnecter", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Annuler" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(bailDeLaListe(page)).toBeVisible();

  await demanderDeconnexion(page);
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeVisible();
  expect(await page.evaluate((cle) => localStorage.getItem(cle), CLE_JETON)).toBeNull();
  expect(await brouillonsEnregistres(page)).toEqual([]);
  expect(await contextesEnregistres(page)).toEqual([]);
  // Le cache du service worker garde l'appli, et jamais une réponse de l'API.
  const adresses = await adressesEnCache(page);
  expect(adresses).toContain("/mobile/");
  for (const adresse of adresses) {
    expect(adresse).toMatch(/^\/mobile\//);
  }

  // Rechargée : toujours déconnectée.
  await page.reload();
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeVisible();

  await seConnecter(page, compte);
  await bailDeLaListe(page).click();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
});

test("déconnexion refusée tant qu'une saisie attend d'être envoyée ; rien n'est effacé ; acceptée après l'envoi", async ({
  page,
  request
}) => {
  const compte = compteDuTest("refus");
  const backend = fauxBackend(request, compte);
  await page.goto(ACCUEIL);
  await seConnecter(page, compte);
  await backend.regler({ coupure: true });
  await ouvrirEtSaisir(page);
  await expect(page.getByTestId("bandeau-envoi")).toHaveText(/en attente d'envoi : 1 étape/);
  await expect.poll(() => etapesEnFile(page)).toBe(1);

  await page.goto(ACCUEIL);
  await demanderDeconnexion(page);
  await expect(page.getByTestId("deconnexion-refusee")).toHaveText(
    "Des saisies d'état des lieux attendent d'être envoyées. Reconnectez le téléphone au réseau et attendez l'envoi avant de vous déconnecter. (1 étape en attente.)"
  );
  await expect(bailDeLaListe(page)).toBeVisible();
  expect(await page.evaluate((cle) => localStorage.getItem(cle), CLE_JETON)).not.toBeNull();
  expect(await etapesEnFile(page)).toBe(1);
  expect(await contextesEnregistres(page)).toHaveLength(1);

  // Le réseau revient : l'étape part à l'ouverture, puis la déconnexion passe.
  await backend.regler({ coupure: false });
  await bailDeLaListe(page).click();
  await expect(page.getByTestId("bandeau-envoi")).toHaveText(/Tout est envoyé/);
  await expect.poll(() => etapesEnFile(page)).toBe(0);
  expect((await backend.lire()).patchs.map((p) => p.segment)).toEqual(["piece-entree"]);

  await page.goto(ACCUEIL);
  await demanderDeconnexion(page);
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeVisible();
  expect(await brouillonsEnregistres(page)).toEqual([]);
  expect(await contextesEnregistres(page)).toEqual([]);

  await seConnecter(page, compte);
});
