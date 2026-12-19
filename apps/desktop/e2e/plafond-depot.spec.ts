import type { Page } from "@playwright/test";
import { forcerDepotBailEnBase } from "./base-e2e";
import {
  creer,
  creerBailActif,
  creerLogement,
  erreurHttpAttendue,
  jourDuMois,
  lire,
  modifier,
  ouvrirAppartement,
  plusMois,
  type BailApi,
  type Logement
} from "./donnees";
import { erreursAttendues, expect, test } from "./fixtures";

// Plafond légal du dépôt de garantie (lot A du 2026-12-11 ; loi n° 89-462,
// art. 22, al. 1 et 6, et art. 25-6) : indication sous le champ, refus du
// serveur affiché à la création ; dépôt et type verrouillés hors brouillon ;
// ancien bail au-delà du plafond signalé sur sa fiche, jamais bloqué.

test.use({ erreursConsoleAttendues: erreursAttendues(erreurHttpAttendue(400, /\/baux$/)) });

function valeurAffichee(page: Page, libelle: string) {
  return page.locator("dl > div").filter({ has: page.getByText(libelle, { exact: true }) }).locator("dd");
}

async function ouvrirBailActuel(page: Page, logement: Logement): Promise<void> {
  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
}

const REFUS_VIDE =
  "Le dépôt de garantie (1 000,00 €) dépasse le plafond légal pour un bail vide : un mois de loyer en principal, soit 800,00 € au plus (loi n° 89-462, art. 22).";

test("création : plafond indiqué sous le champ, refus du serveur affiché au-delà, rien n'est créé", async ({ page, api, suffixe }) => {
  const logement = await creerLogement(api, suffixe);
  const bauxDuLogement = () => lire<BailApi[]>(api, `/baux?appartementId=${logement.appartement.id}`);

  await ouvrirBailActuel(page, logement);
  await page.getByRole("button", { name: "Nouveau bail" }).click();
  await page.getByLabel("Date de début").fill(jourDuMois(0, 1));
  await page.getByLabel("Jour d'échéance (1-28)").fill("5");

  // Sans loyer : la règle, sans montant.
  await page.getByLabel("Loyer mensuel").fill("");
  await expect(
    page.getByText("Plafond légal : un mois de loyer en principal (loi n° 89-462, art. 22). Renseignez le loyer pour le calculer.")
  ).toBeVisible();

  await page.getByLabel("Loyer mensuel").fill("800,00");
  await page.getByLabel("Dépôt de garantie").fill("1000,00");
  await expect(page.getByText("Plafond légal : 800,00 € (un mois de loyer en principal, loi n° 89-462, art. 22).")).toBeVisible();
  await expect(page.getByText(REFUS_VIDE)).toBeVisible();

  // Meublé : deux mois (art. 25-6), le même dépôt passe sous le plafond.
  await page.getByLabel("Type", { exact: true }).selectOption("meuble");
  await expect(
    page.getByText("Plafond légal : 1 600,00 € (deux mois de loyer en principal, loi n° 89-462, art. 25-6).")
  ).toBeVisible();
  await expect(page.getByText(REFUS_VIDE)).toHaveCount(0);

  // Retour au vide : le serveur refuse, son message s'affiche ; rien n'est créé.
  await page.getByLabel("Type", { exact: true }).selectOption("vide");
  const creerBail = page.getByRole("button", { name: "Créer le bail" });
  await creerBail.click();
  await expect(page.getByRole("alert")).toHaveText(REFUS_VIDE);
  expect(await bauxDuLogement()).toEqual([]);

  // Dépôt ramené au plafond (égalité acceptée) : le bail est créé.
  await page.getByLabel("Dépôt de garantie").fill("800,00");
  await creerBail.click();
  await expect(valeurAffichee(page, "Statut")).toHaveText("Brouillon");
  await expect(valeurAffichee(page, "Dépôt de garantie")).toHaveText("800.00 €");
  expect(await bauxDuLogement()).toEqual([expect.objectContaining({ typeBail: "vide", loyerMensuel: "800.00", depotGarantie: "800.00" })]);
});

