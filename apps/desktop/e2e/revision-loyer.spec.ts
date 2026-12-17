import type { APIRequestContext, Locator, Page } from "@playwright/test";
import {
  fournirIndicesRevisionEnBase,
  fournirModeleRevisionLoyerEnBase,
  reculerDateConvenueTacheEnBase
} from "./base-e2e";
import {
  creer,
  creerBailActif,
  creerLogement,
  dateFr,
  lire,
  modifier,
  ouvrirAppartement,
  plusJours,
  plusMois,
  type BailApi,
  type Logement
} from "./donnees";
import { dateRelative, expect, test } from "./fixtures";

// Révision de loyer sur la carte Tâches (lot B3, décisions de Jimmy du
// 2026-12-11 10 h 47 ; loi n° 89-462, art. 7-1 al. 2 et art. 17-1) : date
// de la demande au locataire (aujourd'hui par défaut), date d'effet, refus
// après la limite d'un an, refus en classe F ou G, avertissement DPE
// inconnu. La tâche est créée par le vrai job (rattrapage de la dernière
// date anniversaire), sur des indices fournis en base (INSEE injoignable).

interface TacheApi {
  id: string;
  type: string;
  statut: string;
  dateEcheance: string;
  metadata: Record<string, unknown> | null;
}

const MESSAGE_DPE_INCONNU =
  "Classe énergie (DPE) du logement non renseignée : renseignez le DPE avant de réviser. Aucune révision n'est possible pour un logement classé F ou G (loi n° 89-462, art. 17-1, III).";

async function preparerTacheRevision(
  api: APIRequestContext,
  suffixe: string,
  anneesDepuisDebut = 1
): Promise<{ logement: Logement; bail: BailApi; tache: TacheApi; dateDebut: string; dateConvenue: string }> {
  const aujourdHui = dateRelative(0);
  const logement = await creerLogement(api, suffixe);
  // Dernier anniversaire il y a dix jours : la tâche naît par rattrapage.
  const dateDebut = plusJours(plusMois(aujourdHui, -12 * anneesDepuisDebut), -10);
  const dateConvenue = plusMois(dateDebut, 12 * anneesDepuisDebut);
  const { bail } = await creerBailActif(api, logement.appartement.id, { loyerMensuel: "800.00", dateDebut });
  await modifier<BailApi>(api, `/baux/${bail.id}`, { trimestreReferenceRevision: 3 });

  // Trimestre 3 : aucun autre test n'en fournit. Indice de référence publié
  // un mois avant l'anniversaire, celui de l'année d'avant un an plus tôt.
  const anneeReference = Number(dateConvenue.slice(0, 4)) - 1;
  await fournirIndicesRevisionEnBase(3, [
    { annee: anneeReference, valeur: "150.00", datePublication: plusJours(dateConvenue, -30) },
    { annee: anneeReference - 1, valeur: "148.00", datePublication: plusJours(dateConvenue, -400) }
  ]);

  const reponse = await api.post("/taches/executer-job");
  expect(reponse.status(), `POST /taches/executer-job : ${await reponse.text()}`).toBe(201);
  const [tache] = await lire<TacheApi[]>(api, `/taches?type=revision_loyer&bailId=${bail.id}`);
  if (!tache) throw new Error("tâche de révision attendue");
  expect(tache).toMatchObject({ statut: "a_faire", dateEcheance: dateConvenue });
  expect(tache.metadata).toMatchObject({ loyerActuel: "800.00", loyerPropose: "810.81", anneeReference });
  return { logement, bail, tache, dateDebut, dateConvenue };
}

async function carteRevision(page: Page, logement: Logement): Promise<Locator> {
  await page.goto("/#/taches");
  const carte = page
    .getByRole("listitem")
    .filter({ hasText: "Révision de loyer" })
    .filter({ hasText: `n°${logement.numeroAppartement}` });
  await expect(carte).toBeVisible();
  return carte;
}

