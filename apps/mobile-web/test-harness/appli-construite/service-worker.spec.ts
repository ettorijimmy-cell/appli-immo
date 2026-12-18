import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

// Appli construite comme en production (base /mobile/), servie par
// `vite preview` (chantier hors connexion, décision 14) : service worker,
// cache de l'appli seulement, page demandée au réseau d'abord. En
// Chromium et en WebKit (moteur de Safari sur iPhone).

const ACCUEIL = "/mobile/";

async function attendreServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // La page doit être contrôlée (clients.claim) pour que le cache serve.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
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
    return adresses.sort();
  });
}

test("ouverte une fois avec du réseau, l'appli s'ouvre ensuite sans réseau", async ({ page, context }) => {
  await page.goto(ACCUEIL);
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeVisible();
  await attendreServiceWorker(page);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeVisible();
  // Une autre adresse de l'appli aussi (rechargement sur une page profonde).
  await page.goto(`${ACCUEIL}bail/bail-1`);
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeVisible();
  await context.setOffline(false);
});

test("page demandée au réseau d'abord ; sans réseau, la copie de l'installation (jamais une page lue en route)", async ({
  page,
  context
}) => {
  await page.goto(ACCUEIL);
  await attendreServiceWorker(page);
  const titreInstalle = await page.title();

  // Le serveur sert désormais une page différente (nouveau déploiement).
  await context.route(/\/mobile\/(bail\/[^/]+)?$/, async (route) => {
    const reponse = await route.fetch();
    const html = (await reponse.text()).replace(/<title>[^<]*<\/title>/, "<title>Page du serveur</title>");
    await route.fulfill({ response: reponse, body: html });
  });
  await page.reload();
  await expect(page).toHaveTitle("Page du serveur");

  // (route.fetch passe outre setOffline : interception retirée d'abord.)
  await context.unrouteAll();
  await context.setOffline(true);
  await page.reload();
  await expect(page).toHaveTitle(titreInstalle);
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeVisible();
  await context.setOffline(false);
});

test("le cache ne contient que l'appli, jamais une réponse de l'API", async ({ page }) => {
  await page.goto(ACCUEIL);
  await attendreServiceWorker(page);
  // Requêtes vers l'API (même origine, hors /mobile/) faites par la page.
  await page.evaluate(async () => {
    await fetch("/etats-des-lieux?bailId=bail-1").catch(() => undefined);
    await fetch("/baux/bail-1").catch(() => undefined);
  });

  const adresses = await adressesEnCache(page);
  expect(adresses).toContain("/mobile/");
  expect(adresses).toContain("/mobile/manifest.webmanifest");
  expect(adresses.some((a) => /^\/mobile\/assets\/index-[\w-]+\.js$/.test(a))).toBe(true);
  for (const adresse of adresses) {
    expect(adresse, "seulement des fichiers de l'appli").toMatch(
      /^\/mobile\/(|assets\/[\w.-]+|manifest\.webmanifest|icone\.svg|icone-192\.png|apple-touch-icon\.png)$/
    );
  }
});

test("API à la même origine, comme en production (jamais l'adresse d'un autre backend)", async ({ page }) => {
  await page.goto(ACCUEIL);
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  expect(csp).toMatch(/connect-src 'self'(;|$)/);
});

test("manifeste lié depuis la page, avec les identifiants (verrou Basic Auth)", async ({ page }) => {
  await page.goto(ACCUEIL);
  const lien = page.locator('link[rel="manifest"]');
  await expect(lien).toHaveAttribute("href", "/mobile/manifest.webmanifest");
  await expect(lien).toHaveAttribute("crossorigin", "use-credentials");
  const manifeste = await page.evaluate(async () => (await fetch("/mobile/manifest.webmanifest")).json());
  expect(manifeste).toMatchObject({ start_url: "./", scope: "./", display: "standalone" });
});

test("icône de l'iPhone : PNG 180 × 180 opaque, liée depuis la page (lot 6, O1)", async ({ page }) => {
  await page.goto(ACCUEIL);
  const lien = page.locator('link[rel="apple-touch-icon"]');
  await expect(lien).toHaveAttribute("href", "/mobile/apple-touch-icon.png");
  const entete = await page.evaluate(async () => {
    const reponse = await fetch("/mobile/apple-touch-icon.png");
    const octets = new DataView(await reponse.arrayBuffer());
    return {
      statut: reponse.status,
      type: reponse.headers.get("content-type"),
      signature: [1, 2, 3].map((i) => String.fromCharCode(octets.getUint8(i))).join(""),
      largeur: octets.getUint32(16),
      hauteur: octets.getUint32(20),
      // Type de couleur PNG (octet 25) : 2 = RVB sans transparence.
      typeCouleur: octets.getUint8(25)
    };
  });
  expect(entete).toEqual({ statut: 200, type: "image/png", signature: "PNG", largeur: 180, hauteur: 180, typeCouleur: 2 });
});

test("icône du manifeste : PNG 192 × 192 servi, même fichier que l'onglet (logo Briky)", async ({ page }) => {
  await page.goto(ACCUEIL);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/mobile/icone-192.png");
  const resultat = await page.evaluate(async () => {
    const manifeste = await (await fetch("/mobile/manifest.webmanifest")).json();
    const icones = manifeste.icons as { src: string; sizes: string; type: string }[];
    const reponse = await fetch(new URL(icones[0]?.src ?? "", location.origin + "/mobile/").pathname);
    const octets = new DataView(await reponse.arrayBuffer());
    return {
      icones: icones.map(({ src, sizes, type }) => ({ src, sizes, type })),
      statut: reponse.status,
      type: reponse.headers.get("content-type"),
      largeur: octets.getUint32(16),
      hauteur: octets.getUint32(20)
    };
  });
  expect(resultat).toEqual({
    icones: [{ src: "icone-192.png", sizes: "192x192", type: "image/png" }],
    statut: 200,
    type: "image/png",
    largeur: 192,
    hauteur: 192
  });
});
