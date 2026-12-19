import type { Locator, Page } from "@playwright/test";
import {
  libelleChoixReparationPreavis,
  textePreavisARegulariser,
  texteAnnulationPreavis,
  texteCorrectionPreavis,
  texteDateFinProposee,
  texteDeclarationPreavis,
  texteEncadreReparationPreavis,
  texteReparationPreavis
} from "../src/renderer/src/lib/textes-preavis";
import { forcerDateFinBailEnBase } from "./base-e2e";
import {
  creer,
  creerBailActif,
  creerEcheanceLoyer,
  creerLogement,
  dateFr,
  jourDuMois,
  lire,
  modifier,
  ouvrirAppartement,
  plusMois,
  type BailApi,
  type Logement,
  type PaiementApi
} from "./donnees";
import { dateRelative, expect, test } from "./fixtures";

// Parcours 8 : préavis. Bail vide, loyer 700,00 € + 50,00 € de provisions,
// début le 1er du mois il y a deux mois (échéance d'entrée pleine,
// 750,00 €). Échéances de loyer saisies par l'API, sans décomposition
// figée ni versement : celle de ce mois-ci, et celle du mois prochain. Le
// préavis finit le dernier jour de ce mois-ci : le mois de fin est un mois
// plein (aucun prorata), le mois suivant n'est plus dû.

interface PaiementDecompose extends PaiementApi {
  loyerHorsCharges: string | null;
  charges: string | null;
}

// Point 32 (décision 2 du 2026-12-19) : accord de l'autre partie, daté du
// jour, avant la confirmation de l'annulation.
async function accorderAnnulation(section: Locator): Promise<void> {
  const formulaire = section.getByRole("form", { name: "Accord pour annuler le préavis" });
  await formulaire.getByLabel("Accord de l'autre partie obtenu").check();
  await formulaire.getByLabel("Date de l'accord").fill(dateRelative(0));
  await formulaire.getByRole("button", { name: "Continuer" }).click();
}

interface PreavisApi {
  actif: {
    auteur: string;
    dateReception: string;
    modeRemise: string | null;
    dureeMois: number;
    dateFin: string;
    dateFinProposee: string;
  } | null;
  historique: { auteur: string; dateFin: string; motifFin: string | null }[];
}

interface LignePreavisARegulariserApi {
  bailId: string;
}

const LOYER = { loyerMensuel: "700.00", provisionsCharges: "50.00" } as const;

async function bailAvecEcheanceDuMois(
  api: Parameters<typeof creerBailActif>[0],
  logement: Logement
): Promise<{ bail: BailApi; entree: PaiementApi; moisCourant: PaiementApi }> {
  const { bail, echeanceEntree } = await creerBailActif(api, logement.appartement.id, { ...LOYER, dateDebut: jourDuMois(-2, 1) });
  expect(echeanceEntree.montant, "échéance d'entrée, mois plein").toBe("750.00");
  const moisCourant = await creerEcheanceLoyer(api, bail.id, "750.00", jourDuMois(0, 5));
  return { bail, entree: echeanceEntree, moisCourant };
}

// Montant « 750.00 » en centimes, sans passer par packages/core.
function centimes(montant: string): number {
  const [euros, decimales = "0"] = montant.split(".");
  return Number(euros) * 100 + Number(decimales.padEnd(2, "0"));
}

function echeancesDu(api: Parameters<typeof lire>[0], bailId: string): Promise<PaiementDecompose[]> {
  return lire<PaiementDecompose[]>(api, `/paiements?bailId=${bailId}`);
}

// Section « Préavis » de la fiche du bail (le titre h3 est son premier enfant).
function sectionPreavis(page: Page) {
  return page.getByRole("heading", { level: 3, name: "Préavis", exact: true }).locator("..");
}

function statutAffiche(page: Page) {
  return page.locator("dl > div").filter({ has: page.getByText("Statut", { exact: true }) }).locator("dd");
}

