import { chromium, expect } from "@playwright/test";
import { simulerApiElectron } from "./api-electron-simulee";
import { CLE_JETON, cheminEtatConnexion, compteDeTest, URL_RENDERER_E2E } from "./environnement";

// Une seule connexion par l'écran pour toute la suite : le jeton est
// conservé (storageState, dans le dossier temporaire du lanceur) et réutilisé
// par chaque test. Évite la limitation des tentatives de connexion
// (LimitationTentativesConnexionService) et prouve au passage que le
// backend lancé est bien celui de la base jetable : le compte de test,
// créé à l'instant avec un mot de passe aléatoire, n'existe nulle part
// ailleurs.
export default async function globalSetup(): Promise<void> {
  const { email, motDePasse } = compteDeTest();
  const navigateur = await chromium.launch();
  try {
    const context = await navigateur.newContext({ baseURL: URL_RENDERER_E2E });
    await simulerApiElectron(context);
    const page = await context.newPage();
    await page.goto("/");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Mot de passe").fill(motDePasse);
    await page.getByRole("button", { name: "Se connecter" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Tableau de bord" })).toBeVisible();
    const jeton = await page.evaluate((cle) => localStorage.getItem(cle), CLE_JETON);
    if (!jeton) {
      throw new Error("Connexion du global setup : aucun jeton enregistré.");
    }
    await context.storageState({ path: cheminEtatConnexion() });
  } finally {
    await navigateur.close();
  }
}
