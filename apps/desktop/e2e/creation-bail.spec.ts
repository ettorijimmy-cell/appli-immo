import type { Page } from "@playwright/test";
import { appelsApiElectron } from "./api-electron-simulee";
import { fournirIrlEnBase } from "./base-e2e";
import {
  creer,
  creerLogement,
  erreurHttpAttendue,
  jourDuMois,
  lire,
  modifier,
  ouvrirAppartement,
  type BailApi,
  type Logement,
  type PaiementApi
} from "./donnees";
import { erreursAttendues, expect, test } from "./fixtures";

// Parcours 10 : création d'un bail jusqu'à l'activation, depuis l'onglet
// « Bail actuel » d'un appartement vacant. Montants saisis avec une virgule
// (normalisés par le serveur, MontantSaisi) ; loyer à 0 refusé avec le
// message qui nomme le champ. Début le 1er du mois : l'échéance d'entrée
// est un mois plein, 650,50 + 49,50 = 700,00 €.
// La valeur de l'IRL insérée en base reste jusqu'à la fin du lancement : le
// premier test n'est rejouable que sur une base neuve (ce que fait toujours
// pnpm test:e2e:desktop:clean), pas avec --repeat-each.

interface PaiementDecompose extends PaiementApi {
  loyerHorsCharges: string | null;
  charges: string | null;
}

test.use({
  erreursConsoleAttendues: erreursAttendues(
    erreurHttpAttendue(400, /\/baux$/),
    erreurHttpAttendue(400, /\/baux\/[0-9a-f-]+\/document-docx$/)
  )
});

function valeurAffichee(page: Page, libelle: string) {
  return page.locator("dl > div").filter({ has: page.getByText(libelle, { exact: true }) }).locator("dd");
}

function centimes(montant: string): number {
  const [euros, decimales = ""] = montant.split(".");
  return Number(euros) * 100 + Number(decimales.padEnd(2, "0"));
}

async function ouvrirBailActuel(page: Page, logement: Logement): Promise<void> {
  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
}

