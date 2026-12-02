import { libelleStatutBail, MESSAGE_DATE_FIN_RESILIATION_FUTURE, montantEnCentimes } from "core";
import {
  creerBailActif,
  creerEcheanceLoyer,
  creerLogement,
  creerVersement,
  erreurHttpAttendue,
  jourDuMois,
  lire,
  ouvrirAppartement,
  type BailApi,
  type PaiementApi,
  type VersementApi
} from "./donnees";
import { dateRelative, erreursAttendues, expect, test } from "./fixtures";

// Parcours 4 : résiliation d'un bail depuis la fiche de l'appartement
// (BailActuelDetail). Confirmation exigée (modale « Résilier le bail ? ») ;
// « Annuler » laisse le bail actif ; une date de fin future est refusée par
// l'API (message dans la confirmation) ; après confirmation : statut
// résilié, résumé des échéances archivées / gardées et trop-perçu.
//
// Scénario au centime (BauxService.resilier, packages/core
// cloture-financiere-resiliation.ts) — loyer 700,00 € + 50,00 € de
// provisions, soit 750,00 € par mois ; fin au dernier jour du mois
// précédent (jamais future, quel que soit le jour du lancement) :
// - échéance d'entrée (créée à l'activation, 14 mois avant) : antérieure
//   au mois de fin, reste due et n'est pas touchée ;
// - mois de fin (M-1) : échéance de 750,00 € payée → fin le dernier jour
//   du mois = mois plein (prorata 750,00 €), laissée telle quelle, aucun
//   trop-perçu ;
// - mois en cours (M) : échéance sans versement → archivée ;
// - mois suivant (M+1) : échéance avec un versement de 312,34 € → gardée,
//   partielle, montant inchangé ; tout le reçu est un trop-perçu.
// Trop-perçu total : 312,34 €.

test.use({ erreursConsoleAttendues: erreursAttendues(erreurHttpAttendue(409, /\/baux\/[0-9a-f-]+\/resilier$/)) });

