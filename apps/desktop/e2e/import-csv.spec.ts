import { writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { montantEnCentimes } from "core";
import {
  creerBailActif,
  creerEcheanceLoyer,
  creerLogement,
  creerVersement,
  dateFr,
  jourDuMois,
  lire,
  ouvrirRevenus,
  plusJours,
  type PaiementApi
} from "./donnees";
import { dateRelative, expect, test } from "./fixtures";

// Parcours 11 (1/2) : import d'un relevé bancaire CSV (Finances ›
// Transactions › Import CSV, ImportCsvFusionneView).
//
// Ce que fait le code (lu avant d'écrire ce test) :
// - parserReleveCsv (packages/core) : en-tête obligatoire, colonnes par nom
//   (date, libellé, montant signé, ou débit/crédit), date JJ/MM/AAAA ou
//   AAAA-MM-JJ, virgule décimale acceptée ;
// - proposerRapprochements (packages/core) : une ligne de crédit n'est
//   proposée que contre une échéance impayée ou partielle dont le SOLDE
//   RESTANT est égal au centime près, la date à 5 jours près de
//   l'échéance ; rien n'est jamais écrit à l'analyse ;
// - « Confirmer ce rapprochement » ajoute un versement (montant de la
//   ligne, date de la ligne, mode virement, libellé en référence) ;
// - les lignes de débit sont proposées comme dépenses, jamais comme loyers.
// AUCUNE règle de dédoublonnage au réimport n'existe (pas de contrôle de
// la référence ni de la ligne déjà importée) : un réimport ne recrée rien
// ici seulement parce que les échéances rapprochées sont payées et ne sont
// donc plus candidates (voir tmp/docs-a-faire-tests-desktop.md).
//
// Montants inhabituels (913,56 = 871,37 + 42,19 ; 413,56 ; 123,45),
// propres à ce test : le rapprochement cherche dans TOUTES les échéances
// impayées de l'organisation de test, donc aussi dans les données laissées
// par les tests précédents du même lancement (un seul worker, base
// partagée). Les comptes globaux (« N proposition(s) ») supposent qu'aucun
// autre test ne crée d'échéance à ces montants : à garder en tête.
//
// Dates : toutes calculées depuis une seule date du jour, dans le passé
// (un relevé n'a jamais de date future), aux mêmes écarts quel que soit le
// jour du mois.

const LOYER = { loyerMensuel: "871.37", provisionsCharges: "42.19" };

// referenceRapprochement n'est jamais relu par l'API (VersementsService,
// versDto : libellé bancaire externe, ni exposé ni synchronisé) : il est
// vérifié dans le corps de la requête envoyée par l'écran.
interface VersementLu {
  id: string;
  paiementId: string;
  montant: string;
  dateVersement: string;
  mode: string;
  archivedAt: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function corpsDuVersementEnvoye(page: Page) {
  return page
    .waitForRequest((requete) => requete.method() === "POST" && new URL(requete.url()).pathname === "/versements")
    .then((requete) => requete.postDataJSON() as Record<string, unknown>);
}

function sectionRevenus(page: Page) {
  return page
    .locator("div")
    .filter({ has: page.getByRole("heading", { level: 2, name: "Revenus à rapprocher" }) })
    .last();
}

function sectionDepenses(page: Page) {
  return page
    .locator("div")
    .filter({ has: page.getByRole("heading", { level: 2, name: "Dépenses à créer" }) })
    .last();
}

// Carte d'une ligne du relevé dans une section : son texte « date — montant
// € — libellé », tel qu'affiché.
function carteLigne(section: ReturnType<typeof sectionRevenus>, date: string, montant: string, libelle: string) {
  return section.locator("div.rounded-lg").filter({ hasText: `${dateFr(date)} — ${montant} € — ${libelle}` });
}

test("import CSV : ligne exacte, solde d'une échéance partielle, ligne sans correspondance, débit ; confirmation ; réimport sans nouvel effet", async ({
  page,
  api,
  suffixe
}, testInfo) => {
  const aujourdhui = dateRelative(0);
  const logement = await creerLogement(api, suffixe);
  const { bail, echeanceEntree } = await creerBailActif(api, logement.appartement.id, {
    ...LOYER,
    // Le 1er du mois, il y a trois mois : échéance d'entrée pleine, de même
    // montant que A et B (913,56), à plus de 55 jours de toute ligne.
    dateDebut: jourDuMois(-3, 1)
  });
  expect(echeanceEntree.montant).toBe("913.56");
  // Échéance A : impayée, 913,56, il y a 34 jours. Échéance B : 913,56, il
  // y a 4 jours, dont 500,00 déjà reçus (partielle, solde 413,56).
  const echeanceA = await creerEcheanceLoyer(api, bail.id, "913.56", plusJours(aujourdhui, -34));
  const echeanceB = await creerEcheanceLoyer(api, bail.id, "913.56", plusJours(aujourdhui, -4));
  await creerVersement(api, echeanceB.id, "500.00", plusJours(aujourdhui, -4));
  expect(await lire<PaiementApi>(api, `/paiements/${echeanceB.id}`)).toMatchObject({ statut: "partiel" });

  // Relevé fictif, écrit par le test dans son dossier temporaire
  // (test-results), jamais de vraies données : séparateur « ; », dates
  // JJ/MM/AAAA, virgule décimale, comme un export bancaire français.
  // - ligne A : 913,56, 2 jours après l'échéance A ;
  // - ligne B : 413,56 (le solde de B), 3 jours après l'échéance B ;
  // - ligne « total » : 913,56, 1 jour après l'échéance B : le montant TOTAL
  //   de B ne doit plus être proposé (seul son solde l'est) ;
  // - ligne sans correspondance : 123,45 ;
  // - ligne de débit : -45,80.
  const dateLigneA = plusJours(aujourdhui, -32);
  const dateLigneB = plusJours(aujourdhui, -1);
  const dateLigneTotal = plusJours(aujourdhui, -3);
  const dateLigneSans = plusJours(aujourdhui, -1);
  const dateLigneDebit = plusJours(aujourdhui, -2);
  const libelleA = `VIR LOYER ${suffixe}`;
  const libelleB = `VIR SOLDE ${suffixe}`;
  const libelleTotal = `VIR TOTAL ${suffixe}`;
  const libelleSans = `VIR INCONNU ${suffixe}`;
  const libelleDebit = `PLOMBIER ${suffixe}`;
  const contenu = [
    "Date;Libellé;Montant",
    `${dateFr(dateLigneA)};${libelleA};913,56`,
    `${dateFr(dateLigneB)};${libelleB};413,56`,
    `${dateFr(dateLigneTotal)};${libelleTotal};913,56`,
    `${dateFr(dateLigneSans)};${libelleSans};123,45`,
    `${dateFr(dateLigneDebit)};${libelleDebit};-45,80`
  ].join("\n");
  const fichier = testInfo.outputPath("releve-e2e.csv");
  writeFileSync(fichier, contenu, "utf8");

  await ouvrirRevenus(page);
  await page.getByRole("button", { name: "Import CSV", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Import CSV" })).toBeVisible();
  const analyser = page.getByRole("button", { name: "Analyser le relevé" });
  await expect(analyser).toBeDisabled();
  await page.locator('input[type="file"]').setInputFiles(fichier);
  await expect(page.getByText("releve-e2e.csv", { exact: true })).toBeVisible();
  await analyser.click();

  // Aperçu : quatre lignes de crédit, deux propositions ; la ligne de débit
  // n'est proposée que comme dépense. Rien n'est écrit à l'analyse.
  const revenus = sectionRevenus(page);
  await expect(revenus.getByText(/ligne\(s\) de crédit/)).toHaveText("4 ligne(s) de crédit, 2 proposition(s) de rapprochement.");
  await expect(sectionDepenses(page).getByText(/ligne\(s\) lues/)).toHaveText(
    "5 ligne(s) lues, dont 1 candidate(s) de dépense (lignes de débit)."
  );
  const carteA = carteLigne(revenus, dateLigneA, "913,56", libelleA);
  const carteB = carteLigne(revenus, dateLigneB, "413,56", libelleB);
  const carteTotal = carteLigne(revenus, dateLigneTotal, "913,56", libelleTotal);
  const carteSans = carteLigne(revenus, dateLigneSans, "123,45", libelleSans);
  await expect(carteSans).toContainText("Aucun paiement correspondant trouvé.");
  // Première analyse : aucune ligne n'a encore été rapprochée.
  await expect(revenus.getByText(/Ligne déjà rapprochée/)).toHaveCount(0);
  // Le montant total de B (913,56), un jour après son échéance, n'est plus
  // proposé : seul le solde restant compte.
  await expect(carteTotal).toContainText("Aucun paiement correspondant trouvé.");
  await expect(carteLigne(revenus, dateLigneDebit, "-45,80", libelleDebit)).toHaveCount(0);
  const candidatA = carteA.getByRole("listitem").filter({ hasText: `n°${logement.numeroAppartement}` });
  const candidatB = carteB.getByRole("listitem").filter({ hasText: `n°${logement.numeroAppartement}` });
  // Un seul candidat de ce logement par ligne : l'échéance A pour 913,56
  // (pas l'échéance d'entrée, de même montant mais à deux mois), l'échéance
  // B pour son solde de 413,56 (montant dû affiché : le total).
  await expect(candidatA).toHaveCount(1);
  await expect(candidatA).toContainText(`913.56 € dû le ${dateFr(echeanceA.dateEcheance)} — critères : montant, date`);
  await expect(candidatA).not.toContainText("solde restant");
  await expect(candidatB).toHaveCount(1);
  // Échéance partielle : le solde restant est affiché à côté du montant dû
  // (fix 4.2 du 2026-12-03).
  await expect(candidatB).toContainText(
    `913.56 € dû le ${dateFr(echeanceB.dateEcheance)} (solde restant 413.56 €) — critères : montant, date`
  );
  expect(await lire<VersementLu[]>(api, `/versements?paiementId=${echeanceA.id}`)).toEqual([]);
  expect((await lire<VersementLu[]>(api, `/versements?paiementId=${echeanceB.id}`)).map((v) => v.montant)).toEqual(["500.00"]);
  expect(await lire<PaiementApi>(api, `/paiements/${echeanceA.id}`)).toMatchObject({ statut: "impaye" });
  expect(await lire<PaiementApi>(api, `/paiements/${echeanceB.id}`)).toMatchObject({ statut: "partiel" });
  expect((await lire<{ libelle: string }[]>(api, "/depenses")).filter((d) => d.libelle === libelleDebit)).toEqual([]);

  // Confirmation, ligne par ligne : un versement chacune, au centime, daté
  // de la ligne, référence = libellé du relevé.
  const envoiA = corpsDuVersementEnvoye(page);
  await candidatA.getByRole("button", { name: "Confirmer ce rapprochement" }).click();
  await expect(carteA).toContainText("Rapproché");
  expect(await envoiA).toEqual({
    paiementId: echeanceA.id,
    montant: "913.56",
    mode: "virement",
    dateVersement: dateLigneA,
    referenceRapprochement: libelleA,
    // Lot 1b : un identifiant client par ligne de relevé.
    identifiantClient: expect.stringMatching(UUID)
  });
  const envoiB = corpsDuVersementEnvoye(page);
  await candidatB.getByRole("button", { name: "Confirmer ce rapprochement" }).click();
  await expect(carteB).toContainText("Rapproché");
  expect(await envoiB).toEqual({
    paiementId: echeanceB.id,
    montant: "413.56",
    mode: "virement",
    dateVersement: dateLigneB,
    referenceRapprochement: libelleB,
    identifiantClient: expect.stringMatching(UUID)
  });
  // Deux lignes : deux identifiants distincts.
  expect((await envoiA)["identifiantClient"]).not.toBe((await envoiB)["identifiantClient"]);
  await expect(page.getByRole("alert")).toHaveCount(0);

  const versementsA = await lire<VersementLu[]>(api, `/versements?paiementId=${echeanceA.id}`);
  expect(versementsA).toEqual([
    expect.objectContaining({ montant: "913.56", dateVersement: dateLigneA, mode: "virement", archivedAt: null })
  ]);
  const versementsB = await lire<VersementLu[]>(api, `/versements?paiementId=${echeanceB.id}`);
  expect(versementsB.map((v) => v.montant).sort()).toEqual(["413.56", "500.00"]);
  expect(versementsB.find((v) => v.montant === "413.56")).toMatchObject({
    dateVersement: dateLigneB,
    mode: "virement",
    archivedAt: null
  });
  // Au centime : 500,00 + 413,56 = 913,56, le montant dû.
  expect(versementsB.reduce((total, v) => total + montantEnCentimes(v.montant), 0)).toBe(91356);
  expect(await lire<PaiementApi>(api, `/paiements/${echeanceA.id}`)).toMatchObject({ montant: "913.56", statut: "paye" });
  expect(await lire<PaiementApi>(api, `/paiements/${echeanceB.id}`)).toMatchObject({ montant: "913.56", statut: "paye" });
  // L'échéance d'entrée, de même montant, n'est pas touchée.
  expect(await lire<PaiementApi>(api, `/paiements/${echeanceEntree.id}`)).toMatchObject({ montant: "913.56", statut: "impaye" });
  expect(await lire<VersementLu[]>(api, `/versements?paiementId=${echeanceEntree.id}`)).toEqual([]);

  // Réimport du même relevé (copie sous un autre nom) : les deux échéances
  // étant payées, plus aucune proposition ; aucun versement de plus.
  const copie = testInfo.outputPath("releve-e2e-bis.csv");
  writeFileSync(copie, contenu, "utf8");
  await page.locator('input[type="file"]').setInputFiles(copie);
  await expect(page.getByText("releve-e2e-bis.csv", { exact: true })).toBeVisible();
  await analyser.click();
  await expect(revenus.getByText(/ligne\(s\) de crédit/)).toHaveText("4 ligne(s) de crédit, 0 proposition(s) de rapprochement.");
  for (const carte of [carteA, carteB, carteTotal, carteSans]) {
    await expect(carte).toContainText("Aucun paiement correspondant trouvé.");
    await expect(carte).not.toContainText("Rapproché");
  }
  // Avertissement 4.3 (décision du 2026-12-03) : les lignes A et B, déjà
  // rapprochées aujourd'hui (même libellé, même date, même montant qu'un
  // versement actif), sont signalées ; jamais les autres.
  const avertissement = `Ligne déjà rapprochée le ${dateFr(aujourdhui)} (même libellé, même date, même montant) : vérifiez qu'il ne s'agit pas du même virement avant de la confirmer de nouveau.`;
  await expect(carteA).toContainText(avertissement);
  await expect(carteB).toContainText(avertissement);
  await expect(carteTotal).not.toContainText("déjà rapprochée");
  await expect(carteSans).not.toContainText("déjà rapprochée");
  expect(await lire<VersementLu[]>(api, `/versements?paiementId=${echeanceA.id}`)).toEqual(versementsA);
  expect(await lire<VersementLu[]>(api, `/versements?paiementId=${echeanceB.id}`)).toEqual(versementsB);
  expect(await lire<VersementLu[]>(api, `/versements?paiementId=${echeanceEntree.id}`)).toEqual([]);
  expect(await lire<PaiementApi>(api, `/paiements/${echeanceA.id}`)).toMatchObject({ statut: "paye" });
  expect(await lire<PaiementApi>(api, `/paiements/${echeanceB.id}`)).toMatchObject({ statut: "paye" });
  expect(await lire<PaiementApi>(api, `/paiements/${echeanceEntree.id}`)).toMatchObject({ statut: "impaye" });
});

// Défaut 4.2 du parcours 11 (décision du 2026-12-03, 16 h 42) : un
// double-clic sur « Confirmer ce rapprochement » créait deux versements
// (trop-perçu). Le bouton est désactivé pendant l'envoi : un seul versement.
// Montants propres à ce test (787,43 = 750,21 + 37,22), distincts du test
// précédent.
test("import CSV : un double-clic sur « Confirmer ce rapprochement » ne crée qu'un versement", async ({
  page,
  api,
  suffixe
}, testInfo) => {
  const aujourdhui = dateRelative(0);
  const logement = await creerLogement(api, suffixe);
  const { bail } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "750.21",
    provisionsCharges: "37.22",
    dateDebut: jourDuMois(-3, 1)
  });
  const echeance = await creerEcheanceLoyer(api, bail.id, "787.43", plusJours(aujourdhui, -6));
  const dateLigne = plusJours(aujourdhui, -4);
  const libelle = `VIR DOUBLE ${suffixe}`;
  const fichier = testInfo.outputPath("releve-double-clic.csv");
  writeFileSync(fichier, ["Date;Libellé;Montant", `${dateFr(dateLigne)};${libelle};787,43`].join("\n"), "utf8");

  await ouvrirRevenus(page);
  await page.getByRole("button", { name: "Import CSV", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles(fichier);
  await page.getByRole("button", { name: "Analyser le relevé" }).click();
  const carte = carteLigne(sectionRevenus(page), dateLigne, "787,43", libelle);
  const candidat = carte.getByRole("listitem").filter({ hasText: `n°${logement.numeroAppartement}` });
  await expect(candidat).toHaveCount(1);

  await candidat.getByRole("button", { name: "Confirmer ce rapprochement" }).dblclick();
  await expect(carte).toContainText("Rapproché");

  const versements = await lire<VersementLu[]>(api, `/versements?paiementId=${echeance.id}`);
  expect(versements).toEqual([expect.objectContaining({ montant: "787.43", dateVersement: dateLigne, archivedAt: null })]);
  expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({ montant: "787.43", statut: "paye" });
});

// Second message de 4.3 (décisions de Jimmy du 2026-12-04, 08 h 40 et
// 09 h 15) : un versement saisi À LA MAIN (sans référence) du même montant,
// daté à quelques jours près de la ligne (fenêtre du rapprochement, 5
// jours), existe déjà sur l'échéance proposée : le candidat est signalé, la
// confirmation reste possible (aucun refus). Cas type : saisie à la date
// d'échéance, virement bancaire 2 jours plus tard. Montants propres à ce
// test (642,18 = 612,18 + 30,00 ; moitié 321,09).
const MESSAGE_VERSEMENT_SIMILAIRE =
  "Un versement actif du même montant, daté à quelques jours près, existe déjà sur cette échéance : vérifiez qu'il ne s'agit pas du même virement avant de confirmer.";

test("import CSV : versement déjà saisi à la main (même montant, daté à quelques jours près) signalé sur le candidat, sans refus", async ({
  page,
  api,
  suffixe
}, testInfo) => {
  const aujourdhui = dateRelative(0);
  const logement = await creerLogement(api, suffixe);
  const { bail } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "612.18",
    provisionsCharges: "30.00",
    dateDebut: jourDuMois(-3, 1)
  });
  const dateEcheance = plusJours(aujourdhui, -5);
  const echeance = await creerEcheanceLoyer(api, bail.id, "642.18", dateEcheance);
  const dateVirement = plusJours(aujourdhui, -3);
  // Saisi à la main dans Finances (API, sans référence de relevé), daté de
  // l'échéance et non du virement bancaire.
  await creerVersement(api, echeance.id, "321.09", dateEcheance);
  const libelle = `VIR MANUEL ${suffixe}`;
  const fichier = testInfo.outputPath("releve-deja-saisi.csv");
  writeFileSync(fichier, ["Date;Libellé;Montant", `${dateFr(dateVirement)};${libelle};321,09`].join("\n"), "utf8");

  await ouvrirRevenus(page);
  await page.getByRole("button", { name: "Import CSV", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles(fichier);
  await page.getByRole("button", { name: "Analyser le relevé" }).click();
  const carte = carteLigne(sectionRevenus(page), dateVirement, "321,09", libelle);
  const candidat = carte.getByRole("listitem").filter({ hasText: `n°${logement.numeroAppartement}` });
  await expect(candidat).toHaveCount(1);
  await expect(candidat).toContainText(MESSAGE_VERSEMENT_SIMILAIRE);
  // Pas de référence de relevé : pas de message « déjà rapprochée ».
  await expect(carte).not.toContainText("déjà rapprochée");

  // Aucun refus : la confirmation reste possible (ici, à tort : 2 × 321,09).
  await candidat.getByRole("button", { name: "Confirmer ce rapprochement" }).click();
  await expect(carte).toContainText("Rapproché");
  const versements = await lire<VersementLu[]>(api, `/versements?paiementId=${echeance.id}`);
  expect(versements.map((v) => v.montant)).toEqual(["321.09", "321.09"]);
  expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({ statut: "paye" });
});

// Décision de Jimmy du 2026-12-04, 09 h 15 : quand la ligne est « déjà
// rapprochée le … », SEUL ce premier message s'affiche (le versement
// similaire sur le candidat est ce même rapprochement). Cas : échéance de
// 573,42 (543,42 + 30,00), une ligne de 286,71 rapprochée par le relevé
// (échéance partielle, solde 286,71), puis réimport du même relevé : la
// ligne est reproposée pour le solde, avec le premier message seulement.
test("import CSV : ligne déjà rapprochée reproposée pour le solde : seul « Ligne déjà rapprochée » s'affiche", async ({
  page,
  api,
  suffixe
}, testInfo) => {
  const aujourdhui = dateRelative(0);
  const logement = await creerLogement(api, suffixe);
  const { bail } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "543.42",
    provisionsCharges: "30.00",
    dateDebut: jourDuMois(-3, 1)
  });
  const echeance = await creerEcheanceLoyer(api, bail.id, "573.42", plusJours(aujourdhui, -5));
  // Premier versement de 286,71 saisi à la main : la ligne du relevé de
  // 286,71 correspond au solde (286,71).
  await creerVersement(api, echeance.id, "286.71", plusJours(aujourdhui, -5));
  const dateLigne = plusJours(aujourdhui, -3);
  const libelle = `VIR MOITIE ${suffixe}`;
  const fichier = testInfo.outputPath("releve-moitie.csv");
  writeFileSync(fichier, ["Date;Libellé;Montant", `${dateFr(dateLigne)};${libelle};286,71`].join("\n"), "utf8");

  await ouvrirRevenus(page);
  await page.getByRole("button", { name: "Import CSV", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles(fichier);
  const analyser = page.getByRole("button", { name: "Analyser le relevé" });
  await analyser.click();
  const carte = carteLigne(sectionRevenus(page), dateLigne, "286,71", libelle);
  const candidat = carte.getByRole("listitem").filter({ hasText: `n°${logement.numeroAppartement}` });
  // Premier import : le versement saisi à la main est signalé.
  await expect(candidat).toContainText(MESSAGE_VERSEMENT_SIMILAIRE);
  await candidat.getByRole("button", { name: "Confirmer ce rapprochement" }).click();
  await expect(carte).toContainText("Rapproché");

  // Annulation du versement saisi à la main : l'échéance redevient
  // partielle (solde 286,71) ; le réimport repropose la même ligne.
  const [saisiALaMain] = (await lire<VersementLu[]>(api, `/versements?paiementId=${echeance.id}`)).filter(
    (v) => v.dateVersement !== dateLigne
  );
  const annulation = await api.patch(`/versements/${saisiALaMain!.id}/annuler`);
  expect(annulation.status(), await annulation.text()).toBe(200);
  expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({ statut: "partiel" });

  const copie = testInfo.outputPath("releve-moitie-bis.csv");
  writeFileSync(copie, ["Date;Libellé;Montant", `${dateFr(dateLigne)};${libelle};286,71`].join("\n"), "utf8");
  await page.locator('input[type="file"]').setInputFiles(copie);
  await expect(page.getByText("releve-moitie-bis.csv", { exact: true })).toBeVisible();
  await analyser.click();
  await expect(candidat).toHaveCount(1);
  await expect(carte).toContainText(`Ligne déjà rapprochée le ${dateFr(aujourdhui)}`);
  await expect(carte).not.toContainText("daté à quelques jours près");
});

// Défaut T5 de l'audit du 2026-12-14 : le loyer d'un mois saisi par erreur
// sur l'échéance du mois suivant. La ligne bancaire est proposée pour
// l'échéance restée impayée, avec le signalement du versement de l'autre
// échéance (même montant, à 5 jours près) ; la confirmation reste possible.
// Montants propres à ce test (689,23 = 659,23 + 30,00).
test("import CSV : versement du même montant saisi sur une autre échéance du même bail signalé sur le candidat, sans refus", async ({
  page,
  api,
  suffixe
}, testInfo) => {
  const aujourdhui = dateRelative(0);
  const logement = await creerLogement(api, suffixe);
  const dateDebut = jourDuMois(-3, 1);
  const { bail, echeanceEntree } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "659.23",
    provisionsCharges: "30.00",
    dateDebut
  });
  // Échéance d'entrée (mois plein, même montant) payée : elle n'est pas
  // candidate, et son versement, ancien, est hors de la fenêtre.
  await creerVersement(api, echeanceEntree.id, echeanceEntree.montant, dateDebut);
  const echeanceDue = await creerEcheanceLoyer(api, bail.id, "689.23", plusJours(aujourdhui, -5));
  const echeanceSuivante = await creerEcheanceLoyer(api, bail.id, "689.23", plusJours(aujourdhui, 25));
  // Le virement de ce mois, saisi par erreur sur l'échéance suivante.
  await creerVersement(api, echeanceSuivante.id, "689.23", plusJours(aujourdhui, -4));
  const dateVirement = plusJours(aujourdhui, -3);
  const libelle = `VIR MAUVAIS MOIS ${suffixe}`;
  const fichier = testInfo.outputPath("releve-autre-echeance.csv");
  writeFileSync(fichier, ["Date;Libellé;Montant", `${dateFr(dateVirement)};${libelle};689,23`].join("\n"), "utf8");

  await ouvrirRevenus(page);
  await page.getByRole("button", { name: "Import CSV", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles(fichier);
  await page.getByRole("button", { name: "Analyser le relevé" }).click();
  const carte = carteLigne(sectionRevenus(page), dateVirement, "689,23", libelle);
  const candidat = carte.getByRole("listitem").filter({ hasText: `n°${logement.numeroAppartement}` });
  await expect(candidat).toHaveCount(1);
  await expect(candidat).toContainText(
    `Un versement actif du même montant, daté à quelques jours près, est déjà enregistré sur l'échéance du ${dateFr(echeanceSuivante.dateEcheance)} de ce bail : vérifiez qu'il n'a pas été saisi sur la mauvaise échéance avant de confirmer.`
  );
  await expect(candidat).not.toContainText(MESSAGE_VERSEMENT_SIMILAIRE);

  // Aucun refus.
  await candidat.getByRole("button", { name: "Confirmer ce rapprochement" }).click();
  await expect(carte).toContainText("Rapproché");
  expect(await lire<PaiementApi>(api, `/paiements/${echeanceDue.id}`)).toMatchObject({ statut: "paye" });
});
