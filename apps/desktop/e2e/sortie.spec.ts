import { citationDelaiArt22 } from "../src/renderer/src/lib/textes-sortie-locataire";
import { dateFr, erreurHttpAttendue, lire, ouvrirAppartement, plusJours, plusMois } from "./donnees";
import {
  creerBailResilie,
  enregistrerSortieParApi,
  ligneCarte,
  ligneCarteApi,
  lireSortie,
  sectionSortie
} from "./donnees-sortie";
import { dateRelative, erreursAttendues, expect, test } from "./fixtures";

// Parcours 5 : sortie du locataire (remise des clés, restitution du dépôt).
// Bail résilié par l'API (creerBailResilie) : dépôt de 700,00 € encaissé,
// immeuble collectif, provisions pour charges versées. Délais de l'art. 22
// recalculés ici (plusMois, indépendant de packages/core) ; la phrase de la
// loi vient de lib/textes-sortie-locataire.ts (citation exacte, décision 5).
//
// « Modification sur un bail archivé » : NON couverte. La section le
// permet (SortieLocataireSection, bouton « Modifier » pour un bail archivé),
// mais aucun écran ne l'affiche pour un bail archivé (BailActuelTab ne
// retient qu'un bail en cours ou résilié) — signalé à Jimmy, correctif à
// part. La modification est vérifiée ici sur le bail résilié.

test.use({ erreursConsoleAttendues: erreursAttendues(erreurHttpAttendue(400, /\/baux\/[0-9a-f-]+\/sortie$/)) });

