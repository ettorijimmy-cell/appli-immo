import type { Page } from "@playwright/test";
import { appelsApiElectron } from "./api-electron-simulee";
import { fournirIrlEnBase } from "./base-e2e";
import { creer, erreurHttpAttendue, jourDuMois, lire, modifier, type BailApi } from "./donnees";
import { erreursAttendues, expect, test } from "./fixtures";

// Parcours 12 : fiche du propriétaire en nom propre (C6). Créée depuis
// l'assistant « Nouveau bien » sans adresse : le bail est refusé tant que
// l'adresse n'est pas saisie sur la fiche. Archivage refusé tant qu'un bien
// actif est rattaché.
// L'IRL inséré en base sert aussi à creation-bail.spec.ts, qui vérifie
// d'abord son absence : ce fichier doit rester après lui dans l'ordre
// alphabétique (un seul worker).

interface ProprietaireApi {
  id: string;
  prenom: string | null;
  nom: string;
  adresse: string | null;
  statut: string;
}

interface BienApi {
  id: string;
  statut: string;
  proprietaireType: string;
  proprietaireId: string | null;
}

test.use({
  erreursConsoleAttendues: erreursAttendues(
    erreurHttpAttendue(400, /\/baux\/[0-9a-f-]+\/document-docx$/),
    erreurHttpAttendue(409, /\/proprietaires\/[0-9a-f-]+\/archiver$/)
  )
});

function ligneDe(page: Page, nom: string) {
  return page.getByRole("row").filter({ has: page.getByRole("button", { name: nom, exact: true }) });
}

// Étapes 2 et 3 de l'assistant, pour une maison et son logement unique.
async function terminerMaison(page: Page, nomBien: string): Promise<void> {
  await page.getByLabel("Maison", { exact: true }).check();
  await page.getByRole("button", { name: "Suivant" }).click();
  await page.getByLabel("Nom (optionnel)").fill(nomBien);
  await page.getByLabel("Adresse", { exact: true }).fill("5 chemin des Essais");
  await page.getByLabel("Code postal", { exact: true }).fill("19100");
  await page.getByLabel("Ville", { exact: true }).fill("Brive");
  await page.getByLabel("Année de construction").fill("1990");
  await page.getByRole("button", { name: "Créer le bien" }).click();
  await expect(page.getByRole("button", { name: nomBien, exact: true })).toBeVisible();
}