test("révision appliquée : demande aujourd'hui par défaut, effet à la demande, DPE inconnu signalé sans blocage", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail, dateConvenue } = await preparerTacheRevision(api, suffixe);
  await fournirModeleRevisionLoyerEnBase(logement.sci.id);
  const aujourdHui = dateRelative(0);
  const carte = await carteRevision(page, logement);

  await expect(carte.getByText("Loyer actuel 800.00 €")).toBeVisible();
  await expect(carte.getByLabel("Nouveau loyer proposé")).toHaveValue("810.81");
  await expect(carte.getByLabel("Date de la demande au locataire")).toHaveValue(aujourdHui);
  await expect(
    carte.getByText(`La révision prendra effet le ${dateFr(aujourdHui)} (date de la demande, loi n° 89-462, art. 17-1, I).`)
  ).toBeVisible();
  await expect(carte.getByRole("status")).toHaveText(MESSAGE_DPE_INCONNU);

  // Demande antérieure à l'anniversaire : effet à la date convenue.
  await carte.getByLabel("Date de la demande au locataire").fill(plusJours(dateConvenue, -5));
  await expect(
    carte.getByText(`La révision prendra effet le ${dateFr(dateConvenue)} (date de révision prévue au bail).`)
  ).toBeVisible();

  // Demande antérieure au début du bail (faute de frappe) : refusée.
  const dateDebut = plusMois(dateConvenue, -12);
  await carte.getByLabel("Date de la demande au locataire").fill(plusJours(dateDebut, -1));
  await expect(carte.getByRole("alert")).toHaveText(
    `La date de la demande au locataire ne peut pas être antérieure à la date de début du bail (${dateFr(dateDebut)}).`
  );
  await expect(carte.getByRole("button", { name: "Appliquer la révision" })).toBeDisabled();

  // Retour à aujourd'hui, puis application.
  await carte.getByLabel("Date de la demande au locataire").fill(aujourdHui);
  await carte.getByRole("button", { name: "Appliquer la révision" }).click();
  await expect(carte).toHaveCount(0);

  const bailApres = await lire<BailApi>(api, `/baux/${bail.id}`);
  expect(bailApres.loyerMensuel).toBe("810.81");
  const [tache] = await lire<TacheApi[]>(api, `/taches?type=revision_loyer&bailId=${bail.id}`);
  expect(tache).toMatchObject({ statut: "en_cours", dateEcheance: dateConvenue });
  expect(tache?.metadata?.["notificationCorps"]).toContain(
    `: 810,81 € (au lieu de 800,00 €) à compter du ${dateFr(aujourdHui)}.`
  );
});

test("loyer corrigé après la création de la tâche : la carte affiche le loyer actuel et la proposition recalculée (lot B4)", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail } = await preparerTacheRevision(api, suffixe);
  await fournirModeleRevisionLoyerEnBase(logement.sci.id);
  // Décision 1 de 16 h 40 : la tâche a figé 800 € et 810,81 € ; le loyer
  // est corrigé à 850 € (erreur de saisie).
  await creer(api, `/baux/${bail.id}/corriger-loyer`, { nouveauLoyer: "850.00", motif: "Loyer saisi à 800 au lieu de 850" });

  const carte = await carteRevision(page, logement);
  await expect(carte.getByText("Loyer actuel 850.00 €")).toBeVisible();
  // 850 × 150,00 / 148,00 = 861,486…, tronqué au centime.
  await expect(carte.getByLabel("Nouveau loyer proposé")).toHaveValue("861.48");

  await carte.getByRole("button", { name: "Appliquer la révision" }).click();
  await expect(carte).toHaveCount(0);
  expect((await lire<BailApi>(api, `/baux/${bail.id}`)).loyerMensuel).toBe("861.48");
});