test("remise des clés : dates refusées, date limite et art. 22, restitution préremplie, carte « Sorties à régulariser »", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail, echeanceDepot, dateDebut, dateFin } = await creerBailResilie(api, suffixe);
  if (!echeanceDepot) throw new Error("échéance du dépôt absente");
  const aujourdhui = dateRelative(0);
  const dateRemise = dateRelative(-5);
  const dateLimite = plusMois(dateRemise, 1);
  const texteObligation = `Dépôt à restituer au plus tard le ${dateFr(dateLimite)} : 700,00 €.`;
  const texteRegularisation = `Régularisation des charges de sortie à faire (période du ${dateFr(dateDebut)} au ${dateFr(dateFin)}). Date limite de restitution du dépôt : ${dateFr(dateLimite)}.`;

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = sectionSortie(page);
  await section.getByRole("button", { name: "Remise des clés", exact: true }).click();
  const date = section.getByLabel("Date de remise des clés");
  await section.getByLabel("État des lieux de sortie").selectOption("conforme");
  const enregistrer = section.getByRole("button", { name: "Enregistrer", exact: true });

  // Date future, puis antérieure au début du bail : refus de l'API affiché
  // dans le formulaire, rien d'enregistré.
  const demain = dateRelative(1);
  await date.fill(demain);
  await enregistrer.click();
  await expect(section.getByRole("alert")).toHaveText(
    `La date de remise des clés (${dateFr(demain)}) ne peut pas être postérieure à aujourd'hui (${dateFr(aujourdhui)}).`
  );
  const veilleDuDebut = plusJours(dateDebut, -1);
  await date.fill(veilleDuDebut);
  await enregistrer.click();
  await expect(section.getByRole("alert")).toHaveText(
    `La date de remise des clés (${dateFr(veilleDuDebut)}) est antérieure au début du bail (${dateFr(dateDebut)}).`
  );
  expect((await lireSortie(api, bail.id)).actif).toBeNull();

  // Remise des clés enregistrée : date limite (remise + 1 mois, état des
  // lieux conforme) et phrase de l'art. 22, al. 4.
  await date.fill(dateRemise);
  await enregistrer.click();
  await expect(enregistrer).toBeHidden();
  await expect(
    section.getByText(`Clés remises en main propre le ${dateFr(dateRemise)} ; état des lieux de sortie : conforme à l'état des lieux d'entrée.`, { exact: true })
  ).toBeVisible();
  await expect(section.getByText(citationDelaiArt22("conforme"), { exact: true })).toBeVisible();
  expect(citationDelaiArt22("conforme")).toContain("délai maximal d'un mois à compter de la remise des clés");
  await expect(section.getByText(texteObligation, { exact: true })).toBeVisible();
  await expect(section.getByText(texteRegularisation, { exact: true })).toBeVisible();
  await expect(section.getByRole("link", { name: "Ouvrir l'écran Charges" })).toBeVisible();

  const sortie = await lireSortie(api, bail.id);
  expect(sortie.actif).toMatchObject({
    dateRemiseCles: dateRemise,
    modeRemiseCles: "main_propre",
    etatDesLieuxSortie: "conforme",
    provisionConservee: null
  });
  // Délai non dépassé : aucune majoration.
  expect(sortie.situation?.principal).toMatchObject({
    montantDuCentimes: 70000,
    dateLimite,
    dateReglement: null,
    majoration: null
  });
  expect(sortie.situation?.solde ?? null).toBeNull();
  expect(sortie.preremplissage).toEqual({
    nature: "principal",
    montantOrigineCentimes: 70000,
    montantRembourseCentimes: 70000,
    motifRetenue: null
  });
  const regularisationAFaire = {
    etat: "a_faire",
    nature: "unique",
    periodeDebut: dateDebut,
    periodeFin: dateFin,
    dateLimiteRestitution: dateLimite
  };
  expect(sortie.regularisationCharges).toEqual(regularisationAFaire);

  // « Restituer le dépôt » : formulaire prérempli (700,00 € reçus, 700,00 €
  // à rembourser), fermé sans valider — rien n'est créé.
  await section.getByRole("button", { name: "Restituer le dépôt" }).click();
  await expect(section.getByLabel("Montant remboursé")).toHaveValue("700.00");
  await expect(section.getByText("Montant reçu à l'origine (base de ce remboursement) : 700.00 €.")).toBeVisible();
  await section.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(section.getByLabel("Montant remboursé")).toBeHidden();
  expect(await lire<unknown[]>(api, `/remboursements?bailId=${bail.id}`)).toEqual([]);

  // Carte « Sorties à régulariser » : restitution due et régularisation à
  // faire.
  await page.goto("/#/");
  const carte = page.getByRole("heading", { level: 2, name: /^Sorties à régulariser \(\d+\)$/ });
  await expect(carte).toBeVisible();
  const ligne = ligneCarte(page, logement.numeroAppartement);
  await expect(ligne).toContainText(texteObligation);
  await expect(ligne).toContainText(texteRegularisation);
  await expect(ligne.getByRole("link", { name: "Ouvrir l'écran Charges" })).toBeVisible();
  expect(await ligneCarteApi(api, bail.id)).toMatchObject({
    restitution: { nature: "principal", montantDuCentimes: 70000, dateLimite, dateReglement: null, majoration: null },
    anomalie: null
  });
  expect((await ligneCarteApi(api, bail.id))?.regularisationCharges).toEqual(regularisationAFaire);

  // Retour à la fiche par « Ouvrir », restitution validée : le dépôt est
  // restitué, la ligne de la carte ne garde que la régularisation.
  await ligne.getByRole("link", { name: "Ouvrir", exact: true }).click();
  await section.getByRole("button", { name: "Restituer le dépôt" }).click();
  // Date de Paris saisie (la valeur par défaut est en UTC : voir
  // tmp/docs-a-faire-tests-desktop.md).
  await section.getByLabel("Date", { exact: true }).fill(aujourdhui);
  await section.getByRole("button", { name: "Valider le remboursement" }).click();
  await expect(
    section.getByText(
      `Dépôt à restituer au plus tard le ${dateFr(dateLimite)} : 700,00 €, restitué le ${dateFr(aujourdhui)}.`,
      { exact: true }
    )
  ).toBeVisible();
  await expect(section.getByRole("button", { name: "Restituer le dépôt" })).toHaveCount(0);

  expect(await lire<unknown[]>(api, `/remboursements?bailId=${bail.id}`)).toEqual([
    expect.objectContaining({
      paiementId: echeanceDepot.id,
      type: "depot_garantie",
      montantOrigine: "700.00",
      montantRembourse: "700.00",
      dateRemboursement: aujourdhui,
      motifRetenue: null,
      archivedAt: null
    })
  ]);
  expect((await lireSortie(api, bail.id)).situation?.principal).toMatchObject({
    montantDuCentimes: 70000,
    dateReglement: aujourdhui
  });

  await page.goto("/#/");
  await expect(ligne).toContainText(texteRegularisation);
  await expect(ligne).not.toContainText("Dépôt à restituer");
  expect(await ligneCarteApi(api, bail.id)).toMatchObject({ restitution: null, anomalie: null });
  expect((await ligneCarteApi(api, bail.id))?.regularisationCharges).toEqual(regularisationAFaire);
});

