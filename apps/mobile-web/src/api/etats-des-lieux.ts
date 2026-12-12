import type { EntreePapierEtatDesLieux } from "core";
import { authenticatedFetch } from "../lib/authenticated-fetch";

export type EtatElement = "M" | "P" | "B" | "TB";
export type EtatInventaire = "bon" | "dusage" | "mauvais";
export type StatutEtatDesLieux = "non_commence" | "entree_terminee" | "complet";
export type TypeCle = "immeuble" | "porte_entree" | "boite_lettres" | "cave" | "badge_portail" | "parking" | "autre";
export type CategorieInventaire = "meuble" | "electromenager" | "vaisselle_linge";

export interface EtatDesLieux {
  id: string;
  bailId: string;
  dateEntree: string | null;
  dateSortie: string | null;
  lieuEntree: string | null;
  lieuSortie: string | null;
  nouvelleAdresseLocataire: string | null;
  statut: StatutEtatDesLieux;
  archivedAt: string | null;
  // Dérivés de l'existence d'une signature bailleur pour la phase (jamais
  // de date_entree/date_sortie seules, qui peuvent être posées sans
  // signature) — voir EtatsDesLieuxService.versDto côté backend.
  // entreeSigneeParTous est le verrou (famille A) : entrée signée
  // numériquement OU établie sur papier (entreePapier non null). Les
  // artefacts de la signature numérique se lisent avec
  // phaseSigneeNumeriquement (core).
  entreeSigneeParTous: boolean;
  entreePapier: EntreePapierEtatDesLieux | null;
  sortieSigneeParTous: boolean;
}

// Ligne de pièce brute renvoyée par l'API (colonnes plates : prefix +
// Description/EtatEntree/EtatSortie) — même contrat que apps/desktop.
export type PieceRow = {
  id: string;
  etatDesLieuxId: string;
  numero?: number;
  libelle?: string | null;
  prisesNombre?: number | null;
  electromenagerDescription?: string | null;
  observationsSortie?: string | null;
  ajouteeApresSignatureEntree?: boolean;
} & Record<string, string | number | boolean | null | undefined>;

export interface Compteurs {
  id: string;
  etatDesLieuxId: string;
  electriciteNumeroCompteurEntree: string | null;
  electriciteNumeroCompteurSortie: string | null;
  electriciteReleveHpEntree: string | null;
  electriciteReleveHpSortie: string | null;
  electriciteReleveHcEntree: string | null;
  electriciteReleveHcSortie: string | null;
  electriciteAncienOccupantEntree: string | null;
  electriciteAncienOccupantSortie: string | null;
  gazNumeroCompteurEntree: string | null;
  gazNumeroCompteurSortie: string | null;
  gazReleveEntree: string | null;
  gazReleveSortie: string | null;
  eauReleveFroideEntree: string | null;
  eauReleveFroideSortie: string | null;
  eauReleveChaudeEntree: string | null;
  eauReleveChaudeSortie: string | null;
}

export interface LigneCle {
  id: string;
  etatDesLieuxId: string;
  typeCle: TypeCle;
  libelleAutre: string | null;
  nombreEntree: number | null;
  nombreSortie: number | null;
  commentaire: string | null;
  commentaireSortie: string | null;
  archivedAt: string | null;
}

export interface LigneEquipementDivers {
  id: string;
  etatDesLieuxId: string;
  libelle: string;
  nombreEntree: number | null;
  etatEntree: EtatInventaire | null;
  nombreSortie: number | null;
  etatSortie: EtatInventaire | null;
  commentaire: string | null;
  commentaireSortie: string | null;
  archivedAt: string | null;
}

export interface ElementInventaireMeuble {
  id: string;
  code: string;
  libelle: string;
  categorie: CategorieInventaire;
  ordreAffichage: number;
}

export interface LigneInventaire {
  id: string;
  elementId: string;
  nombreEntree: number | null;
  etatEntree: EtatInventaire | null;
  nombreSortie: number | null;
  etatSortie: EtatInventaire | null;
  commentaire: string | null;
  commentaireSortie: string | null;
  archivedAt: string | null;
  elementCode: string;
  elementLibelle: string;
  elementCategorie: CategorieInventaire;
  elementOrdreAffichage: number;
}