test("révision appliquée par erreur puis loyer corrigé : courrier en attente mis à jour, puis avertissement une fois envoyé (décisions de 17 h 40)", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail, tache } = await preparerTacheRevision(api, suffixe);
  await fournirModeleRevisionLoyerEnBase(logement.sci.id);
  // Faute de frappe à l'application : 180,81 au lieu de 810,81 (sous le
  // maximum, donc acceptée) ; le courrier en attente annonce 180,81 €.
  const reponse = await api.patch(`/taches/${tache.id}/appliquer-revision`, {
    data: { nouveauLoyerValide: "180.81", dateDemande: dateRelative(0) }
  });
  expect(reponse.status(), await reponse.text()).toBe(200);

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = page.getByRole("region", { name: "Loyer" });
  const corriger = async (montant: string, motif: string) => {
    await section.getByRole("button", { name: "Corriger le loyer" }).click();
    const formulaire = section.getByRole("form", { name: "Corriger le loyer" });
    await formulaire.getByLabel("Loyer corrigé").fill(montant);
    await formulaire.getByLabel("Motif (obligatoire)").fill(motif);
    await formulaire.getByRole("button", { name: "Enregistrer" }).click();
  };

  await corriger("810,81", "Faute de frappe : 180,81 au lieu de 810,81");
  await expect(section.getByRole("note", { name: "Courrier de révision" })).toHaveText(
    "Le courrier de révision en attente a été mis à jour : 810,81 €."
  );
  // 810,81 € = maximum exact : aucun avertissement (décision 5, R1).
  await expect(section.getByRole("note", { name: "Avertissement sur le courrier de révision" })).toHaveCount(0);
  const tacheApres = await lire<TacheApi>(api, `/taches/${tache.id}`);
  expect(tacheApres.statut).toBe("en_cours");
  expect(String(tacheApres.metadata?.notificationCorps)).toContain("810,81 €");
  expect(String(tacheApres.metadata?.notificationCorps)).not.toContain("180,81");

  // Courrier envoyé (tâche faite), puis nouvelle correction : avertissement.
  const marquage = await api.patch(`/taches/${tache.id}/marquer-fait`);
  expect(marquage.status(), await marquage.text()).toBe(200);
  await corriger("810,00", "Montant arrondi convenu avec le locataire");
  await expect(section.getByRole("note", { name: "Courrier de révision" })).toHaveText(
    "Un courrier de révision a déjà été envoyé avec 810,81 € : pensez à informer le locataire du bon montant."
  );
  expect((await lire<BailApi>(api, `/baux/${bail.id}`)).loyerMensuel).toBe("810.00");
});

test("loyer corrigé sous le loyer d'avant la révision : courrier mis à jour, avertissement non bloquant affiché (décision 5, R1)", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail, tache } = await preparerTacheRevision(api, suffixe);
  await fournirModeleRevisionLoyerEnBase(logement.sci.id);
  const reponse = await api.patch(`/taches/${tache.id}/appliquer-revision`, {
    data: { nouveauLoyerValide: "180.81", dateDemande: dateRelative(0) }
  });
  expect(reponse.status(), await reponse.text()).toBe(200);

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const section = page.getByRole("region", { name: "Loyer" });
  await section.getByRole("button", { name: "Corriger le loyer" }).click();
  const formulaire = section.getByRole("form", { name: "Corriger le loyer" });
  await formulaire.getByLabel("Loyer corrigé").fill("790,00");
  await formulaire.getByLabel("Motif (obligatoire)").fill("Faute de frappe");
  await formulaire.getByRole("button", { name: "Enregistrer" }).click();

  await expect(section.getByRole("note", { name: "Courrier de révision", exact: true })).toHaveText(
    "Le courrier de révision en attente a été mis à jour : 790,00 €."
  );
  await expect(section.getByRole("note", { name: "Avertissement sur le courrier de révision" })).toHaveText(
    "Attention : le courrier de révision annonce maintenant une baisse du loyer (de 800,00 € à 790,00 €). Vérifiez le courrier avant de l'envoyer."
  );
  // Non bloquant : la correction est enregistrée.
  expect((await lire<BailApi>(api, `/baux/${bail.id}`)).loyerMensuel).toBe("790.00");
});