test("bien en nom propre avec un nouveau propriétaire : bail refusé sans adresse, généré une fois l'adresse saisie", async ({
  page,
  api,
  suffixe
}) => {
  const nomComplet = `Bernard Martin-${suffixe}`;
  const nomBien = `Maison ${suffixe}`;

  // Assistant : « En nom propre » exige un choix, puis fiche créée sans adresse.
  await page.goto("/#/patrimoine");
  await page.getByRole("button", { name: "Nouveau bien" }).click();
  await page.getByLabel("En nom propre").check();
  await page.getByRole("button", { name: "Suivant" }).click();
  await expect(page.getByRole("alert")).toHaveText("Choisissez un propriétaire.");
  await page.getByLabel("Propriétaire en nom propre").selectOption({ label: "+ Nouveau propriétaire" });
  await page.getByLabel("Prénom", { exact: true }).fill("Bernard");
  await page.getByLabel("Nom", { exact: true }).fill(`Martin-${suffixe}`);
  await page.getByRole("button", { name: "Créer le propriétaire et continuer" }).click();
  await terminerMaison(page, nomBien);

  const proprietaire = (await lire<ProprietaireApi[]>(api, "/proprietaires")).find((p) => p.nom === `Martin-${suffixe}`);
  expect(proprietaire).toMatchObject({ prenom: "Bernard", adresse: null, statut: "actif" });
  const bien = (await lire<BienApi[]>(api, "/biens")).find((b) => b.proprietaireId === proprietaire!.id);
  expect(bien).toMatchObject({ proprietaireType: "personne_physique", statut: "actif" });
  await expect(ligneDe(page, nomComplet).getByRole("cell", { name: "À compléter", exact: true })).toBeVisible();

  // Bail par l'API ; tout est complet, sauf l'adresse du propriétaire.
  const [appartement] = await lire<{ id: string }[]>(api, `/appartements?bienId=${bien!.id}`);
  await modifier(api, `/appartements/${appartement!.id}`, {
    equipementCuisine: "Plaques et four",
    dependancesAnnexes: "Cave"
  });
  const dateDebut = jourDuMois(0, 1);
  const bail = await creer<BailApi>(api, "/baux", {
    appartementId: appartement!.id,
    typeBail: "vide",
    dateDebut,
    loyerMensuel: "650.00",
    jourEcheance: 5
  });
  await fournirIrlEnBase(Number(dateDebut.slice(0, 4)), 1, "145.00");

  const ouvrirBail = () => page.goto(`/#/patrimoine?appartementId=${appartement!.id}&onglet=bail`);
  const demanderDocument = async () => {
    const reponse = page.waitForResponse((r) => r.url().endsWith(`/baux/${bail.id}/document-docx`));
    await page.getByRole("button", { name: "Générer le document" }).click();
    return reponse;
  };
  page.on("dialog", (dialogue) => void dialogue.accept());

  await ouvrirBail();
  const refus = await demanderDocument();
  expect(refus.status()).toBe(400);
  expect(await refus.json()).toEqual({
    message: "Génération impossible : champs obligatoires manquants",
    champsManquants: ["Adresse du propriétaire", "Code postal du propriétaire", "Ville du propriétaire"]
  });
  const alerte = page.getByRole("alert");
  await expect(alerte.getByRole("listitem")).toHaveCount(3);
  await expect(alerte).toContainText("Fiche du propriétaire (Patrimoine), bouton « Modifier »");

  // Adresse saisie sur la fiche, ouverte depuis le bien.
  await page.goto(`/#/patrimoine?bienId=${bien!.id}`);
  await page.getByRole("button", { name: nomComplet, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: nomComplet })).toBeVisible();
  await expect(page.getByRole("button", { name: nomBien, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Modifier", exact: true }).click();
  await page.getByLabel("Adresse (domicile)").fill("3 place du Bailleur");
  await page.getByLabel("Code postal", { exact: true }).fill("19200");
  await page.getByLabel("Ville", { exact: true }).fill("Ussel");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("definition").filter({ hasText: "3 place du Bailleur" })).toBeVisible();

  await ouvrirBail();
  const document = await demanderDocument();
  expect(document.status(), await document.text()).toBe(201);
  await expect
    .poll(async () => (await appelsApiElectron(page)).filter((appel) => appel.canal === "documents:ouvrirTemporaire").length)
    .toBe(1);
});

test("propriétaire existant choisi pour un bien ; archivage refusé tant que le bien est actif, puis archivé et désarchivé", async ({
  page,
  api,
  suffixe
}) => {
  const nom = `Roux-${suffixe}`;
  const nomBien = `Maison ${suffixe}`;

  // Fiche créée depuis la liste du patrimoine.
  await page.goto("/#/patrimoine");
  await page.getByRole("button", { name: "+ Nouveau propriétaire" }).click();
  await page.getByLabel("Nom", { exact: true }).fill(nom);
  await page.getByLabel("Adresse (domicile)").fill("3 place du Bailleur");
  await page.getByLabel("Code postal", { exact: true }).fill("19200");
  await page.getByLabel("Ville", { exact: true }).fill("Ussel");
  await page.getByRole("button", { name: "Créer le propriétaire", exact: true }).click();
  await expect(ligneDe(page, nom)).toContainText("3 place du Bailleur, 19200 Ussel");

  await page.getByRole("button", { name: "Nouveau bien" }).click();
  await page.getByLabel("En nom propre").check();
  await page.getByLabel("Propriétaire en nom propre").selectOption({ label: nom });
  await page.getByRole("button", { name: "Suivant" }).click();
  await terminerMaison(page, nomBien);

  const fiches = (await lire<ProprietaireApi[]>(api, "/proprietaires")).filter((p) => p.nom === nom);
  expect(fiches).toHaveLength(1);
  const route = `/proprietaires/${fiches[0]!.id}`;
  const bien = (await lire<BienApi[]>(api, "/biens")).find((b) => b.proprietaireId === fiches[0]!.id);

  await ligneDe(page, nom).getByRole("button", { name: "Archiver" }).click();
  const confirmation = page.getByRole("dialog", { name: "Archiver le propriétaire ?" });
  await confirmation.getByRole("button", { name: "Archiver le propriétaire" }).click();
  await expect(confirmation.getByRole("alert")).toHaveText("Archivez d'abord le bien de ce propriétaire.");
  expect(await lire<ProprietaireApi>(api, route)).toMatchObject({ statut: "actif" });
  await confirmation.getByRole("button", { name: "Annuler", exact: true }).click();

  const [appartement] = await lire<{ id: string }[]>(api, `/appartements?bienId=${bien!.id}`);
  await modifier(api, `/appartements/${appartement!.id}/archiver`);
  await modifier(api, `/biens/${bien!.id}/archiver`);
  await ligneDe(page, nom).getByRole("button", { name: "Archiver" }).click();
  await confirmation.getByRole("button", { name: "Archiver le propriétaire" }).click();
  await expect(confirmation).toBeHidden();
  await expect(ligneDe(page, nom)).toHaveCount(0);
  expect(await lire<ProprietaireApi>(api, route)).toMatchObject({ statut: "archive" });

  await page.getByRole("button", { name: "Afficher les archivés" }).click();
  await page.getByRole("button", { name: nom, exact: true }).click();
  await expect(page.getByText("Fiche archivée : elle ne peut plus être modifiée.")).toBeVisible();
  await page.getByRole("button", { name: "Désarchiver", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Désarchiver le propriétaire" }).click();
  await expect(page.getByRole("button", { name: "Modifier", exact: true })).toBeVisible();
  expect(await lire<ProprietaireApi>(api, route)).toMatchObject({ statut: "actif" });
});
