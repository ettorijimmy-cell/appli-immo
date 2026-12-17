import type { Page } from "@playwright/test";
import { creer, dateFr, erreurHttpAttendue, lire, ouvrirAppartement, plusJours, plusMois } from "./donnees";
import {
  creerBailResilie,
  enregistrerSortieParApi,
  ligneCarte,
  ligneCarteApi,
  lireSortie,
  sectionSortie
} from "./donnees-sortie";
import { dateRelative, erreursAttendues, expect, test } from "./fixtures";

// Parcours 7 : régularisation des charges de sortie depuis l'écran Charges.
// Bail résilié (creerBailResilie) : loyer 700,00 € + 50,00 € de
// provisions ; l'échéance d'entrée (mois plein, décomposition figée
// 700,00 / 50,00) est payée 750,00 € le jour du début, donc 50,00 € de
// provisions perçues (calculerProvisionsRecuesEcheance : 75000 × 5000 /
// 75000 = 5000 centimes). Une dépense récupérable de 20,00 € trois jours
// après le début, et une non récupérable de 15,00 € le lendemain (exclue). L'échéance du mois de fin créée par la résiliation n'a
// aucun versement : elle ne compte pas.

interface BilanApi {
  periodeDebut: string;
  periodeFin: string;
  provisionsRecues: string;
  chargesReelles: string;
  solde: string;
  sens: string;
}

test.use({
  erreursConsoleAttendues: erreursAttendues(erreurHttpAttendue(409, /\/baux\/[0-9a-f-]+\/regularisation-charges$/))
});

function valeurBilan(page: Page, libelle: string) {
  return page
    .locator("dl > div")
    .filter({ has: page.getByText(libelle, { exact: true }) })
    .locator("dd");
}