async function preavisARegulariserApi(api: Parameters<typeof lire>[0], bailId: string): Promise<LignePreavisARegulariserApi[]> {
  const lignes = await lire<LignePreavisARegulariserApi[]>(api, "/tableau-de-bord/preavis-a-regulariser");
  return lignes.filter((ligne) => ligne.bailId === bailId);
}

// Ligne du bail dans la carte « Préavis à régulariser » (libellé « bien —
// n°appartement », numéro unique par test).
function ligneCartePreavis(page: Page, numeroAppartement: string) {
  return page
    .getByRole("heading", { level: 2, name: /^Préavis à régulariser \(\d+\)$/ })
    .locator("..")
    .getByRole("listitem")
    .filter({ hasText: `— n°${numeroAppartement}` });
}

// Tableau de bord ouvert, carte « Préavis à régulariser » chargée (réponse
// de l'API reçue) : une absence de ligne est alors réelle.
async function ouvrirTableauDeBord(page: Page): Promise<void> {
  const reponse = page.waitForResponse((r) => r.url().endsWith("/tableau-de-bord/preavis-a-regulariser") && r.ok());
  await page.goto("/#/");
  await reponse;
  await expect(page.getByRole("heading", { level: 1, name: "Tableau de bord" })).toBeVisible();
}

