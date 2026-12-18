import {
  creer,
  creerBailActif,
  creerLogement,
  dateFr,
  jourDuMois,
  ligneDePaiement,
  lire,
  modifier,
  ouvrirRevenus,
  plusJours,
  type VersementApi
} from "./donnees";
import { expect, test } from "./fixtures";

// Décision 12 du 2026-12-14 (défaut D8) : un versement, ou la part d'une
// dépense récupérable répartie entre les lots, daté dans une période de
// charges déjà régularisée est enregistré, avec un avertissement à l'écran
// (jamais un refus). Bilan calculé par l'API sur les dix premiers jours du
// bail.

test("saisie dans une période de charges déjà régularisée : versement et répartition enregistrés, avec l'avertissement", async ({
  page,
  api,
  suffixe
}) => {
  const logement = await creerLogement(api, suffixe);
  const dateDebut = jourDuMois(-3, 1);
  const { bail, echeanceEntree } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "700.00",
    provisionsCharges: "50.00",
    dateDebut
  });
  const finBilan = plusJours(dateDebut, 9);
  await creer(api, `/baux/${bail.id}/regularisation-charges`, { periodeDebut: dateDebut, periodeFin: finBilan });
  const periode = `période de charges déjà régularisée (du ${dateFr(dateDebut)} au ${dateFr(finBilan)}) : le bilan de cette période, déjà calculé, n'en tient pas compte. À reprendre à la main si besoin.`;
  const avertissement = page.getByRole("note", { name: "Avertissement de saisie" });

  // Versement sur l'échéance d'entrée (loyer décomposé), daté dans la période.
  await ouvrirRevenus(page);
  await ligneDePaiement(page, logement.numeroAppartement, echeanceEntree.dateEcheance).getByRole("button", { name: "Versements" }).click();
  const ajouterUnVersement = page.getByRole("button", { name: "+ Ajouter un versement" });
  await ajouterUnVersement.click();
  await page.getByLabel("Date", { exact: true }).fill(plusJours(dateDebut, 2));
  await page.getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(avertissement).toHaveText(`Ce versement est daté dans une ${periode}`);
  expect(await lire<VersementApi[]>(api, `/versements?paiementId=${echeanceEntree.id}`)).toEqual([
    expect.objectContaining({ montant: echeanceEntree.montant, dateVersement: plusJours(dateDebut, 2), archivedAt: null })
  ]);
  // Le formulaire rouvert efface l'avertissement.
  await ajouterUnVersement.click();
  await expect(avertissement).toHaveCount(0);

  // Répartition entre deux lots (tantièmes 600 / 400) d'une dépense
  // récupérable de l'immeuble : seul le logement du bail régularisé est
  // signalé.
  await modifier(api, `/appartements/${logement.appartement.id}`, { tantieme: "600.00" });
  await creer(api, "/appartements", {
    bienId: logement.bien.id,
    numero: `B-${suffixe}`,
    type: "T2",
    nombrePiecesPrincipales: 2,
    modeChauffage: "individuel",
    modeEauChaude: "individuel",
    tantieme: "400.00"
  });
  const libelle = `Ravalement e2e ${suffixe}`;
  const source = await creer(api, "/depenses", {
    categorie: "charges_copropriete",
    montant: "100.00",
    dateDepense: plusJours(dateDebut, 3),
    libelle,
    recuperable: true,
    bienId: logement.bien.id
  });

  await page.getByRole("button", { name: "Dépenses", exact: true }).click();
  const repartir = page.getByRole("button", { name: "Répartir entre les lots" });
  await page
    .locator("div")
    .filter({ hasText: libelle })
    .filter({ has: repartir })
    .last()
    .getByRole("button", { name: "Répartir entre les lots" })
    .click();
  await page.getByRole("button", { name: "Confirmer la répartition" }).click();
  await expect(avertissement).toHaveText(`Logement A-${suffixe} : Cette dépense récupérable est datée dans une ${periode}`);
  const parts = await lire<Array<{ appartementId: string | null; montant: string; depenseSourceId: string | null }>>(
    api,
    `/depenses?bienId=${logement.bien.id}`
  );
  expect(parts.filter((part) => part.depenseSourceId === source.id).map((part) => part.montant).sort()).toEqual(["40.00", "60.00"]);
});
