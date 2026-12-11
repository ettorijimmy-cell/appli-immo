import type { APIRequestContext, Locator, Page } from "@playwright/test";
import {
  fournirIndicesRevisionEnBase,
  fournirModeleRevisionLoyerEnBase,
  reculerDateConvenueTacheEnBase
} from "./base-e2e";
import { creerBailActif, creerLogement, dateFr, lire, modifier, plusJours, plusMois, type BailApi, type Logement } from "./donnees";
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
  suffixe: string
): Promise<{ logement: Logement; bail: BailApi; tache: TacheApi; dateConvenue: string }> {
  const aujourdHui = dateRelative(0);
  const logement = await creerLogement(api, suffixe);
  // Dernier anniversaire il y a dix jours : la tâche naît par rattrapage.
  const dateDebut = plusJours(plusMois(aujourdHui, -12), -10);
  const dateConvenue = plusMois(dateDebut, 12);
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
  return { logement, bail, tache, dateConvenue };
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
  expect(tache?.metadata?.["notificationCorps"]).toContain(`à compter du ${aujourdHui}`);
});

test("limite d'un an dépassée : refus affiché, bouton désactivé, loyer inchangé", async ({ page, api, suffixe }) => {
  const { logement, bail, tache } = await preparerTacheRevision(api, suffixe);
  // Anniversaire treize mois plus tôt : sa limite est passée depuis un mois.
  const dateConvenueAncienne = plusMois(dateRelative(0), -13);
  const limite = plusMois(dateConvenueAncienne, 12);
  await reculerDateConvenueTacheEnBase(tache.id, dateConvenueAncienne);

  const carte = await carteRevision(page, logement);
  await expect(carte.getByRole("alert")).toHaveText(
    `Révision impossible : la demande au locataire du ${dateFr(dateRelative(0))} est postérieure au ${dateFr(limite)}, limite d'un an après la date de révision du ${dateFr(dateConvenueAncienne)}. Faute d'avoir manifesté sa volonté d'appliquer la révision dans ce délai, le bailleur est réputé y avoir renoncé pour l'année écoulée (loi n° 89-462, art. 17-1, I, et art. 7-1, al. 2).`
  );
  await expect(carte.getByRole("button", { name: "Appliquer la révision" })).toBeDisabled();

  // Une demande faite à temps (le jour de la limite) débloque.
  await carte.getByLabel("Date de la demande au locataire").fill(limite);
  await expect(carte.getByRole("alert")).toHaveCount(0);
  await expect(carte.getByRole("button", { name: "Appliquer la révision" })).toBeEnabled();

  expect((await lire<BailApi>(api, `/baux/${bail.id}`)).loyerMensuel).toBe("800.00");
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