test("préavis reçu (durée et date de fin proposées), corrigé puis annulé, échéances recalées au centime", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail, entree, moisCourant } = await bailAvecEcheanceDuMois(api, logement);
  const moisSuivant = await creerEcheanceLoyer(api, bail.id, "750.00", jourDuMois(1, 5));
  const aujourdhui = dateRelative(0);
  const finProposee = plusMois(aujourdhui, 3);
  const fin = jourDuMois(0, "dernier");

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  await expect(statutAffiche(page)).toHaveText("Actif");
  const section = sectionPreavis(page);

  // Déclaration : congé du locataire (bail vide : 3 mois proposés), date de
  // fin proposée = réception + 3 mois, à confirmer. On retient une autre
  // date, le dernier jour de ce mois-ci.
  await section.getByRole("button", { name: "Préavis reçu" }).click();
  await expect(section.getByRole("radio", { name: "Congé du locataire" })).toBeChecked();
  await section.getByLabel("Date de réception du congé").fill(aujourdhui);
  await expect(section.getByLabel("Durée du préavis (mois, proposée, modifiable)")).toHaveValue("3");
  await expect(section.getByText(texteDateFinProposee(finProposee), { exact: true })).toBeVisible();
  const dateFin = section.getByLabel("Date de fin du préavis", { exact: true });
  await expect(dateFin).toHaveValue(finProposee);
  const continuer = section.getByRole("button", { name: "Continuer" });
  const confirmerDate = section.getByLabel("Je confirme cette date de fin du préavis");
  await expect(continuer).toBeDisabled();
  await dateFin.fill(fin);
  await expect(continuer).toBeDisabled();
  await confirmerDate.check();
  await continuer.click();

  // « Annuler » de la confirmation : rien n'est écrit.
  const confirmationDeclaration = page.getByRole("dialog", { name: "Enregistrer le préavis ?" });
  await expect(confirmationDeclaration).toContainText(
    texteDeclarationPreavis({ numeroAppartement: logement.numeroAppartement, auteur: "locataire", dateFin: fin }).explication
  );
  await confirmationDeclaration.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmationDeclaration).toBeHidden();
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "actif", dateFin: null });
  expect((await lire<PreavisApi>(api, `/baux/${bail.id}/preavis`)).actif).toBeNull();

  await continuer.click();
  await confirmationDeclaration.getByRole("button", { name: "Enregistrer le préavis" }).click();
  await expect(confirmationDeclaration).toBeHidden();
  await expect(statutAffiche(page)).toHaveText("En préavis");
  // Mois de fin : décomposition figée posée (700,00 + 50,00, mois plein) ;
  // mois suivant, sans versement : archivé.
  await expect(section.getByRole("status")).toHaveText("Pour cette action : 1 échéance recalculée, 1 échéance archivée.");
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "preavis", dateFin: fin });
  expect((await lire<PreavisApi>(api, `/baux/${bail.id}/preavis`)).actif).toMatchObject({
    auteur: "locataire",
    dateReception: aujourdhui,
    dureeMois: 3,
    dateFin: fin,
    dateFinProposee: finProposee
  });
  const apresDeclaration = await echeancesDu(api, bail.id);
  expect(apresDeclaration).toHaveLength(3);
  expect(apresDeclaration.find((e) => e.id === entree.id)).toMatchObject({ montant: "750.00", archivedAt: null });
  expect(apresDeclaration.find((e) => e.id === moisCourant.id)).toMatchObject({
    montant: "750.00",
    loyerHorsCharges: "700.00",
    charges: "50.00",
    statut: "impaye",
    archivedAt: null
  });
  const suivantArchive = apresDeclaration.find((e) => e.id === moisSuivant.id);
  expect(suivantArchive).toMatchObject({ montant: "750.00" });
  expect(suivantArchive?.archivedAt).not.toBeNull();

  // Préavis en cours, cohérent : le bail n'est pas « à régulariser ».
  await ouvrirTableauDeBord(page);
  expect(await preavisARegulariserApi(api, bail.id)).toEqual([]);
  await expect(ligneCartePreavis(page, logement.numeroAppartement)).toHaveCount(0);

  // Correction : seul le mode de remise change, la date de fin reste.
  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  await section.getByRole("button", { name: "Corriger" }).click();
  await expect(dateFin).toHaveValue(fin);
  await section.getByLabel("Mode de remise (facultatif)").selectOption({ label: "Lettre recommandée avec avis de réception" });
  await confirmerDate.check();
  await continuer.click();
  const confirmationCorrection = page.getByRole("dialog", { name: "Corriger le préavis ?" });
  await expect(confirmationCorrection).toContainText(
    texteCorrectionPreavis({ numeroAppartement: logement.numeroAppartement, ancienneFin: fin, nouvelleFin: fin }).explication
  );
  await confirmationCorrection.getByRole("button", { name: "Corriger le préavis" }).click();
  await expect(confirmationCorrection).toBeHidden();
  await section.getByText("Historique du préavis (1)").click();
  await expect(section.getByRole("listitem")).toHaveText([
    `Congé du locataire, reçu le ${dateFr(aujourdhui)}, fin au ${dateFr(fin)} — corrigé`
  ]);
  const apresCorrection = await lire<PreavisApi>(api, `/baux/${bail.id}/preavis`);
  expect(apresCorrection.actif).toMatchObject({ modeRemise: "lrar", dateFin: fin });
  expect(apresCorrection.historique).toEqual([expect.objectContaining({ dateFin: fin, motifFin: "corrige" })]);
  expect(await echeancesDu(api, bail.id)).toEqual(apresDeclaration);

  // Annulation (point 32, décision 2 du 2026-12-19) : accord de l'autre
  // partie obligatoire, case cochée et date ; sans elles, « Continuer » reste
  // inactif et le serveur refuse. « Annuler » de la confirmation ne change
  // rien, puis le bail redevient actif, sans date de fin.
  await section.getByRole("button", { name: "Annuler le préavis" }).click();
  const formulaireAccord = section.getByRole("form", { name: "Accord pour annuler le préavis" });
  await expect(formulaireAccord).toContainText("Un congé délivré ne s'annule qu'avec l'accord de l'autre partie (le bailleur, le congé venant du locataire).");
  const continuerAnnulation = formulaireAccord.getByRole("button", { name: "Continuer" });
  await expect(continuerAnnulation).toBeDisabled();
  await formulaireAccord.getByLabel("Date de l'accord").fill(aujourdhui);
  await expect(continuerAnnulation).toBeDisabled();
  await formulaireAccord.getByLabel("Date de l'accord").fill("");
  await formulaireAccord.getByLabel("Accord de l'autre partie obtenu").check();
  await expect(continuerAnnulation).toBeDisabled();
  const refusSansAccord = await api.patch(`/baux/${bail.id}/preavis/annuler`, { data: {} });
  expect(refusSansAccord.status()).toBe(400);
  await formulaireAccord.getByLabel("Date de l'accord").fill(aujourdhui);
  await continuerAnnulation.click();
  const confirmationAnnulation = page.getByRole("dialog", { name: "Annuler le préavis ?" });
  await expect(confirmationAnnulation).toContainText(
    texteAnnulationPreavis({ numeroAppartement: logement.numeroAppartement, dateFinPreavis: fin, dateFinBailAvant: null, dateAccord: aujourdhui })
      .explication
  );
  await confirmationAnnulation.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmationAnnulation).toBeHidden();
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "preavis", dateFin: fin });

  await continuerAnnulation.click();
  await confirmationAnnulation.getByRole("button", { name: "Annuler le préavis" }).click();
  await expect(confirmationAnnulation).toBeHidden();
  await expect(statutAffiche(page)).toHaveText("Actif");
  await expect(section.getByRole("button", { name: "Préavis reçu" })).toBeVisible();
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "actif", dateFin: null });
  const apresAnnulation = await lire<PreavisApi>(api, `/baux/${bail.id}/preavis`);
  expect(apresAnnulation.actif).toBeNull();
  expect(apresAnnulation.historique.map((ligne) => ligne.motifFin).sort()).toEqual(["annule", "corrige"]);
  expect(apresAnnulation.historique).toContainEqual(
    expect.objectContaining({ motifFin: "annule", accordAnnulationAutrePartie: true, dateAccordAnnulation: aujourdhui })
  );
  await expect(section.getByRole("listitem").filter({ hasText: "annulé" })).toHaveText(
    `Congé du locataire, reçu le ${dateFr(aujourdhui)}, fin au ${dateFr(fin)} — annulé, accord de l'autre partie obtenu le ${dateFr(aujourdhui)}`
  );
  // Mois de fin déjà plein : rien à remonter ; aucun mois manquant jusqu'à
  // ce mois-ci. Le mois suivant, redevenu dû, est recréé tout de suite
  // (correctif du défaut B : le job ne le générerait jamais, l'échéance
  // archivée du mois l'en empêchant) : nouvelle échéance active, impayée,
  // pleine au centime ; l'archivée reste archivée, jamais restaurée.
  await expect(section.getByRole("status")).toHaveText("Pour cette action : 1 échéance créée.");
  const apresAnnulationEcheances = await echeancesDu(api, bail.id);
  expect(apresAnnulationEcheances).toHaveLength(4);
  for (const echeanceAvant of apresDeclaration) {
    expect(apresAnnulationEcheances).toContainEqual(echeanceAvant);
  }
  const recreee = apresAnnulationEcheances.find((e) => !apresDeclaration.some((avant) => avant.id === e.id));
  expect(recreee).toMatchObject({
    dateEcheance: jourDuMois(1, 5),
    montant: "750.00",
    loyerHorsCharges: "700.00",
    charges: "50.00",
    statut: "impaye",
    archivedAt: null
  });
  expect(centimes(recreee!.loyerHorsCharges!) + centimes(recreee!.charges!)).toBe(centimes(recreee!.montant));
});

