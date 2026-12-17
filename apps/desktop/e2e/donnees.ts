import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { dateRelative, expect } from "./fixtures";

// Données de test créées par l'API du backend de test (décision 3 de Jimmy
// du 2026-12-02) : chaque test crée les siennes, avec un suffixe unique,
// jamais d'insertion directe en base quand l'écran ou l'API y mènent.

export interface Cree {
  id: string;
}

export async function creer<T extends Cree = Cree>(
  api: APIRequestContext,
  route: string,
  donnees: Record<string, unknown>
): Promise<T> {
  const reponse = await api.post(route, { data: donnees });
  expect(reponse.status(), `POST ${route} : ${await reponse.text()}`).toBe(201);
  return (await reponse.json()) as T;
}

export async function lire<T>(api: APIRequestContext, route: string): Promise<T> {
  const reponse = await api.get(route);
  expect(reponse.status(), `GET ${route} : ${await reponse.text()}`).toBe(200);
  return (await reponse.json()) as T;
}

export async function modifier<T>(api: APIRequestContext, route: string, donnees?: Record<string, unknown>): Promise<T> {
  const reponse = await api.patch(route, donnees ? { data: donnees } : {});
  expect(reponse.status(), `PATCH ${route} : ${await reponse.text()}`).toBe(200);
  return (await reponse.json()) as T;
}

export interface Logement {
  sci: Cree;
  bien: Cree;
  appartement: Cree;
  nomSci: string;
  nomImmeuble: string;
  numeroAppartement: string;
}

// SCI → immeuble → appartement vacant (champs exigés par les DTO).
export async function creerLogement(api: APIRequestContext, suffixe: string): Promise<Logement> {
  const nomSci = `SCI e2e ${suffixe}`;
  const nomImmeuble = `Immeuble e2e ${suffixe}`;
  const numeroAppartement = `A-${suffixe}`;
  const sci = await creer(api, "/scis", {
    nom: nomSci,
    regimeFiscal: "IR",
    adresse: "1 rue des Essais",
    codePostal: "75001",
    ville: "Paris"
  });
  const bien = await creer(api, "/biens", {
    type: "immeuble",
    proprietaireType: "sci",
    sciId: sci.id,
    nom: nomImmeuble,
    typeHabitat: "collectif",
    regimeJuridique: "mono_propriete",
    adresse: "2 rue des Essais",
    codePostal: "75001",
    ville: "Paris",
    dateAcquisition: dateRelative(-800)
  });
  const appartement = await creer(api, "/appartements", {
    bienId: bien.id,
    numero: numeroAppartement,
    type: "T2",
    nombrePiecesPrincipales: 2,
    modeChauffage: "individuel",
    modeEauChaude: "individuel"
  });
  return { sci, bien, appartement, nomSci, nomImmeuble, numeroAppartement };
}

export interface BailApi {
  id: string;
  statut: string;
  dateFin: string | null;
  loyerMensuel: string | null;
  provisionsCharges: string | null;
}

// Bail vide, créé en brouillon puis activé par l'API. L'activation crée
// une seule échéance, celle d'entrée, datée du jour de début (constaté au
// premier essai) ; elle est rendue pour que chaque test la distingue des
// échéances qu'il crée lui-même. Les mois suivants ne sont générés que par
// le job quotidien (@Cron à 1 h, heure du backend : 1 h UTC en CI), actif
// aussi dans le backend de test : lancée à cette heure-là, la suite pourrait
// voir une échéance de plus et échouer (bruyamment, jamais en silence —
// revue financial-logic-reviewer).
// Avec un dépôt de garantie, l'activation crée aussi l'échéance du dépôt,
// datée du jour de début (BauxService.activer).
export async function creerBailActif(
  api: APIRequestContext,
  appartementId: string,
  {
    loyerMensuel,
    provisionsCharges,
    dateDebut,
    depotGarantie
  }: { loyerMensuel: string; provisionsCharges?: string; dateDebut: string; depotGarantie?: string }
): Promise<{ bail: BailApi; echeanceEntree: PaiementApi; echeanceDepot: PaiementApi | null }> {
  const brouillon = await creer<BailApi>(api, "/baux", {
    appartementId,
    typeBail: "vide",
    dateDebut,
    loyerMensuel,
    ...(provisionsCharges !== undefined && { provisionsCharges }),
    ...(depotGarantie !== undefined && { depotGarantie }),
    jourEcheance: 5
  });
  const bail = await modifier<BailApi>(api, `/baux/${brouillon.id}/activer`);
  expect(bail.statut).toBe("actif");
  const echeances = await lire<PaiementApi[]>(api, `/paiements?bailId=${bail.id}`);
  expect(echeances, "échéances créées par l'activation").toHaveLength(depotGarantie === undefined ? 1 : 2);
  const echeanceEntree = echeances.find((e) => e.type === "loyer");
  if (!echeanceEntree) throw new Error("échéance d'entrée absente");
  expect(echeanceEntree).toMatchObject({ dateEcheance: dateDebut, archivedAt: null });
  const echeanceDepot = echeances.find((e) => e.type === "depot_garantie") ?? null;
  if (depotGarantie !== undefined) {
    expect(echeanceDepot).toMatchObject({ montant: depotGarantie, dateEcheance: dateDebut, archivedAt: null });
  }
  return { bail, echeanceEntree, echeanceDepot };
}

// Bail résilié par l'API (la résiliation par l'écran est couverte par
// resiliation.spec.ts).
export async function resilierParApi(api: APIRequestContext, bailId: string, dateFin: string): Promise<BailApi> {
  const bail = await modifier<BailApi>(api, `/baux/${bailId}/resilier`, { dateFin });
  expect(bail).toMatchObject({ statut: "resilie", dateFin });
  return bail;
}

