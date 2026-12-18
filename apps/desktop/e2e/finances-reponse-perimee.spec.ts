import type { APIResponse, Route } from "@playwright/test";
import { creerBailActif, creerLogement, jourDuMois, ligneDePaiement, ouvrirRevenus } from "./donnees";
import { expect, test } from "./fixtures";

// Lot 6, défaut O2 de l'audit du 2026-12-14 : encaissement.spec.ts échouait
// par intermittence, la nouvelle échéance manquant dans Finances.
//
// Cause : FinancesListView.refresh() n'ignorait pas une réponse périmée. Le
// chargement de l'ouverture (deux fois en dev, StrictMode) peut finir APRÈS
// celui lancé par la création d'une échéance : il remplace alors la liste
// à jour par l'ancienne, sans la nouvelle échéance.
//
// Ce test rend la course certaine : la liste des paiements demandée à
// l'ouverture est retenue jusqu'après la création, puis relâchée. Sans la
// correction (numéro de chargement, réponse périmée ignorée), la ligne
// créée disparaît.
test("Finances : un chargement lancé avant la création, arrivé après, n'efface pas la nouvelle échéance", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "700.00",
    provisionsCharges: "50.00",
    dateDebut: jourDuMois(-3, 1)
  });
  const dateEcheance = jourDuMois(0, 5);

  let retenir = true;
  // Réponse lue au backend TOUT DE SUITE (liste d'avant la création), mais
  // rendue à la page seulement plus tard.
  const retenues: { route: Route; reponse: APIResponse }[] = [];
  let reponduesApresLiberation = 0;
  // GET /paiements (sans filtre) : la liste de l'écran Finances.
  await page.route(
    (url) => url.pathname === "/paiements" && url.search === "",
    async (route) => {
      if (route.request().method() !== "GET" || !retenir) {
        await route.continue();
        return;
      }
      retenues.push({ route, reponse: await route.fetch() });
    }
  );

  await ouvrirRevenus(page);
  await expect.poll(() => retenues.length).toBeGreaterThan(0);

  // Création pendant que le chargement de l'ouverture est retenu.
  retenir = false;
  await page.getByRole("button", { name: "Nouveau paiement" }).click();
  await page.getByLabel("Bail", { exact: true }).selectOption(bail.id);
  await page.getByLabel("Échéance", { exact: true }).fill(dateEcheance);
  await page.getByLabel("Montant dû", { exact: true }).fill("750");
  const creerPaiement = page.getByRole("button", { name: "Créer le paiement" });
  await creerPaiement.click();
  await expect(creerPaiement).toBeHidden();

  const ligne = ligneDePaiement(page, logement.numeroAppartement, dateEcheance);
  await expect(ligne).toHaveCount(1);

  // Les réponses de l'ouverture arrivent maintenant, après celle de la
  // création : elles ne contiennent pas la nouvelle échéance.
  for (const { route, reponse } of retenues) {
    await route.fulfill({ response: reponse });
    reponduesApresLiberation++;
  }
  expect(reponduesApresLiberation).toBe(retenues.length);
  // Fin de tous les chargements (liste, versements, contexte des baux).
  await page.waitForLoadState("networkidle");
  await expect(ligne).toHaveCount(1);
  await expect(page.getByText("Chargement…")).toHaveCount(0);
});