test("modification de la sortie (bail résilié) : état des lieux non conforme → délai de deux mois (art. 22, al. 3)", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail } = await creerBailResilie(api, suffixe);
  const dateRemise = dateRelative(-5);
  await enregistrerSortieParApi(api, bail.id, { dateRemiseCles: dateRemise, etatDesLieuxSortie: "conforme" });

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = sectionSortie(page);
  await expect(section.getByText(`Dépôt à restituer au plus tard le ${dateFr(plusMois(dateRemise, 1))} : 700,00 €.`)).toBeVisible();

  await section.getByRole("button", { name: "Modifier", exact: true }).click();
  await section.getByLabel("État des lieux de sortie").selectOption("non_conforme");
  await section.getByRole("button", { name: "Enregistrer", exact: true }).click();

  const dateLimite = plusMois(dateRemise, 2);
  await expect(
    section.getByText(`Clés remises en main propre le ${dateFr(dateRemise)} ; état des lieux de sortie : non conforme.`, { exact: true })
  ).toBeVisible();
  await expect(section.getByText(citationDelaiArt22("non_conforme"), { exact: true })).toBeVisible();
  expect(citationDelaiArt22("non_conforme")).toContain("délai maximal de deux mois");
  await expect(section.getByText(`Dépôt à restituer au plus tard le ${dateFr(dateLimite)} : 700,00 €.`, { exact: true })).toBeVisible();

  const sortie = await lireSortie(api, bail.id);
  expect(sortie.actif).toMatchObject({ dateRemiseCles: dateRemise, etatDesLieuxSortie: "non_conforme", version: 2 });
  expect(sortie.situation?.principal).toMatchObject({
    montantDuCentimes: 70000,
    dateLimite,
    dateReglement: null,
    majoration: null
  });
});

test("provision de l'immeuble collectif : 140,01 € refusé, 140,00 € accepté (20 % du dépôt reçu) ; état des lieux « non renseigné » → deux mois", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail } = await creerBailResilie(api, suffixe);
  const dateRemise = dateRelative(-5);

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = sectionSortie(page);
  await section.getByRole("button", { name: "Remise des clés", exact: true }).click();
  await section.getByLabel("Date de remise des clés").fill(dateRemise);
  // État des lieux laissé à sa valeur par défaut : « Non renseigné ».
  await expect(section.getByLabel("État des lieux de sortie")).toHaveValue("non_renseigne");
  await expect(
    section.getByText("Provision possible : 140,00 € au plus (20 % du dépôt réellement reçu, 700,00 €).", { exact: true })
  ).toBeVisible();
  const provision = section.getByLabel("Provision conservée (immeuble collectif)");
  const enregistrer = section.getByRole("button", { name: "Enregistrer", exact: true });

  // Un centime au-dessus du plafond : refusé, message de l'API affiché.
  await provision.fill("140,01");
  await enregistrer.click();
  await expect(section.getByRole("alert")).toHaveText(
    "La provision conservée (140,01 €) dépasse 20 % du dépôt réellement reçu : 140,00 € au plus (loi n° 89-462, art. 22)."
  );
  expect((await lireSortie(api, bail.id)).actif).toBeNull();

  // Le plafond exact : accepté.
  await provision.fill("140,00");
  await enregistrer.click();
  await expect(enregistrer).toBeHidden();

  // « Non renseigné » : délai de deux mois (art. 22, al. 3), comme « non
  // conforme ».
  const dateLimite = plusMois(dateRemise, 2);
  await expect(
    section.getByText(`Clés remises en main propre le ${dateFr(dateRemise)} ; état des lieux de sortie : non renseigné.`, {
      exact: true
    })
  ).toBeVisible();
  await expect(section.getByText(citationDelaiArt22("non_renseigne"), { exact: true })).toBeVisible();
  expect(citationDelaiArt22("non_renseigne")).toBe(citationDelaiArt22("non_conforme"));
  // Principal : dépôt reçu moins la provision (700,00 − 140,00).
  await expect(section.getByText(`Dépôt à restituer au plus tard le ${dateFr(dateLimite)} : 560,00 €.`, { exact: true })).toBeVisible();

  const sortie = await lireSortie(api, bail.id);
  expect(sortie.actif).toMatchObject({
    dateRemiseCles: dateRemise,
    etatDesLieuxSortie: "non_renseigne",
    provisionConservee: "140.00"
  });
  expect(sortie.situation?.principal).toMatchObject({
    montantDuCentimes: 56000,
    dateLimite,
    dateReglement: null,
    majoration: null
  });
  expect(sortie.situation?.solde).toMatchObject({ montantDuCentimes: 14000, dateReglement: null });
  expect(sortie.preremplissage).toEqual({
    nature: "principal",
    montantOrigineCentimes: 70000,
    montantRembourseCentimes: 56000,
    motifRetenue: "provision_immeuble_collectif"
  });
});