test("bilan calculé, fin après la fin du bail, chevauchement et trou refusés, puis régularisation « faite »", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail, dateDebut, dateFin } = await creerBailResilie(api, suffixe);
  const dateRemise = dateRelative(-5);
  await enregistrerSortieParApi(api, bail.id, { dateRemiseCles: dateRemise, etatDesLieuxSortie: "conforme" });
  await creer(api, "/depenses", {
    categorie: "reparation_entretien",
    montant: "20.00",
    dateDepense: plusJours(dateDebut, 3),
    libelle: `Entretien e2e ${suffixe}`,
    recuperable: true,
    appartementId: logement.appartement.id
  });
  // Dépense NON récupérable dans la même période : elle ne compte pas
  // (filtre recuperable = true, décret n° 87-713).
  await creer(api, "/depenses", {
    categorie: "reparation_entretien",
    montant: "15.00",
    dateDepense: plusJours(dateDebut, 4),
    libelle: `Réparation non récupérable e2e ${suffixe}`,
    recuperable: false,
    appartementId: logement.appartement.id
  });
  const finPremierBilan = plusJours(dateDebut, 9);
  const historique = () => lire<BilanApi[]>(api, `/baux/${bail.id}/regularisation-charges/historique`);

  await page.goto(`/#/charges?bailId=${bail.id}`);
  await expect(page.getByLabel("Bail", { exact: true })).toHaveValue(bail.id);
  const debut = page.getByLabel("Début de période");
  const fin = page.getByLabel("Fin de période");
  const calculer = page.getByRole("button", { name: "Calculer le bilan maintenant" });
  // Période proposée : du début du bail à sa date de fin (antérieure à hier).
  await expect(debut).toHaveValue(dateDebut);
  await expect(fin).toHaveValue(dateFin);

  // Fin de période le lendemain de la fin du bail : refusée (décision du
  // 2026-12-02, 21 h 20). Ce refus passe avant « au plus tard hier » : sur
  // ce bail résilié, une fin aujourd'hui afficherait aussi ce message. Le
  // refus « au plus tard hier » reste couvert par les tests core et
  // d'intégration (bail sans date de fin).
  await fin.fill(plusJours(dateFin, 1));
  await calculer.click();
  await expect(page.getByRole("alert")).toHaveText(
    `La fin de période ne peut pas dépasser la fin du bail (${dateFr(dateFin)}) : les charges du logement après cette date ne concernent plus ce bail.`
  );
  expect(await historique()).toEqual([]);

  // Premier bilan, sur les dix premiers jours : 50,00 € de provisions,
  // 20,00 € de charges, 30,00 € en faveur du locataire.
  await fin.fill(finPremierBilan);
  await calculer.click();
  await expect(page.getByRole("heading", { level: 2, name: `Bilan le plus récent (${dateFr(dateDebut)} → ${dateFr(finPremierBilan)})` })).toBeVisible();
  await expect(valeurBilan(page, "Provisions perçues")).toHaveText("50.00 €");
  await expect(valeurBilan(page, "Charges réelles récupérables")).toHaveText("20.00 €");
  await expect(valeurBilan(page, "Solde")).toHaveText("30.00 €");
  await expect(valeurBilan(page, "Sens")).toHaveText("En faveur du locataire");
  // Après un calcul, la suite logique est proposée.
  await expect(debut).toHaveValue(plusJours(finPremierBilan, 1));
  await expect(fin).toHaveValue(dateFin);

  // Période qui chevauche le premier bilan : refusée.
  await debut.fill(plusJours(dateDebut, 5));
  await calculer.click();
  await expect(page.getByRole("alert")).toHaveText(
    `Cette période chevauche le bilan déjà calculé du ${dateFr(dateDebut)} au ${dateFr(finPremierBilan)}. Un nouveau bilan peut commencer le ${dateFr(plusJours(finPremierBilan, 1))}, lendemain du dernier bilan calculé.`
  );
  expect(await historique()).toHaveLength(1);

  // Période non contiguë (un jour de trou après le premier bilan) : refusée
  // (règle « pas de trou », décision du 2026-12-02).
  await debut.fill(plusJours(finPremierBilan, 2));
  await calculer.click();
  await expect(page.getByRole("alert")).toHaveText(
    `Cette période laisse un trou après le dernier bilan calculé (du ${dateFr(dateDebut)} au ${dateFr(finPremierBilan)}) : un nouveau bilan doit commencer le ${dateFr(plusJours(finPremierBilan, 1))}, lendemain du dernier bilan calculé.`
  );
  expect(await historique()).toHaveLength(1);

  // Second bilan jusqu'à la date de fin : rien perçu, rien dépensé.
  await debut.fill(plusJours(finPremierBilan, 1));
  await calculer.click();
  await expect(
    page.getByRole("heading", { level: 2, name: `Bilan le plus récent (${dateFr(plusJours(finPremierBilan, 1))} → ${dateFr(dateFin)})` })
  ).toBeVisible();
  await expect(valeurBilan(page, "Solde")).toHaveText("0.00 €");
  await expect(valeurBilan(page, "Sens")).toHaveText("À l'équilibre");
  await expect(
    page.getByText(`Toute la période de ce bail est déjà régularisée (jusqu'au ${dateFr(dateFin)}, date de fin du bail).`, {
      exact: true
    })
  ).toBeVisible();
  await expect(calculer).toHaveCount(0);

  // Par l'API, au centime.
  expect(await historique()).toEqual([
    expect.objectContaining({
      periodeDebut: plusJours(finPremierBilan, 1),
      periodeFin: dateFin,
      provisionsRecues: "0.00",
      chargesReelles: "0.00",
      solde: "0.00",
      sens: "equilibre"
    }),
    expect.objectContaining({
      periodeDebut: dateDebut,
      periodeFin: finPremierBilan,
      provisionsRecues: "50.00",
      chargesReelles: "20.00",
      solde: "30.00",
      sens: "faveur_locataire"
    })
  ]);

  // La régularisation de sortie passe à « faite ».
  expect((await lireSortie(api, bail.id)).regularisationCharges).toEqual({ etat: "faite" });
  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = sectionSortie(page);
  await expect(section.getByText("Régularisation des charges de sortie faite.", { exact: true })).toBeVisible();
  await expect(section.getByRole("link", { name: "Ouvrir l'écran Charges" })).toHaveCount(0);
});