test("création d'un bail (montants avec virgule, loyer à 0 refusé), activation, échéances au centime, bail Word généré", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const dateDebut = jourDuMois(0, 1);
  const bauxDuLogement = () => lire<BailApi[]>(api, `/baux?appartementId=${logement.appartement.id}`);

  await ouvrirBailActuel(page, logement);
  await expect(page.getByText("Aucun bail en cours.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Nouveau bail" }).click();
  await expect(page.getByLabel("Type", { exact: true })).toHaveValue("vide");
  await page.getByLabel("Date de début").fill(dateDebut);
  await page.getByLabel("Loyer mensuel").fill("0");
  await page.getByLabel("Dépôt de garantie").fill("650,50");
  await page.getByLabel("Provisions pour charges").fill("49,50");
  await page.getByLabel("Jour d'échéance (1-28)").fill("5");
  const creerBail = page.getByRole("button", { name: "Créer le bail" });

  // Loyer à 0 : refus du serveur, message qui nomme le champ ; rien n'est créé.
  await creerBail.click();
  await expect(page.getByRole("alert")).toHaveText("Montant invalide pour « loyer mensuel » : il doit être supérieur à 0 €.");
  expect(await bauxDuLogement()).toEqual([]);

  await page.getByLabel("Loyer mensuel").fill("650,50");
  await creerBail.click();
  await expect(valeurAffichee(page, "Statut")).toHaveText("Brouillon");
  await expect(valeurAffichee(page, "Loyer")).toHaveText("650.50 €");
  await expect(valeurAffichee(page, "Dépôt de garantie")).toHaveText("650.50 €");
  await expect(valeurAffichee(page, "Provisions pour charges")).toHaveText("49.50 €");
  const [brouillon] = await bauxDuLogement();
  expect(brouillon).toMatchObject({
    statut: "brouillon",
    typeBail: "vide",
    dateDebut,
    loyerMensuel: "650.50",
    depotGarantie: "650.50",
    provisionsCharges: "49.50",
    jourEcheance: 5
  });
  expect(await lire<PaiementApi[]>(api, `/paiements?bailId=${brouillon!.id}`)).toEqual([]);

  // Activation : échéance d'entrée (mois plein, décomposition figée) et
  // échéance du dépôt, datées du jour de début.
  await page.getByRole("button", { name: "Activer le bail" }).click();
  await expect(valeurAffichee(page, "Statut")).toHaveText("Actif");
  expect(await lire<BailApi>(api, `/baux/${brouillon!.id}`)).toMatchObject({ statut: "actif" });
  const echeances = await lire<PaiementDecompose[]>(api, `/paiements?bailId=${brouillon!.id}`);
  expect(echeances).toHaveLength(2);
  const entree = echeances.find((e) => e.type === "loyer");
  expect(entree).toMatchObject({
    dateEcheance: dateDebut,
    montant: "700.00",
    loyerHorsCharges: "650.50",
    charges: "49.50",
    statut: "impaye",
    archivedAt: null
  });
  expect(centimes(entree!.loyerHorsCharges!) + centimes(entree!.charges!)).toBe(centimes(entree!.montant));
  expect(echeances.find((e) => e.type === "depot_garantie")).toMatchObject({
    dateEcheance: dateDebut,
    montant: "650.50",
    statut: "impaye",
    archivedAt: null
  });

  // Bail sans état des lieux : la section le dit, sans fausse erreur
  // (correctif A du 2026-12-03 : la réponse 200 au corps vide de
  // GET /etats-des-lieux?bailId= faisait afficher « Impossible de charger
  // l'état des lieux »). Aucune alerte sur la fiche.
  await expect(page.getByText("Aucun état des lieux pour ce bail.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Créer l'état des lieux" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);

  // Bail Word, 1er essai : des mentions obligatoires manquent (SCI, immeuble,
  // appartement, IRL) ; l'API refuse, la liste s'affiche, rien n'est remis à
  // Word.
  const generer = page.getByRole("button", { name: "Générer le document" });
  const reponseRefus = page.waitForResponse((r) => r.url().endsWith(`/baux/${brouillon!.id}/document-docx`));
  await generer.click();
  const refus = await reponseRefus;
  expect(refus.status()).toBe(400);
  expect(await refus.json()).toEqual({
    message: "Génération impossible : champs obligatoires manquants",
    champsManquants: [
      "Téléphone de la SCI",
      "SCI familiale ou non (détermine la durée légale du bail)",
      "Année de construction de l'immeuble",
      "Équipement de la cuisine",
      "Dépendances et annexes de l'appartement",
      "Indice de référence des loyers (IRL) — aucune valeur récente disponible"
    ]
  });
  // Seule alerte de la fiche : celle de la génération.
  const alerte = page.getByRole("alert");
  await expect(alerte.locator("p")).toHaveText("Génération impossible : champs obligatoires manquants");
  await expect(alerte.getByRole("listitem")).toHaveCount(6);
  expect(await appelsApiElectron(page)).not.toContainEqual(expect.objectContaining({ canal: "documents:ouvrirTemporaire" }));

  // Mentions complétées par l'API ; l'IRL, que seul le job lit chez l'INSEE
  // (injoignable en test), est inséré en base (base-e2e.ts).
  await modifier(api, `/scis/${logement.sci.id}`, { telephone: "0102030405", estFamiliale: false });
  await modifier(api, `/biens/${logement.bien.id}`, { anneeConstruction: 1990 });
  await modifier(api, `/appartements/${logement.appartement.id}`, {
    equipementCuisine: "Plaques et four",
    dependancesAnnexes: "Cave"
  });
  await fournirIrlEnBase(Number(dateDebut.slice(0, 4)), 1, "145.00");

  // 2e essai : le document est demandé à l'API puis remis à
  // window.api.documents.ouvrirTemporaire (simulé : Word n'est jamais
  // ouvert). Mentions énergétiques absentes de l'appartement : la
  // confirmation du navigateur (window.confirm) est acceptée.
  const dialogues: string[] = [];
  page.on("dialog", (dialogue) => {
    dialogues.push(dialogue.message());
    void dialogue.accept();
  });
  const reponseDocument = page.waitForResponse((r) => r.url().endsWith(`/baux/${brouillon!.id}/document-docx`));
  await generer.click();
  const reponse = await reponseDocument;
  expect(reponse.status(), await reponse.text()).toBe(201);
  expect(reponse.headers()["content-type"]).toContain("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  await expect(page.getByRole("button", { name: "Générer le document" })).toBeEnabled();
  const appels = (await appelsApiElectron(page)).filter((appel) => appel.canal === "documents:ouvrirTemporaire");
  expect(appels).toHaveLength(1);
  expect(appels[0]?.nomFichier).toMatch(/\.docx$/);
  expect(appels[0]?.taille).toBeGreaterThan(0);
  expect(dialogues).toEqual([expect.stringMatching(/^Mentions de performance énergétique incomplètes sur cet appartement : /)]);
  await expect(page.getByText("Génération impossible : champs obligatoires manquants", { exact: true })).toHaveCount(0);
});

test("« Archiver le brouillon » : confirmation exigée, « Annuler » ne change rien, puis l'appartement peut recevoir un bail", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const brouillon = await creer<BailApi>(api, "/baux", {
    appartementId: logement.appartement.id,
    typeBail: "vide",
    dateDebut: jourDuMois(1, 1),
    loyerMensuel: "500.00",
    jourEcheance: 5
  });

  await ouvrirBailActuel(page, logement);
  await expect(valeurAffichee(page, "Statut")).toHaveText("Brouillon");
  await page.getByRole("button", { name: "Archiver le brouillon" }).click();
  const confirmation = page.getByRole("dialog", { name: "Archiver ce bail en brouillon ?" });
  await expect(confirmation).toContainText(`Le bail en brouillon de l'appartement ${logement.numeroAppartement}`);
  await confirmation.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmation).toBeHidden();
  expect(await lire<BailApi>(api, `/baux/${brouillon.id}`)).toMatchObject({ statut: "brouillon" });

  await page.getByRole("button", { name: "Archiver le brouillon" }).click();
  await confirmation.getByRole("button", { name: "Archiver le brouillon" }).click();
  await expect(confirmation).toBeHidden();
  await expect(page.getByText("Aucun bail en cours.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Nouveau bail" })).toBeVisible();
  const archive = await lire<BailApi & { archivedAt: string | null }>(api, `/baux/${brouillon.id}`);
  expect(archive).toMatchObject({ statut: "archive" });
  expect(archive.archivedAt).not.toBeNull();
});
