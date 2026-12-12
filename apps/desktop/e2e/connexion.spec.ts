import { randomBytes } from "node:crypto";
import { creerLogement } from "./donnees";
import { CLE_JETON, compteDeTest } from "./environnement";
import { erreursAttendues, expect, test } from "./fixtures";

// Parcours 1 : connexion et navigation.
// - [2026-07-26] CSP qui bloquait la connexion ; [2026-09-27] 500 masqué en
//   « Identifiants invalides » : la connexion est vérifiée contre le vrai
//   backend, dans les deux sens.
// - [2026-07-29] navigation par la sidebar bloquée depuis une fiche profonde
//   (boucle de rendu de useBreadcrumbSegments) : la fixture fait aussi
//   échouer le test sur « Maximum update depth exceeded ».

test.describe("connexion", () => {
  // Sans la session du global setup : l'écran de connexion s'affiche.
  test.use({ storageState: { cookies: [], origins: [] } });

  test.describe("identifiants faux", () => {
    // Chromium écrit lui-même cette ligne pour la réponse 401 : attendue ici,
    // et seulement pour la route de connexion.
    test.use({
      erreursConsoleAttendues: erreursAttendues({
        texte: /^Failed to load resource: the server responded with a status of 401 \(Unauthorized\)$/,
        url: /\/auth\/login$/
      })
    });

    test("le message d'erreur s'affiche et aucune session n'est ouverte", async ({ page }) => {
      const { email } = compteDeTest();
      await page.goto("/");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Mot de passe").fill(`faux-${randomBytes(8).toString("hex")}`);
      await page.getByRole("button", { name: "Se connecter" }).click();

      await expect(page.getByRole("alert")).toHaveText("Identifiants invalides");
      await expect(page.getByRole("heading", { level: 1, name: "Connexion" })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Navigation principale" })).toHaveCount(0);
      expect(await page.evaluate((cle) => localStorage.getItem(cle), CLE_JETON)).toBeNull();
    });
  });

  test("identifiants justes : tableau de bord, sidebar, aucune demande de jeton PowerSync", async ({ page }) => {
    const { email, motDePasse } = compteDeTest();
    // PowerSync retiré (2026-12-12) : le renderer ne demande plus de jeton.
    const requetesPowerSync: string[] = [];
    page.on("request", (requete) => {
      if (new URL(requete.url()).pathname.startsWith("/powersync")) requetesPowerSync.push(requete.url());
    });
    await page.goto("/");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Mot de passe").fill(motDePasse);
    await page.getByRole("button", { name: "Se connecter" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Tableau de bord" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Navigation principale" })).toBeVisible();
    expect(await page.evaluate((cle) => localStorage.getItem(cle), CLE_JETON)).not.toBeNull();
    // L'ancienne demande de jeton partait dans login(), avant l'affichage
    // du tableau de bord : elle serait déjà relevée ici.
    expect(requetesPowerSync).toEqual([]);
  });
});

test("navigation par la sidebar depuis une fiche profonde (SCI → immeuble → appartement)", async ({
  page,
  api,
  suffixe
}) => {
  const { nomSci, nomImmeuble, numeroAppartement } = await creerLogement(api, suffixe);

  await page.goto("/#/patrimoine");
  await page.getByRole("button", { name: nomSci, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: nomSci })).toBeVisible();
  await page.getByRole("button", { name: nomImmeuble, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: nomImmeuble })).toBeVisible();
  await page.getByRole("button", { name: numeroAppartement, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Appartement ${numeroAppartement}` })).toBeVisible();

  const sidebar = page.getByRole("navigation", { name: "Navigation principale" });
  await sidebar.getByRole("link", { name: "Tableau de bord" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Tableau de bord" })).toBeVisible();
  await expect(page).toHaveURL(/#\/$/);

  // Retour dans Patrimoine par la sidebar : la section repart de la liste.
  await sidebar.getByRole("link", { name: "Patrimoine" }).click();
  await expect(page.getByRole("button", { name: nomSci, exact: true })).toBeVisible();
});
