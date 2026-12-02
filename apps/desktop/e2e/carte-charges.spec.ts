import { libelleStatutBail } from "core";
import { modifier, ouvrirAppartement, type BailApi } from "./donnees";
import { creerBailResilie, enregistrerSortieParApi, ligneCarte, ligneCarteApi, lireSortie, sectionSortie } from "./donnees-sortie";
import { dateRelative, expect, test } from "./fixtures";

// Parcours 6 : de la carte « Sorties à régulariser » à l'écran Charges.
// Lien « Ouvrir l'écran Charges » → bail présélectionné par ?bailId= ;
// bail archivé avec une sortie active proposé dans la liste ; bail sans
// provisions : « Aucune régularisation… », ni lien ni ligne dans la carte.

test("carte → « Ouvrir l'écran Charges » : le bail est présélectionné", async ({ page, api, suffixe }) => {
  const { logement, bail } = await creerBailResilie(api, suffixe);
  await enregistrerSortieParApi(api, bail.id, { dateRemiseCles: dateRelative(-5), etatDesLieuxSortie: "conforme" });

  await page.goto("/#/");
  const ligne = ligneCarte(page, logement.numeroAppartement);
  await ligne.getByRole("link", { name: "Ouvrir l'écran Charges" }).click();

  await expect(page).toHaveURL(new RegExp(`#/charges\\?bailId=${bail.id}$`));
  await expect(page.getByRole("heading", { level: 1, name: "Charges" })).toBeVisible();
  await expect(page.getByLabel("Bail", { exact: true })).toHaveValue(bail.id);
  await expect(page.getByLabel("Bail", { exact: true }).locator("option:checked")).toContainText(
    `lot ${logement.numeroAppartement} (${libelleStatutBail("resilie").toLowerCase()})`
  );
  await expect(page.getByText("Aucun bilan calculé pour ce bail pour le moment.")).toBeVisible();
});

test("bail archivé avec une sortie active : proposé dans l'écran Charges", async ({ page, api, suffixe }) => {
  const { logement, bail } = await creerBailResilie(api, suffixe);
  await enregistrerSortieParApi(api, bail.id, { dateRemiseCles: dateRelative(-5), etatDesLieuxSortie: "conforme" });
  const archive = await modifier<BailApi>(api, `/baux/${bail.id}/archiver`);
  expect(archive.statut).toBe("archive");
  expect((await lireSortie(api, bail.id)).actif).not.toBeNull();

  await page.goto(`/#/charges?bailId=${bail.id}`);
  const selection = page.getByLabel("Bail", { exact: true });
  await expect(selection).toHaveValue(bail.id);
  await expect(selection.locator("option:checked")).toContainText(
    `lot ${logement.numeroAppartement} (${libelleStatutBail("archive").toLowerCase()})`
  );
  await expect(page.getByText("Aucun bilan calculé pour ce bail pour le moment.")).toBeVisible();
});

test("bail sans provisions : « Aucune régularisation… », ni lien vers Charges ni ligne dans la carte", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail } = await creerBailResilie(api, suffixe, { avecProvisions: false, avecDepot: false });
  await enregistrerSortieParApi(api, bail.id, { dateRemiseCles: dateRelative(-5), etatDesLieuxSortie: "conforme" });

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = sectionSortie(page);
  await expect(
    section.getByText(
      "Aucune régularisation des charges de sortie : aucune provision pour charges n'a été versée sur ce bail.",
      { exact: true }
    )
  ).toBeVisible();
  await expect(section.getByRole("link", { name: "Ouvrir l'écran Charges" })).toHaveCount(0);
  // Aucun dépôt : aucune ligne « Dépôt à restituer … : 0,00 € » (montants
  // nuls masqués, comme dans la carte).
  await expect(section.getByText("Dépôt à restituer")).toHaveCount(0);
  await expect(section.getByText("0,00 €")).toHaveCount(0);
  const sortie = await lireSortie(api, bail.id);
  expect(sortie.situation?.principal.montantDuCentimes).toBe(0);
  expect(sortie.regularisationCharges).toEqual({ etat: "sans_provisions" });

  // Ni dépôt à restituer ni régularisation à faire : absent de la carte.
  expect(await ligneCarteApi(api, bail.id)).toBeNull();
  // Absence vérifiée à l'écran APRÈS un signe positif du rendu de la carte :
  // un second bail, avec un dépôt à restituer, y figure (revue
  // financial-logic-reviewer : sans lui, l'absence pouvait être constatée
  // avant le rendu).
  // Suffixe préfixé : « A-t-<suffixe> » ne contient pas « — n°A-<suffixe> »
  // (le filtre de ligneCarte est une sous-chaîne).
  const temoin = await creerBailResilie(api, `t-${suffixe}`);
  await enregistrerSortieParApi(api, temoin.bail.id, { dateRemiseCles: dateRelative(-5), etatDesLieuxSortie: "conforme" });
  await page.goto("/#/");
  await expect(ligneCarte(page, temoin.logement.numeroAppartement)).toBeVisible();
  await expect(ligneCarte(page, logement.numeroAppartement)).toHaveCount(0);
});
