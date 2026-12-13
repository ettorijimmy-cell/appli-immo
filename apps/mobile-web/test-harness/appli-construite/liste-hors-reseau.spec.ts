import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import { boutonEtat, brouillonsEnregistres, connecter, contextesEnregistres, jetonPour } from "../outils-brouillon";
import { PREFIXE_CONTROLE, type SessionFausse } from "./faux-backend";

// Défaut 1 de l'essai réel du 2026-12-13 : sans réseau, l'écran de liste
// propose les états des lieux gardés sur ce téléphone pour le compte
// connecté, et les rouvre depuis la copie locale. Appli construite comme
// en production (service worker, base /mobile/, API relative), faux
// backend à la même origine (faux-backend.ts), en Chromium et en WebKit
// (moteur de Safari sur iPhone).

const ACCUEIL = "/mobile/";

// Session du faux backend propre au test (compte qui lui est propre).
function fauxBackend(request: APIRequestContext, compte: string) {
  const adresse = `${PREFIXE_CONTROLE}${encodeURIComponent(compte)}`;
  return {
    async regler(changements: Partial<Pick<SessionFausse, "coupure" | "coupureTotale">>): Promise<void> {
      expect((await request.post(adresse, { data: changements })).ok()).toBe(true);
    },
    async lire(): Promise<SessionFausse> {
      return (await (await request.get(adresse)).json()) as SessionFausse;
    }
  };
}

function compteDuTest(nom: string): string {
  return `${nom}-${test.info().testId}`;
}

async function attendreServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

function sectionLocale(page: Page): ReturnType<Page["getByTestId"]> {
  return page.getByTestId("etats-des-lieux-gardes");
}

// Étapes en file écrites dans le téléphone (IndexedDB). Avant chaque
// rechargement : le bandeau suit l'état en mémoire, l'écriture peut
// arriver juste après.
async function etapesEnFile(page: Page): Promise<number> {
  return (await brouillonsEnregistres(page)).reduce((n, b) => n + Object.keys(b.envois).length, 0);
}

function bailDeLaListe(page: Page): ReturnType<Page["getByRole"]> {
  return page.getByRole("button", { name: /Résidence Test \/ n°12/ });
}

// Ouvert une fois avec du réseau, depuis la liste (service worker en
// place) ; la copie est gardée.
async function ouvrirAvecReseau(page: Page): Promise<void> {
  await page.goto(ACCUEIL);
  await attendreServiceWorker(page);
  await bailDeLaListe(page).click();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect.poll(async () => (await contextesEnregistres(page)).length).toBe(1);
}

test("sans réseau, la liste propose l'état des lieux gardé ; rouvert, saisi, tout part au retour du réseau", async ({
  page,
  context,
  request
}) => {
  const compte = compteDuTest("liste");
  const backend = fauxBackend(request, compte);
  await connecter(page, compte);
  await ouvrirAvecReseau(page);
  // Avec du réseau, la liste normale, sans section locale.
  await page.goto(ACCUEIL);
  await expect(bailDeLaListe(page)).toBeVisible();
  await expect(sectionLocale(page)).toHaveCount(0);

  await context.setOffline(true);
  await backend.regler({ coupureTotale: true });
  await page.goto(ACCUEIL);
  await expect(page.getByTestId("liste-sans-reseau")).toContainText("Sans réseau");
  await expect(page.getByText("Impossible de charger les baux")).toHaveCount(0);
  const garde = sectionLocale(page).getByRole("button", { name: /Résidence Test \/ n°12/ });
  await expect(garde).toContainText("Entrée");
  await expect(garde).toContainText(/lu le \d{2}\/\d{2}\/\d{4}/);
  await expect(garde).not.toContainText("en attente");

  await garde.click();
  await expect(page.getByText("Entrée 1/8")).toBeVisible();
  await expect(page.getByTestId("donnees-hors-reseau")).toBeVisible();
  await boutonEtat(page, "TB").click();
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();
  await expect(page.getByTestId("bandeau-envoi")).toHaveText(/en attente d'envoi : 1 étape/);
  await expect.poll(() => etapesEnFile(page)).toBe(1);

  // De retour à la liste, toujours sans réseau : l'attente est signalée.
  await page.goto(ACCUEIL);
  const gardeEnAttente = sectionLocale(page).getByRole("button", { name: /Résidence Test/ });
  await expect(gardeEnAttente).toContainText("1 étape en attente d'envoi");
  await gardeEnAttente.click();
  await expect(page.getByText("Séjour 2/8")).toBeVisible();

  await backend.regler({ coupureTotale: false });
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByTestId("bandeau-envoi")).toHaveText(/Tout est envoyé/);
  expect((await backend.lire()).patchs.map((p) => p.segment)).toEqual(["piece-entree"]);
  // Le bandeau suit l'état en mémoire ; le rechargement qui suit attend
  // que le téléphone l'ait aussi écrit (sinon l'écriture peut être perdue
  // avec la page, vu sous WebKit : l'étape repartirait à l'ouverture).
  await expect.poll(() => etapesEnFile(page)).toBe(0);

  // Avec du réseau, plus rien en attente : la liste normale.
  await page.goto(ACCUEIL);
  await expect(bailDeLaListe(page)).toBeVisible();
  await expect(page.getByText("en attente d'envoi")).toHaveCount(0);
  await expect(sectionLocale(page)).toHaveCount(0);
});

test("avec du réseau, une saisie en attente sur le téléphone est signalée dans la liste", async ({ page, request }) => {
  const compte = compteDuTest("attente");
  const backend = fauxBackend(request, compte);
  await connecter(page, compte);
  await ouvrirAvecReseau(page);

  // L'étape reste en attente : le serveur ne prend pas les envois.
  await backend.regler({ coupure: true });
  await boutonEtat(page, "TB").click();
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByTestId("bandeau-envoi")).toHaveText(/en attente d'envoi : 1 étape/);
  await expect.poll(() => etapesEnFile(page)).toBe(1);

  await page.goto(ACCUEIL);
  await expect(bailDeLaListe(page)).toContainText("1 étape en attente d'envoi");
  await expect(sectionLocale(page)).toHaveCount(0);
  expect((await backend.lire()).patchs).toEqual([]);
});

test("sans réseau, jamais les états des lieux gardés pour un autre compte", async ({ page, context, request }) => {
  const compte = compteDuTest("compte-1");
  const backend = fauxBackend(request, compte);
  await connecter(page, compte);
  await ouvrirAvecReseau(page);

  await page.evaluate(
    (jeton) => localStorage.setItem("appli-immo-mobile:access-token", jeton),
    jetonPour(compteDuTest("compte-2"))
  );
  await context.setOffline(true);
  await backend.regler({ coupureTotale: true });
  await page.goto(ACCUEIL);
  await expect(sectionLocale(page)).toContainText("Aucun état des lieux gardé sur ce téléphone pour ce compte");
  await expect(sectionLocale(page).getByRole("button")).toHaveCount(0);
  await context.setOffline(false);
});