// Date AAAA-MM-JJ + N mois, calculée ici indépendamment de packages/core
// (même quantième, sinon dernier jour du mois : 31/01 + 1 mois → 28/02 ou
// 29/02), pour vérifier les délais de l'art. 22 sans réutiliser le code
// testé.
export function plusMois(date: string, mois: number): string {
  const [annee, moisDate, jour] = date.split("-").map(Number) as [number, number, number];
  const dernierJour = new Date(Date.UTC(annee, moisDate - 1 + mois + 1, 0)).getUTCDate();
  const cible = new Date(Date.UTC(annee, moisDate - 1 + mois, Math.min(jour, dernierJour), 12));
  return cible.toISOString().slice(0, 10);
}

// Date AAAA-MM-JJ + N jours.
export function plusJours(date: string, jours: number): string {
  const cible = new Date(`${date}T12:00:00Z`);
  cible.setUTCDate(cible.getUTCDate() + jours);
  return cible.toISOString().slice(0, 10);
}

// JJ/MM/AAAA, comme formaterDateCourteFr (packages/core) — réécrit ici pour
// la même raison que plusMois.
export function dateFr(date: string): string {
  const [annee, mois, jour] = date.split("-");
  return `${jour}/${mois}/${annee}`;
}

export interface PaiementApi {
  id: string;
  bailId: string;
  type: string;
  statut: "paye" | "partiel" | "impaye";
  montant: string;
  dateEcheance: string;
  loyerHorsCharges: string | null;
  charges: string | null;
  archivedAt: string | null;
}

export interface VersementApi {
  id: string;
  paiementId: string;
  montant: string;
  archivedAt: string | null;
}

export function creerEcheanceLoyer(
  api: APIRequestContext,
  bailId: string,
  montant: string,
  dateEcheance: string
): Promise<PaiementApi> {
  return creer<PaiementApi>(api, "/paiements", { bailId, type: "loyer", montant, dateEcheance });
}

export function creerVersement(
  api: APIRequestContext,
  paiementId: string,
  montant: string,
  dateVersement: string
): Promise<VersementApi> {
  return creer<VersementApi>(api, "/versements", { paiementId, montant, mode: "virement", dateVersement });
}

// Ouvre la fiche de l'appartement par l'écran Patrimoine (SCI → immeuble →
// appartement), comme l'utilisateur.
export async function ouvrirAppartement(page: Page, logement: Logement): Promise<void> {
  await page.goto("/#/patrimoine");
  await page.getByRole("button", { name: logement.nomSci, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: logement.nomSci })).toBeVisible();
  await page.getByRole("button", { name: logement.nomImmeuble, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: logement.nomImmeuble })).toBeVisible();
  await page.getByRole("button", { name: logement.numeroAppartement, exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: `Appartement ${logement.numeroAppartement}` })
  ).toBeVisible();
}

// Liste des paiements : Finances › Transactions › Revenus (sous-onglet par
// défaut), par la sidebar comme l'utilisateur.
export async function ouvrirRevenus(page: Page): Promise<void> {
  await page.goto("/#/");
  await page.getByRole("navigation", { name: "Navigation principale" }).getByRole("link", { name: "Finances" }).click();
  await page.getByRole("button", { name: "Transactions", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Finances" })).toBeVisible();
}

// Ligne d'une échéance dans la liste des paiements : appartement (numéro
// unique par test) et date d'échéance (l'échéance d'entrée du bail a sa
// propre ligne).
export function ligneDePaiement(page: Page, numeroAppartement: string, dateEcheance: string): Locator {
  return page
    .getByRole("row")
    .filter({ hasText: `n°${numeroAppartement}` })
    .filter({ has: page.getByRole("cell", { name: dateFr(dateEcheance), exact: true }) });
}

// Ligne d'un versement dans le panneau « Versements » d'un paiement
// (FinancesListView). Le panneau est lui-même une ligne du tableau des
// paiements qui contient un tableau : on ne garde que la ligne intérieure.
export function ligneDeVersement(page: Page, montant: string): Locator {
  return page
    .getByRole("row")
    .filter({ hasText: montant })
    .filter({ hasText: "virement" })
    .filter({ hasNot: page.getByRole("table") });
}

// Date AAAA-MM-JJ d'un jour donné d'un mois décalé par rapport au mois en
// cours à Paris (0 : ce mois-ci, -1 : le mois précédent). `jour` « dernier »
// donne le dernier jour de ce mois.
export function jourDuMois(decalageMois: number, jour: number | "dernier"): string {
  const [annee, mois] = dateRelative(0).split("-").map(Number) as [number, number];
  const debut = new Date(Date.UTC(annee, mois - 1 + decalageMois, 1, 12));
  if (jour === "dernier") {
    const fin = new Date(Date.UTC(debut.getUTCFullYear(), debut.getUTCMonth() + 1, 0, 12));
    return fin.toISOString().slice(0, 10);
  }
  debut.setUTCDate(jour);
  return debut.toISOString().slice(0, 10);
}

// Ligne 409/400 écrite par Chromium pour une réponse refusée attendue.
export function erreurHttpAttendue(statut: 400 | 409, url: RegExp): { texte: RegExp; url: RegExp } {
  const libelle = statut === 400 ? "Bad Request" : "Conflict";
  return {
    texte: new RegExp(`^Failed to load resource: the server responded with a status of ${statut} \\(${libelle}\\)$`),
    url
  };
}
