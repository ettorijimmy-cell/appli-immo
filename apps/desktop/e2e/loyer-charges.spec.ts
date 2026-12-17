import {
  creerBailActif,
  creerEcheanceLoyer,
  creerLogement,
  erreurHttpAttendue,
  jourDuMois,
  ligneDePaiement,
  lire,
  ouvrirRevenus,
  type PaiementApi
} from "./donnees";
import { erreursAttendues, expect, test } from "./fixtures";

// « Nouveau paiement » d'un loyer (décision 41 de Jimmy du 2026-12-17) :
// « dont charges » prérempli avec les provisions du bail pour le mois, loyer
// hors charges = total − charges, refus au-delà du total. « Compléter loyer /
// charges » depuis Finances ; depuis la tâche : quittance-tache.spec.ts.

test.describe("compléter", () => {
  test.use({ erreursConsoleAttendues: erreursAttendues(erreurHttpAttendue(400, /\/completer-detail$/)) });

  test("Finances : compléter loyer / charges d'une échéance sans détail, refus au-delà du total, total inchangé", async ({
    page,
    api,
    suffixe
  }) => {
    const logement = await creerLogement(api, suffixe);
    const { bail, echeanceEntree } = await creerBailActif(api, logement.appartement.id, {
      loyerMensuel: "650.00",
      provisionsCharges: "30.00",
      dateDebut: jourDuMois(-3, 1)
    });
    const dateEcheance = jourDuMois(-1, 5);
    const echeance = await creerEcheanceLoyer(api, bail.id, "500.00", dateEcheance);

    await ouvrirRevenus(page);
    const ligne = ligneDePaiement(page, logement.numeroAppartement, dateEcheance);
    const completer = ligne.getByRole("button", { name: "Compléter loyer / charges" });
    await expect(completer).toBeVisible();
    // L'échéance créée par l'activation a déjà son détail.
    await expect(
      ligneDePaiement(page, logement.numeroAppartement, echeanceEntree.dateEcheance).getByRole("button", {
        name: "Compléter loyer / charges"
      })
    ).toHaveCount(0);

    await completer.click();
    const dialogue = page.getByRole("dialog", { name: "Compléter loyer / charges" });
    const charges = dialogue.getByLabel("dont charges", { exact: true });
    await expect(charges).toHaveValue("30.00");
    await charges.fill("500,01");
    await dialogue.getByRole("button", { name: "Enregistrer" }).click();
    await expect(dialogue.getByRole("alert")).toHaveText(
      "Les charges (500,01 €) ne peuvent pas dépasser le montant de l'échéance (500,00 €)."
    );
    expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toEqual(echeance);

    await charges.fill("22,06");
    await expect(dialogue).toContainText("Loyer hors charges : 477,94 €.");
    await dialogue.getByRole("button", { name: "Enregistrer" }).click();
    await expect(dialogue).toBeHidden();
    await expect(ligne).toHaveCount(1);
    await expect(completer).toHaveCount(0);
    expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({
      montant: "500.00",
      statut: "impaye",
      loyerHorsCharges: "477.94",
      charges: "22.06"
    });
  });
});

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