// Prorata réel (décision 1 du 2026-12-03) : préavis reçu aujourd'hui, fin
// aujourd'hui. Mois de fin au prorata des jours occupés, du 1er à
// aujourd'hui inclus sur les jours réels du mois, au centime inférieur
// (montant et charges, le loyer hors charges étant la différence ; calcul
// refait ici, indépendamment de packages/core). L'annulation remet le mois
// plein (750,00 = 700,00 + 50,00, décision 9). Le dernier jour du mois, le
// prorata vaut le mois plein : l'annulation n'a alors rien à remonter.
function prorataDuMoisCourant(): { montant: string; loyerHorsCharges: string; charges: string; moisPlein: boolean } {
  const [annee, mois, jour] = dateRelative(0).split("-").map(Number) as [number, number, number];
  const joursDuMois = new Date(Date.UTC(annee, mois, 0)).getUTCDate();
  const total = Math.trunc((75000 * jour) / joursDuMois);
  const charges = Math.trunc((5000 * jour) / joursDuMois);
  const euros = (centimes: number) => `${Math.trunc(centimes / 100)}.${String(centimes % 100).padStart(2, "0")}`;
  return { montant: euros(total), loyerHorsCharges: euros(total - charges), charges: euros(charges), moisPlein: jour === joursDuMois };
}

