import type { Page } from "@playwright/test";
import {
  creer,
  creerBailActif,
  creerLogement,
  creerVersement,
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

// Lot 5, D2 (décision 13, réponses de Jimmy du 2026-12-18) : provisions
// verrouillées dans « Modifier » hors brouillon ; « Corriger les
// provisions » (date d'effet, motif) recalcule les échéances impayées au
// mois plein datées à partir de la date d'effet et liste les autres.
// Bail : 700,00 € + 50,00 €, entré le 1er du mois il y a deux mois ;
// échéance d'entrée payée, échéance du mois dernier (détaillée) impayée.
test("corriger les provisions : verrou dans « Modifier », impayée recalculée, payée à revoir", async ({ page, api, suffixe }) => {
  const logement = await creerLogement(api, suffixe);
  const dateDebut = jourDuMois(-2, 1);
  const { bail, echeanceEntree } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "700.00",
    provisionsCharges: "50.00",
    dateDebut
  });
  await creerVersement(api, echeanceEntree.id, "750.00", dateDebut);
  const dateMoisDernier = jourDuMois(-1, 5);
  const moisDernier = await creer<PaiementApi>(api, "/paiements", {
    bailId: bail.id,
    type: "loyer",
    montant: "750.00",
    charges: "50.00",
    dateEcheance: dateMoisDernier
  });

  await ouvrirBailActuel(page, logement);
  await page.getByRole("button", { name: "Modifier", exact: true }).click();
  await expect(page.getByLabel("Provisions pour charges")).toBeDisabled();
  await expect(
    page.getByText(
      "Hors brouillon, les provisions se changent par « Corriger les provisions » (fiche du bail), avec une date d'effet et un motif."
    )
  ).toBeVisible();
  await page.getByRole("button", { name: "Annuler", exact: true }).click();

  await page.getByRole("button", { name: "Corriger les provisions" }).click();
  const formulaire = page.getByRole("form", { name: "Corriger les provisions" });
  await formulaire.getByLabel("Date d'effet").fill(dateDebut);
  await formulaire.getByLabel("Nouvelles provisions").fill("62,50");
  await formulaire.getByLabel("Motif (obligatoire)").fill("Provisions mal saisies à la création du bail");
  await formulaire.getByRole("button", { name: "Enregistrer" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Provisions pour charges corrigées" })).toHaveText(
    "Provisions pour charges corrigées : 62.50 €."
  );
  await expect(page.getByRole("note", { name: "Échéances et provisions" })).toHaveText(
    `Échéance impayée recalculée avec les nouvelles provisions (62,50 €) : ${dateFr(dateMoisDernier)} (762,50 €). À revoir à la main, non modifiées : ${dateFr(dateDebut)} (charges 50,00 €, versement déjà reçu). Les prochaines échéances seront générées avec les nouvelles provisions.`
  );
  await expect(valeurAffichee(page, "Provisions pour charges")).toHaveText("62.50 €");
  const echeances = await lire<(PaiementApi & { loyerHorsCharges: string | null; charges: string | null })[]>(
    api,
    `/paiements?bailId=${bail.id}`
  );
  expect(echeances.find((e) => e.id === moisDernier.id)).toMatchObject({ montant: "762.50", loyerHorsCharges: "700.00", charges: "62.50" });
  expect(echeances.find((e) => e.id === echeanceEntree.id)).toMatchObject({ montant: "750.00", charges: "50.00" });
  expect((await lire<BailApi>(api, `/baux/${bail.id}`)).provisionsCharges).toBe("62.50");
});
