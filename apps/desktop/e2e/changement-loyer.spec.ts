import type { Page } from "@playwright/test";
import {
  creerBailActif,
  creerLogement,
  dateFr,
  erreurHttpAttendue,
  jourDuMois,
  lire,
  modifier,
  ouvrirAppartement,
  plusMois,
  type BailApi,
  type Logement,
  type PaiementApi
} from "./donnees";
import { dateRelative, erreursAttendues, expect, test } from "./fixtures";

// Lot B4 (décisions de Jimmy du 2026-12-11 16 h 04) : hors brouillon, le
// loyer est verrouillé dans « Modifier » ; il change par « Corriger le
// loyer » (erreur de saisie, motif obligatoire, aucune échéance modifiée,
// liste de celles à revoir) ou « Révision faite hors Briky » (refusée pour
// un logement classé F ou G, art. 17-1 III).

test.use({ erreursConsoleAttendues: erreursAttendues(erreurHttpAttendue(409, /\/baux\/[^/]+\/revisions-hors-briky$/)) });

function valeurAffichee(page: Page, libelle: string) {
  return page.locator("dl > div").filter({ has: page.getByText(libelle, { exact: true }) }).locator("dd");
}

async function ouvrirBailActuel(page: Page, logement: Logement): Promise<void> {
  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
}

test("corriger le loyer : loyer verrouillé dans « Modifier », correction avec motif, échéances à revoir listées et inchangées", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const dateDebut = jourDuMois(-1, 1);
  const { bail, echeanceEntree } = await creerBailActif(api, logement.appartement.id, { loyerMensuel: "800.00", dateDebut });

  await ouvrirBailActuel(page, logement);

  // Verrou du loyer dans « Modifier » (le reste reste modifiable).
  await page.getByRole("button", { name: "Modifier", exact: true }).click();
  await expect(page.getByLabel("Loyer mensuel")).toBeDisabled();
  await expect(
    page.getByText(
      "Hors brouillon, le loyer se change par « Corriger le loyer » ou « Révision faite hors Briky » (fiche du bail), ou par la révision proposée dans Tâches."
    )
  ).toBeVisible();
  await page.getByRole("button", { name: "Annuler", exact: true }).click();

  await page.getByRole("button", { name: "Corriger le loyer" }).click();
  const formulaire = page.getByRole("form", { name: "Corriger le loyer" });
  await formulaire.getByLabel("Loyer corrigé").fill("850,00");
  await formulaire.getByLabel("Motif (obligatoire)").fill("Erreur de saisie à la création du bail");
  await formulaire.getByRole("button", { name: "Enregistrer" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Loyer corrigé" })).toHaveText("Loyer corrigé : 850.00 €.");
  await expect(page.getByRole("note")).toHaveText(
    `Pensez à corriger les échéances déjà émises dont le loyer diffère du loyer corrigé (850,00 €) : échéance du ${dateFr(dateDebut)} (loyer 800,00 €). Aucune échéance n'a été modifiée ; les prochaines seront générées au loyer corrigé.`
  );
  await expect(valeurAffichee(page, "Loyer")).toHaveText("850.00 €");
  expect((await lire<BailApi>(api, `/baux/${bail.id}`)).loyerMensuel).toBe("850.00");
  // Aucune échéance modifiée (décision 2).
  const echeances = await lire<PaiementApi[]>(api, `/paiements?bailId=${bail.id}`);
  expect(echeances.find((e) => e.id === echeanceEntree.id)).toMatchObject({ montant: echeanceEntree.montant });
});

test("révision faite hors Briky : enregistrée avec date d'effet et motif ; refusée pour un logement classé G", async ({
  page,
  api,
  suffixe
}) => {
  const aujourdHui = dateRelative(0);
  const logement = await creerLogement(api, suffixe);
  const dateDebut = plusMois(aujourdHui, -14);
  const { bail } = await creerBailActif(api, logement.appartement.id, { loyerMensuel: "800.00", dateDebut });
  // Décision 4 de 16 h 40 : pas de révision sans trimestre de référence.
  await modifier<BailApi>(api, `/baux/${bail.id}`, { trimestreReferenceRevision: 2 });
  const dateEffet = plusMois(dateDebut, 12);

  await ouvrirBailActuel(page, logement);
  await page.getByRole("button", { name: "Révision faite hors Briky" }).click();
  const formulaire = page.getByRole("form", { name: "Révision faite hors Briky" });
  await expect(formulaire.getByLabel("Date d'effet")).toHaveAttribute("min", dateDebut);
  await expect(formulaire.getByLabel("Date d'effet")).toHaveAttribute("max", aujourdHui);
  await formulaire.getByLabel("Date d'effet").fill(dateEffet);
  await formulaire.getByLabel("Nouveau loyer").fill("812,40");
  await formulaire.getByLabel("Motif (obligatoire)").fill("Courrier de révision envoyé avant Briky");
  await formulaire.getByRole("button", { name: "Enregistrer" }).click();

  await expect(page.getByRole("status").filter({ hasText: "hors Briky" })).toHaveText(
    "Révision faite hors Briky enregistrée : 812.40 €."
  );
  await expect(valeurAffichee(page, "Loyer")).toHaveText("812.40 €");
  expect((await lire<BailApi>(api, `/baux/${bail.id}`)).loyerMensuel).toBe("812.40");

  // Logement classé G : le serveur refuse avec le message de la révision.
  await modifier(api, `/appartements/${logement.appartement.id}`, { classeDpe: "G" });
  await page.getByRole("button", { name: "Révision faite hors Briky" }).click();
  await formulaire.getByLabel("Date d'effet").fill(aujourdHui);
  await formulaire.getByLabel("Nouveau loyer").fill("830,00");
  await formulaire.getByLabel("Motif (obligatoire)").fill("Essai sur un logement classé G");
  await formulaire.getByRole("button", { name: "Enregistrer" }).click();
  await expect(formulaire.getByRole("alert")).toHaveText(
    "Révision impossible : le logement est classé F ou G au DPE. La révision du loyer ne peut pas être appliquée dans les logements de la classe F ou de la classe G (loi n° 89-462, art. 17-1, III)."
  );
  expect((await lire<BailApi>(api, `/baux/${bail.id}`)).loyerMensuel).toBe("812.40");
});
