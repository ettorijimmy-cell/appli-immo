import { creerBailActif, creerLogement, erreurHttpAttendue, jourDuMois, lire, ouvrirRevenus, type PaiementApi } from "./donnees";
import { erreursAttendues, expect, test } from "./fixtures";

// « Nouveau paiement » d'un loyer (décision 41 de Jimmy du 2026-12-17) :
// « dont charges » prérempli avec les provisions du bail pour le mois, loyer
// hors charges = total − charges, refus au-delà du total. « Compléter loyer /
// charges » : quittance-tache.spec.ts.

test.use({ erreursConsoleAttendues: erreursAttendues(erreurHttpAttendue(400, /\/paiements$/)) });

test("nouveau paiement : « dont charges » prérempli, modifiable, refusé au-delà du total, détail enregistré", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail, echeanceEntree } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "650.00",
    provisionsCharges: "30.00",
    dateDebut: jourDuMois(-3, 15)
  });
  const dateEcheance = jourDuMois(-1, 5);

  await ouvrirRevenus(page);
  await page.getByRole("button", { name: "Nouveau paiement" }).click();
  await page.getByLabel("Bail", { exact: true }).selectOption(bail.id);
  const charges = page.getByLabel("dont charges", { exact: true });
  const echeance = page.getByLabel("Échéance", { exact: true });

  // Vide tant que le mois n'est pas connu ; au prorata le mois d'entrée,
  // comme l'échéance créée par l'activation ; puis mois plein.
  await expect(charges).toHaveValue("");
  await echeance.fill(jourDuMois(-3, 15));
  await expect(charges).toHaveValue(echeanceEntree.charges ?? "absent");
  await echeance.fill(dateEcheance);
  await expect(charges).toHaveValue("30.00");
  await page.getByLabel("Montant dû", { exact: true }).fill("680");
  await expect(page.getByText("Loyer hors charges : 650,00 €.")).toBeVisible();

  // Seul un loyer a ce champ.
  await page.getByLabel("Type", { exact: true }).selectOption("charges");
  await expect(charges).toBeHidden();
  await page.getByLabel("Type", { exact: true }).selectOption("loyer");
  await expect(charges).toHaveValue("30.00");

  // Au-delà du total : refusé, rien de créé.
  const creerPaiement = page.getByRole("button", { name: "Créer le paiement" });
  await charges.fill("680,01");
  await creerPaiement.click();
  await expect(page.getByRole("alert")).toHaveText(
    "Les charges (680,01 €) ne peuvent pas dépasser le montant de l'échéance (680,00 €)."
  );
  expect(await lire<PaiementApi[]>(api, `/paiements?bailId=${bail.id}`)).toEqual([echeanceEntree]);

  await charges.fill("35,50");
  await expect(page.getByText("Loyer hors charges : 644,50 €.")).toBeVisible();
  await creerPaiement.click();
  await expect(creerPaiement).toBeHidden();
  const creees = (await lire<PaiementApi[]>(api, `/paiements?bailId=${bail.id}`)).filter((p) => p.id !== echeanceEntree.id);
  expect(creees).toMatchObject([{ montant: "680.00", loyerHorsCharges: "644.50", charges: "35.50", dateEcheance }]);
});
