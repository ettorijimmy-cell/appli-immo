import type { Page } from "@playwright/test";
import { creerBailActif, creerLogement, dateFr, erreurHttpAttendue, jourDuMois, lire, type Logement } from "./donnees";
import { dateRelative, erreursAttendues, expect, test } from "./fixtures";

// Parcours 9 : archivage et désarchivage du patrimoine (SCI, bien,
// appartement). Confirmation exigée (ConfirmationActionModal) ; « Annuler »
// ne change rien ; les refus de l'API (bail actif, parent archivé) restent
// affichés dans la confirmation, qui reste ouverte. Textes des modales en
// clair : lib/textes-confirmation.ts ne s'importe pas dans Playwright
// (import.meta.env de Vite dans sa chaîne d'imports).

const TEXTE_FICHE_ARCHIVEE = "Fiche archivée : elle ne peut plus être modifiée.";

interface FicheApi {
  id: string;
  statut: string;
  archivedAt: string | null;
}

test.use({
  erreursConsoleAttendues: erreursAttendues(
    erreurHttpAttendue(409, /\/(scis|biens)\/[0-9a-f-]+\/archiver$/),
    erreurHttpAttendue(409, /\/appartements\/[0-9a-f-]+\/desarchiver$/)
  )
});

// Ligne d'une fiche dans une liste du patrimoine (tableau), par son nom.
function ligneDe(page: Page, nom: string) {
  return page.getByRole("row").filter({ has: page.getByRole("button", { name: nom, exact: true }) });
}

async function ouvrirFiche(page: Page, parametre: "sciId" | "bienId" | "appartementId", id: string, titre: string): Promise<void> {
  await page.goto(`/#/patrimoine?${parametre}=${id}`);
  await expect(page.getByRole("heading", { level: 1, name: titre, exact: true })).toBeVisible();
}

function ouvrirBien(page: Page, logement: Logement): Promise<void> {
  return ouvrirFiche(page, "bienId", logement.bien.id, logement.nomImmeuble);
}

function ouvrirAppartementParLien(page: Page, logement: Logement): Promise<void> {
  return ouvrirFiche(page, "appartementId", logement.appartement.id, `Appartement ${logement.numeroAppartement}`);
}

test("bien et SCI non archivables tant qu'un bail est actif : refus affiché, rien ne change", async ({ page, api, suffixe }) => {
  const logement = await creerLogement(api, suffixe);
  await creerBailActif(api, logement.appartement.id, { loyerMensuel: "700.00", dateDebut: jourDuMois(-1, 1) });

  // SCI, depuis la liste du patrimoine.
  await page.goto("/#/patrimoine");
  await ligneDe(page, logement.nomSci).getByRole("button", { name: "Archiver" }).click();
  const confirmationSci = page.getByRole("dialog", { name: "Archiver la SCI ?" });
  await confirmationSci.getByRole("button", { name: "Archiver la SCI" }).click();
  await expect(confirmationSci.getByRole("alert")).toHaveText(
    "Cette SCI a un bail actif ou en préavis sur ses biens. Résiliez-le d'abord, archivez les appartements et les biens, puis archivez la SCI."
  );
  await expect(confirmationSci).toBeVisible();
  await confirmationSci.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmationSci).toBeHidden();
  expect(await lire<FicheApi>(api, `/scis/${logement.sci.id}`)).toMatchObject({ statut: "active", archivedAt: null });

  // Bien, depuis la fiche de la SCI.
  await ouvrirFiche(page, "sciId", logement.sci.id, logement.nomSci);
  await ligneDe(page, logement.nomImmeuble).getByRole("button", { name: "Archiver" }).click();
  const confirmationBien = page.getByRole("dialog", { name: "Archiver le bien ?" });
  await confirmationBien.getByRole("button", { name: "Archiver le bien" }).click();
  await expect(confirmationBien.getByRole("alert")).toHaveText(
    "Ce bien a un bail actif ou en préavis. Résiliez-le d'abord, archivez ses appartements, puis archivez le bien."
  );
  await expect(confirmationBien).toBeVisible();
  await confirmationBien.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmationBien).toBeHidden();
  expect(await lire<FicheApi>(api, `/biens/${logement.bien.id}`)).toMatchObject({ statut: "actif", archivedAt: null });
});