test("immeuble collectif avec provision conservée : régularisation provisoire, puis définitive à saisir comme solde", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail, dateDebut, dateFin } = await creerBailResilie(api, suffixe);
  const dateRemise = dateRelative(-5);
  const dateApprobation = dateRelative(-2);
  // Provision de 100,00 € : au plus 20 % du dépôt reçu (140,00 €).
  await enregistrerSortieParApi(api, bail.id, {
    dateRemiseCles: dateRemise,
    etatDesLieuxSortie: "conforme",
    provisionConservee: "100.00",
    dateApprobationComptesImmeuble: dateApprobation
  });

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = sectionSortie(page);
  await expect(
    section.getByText(
      `Régularisation provisoire des charges de sortie à faire (période du ${dateFr(dateDebut)} au ${dateFr(dateFin)}). Date limite de restitution du dépôt : ${dateFr(plusMois(dateRemise, 1))}.`,
      { exact: true }
    )
  ).toBeVisible();
  const sortie = await lireSortie(api, bail.id);
  expect(sortie.regularisationCharges).toMatchObject({ etat: "a_faire", nature: "provisoire" });
  // Restitution en deux temps : 600,00 € (dépôt − provision) dans le mois
  // de la remise, puis le solde de 100,00 € dans le mois qui suit
  // l'approbation des comptes ; préremplissage de la restitution provisoire
  // avec le motif « provision immeuble collectif » (revue
  // financial-logic-reviewer).
  expect(sortie.situation?.principal).toMatchObject({
    montantDuCentimes: 60000,
    dateLimite: plusMois(dateRemise, 1),
    dateReglement: null
  });
  expect(sortie.situation?.solde).toMatchObject({
    montantDuCentimes: 10000,
    dateLimite: plusMois(dateApprobation, 1),
    dateReglement: null
  });
  expect(sortie.preremplissage).toEqual({
    nature: "principal",
    montantOrigineCentimes: 70000,
    montantRembourseCentimes: 60000,
    motifRetenue: "provision_immeuble_collectif"
  });

  // Bilan sur toute la période proposée, depuis le lien de la sortie.
  await section.getByRole("link", { name: "Ouvrir l'écran Charges" }).click();
  await expect(page.getByLabel("Bail", { exact: true })).toHaveValue(bail.id);
  await page.getByRole("button", { name: "Calculer le bilan maintenant" }).click();
  await expect(page.getByRole("heading", { level: 2, name: `Bilan le plus récent (${dateFr(dateDebut)} → ${dateFr(dateFin)})` })).toBeVisible();
  await expect(valeurBilan(page, "Provisions perçues")).toHaveText("50.00 €");
  await expect(valeurBilan(page, "Charges réelles récupérables")).toHaveText("0.00 €");
  await expect(valeurBilan(page, "Solde")).toHaveText("50.00 €");
  await expect(valeurBilan(page, "Sens")).toHaveText("En faveur du locataire");
  expect(await lire<BilanApi[]>(api, `/baux/${bail.id}/regularisation-charges/historique`)).toEqual([
    expect.objectContaining({
      periodeDebut: dateDebut,
      periodeFin: dateFin,
      provisionsRecues: "50.00",
      chargesReelles: "0.00",
      solde: "50.00",
      sens: "faveur_locataire"
    })
  ]);

  // La régularisation définitive (solde du dépôt) reste à faire, dans le
  // mois qui suit l'approbation des comptes (art. 22, al. 5).
  const dateLimiteSolde = plusMois(dateApprobation, 1);
  expect((await lireSortie(api, bail.id)).regularisationCharges).toEqual({
    etat: "definitive_a_faire",
    dateLimite: dateLimiteSolde,
    libelleDateManquante: null
  });
  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  await expect(
    section.getByText(
      `Régularisation définitive des charges de sortie à faire, à saisir comme solde du dépôt : au plus tard le ${dateFr(dateLimiteSolde)}.`,
      { exact: true }
    )
  ).toBeVisible();
  await expect(section.getByRole("link", { name: "Ouvrir l'écran Charges" })).toHaveCount(0);

  // Carte : la ligne reste (restitution due, régularisation définitive à
  // faire), sans lien vers Charges.
  await page.goto("/#/");
  const ligne = ligneCarte(page, logement.numeroAppartement);
  await expect(ligne).toContainText(
    `Régularisation définitive des charges de sortie à faire, à saisir comme solde du dépôt : au plus tard le ${dateFr(dateLimiteSolde)}.`
  );
  await expect(ligne.getByRole("link", { name: "Ouvrir l'écran Charges" })).toHaveCount(0);
  expect((await ligneCarteApi(api, bail.id))?.regularisationCharges).toEqual({
    etat: "definitive_a_faire",
    dateLimite: dateLimiteSolde,
    libelleDateManquante: null
  });
});
