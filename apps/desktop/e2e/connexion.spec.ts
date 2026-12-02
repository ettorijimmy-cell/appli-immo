import { randomBytes } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { appelsApiElectron } from "./api-electron-simulee";
import { CLE_JETON, compteDeTest } from "./environnement";
import { dateRelative, expect, test } from "./fixtures";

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
      erreursConsoleAttendues: [
        {
          texte: /^Failed to load resource: the server responded with a status of 401 \(Unauthorized\)$/,
          url: /\/auth\/login$/
        }
      ]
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

  test("identifiants justes : tableau de bord, sidebar, PowerSync en échec sans bloquer", async ({ page }) => {
    const { email, motDePasse } = compteDeTest();
    await page.goto("/");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Mot de passe").fill(motDePasse);
    await page.getByRole("button", { name: "Se connecter" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Tableau de bord" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Navigation principale" })).toBeVisible();
    expect(await page.evaluate((cle) => localStorage.getItem(cle), CLE_JETON)).not.toBeNull();
    // La synchronisation a été tentée (window.api simulé) et son échec n'a
    // rien bloqué.
    await expect.poll(async () => (await appelsApiElectron(page)).map((appel) => appel.canal)).toContain(
      "powersync:connect"
    );
  });
});

interface Cree {
  id: string;
}

async function creer(api: APIRequestContext, route: string, donnees: Record<string, unknown>): Promise<Cree> {
  const reponse = await api.post(route, { data: donnees });
  expect(reponse.status(), `POST ${route} : ${await reponse.text()}`).toBe(201);
  return (await reponse.json()) as Cree;
}

test("navigation par la sidebar depuis une fiche profonde (SCI → immeuble → appartement)", async ({
  page,
  api,
  suffixe
}) => {
  const nomSci = `SCI e2e ${suffixe}`;
  const nomImmeuble = `Immeuble e2e ${suffixe}`;
  const numeroAppartement = `A-${suffixe}`;
  const sci = await creer(api, "/scis", {
    nom: nomSci,
    regimeFiscal: "IR",
    adresse: "1 rue des Essais",
    codePostal: "75001",
    ville: "Paris"
  });
  const bien = await creer(api, "/biens", {
    type: "immeuble",
    proprietaireType: "sci",
    sciId: sci.id,
    nom: nomImmeuble,
    typeHabitat: "collectif",
    regimeJuridique: "mono_propriete",
    adresse: "2 rue des Essais",
    codePostal: "75001",
    ville: "Paris",
    dateAcquisition: dateRelative(-365)
  });
  await creer(api, "/appartements", {
    bienId: bien.id,
    numero: numeroAppartement,
    type: "T2",
    nombrePiecesPrincipales: 2,
    modeChauffage: "individuel",
    modeEauChaude: "individuel"
  });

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