test("préavis finissant aujourd'hui : mois de fin au prorata au centime, remis plein par l'annulation", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail, entree, moisCourant } = await bailAvecEcheanceDuMois(api, logement);
  const aujourdhui = dateRelative(0);
  const prorata = prorataDuMoisCourant();

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = sectionPreavis(page);
  await section.getByRole("button", { name: "Préavis reçu" }).click();
  await section.getByLabel("Date de réception du congé").fill(aujourdhui);
  await section.getByLabel("Date de fin du préavis", { exact: true }).fill(aujourdhui);
  await section.getByLabel("Je confirme cette date de fin du préavis").check();
  await section.getByRole("button", { name: "Continuer" }).click();
  const confirmationDeclaration = page.getByRole("dialog", { name: "Enregistrer le préavis ?" });
  await confirmationDeclaration.getByRole("button", { name: "Enregistrer le préavis" }).click();
  await expect(confirmationDeclaration).toBeHidden();
  await expect(statutAffiche(page)).toHaveText("En préavis");
  await expect(section.getByRole("status")).toHaveText("Pour cette action : 1 échéance recalculée.");

  const apresDeclaration = await echeancesDu(api, bail.id);
  expect(apresDeclaration).toHaveLength(2);
  expect(apresDeclaration.find((e) => e.id === entree.id)).toMatchObject({ montant: "750.00", archivedAt: null });
  expect(apresDeclaration.find((e) => e.id === moisCourant.id), "mois de fin au prorata").toMatchObject({
    montant: prorata.montant,
    loyerHorsCharges: prorata.loyerHorsCharges,
    charges: prorata.charges,
    statut: "impaye",
    archivedAt: null
  });

  // Annulation : le mois de fin redevient dû en entier.
  await section.getByRole("button", { name: "Annuler le préavis" }).click();
  await accorderAnnulation(section);
  const confirmationAnnulation = page.getByRole("dialog", { name: "Annuler le préavis ?" });
  await confirmationAnnulation.getByRole("button", { name: "Annuler le préavis" }).click();
  await expect(confirmationAnnulation).toBeHidden();
  await expect(statutAffiche(page)).toHaveText("Actif");
  if (prorata.moisPlein) {
    await expect(section.getByRole("status")).toHaveCount(0);
  } else {
    await expect(section.getByRole("status")).toHaveText("Pour cette action : 1 échéance recalculée.");
  }
  expect((await echeancesDu(api, bail.id)).find((e) => e.id === moisCourant.id), "mois remis plein").toMatchObject({
    montant: "750.00",
    loyerHorsCharges: "700.00",
    charges: "50.00",
    statut: "impaye",
    archivedAt: null
  });
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "actif", dateFin: null });
});

