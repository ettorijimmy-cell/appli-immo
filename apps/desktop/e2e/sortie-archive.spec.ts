import { dateFr, lire, modifier, plusMois, type BailApi } from "./donnees";
import { creerBailResilie, enregistrerSortieParApi, ligneCarte, lireSortie, sectionSortie } from "./donnees-sortie";
import { dateRelative, expect, test } from "./fixtures";

// Sortie du locataire d'un bail ARCHIVÉ (correctif « sortie du locataire
// accessible sur un bail archive », décision de Jimmy du 2026-12-02) : la
// date d'approbation des comptes de l'immeuble se saisit souvent après
// l'archivage du bail. Elle fait courir le délai du solde (art. 22, al. 5 :
// dans le mois qui suit l'approbation). Accès par la carte « Sorties à
// régulariser », lien « Ouvrir » (?bailId=).

test("bail archivé : la sortie s'ouvre depuis la carte, date d'approbation saisie → date limite du solde", async ({
  page,
  api,
  suffixe
}) => {
  const { logement, bail } = await creerBailResilie(api, suffixe);
  const dateRemise = dateRelative(-5);
  // Provision de 100,00 € conservée, sans date d'approbation des comptes.
  await enregistrerSortieParApi(api, bail.id, {
    dateRemiseCles: dateRemise,
    etatDesLieuxSortie: "conforme",
    provisionConservee: "100.00"
  });
  const archive = await modifier<BailApi>(api, `/baux/${bail.id}/archiver`);
  expect(archive.statut).toBe("archive");
  expect((await lireSortie(api, bail.id)).situation?.solde).toMatchObject({ montantDuCentimes: 10000, dateLimite: null });

  // Carte → « Ouvrir » : la fiche de l'appartement montre la sortie du bail
  // archivé.
  await page.goto("/#/");
  await ligneCarte(page, logement.numeroAppartement).getByRole("link", { name: "Ouvrir", exact: true }).click();
  const section = sectionSortie(page);
  await expect(
    section.getByText("Solde (provision de l'immeuble collectif) : 100,00 €. Date d'approbation des comptes à saisir.", {
      exact: true
    })
  ).toBeVisible();

  // Date d'approbation saisie après l'archivage.
  const dateApprobation = dateRelative(-1);
  await section.getByRole("button", { name: "Modifier", exact: true }).click();
  await section.getByLabel("Approbation des comptes de l'immeuble").fill(dateApprobation);
  await section.getByRole("button", { name: "Enregistrer", exact: true }).click();

  const dateLimiteSolde = plusMois(dateApprobation, 1);
  await expect(
    section.getByText(
      `Solde (provision de l'immeuble collectif) à restituer au plus tard le ${dateFr(dateLimiteSolde)} : 100,00 €.`,
      { exact: true }
    )
  ).toBeVisible();

  const sortie = await lireSortie(api, bail.id);
  expect(sortie.actif).toMatchObject({ dateRemiseCles: dateRemise, provisionConservee: "100.00", version: 2 });
  expect(sortie.situation?.solde).toMatchObject({
    montantDuCentimes: 10000,
    dateLimite: dateLimiteSolde,
    dateReglement: null
  });
  // Le bail reste archivé.
  expect((await lire<BailApi>(api, `/baux/${bail.id}`)).statut).toBe("archive");
});
