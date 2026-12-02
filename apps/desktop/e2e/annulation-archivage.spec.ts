import {
  creerBailActif,
  creerEcheanceLoyer,
  creerLogement,
  creerVersement,
  erreurHttpAttendue,
  jourDuMois,
  ligneDePaiement,
  ligneDeVersement,
  lire,
  ouvrirRevenus,
  type PaiementApi,
  type VersementApi
} from "./donnees";
import { dateRelative, erreursAttendues, expect, test } from "./fixtures";

// Parcours 3 : annulation d'un versement et archivage d'une échéance.
// Confirmation exigée (ConfirmationActionModal) ; « Annuler » dans la
// confirmation ne change rien, vérifié par l'API ; les refus de l'API
// (versement déjà remboursé, échéance qui porte un remboursement) restent
// affichés dans la confirmation, qui reste ouverte.

const COLONNE_MONTANT = 4;
const COLONNE_STATUT = 5;

test.use({
  erreursConsoleAttendues: erreursAttendues(
    erreurHttpAttendue(409, /\/versements\/[0-9a-f-]+\/annuler$/),
    erreurHttpAttendue(409, /\/paiements\/[0-9a-f-]+\/archiver$/)
  )
});

test("annulation d'un versement : confirmation exigée, « Annuler » ne change rien, puis statut recalculé", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "700.00",
    provisionsCharges: "100.00",
    dateDebut: jourDuMois(-3, 1)
  });
  const echeance = await creerEcheanceLoyer(api, bail.id, "800.00", jourDuMois(0, 5));
  const versement = await creerVersement(api, echeance.id, "800.00", dateRelative(0));
  expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({ statut: "paye" });

  await ouvrirRevenus(page);
  const ligne = ligneDePaiement(page, logement.numeroAppartement, echeance.dateEcheance);
  await expect(ligne.getByRole("cell").nth(COLONNE_STATUT)).toHaveText("paye");
  await ligne.getByRole("button", { name: "Versements" }).click();
  const ligneVersement = ligneDeVersement(page, "800.00 €");

  // Premier clic : seule la confirmation s'ouvre. « Annuler » la ferme sans
  // rien écrire.
  await ligneVersement.getByRole("button", { name: "Annuler", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Annuler ce versement ?" });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText("Le versement de 800.00 €");
  await confirmation.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmation).toBeHidden();
  expect(await lire<VersementApi[]>(api, `/versements?paiementId=${echeance.id}`)).toEqual([
    expect.objectContaining({ id: versement.id, montant: "800.00", archivedAt: null })
  ]);
  expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({ statut: "paye" });
  await expect(ligne.getByRole("cell").nth(COLONNE_STATUT)).toHaveText("paye");

  // Confirmation : le versement est annulé (grisé, « Annulé »), plus rien
  // n'est reçu, l'échéance repasse impayée.
  await ligneVersement.getByRole("button", { name: "Annuler", exact: true }).click();
  await confirmation.getByRole("button", { name: "Annuler le versement" }).click();
  await expect(confirmation).toBeHidden();
  await expect(ligneVersement.getByRole("cell").last()).toHaveText("Annulé");
  await expect(ligne.getByRole("cell").nth(COLONNE_MONTANT)).toHaveText("800.00 €");
  await expect(ligne.getByRole("cell").nth(COLONNE_STATUT)).toHaveText("impaye");

  const [annule] = await lire<VersementApi[]>(api, `/versements?paiementId=${echeance.id}`);
  expect(annule).toMatchObject({ id: versement.id, montant: "800.00" });
  expect(annule?.archivedAt).not.toBeNull();
  expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({
    montant: "800.00",
    statut: "impaye",
    archivedAt: null
  });
});