test("bail actif ancien au-delà du plafond : signalé sur la fiche, dépôt et type verrouillés, le reste modifiable", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "800.00",
    depotGarantie: "800.00",
    dateDebut: jourDuMois(-1, 1)
  });
  await forcerDepotBailEnBase(bail.id, "1000.00");

  await ouvrirBailActuel(page, logement);
  const avertissement = page.getByRole("alert").filter({ hasText: "Dépôt supérieur au plafond légal" });
  await expect(avertissement).toContainText(REFUS_VIDE);
  await expect(avertissement).toContainText("Ce bail n'est ni bloqué ni modifié.");

  await page.getByRole("button", { name: "Modifier", exact: true }).click();
  await expect(page.getByLabel("Date de début")).toBeDisabled();
  await expect(page.getByLabel("Type", { exact: true })).toBeDisabled();
  await expect(page.getByLabel("Dépôt de garantie")).toBeDisabled();
  await expect(
    page.getByText(
      "Dépôt et type non modifiables hors brouillon : le dépôt « ne doit faire l'objet d'aucune révision durant l'exécution du contrat de location » (loi n° 89-462, art. 22)."
    )
  ).toBeVisible();

  // Jamais bloqué : un autre champ s'enregistre, le dépôt n'est pas réécrit.
  await page.getByLabel("Jour d'échéance (1-28)").fill("12");
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(valeurAffichee(page, "Jour d'échéance")).toHaveText("12");
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "actif", jourEcheance: 12, depotGarantie: "1000.00", typeBail: "vide" });
});

// Point 39 (décision 2 du 2026-12-19) : plafond comparé au loyer hors
// charges à la signature. Décision 13 : une correction (erreur de saisie)
// faite avant toute indexation remplace le loyer à la signature ; après une
// indexation, une correction ne le change plus.
test("loyer indexé puis corrigé à la baisse (1 000 → 1 020 → 800) : un dépôt de 1 000 € n'est pas signalé", async ({ page, api, suffixe }) => {
  const logement = await creerLogement(api, suffixe);
  const dateDebut = plusMois(jourDuMois(0, 1), -14);
  const { bail } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "1000.00",
    depotGarantie: "1000.00",
    dateDebut
  });
  await modifier<BailApi>(api, `/baux/${bail.id}`, { trimestreReferenceRevision: 2 });
  await creer(api, `/baux/${bail.id}/revisions-hors-briky`, {
    dateEffet: plusMois(dateDebut, 12),
    nouveauLoyer: "1020.00",
    motif: "Révision e2e"
  });
  await creer(api, `/baux/${bail.id}/corriger-loyer`, { nouveauLoyer: "800.00", motif: "Loyer corrigé après la révision" });
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ loyerMensuel: "800.00", loyerSignature: "1000.00", depotGarantie: "1000.00" });

  await ouvrirBailActuel(page, logement);
  await expect(valeurAffichee(page, "Loyer")).toContainText("800");
  await expect(page.getByRole("alert").filter({ hasText: "Dépôt supérieur au plafond légal" })).toHaveCount(0);
});

test("erreur de saisie corrigée avant toute indexation (1 000 → 800) : un dépôt de 1 000 € est signalé (plafond de 800 €)", async ({ page, api, suffixe }) => {
  const logement = await creerLogement(api, suffixe);
  const { bail } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "1000.00",
    depotGarantie: "1000.00",
    dateDebut: jourDuMois(-1, 1)
  });
  await creer(api, `/baux/${bail.id}/corriger-loyer`, { nouveauLoyer: "800.00", motif: "Loyer saisi à 1 000 au lieu de 800" });
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ loyerMensuel: "800.00", loyerSignature: "800.00" });

  await ouvrirBailActuel(page, logement);
  await expect(valeurAffichee(page, "Loyer")).toContainText("800");
  await expect(page.getByRole("alert").filter({ hasText: "Dépôt supérieur au plafond légal" })).toContainText(REFUS_VIDE);
});