export interface EtatDesLieuxComplet extends EtatDesLieux {
  entree: PieceRow | null;
  sejour: PieceRow | null;
  cuisine: PieceRow | null;
  chambres: PieceRow[];
  sallesDeBain: PieceRow[];
  wc: PieceRow[];
  autres: PieceRow[];
  compteurs: Compteurs | null;
  cles: LigneCle[];
  equipementsDivers: LigneEquipementDivers[];
  inventaire: LigneInventaire[];
}

export function getEtatDesLieuxParBail(bailId: string): Promise<EtatDesLieuxComplet | null> {
  return authenticatedFetch<EtatDesLieuxComplet | null>(`/etats-des-lieux?bailId=${bailId}`);
}

export function createEtatDesLieux(bailId: string): Promise<EtatDesLieux> {
  return authenticatedFetch<EtatDesLieux>("/etats-des-lieux", { method: "POST", body: JSON.stringify({ bailId }) });
}

export function updateEtatDesLieuxHeader(
  id: string,
  // dateEntree/dateSortie ne se saisissent plus (refusées par le backend).
  input: { nouvelleAdresseLocataire?: string }
): Promise<EtatDesLieux> {
  return authenticatedFetch<EtatDesLieux>(`/etats-des-lieux/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

// Segments des soumissions d'étape (PATCH /etats-des-lieux/:id/<segment>),
// toutes des upserts de l'étape entière côté serveur : renvoyer la même
// requête donne le même état (clés et équipements divers : grâce à l'id
// v7 créé par le téléphone pour chaque nouvelle ligne).
export type SegmentEtape =
  | "piece-entree"
  | "piece-sejour"
  | "piece-cuisine"
  | "piece-chambre"
  | "piece-salle-de-bain"
  | "piece-wc"
  | "piece-autre"
  | "compteurs"
  | "cles"
  | "equipements-divers"
  | "inventaire";

export function cheminEtape(etatDesLieuxId: string, segment: SegmentEtape): string {
  return `/etats-des-lieux/${etatDesLieuxId}/${segment}`;
}

// Au-delà, l'envoi est abandonné et traité comme une panne réseau (réseau
// très faible) : l'étape est gardée dans le téléphone et renvoyée plus
// tard, sans risque puisque la soumission est un upsert.
export const DELAI_ENVOI_ETAPE_MS = 20_000;

// Envoi d'une étape, direct ou différé (file d'envoi du brouillon local).
export async function envoyerEtape(chemin: string, corps: unknown): Promise<void> {
  const controleur = new AbortController();
  const minuteur = setTimeout(() => controleur.abort(), DELAI_ENVOI_ETAPE_MS);
  try {
    await authenticatedFetch<unknown>(chemin, {
      method: "PATCH",
      body: JSON.stringify(corps),
      signal: controleur.signal
    });
  } finally {
    clearTimeout(minuteur);
  }
}

export interface LigneCleInput {
  id?: string;
  typeCle: TypeCle;
  libelleAutre?: string;
  nombreEntree?: number;
  nombreSortie?: number;
  commentaire?: string;
  commentaireSortie?: string | null;
}

export interface LigneEquipementDiversInput {
  id?: string;
  libelle: string;
  nombreEntree?: number;
  etatEntree?: EtatInventaire;
  nombreSortie?: number;
  etatSortie?: EtatInventaire;
  commentaire?: string;
  commentaireSortie?: string | null;
}

export interface LigneInventaireInput {
  elementId: string;
  nombreEntree?: number;
  etatEntree?: EtatInventaire;
  nombreSortie?: number;
  etatSortie?: EtatInventaire;
  commentaire?: string;
  commentaireSortie?: string | null;
}

export function getCatalogueInventaire(): Promise<ElementInventaireMeuble[]> {
  return authenticatedFetch<ElementInventaireMeuble[]>("/etats-des-lieux/catalogue-inventaire");
}

export interface SignataireAttendu {
  locataireId: string;
  nomAffiche: string;
}

export interface SignatairesAttendus {
  villeLogement: string;
  // Nom proposé (résolu depuis le bien/la SCI), modifiable à l'écran —
  // jamais imposé : un mandataire peut signer sous un autre nom.
  bailleurNomPropose: string;
  nouvelleAdresseLocataire: string | null;
  locataires: SignataireAttendu[];
  entreeSignee: boolean;
  sortieSignee: boolean;
}

export function getSignatairesAttendus(etatDesLieuxId: string): Promise<SignatairesAttendus> {
  return authenticatedFetch<SignatairesAttendus>(`/etats-des-lieux/${etatDesLieuxId}/signataires`);
}

export interface SignatureSignataireInput {
  luEtApprouve: boolean;
  // PNG encodé en base64 brut (sans préfixe data:), même contrat que
  // SignerEtatDesLieuxDto côté backend.
  imagePng: string;
}

export interface SignerEtatDesLieuxInput {
  bailleur: SignatureSignataireInput & { nomAffiche: string };
  locataires: (SignatureSignataireInput & { locataireId: string })[];
  lieu?: string;
  // Sortie uniquement (décret n° 2016-382, art. 2, 2° a).
  nouvelleAdresseLocataire?: string;
  // Décret n° 2016-382, art. 2, 1° h : facultatives, celles de la phase signée.
  observationsBailleurEntree?: string;
  reservesLocataireEntree?: string;
  observationsBailleurSortie?: string;
  reservesLocataireSortie?: string;
}

export type PhaseEtatDesLieux = "entree" | "sortie";
export type StatutEnvoi = "en_cours" | "envoye" | "echec" | "indetermine";

export interface ResultatEnvoi {
  locataireId: string;
  nomDestinataire: string;
  adresseUtilisee: string;
  statut: StatutEnvoi;
  tenteLe: string;
  envoyeLe: string | null;
  codeErreur: string | null;
  messageErreur: string | null;
}

export interface DestinataireEnvoi {
  locataireId: string;
  nomAffiche: string;
  email: string | null;
  dernierEnvoi: ResultatEnvoi | null;
}

export interface DestinatairesEnvoi {
  pdfDisponible: boolean;
  destinataires: DestinataireEnvoi[];
}

export interface DemandeEnvoi {
  demandeId: string;
  destinataires: { locataireId: string; email: string }[];
}

export function getDestinatairesEnvoi(etatDesLieuxId: string, phase: PhaseEtatDesLieux): Promise<DestinatairesEnvoi> {
  return authenticatedFetch<DestinatairesEnvoi>(`/etats-des-lieux/${etatDesLieuxId}/envois/${phase}/destinataires`);
}

export function envoyerEtatDesLieux(
  etatDesLieuxId: string,
  phase: PhaseEtatDesLieux,
  demande: DemandeEnvoi
): Promise<{ resultats: ResultatEnvoi[] }> {
  return authenticatedFetch<{ resultats: ResultatEnvoi[] }>(`/etats-des-lieux/${etatDesLieuxId}/envois/${phase}`, {
    method: "POST",
    body: JSON.stringify(demande)
  });
}

export function produirePdfEtatDesLieux(etatDesLieuxId: string, phase: PhaseEtatDesLieux): Promise<void> {
  return authenticatedFetch<void>(`/etats-des-lieux/${etatDesLieuxId}/pdf/${phase}`, { method: "POST" });
}

export function enregistrerEmailLocataire(locataireId: string, email: string): Promise<void> {
  return authenticatedFetch<unknown>(`/locataires/${locataireId}`, {
    method: "PATCH",
    body: JSON.stringify({ email })
  }).then(() => undefined);
}

export function signerEntree(etatDesLieuxId: string, input: SignerEtatDesLieuxInput): Promise<EtatDesLieuxComplet> {
  return authenticatedFetch<EtatDesLieuxComplet>(`/etats-des-lieux/${etatDesLieuxId}/signer-entree`, {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function signerSortie(etatDesLieuxId: string, input: SignerEtatDesLieuxInput): Promise<EtatDesLieuxComplet> {
  return authenticatedFetch<EtatDesLieuxComplet>(`/etats-des-lieux/${etatDesLieuxId}/signer-sortie`, {
    method: "POST",
    body: JSON.stringify(input)
  });
}