test("versement déjà remboursé et échéance qui porte un remboursement : refus affichés, rien ne change", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "450.00",
    provisionsCharges: "50.00",
    dateDebut: jourDuMois(-3, 1)
  });
  // 600,00 € reçus pour 500,00 € dus : 100,00 € de trop-perçu, remboursés.
  const echeance = await creerEcheanceLoyer(api, bail.id, "500.00", jourDuMois(0, 5));
  const versement = await creerVersement(api, echeance.id, "600.00", dateRelative(0));
  const reponse = await api.post("/remboursements", {
    multipart: {
      bailId: bail.id,
      paiementId: echeance.id,
      type: "trop_percu",
      montantOrigine: "100.00",
      montantRembourse: "100.00",
      dateRemboursement: dateRelative(0),
      mode: "virement"
    }
  });
  expect(reponse.status(), `POST /remboursements : ${await reponse.text()}`).toBe(201);
  const remboursement = (await reponse.json()) as { id: string };

  await ouvrirRevenus(page);
  const ligne = ligneDePaiement(page, logement.numeroAppartement, echeance.dateEcheance);
  await expect(ligne.getByRole("cell").nth(COLONNE_MONTANT)).toHaveText("500.00 € (reçu 600.00 €)");
  await expect(ligne.getByRole("cell").nth(COLONNE_STATUT)).toHaveText("paye");

  // Annulation du versement : une fois annulé, il ne resterait que 0,00 €
  // reçus pour 100,00 € remboursés — refus, message de l'API dans la
  // confirmation, qui reste ouverte.
  await ligne.getByRole("button", { name: "Versements" }).click();
  const ligneVersement = ligneDeVersement(page, "600.00 €");
  await ligneVersement.getByRole("button", { name: "Annuler", exact: true }).click();
  const confirmationVersement = page.getByRole("dialog", { name: "Annuler ce versement ?" });
  await confirmationVersement.getByRole("button", { name: "Annuler le versement" }).click();
  await expect(confirmationVersement.getByRole("alert")).toHaveText(
    "Impossible d'annuler ce versement : 100.00 € ont déjà été remboursés sur cette échéance, il n'en resterait que 0.00 € reçus. Archivez d'abord le remboursement."
  );
  await expect(confirmationVersement).toBeVisible();
  await confirmationVersement.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmationVersement).toBeHidden();
  expect(await lire<VersementApi[]>(api, `/versements?paiementId=${echeance.id}`)).toEqual([
    expect.objectContaining({ id: versement.id, montant: "600.00", archivedAt: null })
  ]);

  // Archivage de l'échéance : elle porte un remboursement — refus, même
  // affichage.
  await ligne.getByRole("button", { name: "Archiver" }).click();
  const confirmationArchivage = page.getByRole("dialog", { name: "Archiver ce paiement ?" });
  await expect(confirmationArchivage).toContainText("Le paiement de 500.00 €");
  await confirmationArchivage.getByRole("button", { name: "Archiver le paiement" }).click();
  await expect(confirmationArchivage.getByRole("alert")).toHaveText(
    "Impossible d'archiver cette échéance : elle porte 1 remboursement (100.00 €). Archivez d'abord le remboursement."
  );
  await expect(confirmationArchivage).toBeVisible();
  await confirmationArchivage.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(confirmationArchivage).toBeHidden();

  // Rien n'a changé : échéance active et payée, versement et remboursement
  // actifs, montants au centime.
  expect(await lire<unknown[]>(api, `/remboursements?bailId=${bail.id}`)).toEqual([
    expect.objectContaining({
      id: remboursement.id,
      paiementId: echeance.id,
      montantRembourse: "100.00",
      archivedAt: null
    })
  ]);
  expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({
    montant: "500.00",
    statut: "paye",
    archivedAt: null
  });
  expect(await lire<VersementApi[]>(api, `/versements?paiementId=${echeance.id}`)).toEqual([
    expect.objectContaining({ id: versement.id, montant: "600.00", archivedAt: null })
  ]);
  await expect(ligne.getByRole("cell").nth(COLONNE_MONTANT)).toHaveText("500.00 € (reçu 600.00 €)");
  await expect(ligne.getByRole("cell").nth(COLONNE_STATUT)).toHaveText("paye");
});
