import { montantEnCentimes } from "core";
import {
  creerBailActif,
  creerLogement,
  erreurHttpAttendue,
  jourDuMois,
  ligneDePaiement,
  lire,
  ouvrirRevenus,
  type PaiementApi,
  type VersementApi
} from "./donnees";
import { erreursAttendues, expect, test } from "./fixtures";

// Parcours 2 : encaissement. Un paiement (échéance) et ses versements saisis
// à l'écran avec la virgule décimale et l'espace des milliers ; 0 et les
// montants négatifs refusés avec le message de l'API (MontantSaisi,
// apps/backend/src/common/montant-saisi.decorator.ts) affiché dans le
// formulaire ; statut et montant reçu mis à jour à l'écran à chaque étape
// (impayé → partiel → payé), puis vérifiés au centime près par l'API.
//
// L'écran Finances n'affiche pas de « reste dû » : seulement le montant de
// l'échéance, le montant reçu « (reçu … €) » et le statut brut de l'API.

const MESSAGE_ECHEANCE_NUL = "Montant invalide pour « montant de l'échéance » : il doit être supérieur à 0 €.";
const MESSAGE_ECHEANCE_NEGATIF = "Montant invalide pour « montant de l'échéance » : il ne peut pas être négatif.";
const MESSAGE_VERSEMENT_NUL = "Montant invalide pour « montant du versement » : il doit être supérieur à 0 €.";
const MESSAGE_VERSEMENT_NEGATIF = "Montant invalide pour « montant du versement » : il ne peut pas être négatif.";

// Colonnes du tableau des paiements (FinancesListView).
const COLONNE_MONTANT = 4;
const COLONNE_STATUT = 5;

test.use({
  // Une ligne par saisie refusée (0 et négatif, échéance puis versement).
  erreursConsoleAttendues: erreursAttendues(
    erreurHttpAttendue(400, /\/paiements$/),
    erreurHttpAttendue(400, /\/versements$/)
  )
});

test("encaissement : saisie avec virgule, 0 et négatif refusés, impayé → partiel → payé", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail, echeanceEntree } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "1134.56",
    provisionsCharges: "100.00",
    dateDebut: jourDuMois(-3, 1)
  });
  const dateEcheance = jourDuMois(0, 5);

  await ouvrirRevenus(page);

  // Échéance saisie à l'écran : 0 puis négatif refusés, message de l'API
  // dans le formulaire, rien de créé.
  await page.getByRole("button", { name: "Nouveau paiement" }).click();
  await page.getByLabel("Bail", { exact: true }).selectOption(bail.id);
  await page.getByLabel("Échéance", { exact: true }).fill(dateEcheance);
  const montantDu = page.getByLabel("Montant dû", { exact: true });
  const creerPaiement = page.getByRole("button", { name: "Créer le paiement" });

  await montantDu.fill("0");
  await creerPaiement.click();
  await expect(page.getByRole("alert")).toHaveText(MESSAGE_ECHEANCE_NUL);
  await montantDu.fill("-12,50");
  await creerPaiement.click();
  await expect(page.getByRole("alert")).toHaveText(MESSAGE_ECHEANCE_NEGATIF);
  // Seule l'échéance d'entrée (créée à l'activation) existe.
  expect(await lire<PaiementApi[]>(api, `/paiements?bailId=${bail.id}`)).toEqual([echeanceEntree]);

  await montantDu.fill("1 234,56");
  await creerPaiement.click();
  await expect(creerPaiement).toBeHidden();

  const ligne = ligneDePaiement(page, logement.numeroAppartement, dateEcheance);
  await expect(ligne).toHaveCount(1);
  await expect(ligne.getByRole("cell").nth(COLONNE_MONTANT)).toHaveText("1234.56 €");
  await expect(ligne.getByRole("cell").nth(COLONNE_STATUT)).toHaveText("impaye");

  const creees = (await lire<PaiementApi[]>(api, `/paiements?bailId=${bail.id}`)).filter(
    (p) => p.id !== echeanceEntree.id
  );
  expect(creees).toHaveLength(1);
  const [paiement] = creees;
  expect(paiement).toMatchObject({ type: "loyer", montant: "1234.56", dateEcheance, statut: "impaye", archivedAt: null });
  // « dont charges » prérempli avec les provisions du bail, laissé tel quel.
  expect(paiement).toMatchObject({ loyerHorsCharges: "1134.56", charges: "100.00" });
  if (!paiement) throw new Error("paiement absent");

  // Versements : 0 puis négatif refusés, puis deux versements saisis avec
  // virgule (partiel, puis payé).
  await ligne.getByRole("button", { name: "Versements" }).click();
  await expect(page.getByText("Aucun versement pour le moment.")).toBeVisible();
  const ajouterUnVersement = page.getByRole("button", { name: "+ Ajouter un versement" });
  const montantVersement = page.getByLabel("Montant", { exact: true });
  const ajouter = page.getByRole("button", { name: "Ajouter", exact: true });

  await ajouterUnVersement.click();
  // Prérempli avec le montant de l'échéance.
  await expect(montantVersement).toHaveValue("1234.56");
  await montantVersement.fill("0");
  await ajouter.click();
  await expect(page.getByRole("alert")).toHaveText(MESSAGE_VERSEMENT_NUL);
  await montantVersement.fill("-5");
  await ajouter.click();
  await expect(page.getByRole("alert")).toHaveText(MESSAGE_VERSEMENT_NEGATIF);
  expect(await lire<VersementApi[]>(api, `/versements?paiementId=${paiement.id}`)).toEqual([]);

  await montantVersement.fill("1 000,50");
  await ajouter.click();
  await expect(ajouter).toBeHidden();
  await expect(ligne.getByRole("cell").nth(COLONNE_MONTANT)).toHaveText("1234.56 € (reçu 1000.50 €)");
  await expect(ligne.getByRole("cell").nth(COLONNE_STATUT)).toHaveText("partiel");
  expect(await lire<PaiementApi>(api, `/paiements/${paiement.id}`)).toMatchObject({ statut: "partiel" });

  await ajouterUnVersement.click();
  await montantVersement.fill("234,06");
  await ajouter.click();
  await expect(ajouter).toBeHidden();
  await expect(ligne.getByRole("cell").nth(COLONNE_MONTANT)).toHaveText("1234.56 € (reçu 1234.56 €)");
  await expect(ligne.getByRole("cell").nth(COLONNE_STATUT)).toHaveText("paye");

  // Par l'API, au centime : les deux versements tels que saisis, leur somme
  // égale exactement au montant de l'échéance, statut payé.
  const versements = await lire<VersementApi[]>(api, `/versements?paiementId=${paiement.id}`);
  expect(versements.map((v) => v.montant).sort()).toEqual(["1000.50", "234.06"]);
  expect(versements.every((v) => v.archivedAt === null)).toBe(true);
  const centimesRecus = versements.reduce((total, v) => total + montantEnCentimes(v.montant), 0);
  expect(centimesRecus).toBe(123456);
  expect(centimesRecus).toBe(montantEnCentimes(paiement.montant));
  expect(await lire<PaiementApi>(api, `/paiements/${paiement.id}`)).toMatchObject({
    montant: "1234.56",
    statut: "paye",
    archivedAt: null
  });
});