test("préavis incohérent (état produit en base) : carte, encadré, réparation confirmée, sortie de la carte", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail, entree, moisCourant } = await bailAvecEcheanceDuMois(api, logement);
  const finPreavis = jourDuMois(0, "dernier");
  const finBail = jourDuMois(1, "dernier");
  await creer(api, `/baux/${bail.id}/preavis`, {
    auteur: "locataire",
    dateReception: dateRelative(0),
    dureeMois: 3,
    dateFin: finPreavis
  });
  // État IMPOSSIBLE par l'écran et par l'API (la déclaration écrit les deux
  // dates ensemble, et PATCH /baux/:id refuse la date de fin d'un bail en
  // préavis) : date de fin du bail réécrite en base, forme
  // « date_fin_divergente ».
  await forcerDateFinBailEnBase(bail.id, finBail);
  // Échéance du mois suivant, saisie après coup (le bail paraît dû jusqu'à
  // sa date de fin) : la réparation doit l'archiver.
  const moisSuivant = await creerEcheanceLoyer(api, bail.id, "750.00", jourDuMois(1, 5));
  const avant = await echeancesDu(api, bail.id);

  const classement = {
    motif: "preavis_incoherent" as const,
    forme: "date_fin_divergente" as const,
    statut: "preavis" as const,
    dateFinBail: finBail,
    dateFinPreavis: finPreavis
  };
  expect(await preavisARegulariserApi(api, bail.id)).toEqual([expect.objectContaining(classement)]);
  await ouvrirTableauDeBord(page);
  const ligne = ligneCartePreavis(page, logement.numeroAppartement);
  await expect(ligne).toContainText(textePreavisARegulariser(classement));
  await ligne.getByRole("link", { name: "Ouvrir" }).click();

  const section = sectionPreavis(page);
  await expect(section.getByRole("alert")).toHaveText(texteEncadreReparationPreavis(classement));
  await expect(section.getByRole("button", { name: "Corriger" })).toHaveCount(0);
  await expect(section.getByRole("button", { name: "Annuler le préavis" })).toHaveCount(0);

  await section.getByRole("button", { name: "Réparer le préavis" }).click();
  const continuer = section.getByRole("button", { name: "Continuer" });
  await expect(continuer).toBeDisabled();
  await section.getByRole("radio", { name: libelleChoixReparationPreavis("date_du_preavis", classement) }).check();
  await continuer.click();
  const confirmation = page.getByRole("dialog", { name: "Réparer le préavis ?" });
  await expect(confirmation).toContainText(
    texteReparationPreavis({
      numeroAppartement: logement.numeroAppartement,
      choix: "date_du_preavis",
      dateFinBail: finBail,
      dateFinPreavis: finPreavis,
      echeancesACreer: []
    }).explication
  );
  // Rien n'est écrit avant la confirmation.
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "preavis", dateFin: finBail });
  expect(await echeancesDu(api, bail.id)).toEqual(avant);

  await confirmation.getByRole("button", { name: "Réparer le préavis" }).click();
  await expect(confirmation).toBeHidden();
  await expect(section.getByRole("alert")).toHaveCount(0);
  await expect(section.getByRole("status")).toHaveText("Pour cette action : 1 échéance archivée.");
  await expect(section.getByRole("button", { name: "Corriger" })).toBeVisible();
  await expect(statutAffiche(page)).toHaveText("En préavis");

  // Date de fin du bail alignée sur le préavis ; échéance du mois suivant
  // archivée ; les autres au centime près, inchangées.
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "preavis", dateFin: finPreavis });
  expect((await lire<PreavisApi>(api, `/baux/${bail.id}/preavis`)).actif).toMatchObject({ dateFin: finPreavis });
  const apres = await echeancesDu(api, bail.id);
  expect(apres).toHaveLength(3);
  expect(apres.find((e) => e.id === entree.id)).toEqual(avant.find((e) => e.id === entree.id));
  expect(apres.find((e) => e.id === moisCourant.id)).toMatchObject({
    montant: "750.00",
    loyerHorsCharges: "700.00",
    charges: "50.00",
    archivedAt: null
  });
  const suivant = apres.find((e) => e.id === moisSuivant.id);
  expect(suivant).toMatchObject({ montant: "750.00" });
  expect(suivant?.archivedAt).not.toBeNull();

  // Le bail sort de la carte.
  expect(await preavisARegulariserApi(api, bail.id)).toEqual([]);
  await ouvrirTableauDeBord(page);
  await expect(ligneCartePreavis(page, logement.numeroAppartement)).toHaveCount(0);
});