test("archivage confirmé, « Déjà archivé le … », fiches archivées, désarchivage du parent avant l'enfant", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const appartementApi = () => lire<FicheApi>(api, `/appartements/${logement.appartement.id}`);
  const bienApi = () => lire<FicheApi>(api, `/biens/${logement.bien.id}`);
  expect(await appartementApi()).toMatchObject({ statut: "vacant", archivedAt: null });

  // Archivage de l'appartement : « Annuler » ne change rien, puis confirmé.
  await ouvrirBien(page, logement);
  const ligneAppartement = ligneDe(page, logement.numeroAppartement);
  await ligneAppartement.getByRole("button", { name: "Archiver" }).click();
  const confirmationAppartement = page.getByRole("dialog", { name: `Archiver l'appartement n° ${logement.numeroAppartement} ?` });
  await confirmationAppartement.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmationAppartement).toBeHidden();
  expect(await appartementApi()).toMatchObject({ statut: "vacant", archivedAt: null });
  await ligneAppartement.getByRole("button", { name: "Archiver" }).click();
  await confirmationAppartement.getByRole("button", { name: "Archiver l'appartement" }).click();
  await expect(confirmationAppartement).toBeHidden();
  await expect(ligneAppartement).toHaveCount(0);
  const archive = await appartementApi();
  expect(archive).toMatchObject({ statut: "archive" });
  expect(archive.archivedAt).not.toBeNull();

  // Archiver de nouveau (par l'API, l'écran ne le propose plus) : 409 qui
  // donne la date de l'archivage, jour de Paris.
  const encore = await api.patch(`/appartements/${logement.appartement.id}/archiver`);
  expect(encore.status()).toBe(409);
  expect(await encore.json()).toMatchObject({ message: `Déjà archivé le ${dateFr(dateRelative(0))}.` });

  // Archivage du bien, depuis la fiche de la SCI.
  await ouvrirFiche(page, "sciId", logement.sci.id, logement.nomSci);
  await ligneDe(page, logement.nomImmeuble).getByRole("button", { name: "Archiver" }).click();
  const confirmationBien = page.getByRole("dialog", { name: "Archiver le bien ?" });
  await confirmationBien.getByRole("button", { name: "Archiver le bien" }).click();
  await expect(confirmationBien).toBeHidden();
  expect(await bienApi()).toMatchObject({ statut: "archive" });

  // Création sous un parent archivé : refusée par l'API, et l'écran ne la
  // propose plus.
  const creation = await api.post("/appartements", {
    data: {
      bienId: logement.bien.id,
      numero: `B-${suffixe}`,
      type: "T2",
      nombrePiecesPrincipales: 2,
      modeChauffage: "individuel",
      modeEauChaude: "individuel"
    }
  });
  expect(creation.status()).toBe(409);
  expect(await creation.json()).toMatchObject({
    message: "Ce bien est archivé : aucun appartement ne peut y être ajouté tant qu'il n'est pas désarchivé."
  });

  // Fiche du bien archivé : mention, ni « Modifier » ni « Nouvel
  // appartement » ; l'appartement archivé n'a plus de bouton « Archiver ».
  await ouvrirBien(page, logement);
  await expect(page.getByText(TEXTE_FICHE_ARCHIVEE, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Modifier", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Nouvel appartement" })).toHaveCount(0);
  await page.getByRole("button", { name: "Afficher les archivés" }).click();
  await expect(ligneAppartement).toContainText("Archivé");
  await expect(ligneAppartement.getByRole("button", { name: "Archiver" })).toHaveCount(0);

  // Désarchivage de l'appartement refusé tant que son bien est archivé :
  // le message nomme le bien ; rien ne change.
  await ouvrirAppartementParLien(page, logement);
  await expect(page.getByText(TEXTE_FICHE_ARCHIVEE, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Modifier", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Désarchiver" }).click();
  const desarchivageAppartement = page.getByRole("dialog", { name: `Désarchiver l'appartement n° ${logement.numeroAppartement} ?` });
  await desarchivageAppartement.getByRole("button", { name: "Désarchiver l'appartement" }).click();
  await expect(desarchivageAppartement.getByRole("alert")).toHaveText(
    `Le bien « ${logement.nomImmeuble} » est archivé : désarchivez-le d'abord.`
  );
  await desarchivageAppartement.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(desarchivageAppartement).toBeHidden();
  expect(await appartementApi()).toMatchObject({ statut: "archive" });

  // Le bien d'abord, puis l'appartement, qui retrouve le statut « vacant ».
  await ouvrirBien(page, logement);
  await page.getByRole("button", { name: "Désarchiver" }).click();
  const desarchivageBien = page.getByRole("dialog", { name: "Désarchiver le bien ?" });
  await desarchivageBien.getByRole("button", { name: "Désarchiver le bien" }).click();
  await expect(desarchivageBien).toBeHidden();
  await expect(page.getByRole("button", { name: "Modifier", exact: true })).toBeVisible();
  expect(await bienApi()).toMatchObject({ statut: "actif", archivedAt: null });

  await ouvrirAppartementParLien(page, logement);
  await page.getByRole("button", { name: "Désarchiver" }).click();
  await desarchivageAppartement.getByRole("button", { name: "Désarchiver l'appartement" }).click();
  await expect(desarchivageAppartement).toBeHidden();
  await expect(page.getByText(TEXTE_FICHE_ARCHIVEE, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Modifier", exact: true })).toBeVisible();
  expect(await appartementApi()).toMatchObject({ statut: "vacant", archivedAt: null });

  await ouvrirBien(page, logement);
  await expect(ligneAppartement.getByRole("cell").nth(2)).toHaveText("vacant");
  await expect(ligneAppartement.getByRole("button", { name: "Archiver" })).toBeVisible();
});
