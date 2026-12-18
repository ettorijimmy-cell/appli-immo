import type { Page } from "@playwright/test";
import { creer, dateFr, lire, modifier, ouvrirAppartement, plusJours } from "./donnees";
import {
  creerBailResilie,
  enregistrerSortieParApi,
  ligneCarte,
  ligneCarteApi,
  lireSortie,
  sectionSortie,
  type BailSorti
} from "./donnees-sortie";
import { dateRelative, expect, test } from "./fixtures";

// Parcours « faite » (décisions de Jimmy du 2026-12-04, 08 h 40, Q1 à Q5) :
// immeuble collectif, provision de 100,00 € conservée sur le dépôt de
// 700,00 € (loi n° 89-462, art. 22, al. 5). Après le bilan provisoire et la
// restitution provisoire (600,00 €, retenue « provision immeuble
// collectif » justifiée), la régularisation définitive se saisit comme
// SOLDE du dépôt ; une fois le solde réglé, la régularisation de sortie
// passe à « faite ».
// - Q5 : solde de 100,00 € = 70,00 € remboursés + 30,00 € retenus au motif
//   EXISTANT « Charges impayées » (Q4), justificatif PDF fictif joint ;
// - Q1 : solde entièrement remboursé, sans retenue ni justificatif ;
// - Q2 : solde réglé avant la saisie de la date d'approbation des comptes :
//   « faite », avec un signalement non bloquant (section et carte), retiré
//   une fois la date saisie.
// Justificatifs : PDF fictifs générés par le test, jamais de vrai document.

const FAITE = "Régularisation des charges de sortie faite.";
const AIDE_Q4 =
  "Solde du dépôt (régularisation définitive des charges) : si cette régularisation fait apparaître des charges dues par le locataire, vous pouvez les retenir sur ce solde, dans sa limite, avec le motif « Charges impayées ». Justificatif attendu : le décompte de régularisation établi d'après les comptes approuvés de l'immeuble. L'application accepte tout document : vérifiez qu'il justifie bien le montant retenu.";
const DEBUT_SIGNALEMENT = "avant la saisie de la date d'approbation des comptes";

interface RemboursementApi {
  type: string;
  montantOrigine: string;
  montantRembourse: string;
  dateRemboursement: string;
  motifRetenue: string | null;
  pieceJustificativeNomFichier: string | null;
  archivedAt: string | null;
}

