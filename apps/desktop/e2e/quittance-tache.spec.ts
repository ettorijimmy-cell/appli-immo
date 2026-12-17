import { appelsApiElectron } from "./api-electron-simulee";
import {
  creer,
  creerBailActif,
  creerEcheanceLoyer,
  creerLogement,
  creerVersement,
  dateFr,
  erreurHttpAttendue,
  jourDuMois,
  lire,
  type PaiementApi
} from "./donnees";
import { dateRelative, erreursAttendues, expect, test } from "./fixtures";

// Quittance refusée depuis la carte d'une tâche (2026-12-17) : le message
// dit quels champs manquent. Cas réel de Jimmy : échéance saisie à la main
// avant « dont charges », donc sans le détail loyer / charges que la
// quittance imprime (créée ici par l'API, sans ce champ). La tâche est créée
// par le vrai job.
//
// Non couvert ici : l'envoi par e-mail (bouton désactivé sans boîte mail
// configurée). Même fonction d'affichage ; refus testé en intégration
// (lectures-dans-transaction.integration.spec.ts).

test.use({ erreursConsoleAttendues: erreursAttendues(erreurHttpAttendue(400, /\/document-quittance-docx$/)) });

test("quittance d'une échéance sans détail : champs manquants affichés, loyer / charges complétés, quittance générée", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const { bail } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "650.00",
    provisionsCharges: "30.00",
    dateDebut: jourDuMois(-3, 1)
  });
  const locataire = await creer(api, "/locataires", { nom: "Quittance", prenom: `Test ${suffixe}` });
  await creer(api, "/bail-locataires", { bailId: bail.id, locataireId: locataire.id, role: "titulaire" });
  const dateEcheance = jourDuMois(-1, 5);
  const echeance = await creerEcheanceLoyer(api, bail.id, "500.00", dateEcheance);
  await creerVersement(api, echeance.id, "500.00", dateRelative(0));
  const reponse = await api.post("/taches/executer-job");
  expect(reponse.status(), `POST /taches/executer-job : ${await reponse.text()}`).toBe(201);

  await page.goto("/#/taches");
  const carte = page
    .getByRole("listitem")
    .filter({ hasText: "Quittance mensuelle" })
    .filter({ hasText: `n°${logement.numeroAppartement}` });
  await expect(carte).toHaveCount(1);
  await expect(carte).toContainText(`échéance ${dateFr(dateEcheance)}`);
  await carte.getByRole("button", { name: "Générer la quittance" }).click();
  await expect(carte.getByRole("alert")).toHaveText(
    "Génération impossible : champs obligatoires manquants : " +
      "Montant du loyer hors charges (échéance saisie à la main, ou antérieure au 31/08/2026) ; " +
      "Montant des charges (échéance saisie à la main, ou antérieure au 31/08/2026)."
  );

  // Rien n'est changé : la tâche reste à faire.
  const taches = await lire<{ paiementId: string | null; statut: string }[]>(api, "/taches?type=quittance_mensuelle");
  expect(taches.filter((t) => t.paiementId === echeance.id)).toMatchObject([{ statut: "a_faire" }]);

  // « Compléter loyer / charges » depuis la carte (décision 41 du
  // 2026-12-17), puis la même quittance se génère.
  await carte.getByRole("button", { name: "Compléter loyer / charges" }).click();
  const dialogue = page.getByRole("dialog", { name: "Compléter loyer / charges" });
  await expect(dialogue).toContainText(`Échéance du ${dateFr(dateEcheance)}, total 500,00 €.`);
  await expect(dialogue.getByLabel("dont charges", { exact: true })).toHaveValue("30.00");
  await expect(dialogue).toContainText("Loyer hors charges : 470,00 €.");
  await dialogue.getByRole("button", { name: "Enregistrer" }).click();
  await expect(dialogue).toBeHidden();
  await expect(carte.getByRole("alert")).toHaveCount(0);
  await expect(carte.getByRole("button", { name: "Compléter loyer / charges" })).toHaveCount(0);
  expect(await lire<PaiementApi>(api, `/paiements/${echeance.id}`)).toMatchObject({
    montant: "500.00",
    statut: "paye",
    loyerHorsCharges: "470.00",
    charges: "30.00"
  });

  await carte.getByRole("button", { name: "Générer la quittance" }).click();
  await expect
    .poll(async () => (await appelsApiElectron(page)).filter((appel) => appel.canal === "documents:ouvrirTemporaire"))
    .toEqual([expect.objectContaining({ nomFichier: expect.stringMatching(/\.docx$/) as unknown })]);
  await expect(carte.getByRole("alert")).toHaveCount(0);
});