// Lot 5, P1 (réponse de Jimmy du 2026-12-18 : « faire + avertir ») : une
// annulation après une révision de loyer appliquée aujourd'hui (date
// d'application dans le mois de fin, premier mois touché) est faite, avec
// un avertissement sous le résultat. Bail entré il y a 14 mois, révision
// « hors Briky » à son premier anniversaire, préavis finissant aujourd'hui.
test("annulation du préavis après une révision de loyer : faite, avertissement affiché", async ({ page, api, suffixe }) => {
  const logement = await creerLogement(api, suffixe);
  const aujourdhui = dateRelative(0);
  const dateDebut = plusMois(jourDuMois(0, 1), -14);
  const { bail } = await creerBailActif(api, logement.appartement.id, { ...LOYER, dateDebut });
  await modifier<BailApi>(api, `/baux/${bail.id}`, { trimestreReferenceRevision: 2 });
  await creer(api, `/baux/${bail.id}/revisions-hors-briky`, {
    dateEffet: plusMois(dateDebut, 12),
    nouveauLoyer: "714.00",
    motif: "Révision e2e"
  });
  await creer(api, `/baux/${bail.id}/preavis`, {
    auteur: "locataire",
    dateReception: aujourdhui,
    modeRemise: "lrar",
    dureeMois: 3,
    dateFin: aujourdhui
  });

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = sectionPreavis(page);
  const avertissement = section.getByRole("note", { name: "Avertissement du préavis" });
  await expect(avertissement).toHaveCount(0);
  await section.getByRole("button", { name: "Annuler le préavis" }).click();
  await accorderAnnulation(section);
  const confirmation = page.getByRole("dialog", { name: "Annuler le préavis ?" });
  await confirmation.getByRole("button", { name: "Annuler le préavis" }).click();
  await expect(confirmation).toBeHidden();
  await expect(statutAffiche(page)).toHaveText("Actif");
  await expect(avertissement).toContainText(`Le loyer de ce bail a été révisé le ${dateFr(aujourdhui)}`);
  await expect(avertissement).toContainText("vérifiez-les dans Finances");
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "actif", dateFin: null });
});

// Décision 7 du 2026-12-19 (art. 15 I) : un motif de préavis réduit ne
// donne 1 mois que s'il est justifié à l'envoi du congé ; case « Justificatif
// joint au congé », aide à la saisie seulement (rien n'est enregistré).
test("préavis reçu, bail vide : motif réduit sans justificatif → 3 mois proposés, avec justificatif → 1 mois", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  await bailAvecEcheanceDuMois(api, logement);
  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = sectionPreavis(page);

  await section.getByRole("button", { name: "Préavis reçu" }).click();
  const duree = section.getByLabel("Durée du préavis (mois, proposée, modifiable)");
  const justificatif = section.getByLabel(/Justificatif joint au congé/);
  await expect(duree).toHaveValue("3");
  await expect(justificatif).toHaveCount(0);

  await section.getByLabel("Motif de préavis réduit à un mois (si le locataire le précise et le justifie)").selectOption("mutation");
  await expect(justificatif).not.toBeChecked();
  await expect(duree).toHaveValue("3");

  await justificatif.check();
  await expect(duree).toHaveValue("1");
  await justificatif.uncheck();
  await expect(duree).toHaveValue("3");

  // Toujours modifiable à la main.
  await justificatif.check();
  await duree.fill("2");
  await expect(duree).toHaveValue("2");

  // Sans motif, plus de case ; congé du bailleur : 6 mois.
  await section.getByLabel("Motif de préavis réduit à un mois (si le locataire le précise et le justifie)").selectOption("");
  await expect(justificatif).toHaveCount(0);
  await expect(duree).toHaveValue("3");
  await section.getByRole("radio", { name: "Congé du bailleur" }).check();
  await expect(duree).toHaveValue("6");
});