test("limite d'un an dépassée : refus affiché, bouton désactivé, loyer inchangé", async ({ page, api, suffixe }) => {
  // Bail de deux ans : la tâche est reportée sur le premier anniversaire,
  // une vraie date convenue du bail, dont la limite est passée.
  const { logement, bail, tache, dateDebut, dateConvenue } = await preparerTacheRevision(api, suffixe, 2);
  const dateConvenueAncienne = plusMois(dateDebut, 12);
  // Décisions 19 et 22 du 2026-12-17 : dernier jour accepté = veille de
  // l'anniversaire suivant du bail ; le jour de cet anniversaire est refusé.
  const anniversaireSuivant = dateConvenue;
  const dernierJour = plusJours(anniversaireSuivant, -1);
  await reculerDateConvenueTacheEnBase(tache.id, dateConvenueAncienne);

  const carte = await carteRevision(page, logement);
  const refus = (demande: string) =>
    `Révision impossible : la demande au locataire du ${dateFr(demande)} est postérieure au ${dateFr(dernierJour)}, dernier jour du délai d'un an suivant la date de révision du ${dateFr(dateConvenueAncienne)}. Faute d'avoir manifesté sa volonté d'appliquer la révision dans ce délai, le bailleur est réputé y avoir renoncé pour l'année écoulée (loi n° 89-462, art. 17-1, I, et art. 7-1, al. 2).`;
  await expect(carte.getByRole("alert")).toHaveText(refus(dateRelative(0)));
  await expect(carte.getByRole("button", { name: "Appliquer la révision" })).toBeDisabled();

  // Le jour de l'anniversaire suivant : encore refusé.
  await carte.getByLabel("Date de la demande au locataire").fill(anniversaireSuivant);
  await expect(carte.getByRole("alert")).toHaveText(refus(anniversaireSuivant));
  await expect(carte.getByRole("button", { name: "Appliquer la révision" })).toBeDisabled();

  // Une demande faite à temps (la veille, dernier jour) débloque.
  await carte.getByLabel("Date de la demande au locataire").fill(dernierJour);
  await expect(carte.getByRole("alert")).toHaveCount(0);
  await expect(carte.getByRole("button", { name: "Appliquer la révision" })).toBeEnabled();

  expect((await lire<BailApi>(api, `/baux/${bail.id}`)).loyerMensuel).toBe("800.00");
});

// Décision 21 du 2026-12-17 (défaut R3, décision 6) : une révision faite
// hors Briky annule la tâche « à faire » de la même date convenue ; le
// message apparaît sous « Loyer » et la tâche quitte les tâches à faire.
test("révision hors Briky de la même date convenue : tâche annulée, message sous « Loyer », plus dans les tâches à faire (R3)", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail, tache, dateConvenue } = await preparerTacheRevision(api, suffixe);
  // La tâche est bien dans les tâches à faire avant la saisie.
  await carteRevision(page, logement);

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  await page.getByRole("button", { name: "Révision faite hors Briky" }).click();
  const formulaire = page.getByRole("form", { name: "Révision faite hors Briky" });
  await formulaire.getByLabel("Date d'effet").fill(dateConvenue);
  await formulaire.getByLabel("Nouveau loyer").fill("810,81");
  await formulaire.getByLabel("Motif (obligatoire)").fill("Courrier de révision envoyé par la poste");
  await formulaire.getByRole("button", { name: "Enregistrer" }).click();

  await expect(page.getByRole("status").filter({ hasText: "hors Briky" })).toHaveText(
    "Révision faite hors Briky enregistrée : 810.81 €."
  );
  await expect(page.getByRole("note", { name: "Tâche de révision", exact: true })).toHaveText(
    `La tâche de révision du ${dateFr(dateConvenue)} a été annulée : cette révision est maintenant enregistrée.`
  );
  expect((await lire<TacheApi[]>(api, `/taches?type=revision_loyer&bailId=${bail.id}`)).find((t) => t.id === tache.id)).toMatchObject({
    statut: "annulee"
  });

  // Plus dans les tâches à faire (filtre par défaut de l'écran Tâches)...
  await page.goto("/#/taches");
  const filtreStatut = page.locator("select").filter({ has: page.locator('option[value="annulee"]') });
  await expect(filtreStatut).toHaveValue("a_faire");
  await expect(page.getByText("Chargement…")).toHaveCount(0);
  const carteDuLogement = page
    .getByRole("listitem")
    .filter({ hasText: "Révision de loyer" })
    .filter({ hasText: `n°${logement.numeroAppartement}` });
  await expect(carteDuLogement).toHaveCount(0);
  // ... mais dans les tâches annulées.
  await filtreStatut.selectOption("annulee");
  await expect(carteDuLogement).toBeVisible();
});

test("logement classé G : refus citant l'art. 17-1 III, bouton désactivé", async ({ page, api, suffixe }) => {
  const { logement } = await preparerTacheRevision(api, suffixe);
  await modifier(api, `/appartements/${logement.appartement.id}`, { classeDpe: "G" });

  const carte = await carteRevision(page, logement);
  await expect(carte.getByRole("alert")).toHaveText(
    "Révision impossible : le logement est classé F ou G au DPE. La révision du loyer ne peut pas être appliquée dans les logements de la classe F ou de la classe G (loi n° 89-462, art. 17-1, III)."
  );
  await expect(carte.getByRole("status")).toHaveCount(0);
  await expect(carte.getByRole("button", { name: "Appliquer la révision" })).toBeDisabled();
});