function pdfFictif(nom: string) {
  return { name: nom, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% justificatif fictif de test\n%%EOF\n") };
}

// Sortie enregistrée (remise des clés il y a 5 jours, état des lieux
// conforme, provision de 100,00 €), bilan provisoire couvrant tout le bail
// par l'API, puis fiche du bail ouverte. Régularisation définitive à faire.
async function preparerSortieAvecProvision(
  page: Page,
  api: Parameters<typeof lire>[0],
  suffixe: string,
  dateApprobation: string | null
): Promise<BailSorti> {
  const sorti = await creerBailResilie(api, suffixe);
  await enregistrerSortieParApi(api, sorti.bail.id, {
    dateRemiseCles: dateRelative(-5),
    etatDesLieuxSortie: "conforme",
    provisionConservee: "100.00",
    dateApprobationComptesImmeuble: dateApprobation
  });
  await creer(api, `/baux/${sorti.bail.id}/regularisation-charges`, { periodeDebut: sorti.dateDebut, periodeFin: sorti.dateFin });
  expect((await lireSortie(api, sorti.bail.id)).regularisationCharges).toMatchObject({ etat: "definitive_a_faire" });
  await ouvrirAppartement(page, sorti.logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  return sorti;
}

// Restitution provisoire, préremplie : 600,00 € remboursés sur 700,00 €
// reçus, retenue « provision immeuble collectif » (le texte d'aide Q4 n'est
// PAS affiché : ce n'est pas le solde), justificatif joint. Attend ensuite
// que la section ait relu la sortie (principal « restitué ») : sinon le
// formulaire suivant pourrait s'ouvrir avec l'ancien préremplissage.
async function restituerPrincipal(page: Page, api: Parameters<typeof lire>[0], bailId: string): Promise<void> {
  const aujourdhui = dateRelative(0);
  const section = sectionSortie(page);
  await section.getByRole("button", { name: "Restituer le dépôt" }).click();
  await expect(section.getByLabel("Montant remboursé")).toHaveValue("600.00");
  await expect(section.getByText(AIDE_Q4, { exact: true })).toHaveCount(0);
  await section.getByLabel("Date", { exact: true }).fill(aujourdhui);
  await section.getByLabel("Justificatif (photo, devis...)").setInputFiles(pdfFictif("provision.pdf"));
  await section.getByRole("button", { name: "Valider le remboursement" }).click();
  await expect(section.getByLabel("Montant remboursé")).toBeHidden();
  await expect(section.getByText(`: 600,00 €, restitué le ${dateFr(aujourdhui)}.`, { exact: false })).toBeVisible();
  expect(await remboursements(api, bailId)).toEqual([
    expect.objectContaining({
      type: "depot_garantie",
      montantOrigine: "700.00",
      montantRembourse: "600.00",
      motifRetenue: "provision_immeuble_collectif",
      pieceJustificativeNomFichier: "provision.pdf",
      archivedAt: null
    })
  ]);
  expect((await lireSortie(api, bailId)).situation?.principal).toMatchObject({ montantDuCentimes: 60000, dateReglement: aujourdhui });
}

async function remboursements(api: Parameters<typeof lire>[0], bailId: string): Promise<RemboursementApi[]> {
  return lire<RemboursementApi[]>(api, `/remboursements?bailId=${bailId}`);
}

// Ouvre le formulaire du SOLDE : préremplissage 100,00 €, aide Q4 visible.
async function ouvrirSolde(page: Page): Promise<void> {
  const section = sectionSortie(page);
  await section.getByRole("button", { name: "Restituer le dépôt" }).click();
  await expect(section.getByLabel("Montant remboursé")).toHaveValue("100.00");
  await expect(section.getByText(AIDE_Q4, { exact: true })).toBeVisible();
  await section.getByLabel("Date", { exact: true }).fill(dateRelative(0));
}

// Une fois « faite » : plus rien à restituer (bouton absent, aucun
// préremplissage).
async function verifierPlusRienARestituer(page: Page, api: Parameters<typeof lire>[0], bailId: string): Promise<void> {
  await expect(sectionSortie(page).getByRole("button", { name: "Restituer le dépôt" })).toHaveCount(0);
  expect((await lireSortie(api, bailId)).preremplissage).toBeNull();
}

test("Q5 : solde de 100,00 € = 70,00 € remboursés + 30,00 € retenus (« Charges impayées », justificatif) → régularisation faite", async ({
  page,
  api,
  suffixe
}) => {
  const aujourdhui = dateRelative(0);
  const { bail, logement } = await preparerSortieAvecProvision(page, api, suffixe, dateRelative(-2));
  const section = sectionSortie(page);
  await restituerPrincipal(page, api, bail.id);

  await ouvrirSolde(page);
  await section.getByLabel("Montant remboursé").fill("70.00");
  await section.getByLabel("Motif de la retenue").selectOption({ label: "Charges impayées" });
  await section.getByLabel("Justificatif (photo, devis...)").setInputFiles(pdfFictif("decompte-charges.pdf"));
  await section.getByRole("button", { name: "Valider le remboursement" }).click();
  await expect(section.getByLabel("Montant remboursé")).toBeHidden();

  await expect(section.getByText(FAITE, { exact: true })).toBeVisible();
  await expect(section.getByText(DEBUT_SIGNALEMENT, { exact: false })).toHaveCount(0);
  const sortie = await lireSortie(api, bail.id);
  expect(sortie.regularisationCharges).toEqual({ etat: "faite" });
  expect(sortie.situation?.solde).toMatchObject({ montantDuCentimes: 10000, dateReglement: aujourdhui });
  expect(sortie.signalementApprobation).toBeNull();
  const tous = await remboursements(api, bail.id);
  expect(tous).toHaveLength(2);
  expect(tous).toContainEqual(
    expect.objectContaining({
      type: "depot_garantie",
      montantOrigine: "100.00",
      montantRembourse: "70.00",
      dateRemboursement: aujourdhui,
      motifRetenue: "charges_impayees",
      pieceJustificativeNomFichier: "decompte-charges.pdf",
      archivedAt: null
    })
  );
  await verifierPlusRienARestituer(page, api, bail.id);
  // Plus rien à faire : le bail quitte la carte.
  expect(await ligneCarteApi(api, bail.id)).toBeNull();
  await page.goto("/#/");
  await expect(ligneCarte(page, logement.numeroAppartement)).toHaveCount(0);
});

test("Q1 : solde entièrement remboursé, sans retenue ni justificatif → régularisation faite", async ({ page, api, suffixe }) => {
  const aujourdhui = dateRelative(0);
  const { bail } = await preparerSortieAvecProvision(page, api, suffixe, dateRelative(-2));
  const section = sectionSortie(page);
  await restituerPrincipal(page, api, bail.id);

  await ouvrirSolde(page);
  // Aucune retenue : ni motif ni justificatif demandés.
  await expect(section.getByLabel("Motif de la retenue")).toHaveCount(0);
  await expect(section.getByLabel("Justificatif (photo, devis...)")).toHaveCount(0);
  await section.getByRole("button", { name: "Valider le remboursement" }).click();
  await expect(section.getByLabel("Montant remboursé")).toBeHidden();

  await expect(section.getByText(FAITE, { exact: true })).toBeVisible();
  await expect(section.getByText(DEBUT_SIGNALEMENT, { exact: false })).toHaveCount(0);
  const sortie = await lireSortie(api, bail.id);
  expect(sortie.regularisationCharges).toEqual({ etat: "faite" });
  expect(sortie.situation?.solde).toMatchObject({ montantDuCentimes: 10000, dateReglement: aujourdhui });
  expect(sortie.signalementApprobation).toBeNull();
  const tous = await remboursements(api, bail.id);
  expect(tous).toHaveLength(2);
  expect(tous).toContainEqual(
    expect.objectContaining({
      montantOrigine: "100.00",
      montantRembourse: "100.00",
      motifRetenue: null,
      pieceJustificativeNomFichier: null,
      archivedAt: null
    })
  );
  await verifierPlusRienARestituer(page, api, bail.id);
  expect(await ligneCarteApi(api, bail.id)).toBeNull();
});

test("Q2 : solde réglé avant la saisie de la date d'approbation des comptes → faite, avec un signalement (section et carte), retiré une fois la date saisie", async ({
  page,
  api,
  suffixe
}) => {
  const aujourdhui = dateRelative(0);
  const { bail, logement } = await preparerSortieAvecProvision(page, api, suffixe, null);
  const section = sectionSortie(page);
  await restituerPrincipal(page, api, bail.id);
  await ouvrirSolde(page);
  await section.getByRole("button", { name: "Valider le remboursement" }).click();
  await expect(section.getByLabel("Montant remboursé")).toBeHidden();

  const signalement = `Solde du dépôt réglé le ${dateFr(aujourdhui)} avant la saisie de la date d'approbation des comptes de l'immeuble : saisissez cette date pour vérifier la régularisation définitive.`;
  await expect(section.getByText(FAITE, { exact: true })).toBeVisible();
  await expect(section.getByText(signalement, { exact: true })).toBeVisible();
  const sortie = await lireSortie(api, bail.id);
  expect(sortie.regularisationCharges).toEqual({ etat: "faite" });
  expect(sortie.signalementApprobation).toBe(signalement);

  // Carte : la ligne reste, avec le signalement, sans restitution ni
  // régularisation à faire.
  await page.goto("/#/");
  await expect(ligneCarte(page, logement.numeroAppartement)).toContainText(signalement);
  expect(await ligneCarteApi(api, bail.id)).toMatchObject({
    restitution: null,
    regularisationCharges: null,
    signalementApprobation: signalement
  });

  // Date d'approbation saisie ensuite, ANTÉRIEURE au règlement (un
  // règlement antérieur à une date saisie n'est pas décidé : non testé) :
  // signalement retiré, toujours « faite », bail retiré de la carte.
  await modifier(api, `/baux/${bail.id}/sortie`, {
    dateRemiseCles: dateRelative(-5),
    modeRemiseCles: "main_propre",
    etatDesLieuxSortie: "conforme",
    provisionConservee: "100.00",
    dateApprobationComptesImmeuble: plusJours(aujourdhui, -2),
    version: sortie.actif!.version
  });
  const apres = await lireSortie(api, bail.id);
  expect(apres.signalementApprobation).toBeNull();
  expect(apres.regularisationCharges).toEqual({ etat: "faite" });
  expect(await ligneCarteApi(api, bail.id)).toBeNull();
  await page.reload();
  await expect(ligneCarte(page, logement.numeroAppartement)).toHaveCount(0);
});

// Défaut T7 de l'audit du 2026-12-14 : formulaire rouvert juste après une
// restitution, avant que la section ait relu la sortie. La relecture est
// retenue (route interceptée) le temps de rouvrir le formulaire : il montre
// d'abord l'ancien préremplissage (600,00 €), puis le solde (100,00 €) dès
// que la sortie relue arrive, sans être refermé.
test("T7 : « Restituer le dépôt » rouvert aussitôt après la restitution provisoire : préremplissage du solde dès la sortie relue", async ({
  page,
  api,
  suffixe
}) => {
  const { bail } = await preparerSortieAvecProvision(page, api, suffixe, dateRelative(-2));
  const section = sectionSortie(page);
  const montant = section.getByLabel("Montant remboursé");
  await section.getByRole("button", { name: "Restituer le dépôt" }).click();
  await expect(montant).toHaveValue("600.00");
  await section.getByLabel("Date", { exact: true }).fill(dateRelative(0));
  await section.getByLabel("Justificatif (photo, devis...)").setInputFiles(pdfFictif("provision.pdf"));

  let liberer: () => void = () => {};
  const relectureRetenue = new Promise<void>((resolve) => {
    liberer = resolve;
  });
  const routeSortie = `**/baux/${bail.id}/sortie`;
  await page.route(routeSortie, async (route) => {
    if (route.request().method() === "GET") {
      await relectureRetenue;
    }
    await route.continue();
  });

  await section.getByRole("button", { name: "Valider le remboursement" }).click();
  await expect(montant).toBeHidden();
  await expect.poll(async () => (await remboursements(api, bail.id)).length).toBe(1);
  // Réouverture immédiate : la sortie n'est pas encore relue.
  await section.getByRole("button", { name: "Restituer le dépôt" }).click();
  await expect(montant).toHaveValue("600.00");

  liberer();
  await expect(montant).toHaveValue("100.00");
  await expect(section.getByText(AIDE_Q4, { exact: true })).toBeVisible();
  await page.unroute(routeSortie);
});