test("résiliation : « Annuler » laisse le bail actif, date future refusée, puis échéances archivées / gardées et trop-perçu", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail, echeanceEntree } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "700.00",
    provisionsCharges: "50.00",
    dateDebut: jourDuMois(-14, 1)
  });
  const moisFin = await creerEcheanceLoyer(api, bail.id, "750.00", jourDuMois(-1, 5));
  const versementMoisFin = await creerVersement(api, moisFin.id, "750.00", jourDuMois(-1, 5));
  const moisEnCours = await creerEcheanceLoyer(api, bail.id, "750.00", jourDuMois(0, 5));
  const moisSuivant = await creerEcheanceLoyer(api, bail.id, "750.00", jourDuMois(1, 5));
  const versementMoisSuivant = await creerVersement(api, moisSuivant.id, "312.34", dateRelative(0));
  const dateFin = jourDuMois(-1, "dernier");
  // Échéance du mois de fin telle qu'avant la résiliation (version,
  // décomposition nulle car créée par POST /paiements) : un recalcul à tort
  // donnerait aussi 750,00 € « payé », mais changerait version et
  // décomposition (revue financial-logic-reviewer).
  const moisFinAvant = await lire<PaiementApi>(api, `/paiements/${moisFin.id}`);

  await ouvrirAppartement(page, logement);
  await page.getByRole("button", { name: "Bail actuel", exact: true }).click();
  const statut = page
    .locator("dl > div")
    .filter({ has: page.getByText("Statut", { exact: true }) })
    .locator("dd");
  await expect(statut).toHaveText(libelleStatutBail("actif"));

  const dateDeFin = page.getByLabel("Date de fin du bail (obligatoire pour résilier)");
  const resilier = page.getByRole("button", { name: "Résilier le bail", exact: true });
  const confirmation = page.getByRole("dialog", { name: "Résilier le bail ?" });

  // Sans date de fin, rien ne s'ouvre.
  await expect(resilier).toBeDisabled();

  // « Annuler » : la confirmation se ferme, rien n'est écrit.
  await dateDeFin.fill(dateFin);
  await resilier.click();
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText(`Logement n° ${logement.numeroAppartement}`);
  await confirmation.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmation).toBeHidden();
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "actif", dateFin: null });
  await expect(statut).toHaveText(libelleStatutBail("actif"));

  // Date de fin future (saisie au clavier au-delà du max du sélecteur) :
  // refusée par l'API, message dans la confirmation, qui reste ouverte.
  await dateDeFin.fill(dateRelative(1));
  await resilier.click();
  await confirmation.getByRole("button", { name: "Résilier le bail" }).click();
  await expect(confirmation.getByRole("alert")).toHaveText(MESSAGE_DATE_FIN_RESILIATION_FUTURE);
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmation).toBeHidden();
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "actif", dateFin: null });
  const echeancesApresRefus = await lire<PaiementApi[]>(api, `/paiements?bailId=${bail.id}`);
  expect(echeancesApresRefus).toHaveLength(4);
  expect(echeancesApresRefus.every((p) => p.archivedAt === null)).toBe(true);

  // Résiliation confirmée.
  await dateDeFin.fill(dateFin);
  await resilier.click();
  await confirmation.getByRole("button", { name: "Résilier le bail" }).click();
  await expect(confirmation).toBeHidden();
  await expect(statut).toHaveText(libelleStatutBail("resilie"));
  await expect(page.getByText("Ce bail est résilié.")).toBeVisible();
  await expect(
    page.getByText("1 échéance de loyer d'un mois après la date de fin, sans versement, a été archivée.")
  ).toHaveText(
    "1 échéance de loyer d'un mois après la date de fin, sans versement, a été archivée. " +
      "1 échéance d'un mois après la date de fin avait déjà reçu un versement : elle est gardée. " +
      "Trop-perçu à rembourser au locataire : 312,34 €, visible dans « Remboursements en attente » tant qu'aucun remboursement ne le couvre."
  );

  // Par l'API, au centime.
  expect(await lire<BailApi>(api, `/baux/${bail.id}`)).toMatchObject({ statut: "resilie", dateFin });
  const echeances = await lire<PaiementApi[]>(api, `/paiements?bailId=${bail.id}`);
  // Aucune échéance créée (le mois de fin en avait déjà une) : l'échéance
  // d'entrée et les trois du scénario.
  expect(echeances).toHaveLength(4);
  const parId = new Map(echeances.map((e) => [e.id, e]));
  // Échéance d'entrée (mois antérieur au mois de fin) : reste due, inchangée.
  expect(parId.get(echeanceEntree.id)).toEqual(echeanceEntree);
  // Mois de fin payé : laissé tel quel (fin le dernier jour = mois plein).
  expect(parId.get(moisFin.id)).toEqual(moisFinAvant);
  expect(moisFinAvant).toMatchObject({ montant: "750.00", statut: "paye", archivedAt: null });
  expect(parId.get(moisEnCours.id)).toMatchObject({ montant: "750.00", statut: "impaye" });
  expect(parId.get(moisEnCours.id)?.archivedAt).not.toBeNull();
  expect(parId.get(moisSuivant.id)).toMatchObject({ montant: "750.00", statut: "partiel", archivedAt: null });

  // Le trop-perçu reste signalé (tableau de bord), jamais remboursé
  // automatiquement : 312,34 € sur l'échéance du mois suivant, rien sur
  // le mois de fin.
  const enAttente = (
    await lire<{ bailId: string; paiementId: string; montant: string }[]>(
      api,
      "/tableau-de-bord/remboursements-en-attente"
    )
  ).filter((ligne) => ligne.bailId === bail.id);
  expect(enAttente).toEqual([{ bailId: bail.id, paiementId: moisSuivant.id, montant: "312.34" }]);
  expect(montantEnCentimes(enAttente[0]?.montant ?? "0")).toBe(31234);
  // Aucun remboursement créé, versements intacts.
  expect(await lire<unknown[]>(api, `/remboursements?bailId=${bail.id}`)).toEqual([]);
  expect(await lire<VersementApi[]>(api, `/versements?paiementId=${moisFin.id}`)).toEqual([
    expect.objectContaining({ id: versementMoisFin.id, montant: "750.00", archivedAt: null })
  ]);
  expect(await lire<VersementApi[]>(api, `/versements?paiementId=${moisSuivant.id}`)).toEqual([
    expect.objectContaining({ id: versementMoisSuivant.id, montant: "312.34", archivedAt: null })
  ]);
});
