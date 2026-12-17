import {
  creer,
  creerBailActif,
  creerEcheanceLoyer,
  creerLogement,
  creerVersement,
  dateFr,
  erreurHttpAttendue,
  jourDuMois,
  lire
} from "./donnees";
import { dateRelative, erreursAttendues, expect, test } from "./fixtures";

// Quittance refusée depuis la carte d'une tâche (2026-12-17) : le message
// dit quels champs manquent. Cas réel de Jimmy : échéance saisie à la main
// (« Nouveau paiement »), donc sans le détail loyer / charges que la
// quittance imprime. La tâche est créée par le vrai job.
//
// Non couvert ici : l'envoi par e-mail (bouton désactivé sans boîte mail
// configurée). Même fonction d'affichage ; refus testé en intégration
// (lectures-dans-transaction.integration.spec.ts).

test.use({ erreursConsoleAttendues: erreursAttendues(erreurHttpAttendue(400, /\/document-quittance-docx$/)) });

test("quittance d'une échéance saisie à la main : la tâche affiche la liste des champs manquants", async ({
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
});
