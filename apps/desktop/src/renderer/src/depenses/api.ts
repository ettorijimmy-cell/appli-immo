import { authenticatedFetch } from "../lib/authenticated-fetch";

// 7 catégories du Plan Comptable Général alimentant le tableau VII du
// formulaire 2072 (voir packages/db/src/schema/depense.ts, apps/backend/
// src/depenses/dto/create-depense.dto.ts) — pas une nomenclature arbitraire.
export type DepenseCategorie =
  | "frais_gestion"
  | "assurance"
  | "reparation_entretien"
  | "impots_taxes"
  | "charges_copropriete"
  | "interets_emprunt"
  | "autre";

export const DEPENSE_CATEGORIES: DepenseCategorie[] = [
  "frais_gestion",
  "assurance",
  "reparation_entretien",
  "impots_taxes",
  "charges_copropriete",
  "interets_emprunt",
  "autre"
];

export const DEPENSE_CATEGORIE_LABELS: Record<DepenseCategorie, string> = {
  frais_gestion: "Frais de gestion",
  assurance: "Assurance",
  reparation_entretien: "Réparation / entretien",
  impots_taxes: "Impôts et taxes",
  charges_copropriete: "Charges de copropriété",
  interets_emprunt: "Intérêts d'emprunt",
  autre: "Autre"
};

export interface Depense {
  id: string;
  categorie: DepenseCategorie;
  montant: string;
  dateDepense: string;
  libelle: string;
  bienId: string | null;
  appartementId: string | null;
  // Module Régularisation des charges, Sous-commit D — renseigné
  // uniquement sur une dépense enfant créée par une répartition (voir
  // repartirEntreLots ci-dessous). Sert côté frontend à ne jamais proposer
  // de répartir une dépense déjà issue d'une répartition précédente.
  depenseSourceId: string | null;
  sciId: string | null;
  organisationId: string;
  // Module Régularisation des charges, Sous-commit E — récupérable auprès
  // du locataire (décret n° 87-713) : dépend de la nature précise de la
  // dépense, jamais de sa catégorie. Alimente exclusivement le calcul du
  // bilan de régularisation (RegularisationChargesService), sans aucun
  // impact sur la déductibilité fiscale (Annexe 1 / 2044).
  recuperable: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDepenseInput {
  categorie: DepenseCategorie;
  montant: string;
  dateDepense: string;
  libelle: string;
  bienId?: string;
  sciId?: string;
  recuperable?: boolean;
}

export interface FindAllDepensesFiltres {
  categorie?: DepenseCategorie;
  bienId?: string;
  sciId?: string;
  dateDebut?: string;
  dateFin?: string;
}

export interface LigneReleveCsvDepense {
  id: string;
  date: string;
  montant: string;
  libelle: string;
  // Module Charges et fiscalité, Étape 2 : présélection uniquement, à
  // partir des règles mot-clé -> catégorie de l'organisation (voir
  // RegleCategorisation ci-dessous) — null si aucune règle ne correspond
  // ou si plusieurs correspondent (jamais de choix arbitraire). Le menu
  // catégorie de la ligne reste modifiable, confirmation manuelle
  // toujours requise.
  categorieSuggeree: DepenseCategorie | null;
}

export interface RegleCategorisation {
  id: string;
  motCle: string;
  categorie: DepenseCategorie;
  organisationId: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateRegleCategorisationInput {
  motCle: string;
  categorie: DepenseCategorie;
}

export function listDepenses(filtres: FindAllDepensesFiltres = {}): Promise<Depense[]> {
  const params = new URLSearchParams();
  if (filtres.categorie) params.set("categorie", filtres.categorie);
  if (filtres.bienId) params.set("bienId", filtres.bienId);
  if (filtres.sciId) params.set("sciId", filtres.sciId);
  if (filtres.dateDebut) params.set("dateDebut", filtres.dateDebut);
  if (filtres.dateFin) params.set("dateFin", filtres.dateFin);
  const query = params.toString();
  return authenticatedFetch<Depense[]>(`/depenses${query ? `?${query}` : ""}`);
}

export function createDepense(input: CreateDepenseInput): Promise<Depense> {
  return authenticatedFetch<Depense>("/depenses", { method: "POST", body: JSON.stringify(input) });
}

// Analyse pure côté backend (aucune écriture) — voir DepensesService
// .parserCsv. Chaque ligne renvoyée reste à confirmer manuellement (choix
// d'une catégorie + rattachement bien/SCI) avant de devenir une dépense
// réelle via createDepense.
export function parserCsvDepenses(contenuCsv: string): Promise<LigneReleveCsvDepense[]> {
  return authenticatedFetch<LigneReleveCsvDepense[]>("/depenses/parser-csv", {
    method: "POST",
    body: JSON.stringify({ contenuCsv })
  });
}

// Module Charges et fiscalité, Étape 2 : règles mot-clé -> catégorie
// gérées par l'utilisateur lui-même (écran dédié), utilisées uniquement
// pour présélectionner une catégorie côté import CSV (parserCsvDepenses)
// — jamais pour catégoriser automatiquement sans confirmation.
export function listReglesCategorisation(): Promise<RegleCategorisation[]> {
  return authenticatedFetch<RegleCategorisation[]>("/regles-categorisation");
}

export function createRegleCategorisation(input: CreateRegleCategorisationInput): Promise<RegleCategorisation> {
  return authenticatedFetch<RegleCategorisation>("/regles-categorisation", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function archiveRegleCategorisation(id: string): Promise<RegleCategorisation> {
  return authenticatedFetch<RegleCategorisation>(`/regles-categorisation/${id}/archiver`, { method: "PATCH" });
}

export interface ApercuPartRepartition {
  appartementId: string;
  numero: string;
  montant: string;
}

export interface ApercuRepartition {
  cle: "tantieme" | "surface";
  montantTotal: string;
  parts: ApercuPartRepartition[];
}

export interface ResultatRepartition {
  cle: "tantieme" | "surface";
  source: Depense;
  enfants: Depense[];
  // Décision 12 du 2026-12-14 (défaut D8) : une ligne par logement dont la
  // part tombe dans une période de charges déjà régularisée.
  avertissements: string[];
}

// Module Régularisation des charges, Sous-commit D — lecture seule,
// n'écrit jamais rien (voir DepensesService.previsualiserRepartition) :
// le frontend doit pouvoir montrer la base utilisée et la part de chaque
// lot avant toute confirmation (opération irréversible ensuite).
export function previsualiserRepartition(depenseId: string): Promise<ApercuRepartition> {
  return authenticatedFetch<ApercuRepartition>(`/depenses/${depenseId}/apercu-repartition`);
}

export function repartirEntreLots(depenseId: string): Promise<ResultatRepartition> {
  return authenticatedFetch<ResultatRepartition>(`/depenses/${depenseId}/repartir-entre-lots`, { method: "POST" });
}
