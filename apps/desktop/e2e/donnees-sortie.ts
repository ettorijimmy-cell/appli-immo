import type { APIRequestContext, Locator, Page } from "@playwright/test";
import {
  creer,
  creerBailActif,
  creerLogement,
  creerVersement,
  jourDuMois,
  lire,
  resilierParApi,
  type BailApi,
  type Logement,
  type PaiementApi
} from "./donnees";
import { dateRelative, expect } from "./fixtures";

// Données des parcours 5 à 7 (sortie du locataire, carte « Sorties à
// régulariser », régularisation des charges de sortie), créées par l'API.
//
// Bail type : immeuble collectif (creerLogement), loyer 700,00 € +
// provisions 50,00 €, dépôt de 700,00 € entièrement encaissé, début le 1er
// du mois il y a 6 mois, échéance d'entrée (mois plein, 750,00 € dont
// 50,00 € de provisions figées) payée le jour du début, résilié il y a
// 10 jours. Montants < 1 000 € : aucune espace des milliers à l'écran.

export interface BailSorti {
  logement: Logement;
  bail: BailApi;
  echeanceEntree: PaiementApi;
  echeanceDepot: PaiementApi | null;
  dateDebut: string;
  dateFin: string;
}

export async function creerBailResilie(
  api: APIRequestContext,
  suffixe: string,
  { avecProvisions = true, avecDepot = true }: { avecProvisions?: boolean; avecDepot?: boolean } = {}
): Promise<BailSorti> {
  const logement = await creerLogement(api, suffixe);
  const dateDebut = jourDuMois(-6, 1);
  const dateFin = dateRelative(-10);
  const { bail, echeanceEntree, echeanceDepot } = await creerBailActif(api, logement.appartement.id, {
    loyerMensuel: "700.00",
    ...(avecProvisions && { provisionsCharges: "50.00" }),
    ...(avecDepot && { depotGarantie: "700.00" }),
    dateDebut
  });
  // Mois plein (début le 1er) : les 50,00 € de provisions perçues des
  // bilans en dépendent (revue financial-logic-reviewer).
  expect(echeanceEntree.montant, "échéance d'entrée, mois plein").toBe(avecProvisions ? "750.00" : "700.00");
  await creerVersement(api, echeanceEntree.id, echeanceEntree.montant, dateDebut);
  if (echeanceDepot) {
    await creerVersement(api, echeanceDepot.id, "700.00", dateDebut);
  }
  const resilie = await resilierParApi(api, bail.id, dateFin);
  return { logement, bail: resilie, echeanceEntree, echeanceDepot, dateDebut, dateFin };
}

export interface SaisieSortieApi {
  dateRemiseCles: string;
  modeRemiseCles?: "main_propre" | "lrar";
  etatDesLieuxSortie?: "conforme" | "non_conforme" | "non_renseigne";
  provisionConservee?: string | null;
  dateApprobationComptesImmeuble?: string | null;
}

export function enregistrerSortieParApi(api: APIRequestContext, bailId: string, saisie: SaisieSortieApi): Promise<unknown> {
  return creer(api, `/baux/${bailId}/sortie`, { modeRemiseCles: "main_propre", ...saisie });
}

// Réponse de GET /baux/:id/sortie (champs vérifiés par les tests).
export interface SortieApi {
  actif: {
    dateRemiseCles: string;
    modeRemiseCles: string;
    etatDesLieuxSortie: string;
    provisionConservee: string | null;
    version: number;
  } | null;
  situation: {
    principal: { montantDuCentimes: number; dateLimite: string | null; dateReglement: string | null };
    solde: { montantDuCentimes: number; dateLimite: string | null; dateReglement: string | null } | null;
  } | null;
  preremplissage: {
    nature: string;
    montantOrigineCentimes: number;
    montantRembourseCentimes: number;
    motifRetenue: string | null;
  } | null;
  regularisationCharges: Record<string, unknown> | null;
  // Signalement Q2 (2026-12-04) : solde réglé avant la saisie de la date
  // d'approbation des comptes ; null sinon.
  signalementApprobation: string | null;
}

export function lireSortie(api: APIRequestContext, bailId: string): Promise<SortieApi> {
  return lire<SortieApi>(api, `/baux/${bailId}/sortie`);
}

export interface LigneCarteApi {
  bailId: string;
  restitution: Record<string, unknown> | null;
  regularisationCharges: Record<string, unknown> | null;
  signalementApprobation: string | null;
  anomalie: string | null;
}

// Ligne du bail dans la carte « Sorties à régulariser », par l'API (null si
// le bail n'y figure pas).
export async function ligneCarteApi(api: APIRequestContext, bailId: string): Promise<LigneCarteApi | null> {
  const lignes = await lire<LigneCarteApi[]>(api, "/tableau-de-bord/sorties-a-regulariser");
  const duBail = lignes.filter((ligne) => ligne.bailId === bailId);
  expect(duBail.length).toBeLessThanOrEqual(1);
  return duBail[0] ?? null;
}

// Section « Sortie du locataire » de la fiche du bail (le titre h3 est
// son premier enfant).
export function sectionSortie(page: Page): Locator {
  return page.getByRole("heading", { level: 3, name: "Sortie du locataire", exact: true }).locator("..");
}

// Ligne du bail dans la carte « Sorties à régulariser » du tableau de bord
// (libellé « bien — n°appartement », numéro unique par test). Limitée à la
// carte : la checklist documentaire du tableau de bord affiche aussi
// « bien — n°appartement » (constaté au premier essai).
export function ligneCarte(page: Page, numeroAppartement: string): Locator {
  return page
    .getByRole("heading", { level: 2, name: /^Sorties à régulariser \(\d+\)$/ })
    .locator("..")
    .getByRole("listitem")
    .filter({ hasText: `— n°${numeroAppartement}` });
}
