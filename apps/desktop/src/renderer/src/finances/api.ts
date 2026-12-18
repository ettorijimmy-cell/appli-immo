import { authenticatedFetch, authenticatedFetchBlob } from "../lib/authenticated-fetch";

export type PaiementType = "loyer" | "charges" | "depot_garantie";
export type PaiementMode = "virement" | "cheque" | "especes" | "caf";
export type PaiementStatut = "paye" | "impaye" | "partiel";

// montant_paye/mode/date_paiement/reference_rapprochement ont quitté ce
// type : un paiement peut désormais recevoir plusieurs versements (voir
// Versement ci-dessous) — docs/data-dictionary.md, section "versements &
// remboursements".
export interface Paiement {
  id: string;
  bailId: string;
  type: PaiementType;
  statut: PaiementStatut;
  montant: string;
  dateEcheance: string;
  // Détail d'une échéance de loyer ; null s'il n'a jamais été saisi.
  loyerHorsCharges: string | null;
  charges: string | null;
  archivedAt: string | null;
}

export interface CreatePaiementInput {
  bailId: string;
  type: PaiementType;
  montant: string;
  // Toujours envoyé pour un loyer, jamais pour un autre type.
  charges?: string;
  dateEcheance: string;
}

// Échéance de loyer que le bail prévoit pour un mois (prorata compris).
export interface LoyerPrevu {
  montant: string;
  loyerHorsCharges: string;
  charges: string;
}

export interface UpdatePaiementInput {
  type?: PaiementType;
  montant?: string;
  dateEcheance?: string;
}

export interface Versement {
  id: string;
  paiementId: string;
  montant: string;
  dateVersement: string;
  mode: PaiementMode;
  referenceRapprochement: string | null;
  archivedAt: string | null;
}

export interface AjouterVersementInput {
  paiementId: string;
  montant: string;
  mode: PaiementMode;
  dateVersement: string;
  referenceRapprochement?: string;
  // Lot 1b : créé à l'ouverture du formulaire (ou par ligne de relevé),
  // jamais par clic. Une requête rejouée rend le versement déjà créé.
  identifiantClient: string;
}

export type RemboursementType = "trop_percu" | "depot_garantie";
export type RemboursementMotifRetenue =
  | "degradation_locative"
  | "reparations_locatives_non_effectuees"
  | "charges_impayees"
  | "loyers_impayes"
  | "autre"
  | "provision_immeuble_collectif";

export const REMBOURSEMENT_MOTIFS_RETENUE: { value: RemboursementMotifRetenue; libelle: string }[] = [
  { value: "degradation_locative", libelle: "Dégradation locative" },
  { value: "reparations_locatives_non_effectuees", libelle: "Réparations locatives non effectuées" },
  { value: "charges_impayees", libelle: "Charges impayées" },
  { value: "loyers_impayes", libelle: "Loyers impayés" },
  { value: "autre", libelle: "Autre" },
  // Petites suites, commit 11, décision 11.9 : justificatif obligatoire ;
  // montant égal à la provision enregistrée dans la sortie du locataire.
  { value: "provision_immeuble_collectif", libelle: "Provision immeuble collectif (art. 22)" }
];

export interface Remboursement {
  id: string;
  bailId: string;
  paiementId: string | null;
  type: RemboursementType;
  montantOrigine: string;
  montantRembourse: string;
  commentaire: string | null;
  dateRemboursement: string;
  mode: PaiementMode;
  archivedAt: string | null;
  motifRetenue: RemboursementMotifRetenue | null;
  pieceJustificativeNomFichier: string | null;
  pieceJustificativeMimeType: string | null;
  pieceJustificativeTailleOctets: number | null;
}

export interface CreateRemboursementInput {
  bailId: string;
  paiementId?: string;
  type: RemboursementType;
  montantOrigine: string;
  montantRembourse: string;
  commentaire?: string;
  dateRemboursement: string;
  mode: PaiementMode;
  motifRetenue?: RemboursementMotifRetenue;
}

export type CritereCorrespondance = "montant" | "date" | "reference";

export interface LigneReleveCsv {
  id: string;
  date: string;
  montant: string;
  libelle: string;
  // Avertissement 4.3 : date (Paris) d'un rapprochement antérieur de la même
  // ligne (versement actif, même référence, date et montant) ; null sinon.
  dejaRapprocheeLe: string | null;
}

export interface CandidatRapprochement {
  paiementId: string;
  criteresCorrespondants: CritereCorrespondance[];
  // Second message de 4.3 : un versement actif du même montant, daté à 5
  // jours près de la ligne, existe déjà sur cette échéance (saisi à la main
  // compris).
  versementSimilaireExistant: boolean;
  // Défaut T5 (audit du 2026-12-14) : date d'échéance d'une AUTRE échéance
  // du même bail qui porte déjà un tel versement ; null sinon.
  versementAutreEcheance: string | null;
}

export interface PropositionRapprochement {
  ligneCsvId: string;
  candidats: CandidatRapprochement[];
}

export interface RapprocherCsvResult {
  lignes: LigneReleveCsv[];
  propositions: PropositionRapprochement[];
  paiements: Paiement[];
}

export function listPaiements(filters: { bailId?: string } = {}): Promise<Paiement[]> {
  const params = new URLSearchParams();
  if (filters.bailId) params.set("bailId", filters.bailId);
  const query = params.toString();
  return authenticatedFetch<Paiement[]>(`/paiements${query ? `?${query}` : ""}`);
}

export function getPaiement(id: string): Promise<Paiement> {
  return authenticatedFetch<Paiement>(`/paiements/${id}`);
}

export async function getLoyerPrevu(bailId: string, date: string): Promise<LoyerPrevu | null> {
  const params = new URLSearchParams({ bailId, date });
  return (await authenticatedFetch<{ prevu: LoyerPrevu | null }>(`/paiements/loyer-prevu?${params.toString()}`)).prevu;
}

export function createPaiement(input: CreatePaiementInput): Promise<Paiement> {
  return authenticatedFetch<Paiement>("/paiements", { method: "POST", body: JSON.stringify(input) });
}

export function updatePaiement(id: string, input: UpdatePaiementInput): Promise<Paiement> {
  return authenticatedFetch<Paiement>(`/paiements/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function completerDetailPaiement(id: string, charges: string): Promise<Paiement> {
  return authenticatedFetch<Paiement>(`/paiements/${id}/completer-detail`, {
    method: "PATCH",
    body: JSON.stringify({ charges })
  });
}

export function archivePaiement(id: string): Promise<Paiement> {
  return authenticatedFetch<Paiement>(`/paiements/${id}/archiver`, { method: "PATCH" });
}

export function rapprocherCsv(contenuCsv: string): Promise<RapprocherCsvResult> {
  return authenticatedFetch<RapprocherCsvResult>("/paiements/rapprocher-csv", {
    method: "POST",
    body: JSON.stringify({ contenuCsv })
  });
}

export function listVersements(filters: { paiementId?: string } = {}): Promise<Versement[]> {
  const params = new URLSearchParams();
  if (filters.paiementId) params.set("paiementId", filters.paiementId);
  const query = params.toString();
  return authenticatedFetch<Versement[]>(`/versements${query ? `?${query}` : ""}`);
}

// avertissement : décision 12 du 2026-12-14 (défaut D8), versement daté
// dans une période de charges déjà régularisée ; null sinon.
export type VersementAjoute = Versement & { avertissement: string | null };

export function ajouterVersement(input: AjouterVersementInput): Promise<VersementAjoute> {
  return authenticatedFetch<VersementAjoute>("/versements", { method: "POST", body: JSON.stringify(input) });
}

export function annulerVersement(id: string): Promise<Versement> {
  return authenticatedFetch<Versement>(`/versements/${id}/annuler`, { method: "PATCH" });
}

export function listRemboursements(filters: { bailId?: string } = {}): Promise<Remboursement[]> {
  const params = new URLSearchParams();
  if (filters.bailId) params.set("bailId", filters.bailId);
  const query = params.toString();
  return authenticatedFetch<Remboursement[]>(`/remboursements${query ? `?${query}` : ""}`);
}

// Toujours en FormData (comme uploadDocument), même sans pièce jointe : évite
// une double convention JSON/multipart pour la même route — le backend
// (FileInterceptor) accepte une requête multipart sans fichier sans erreur.
export function createRemboursement(
  input: CreateRemboursementInput,
  pieceJustificative?: File
): Promise<Remboursement> {
  const formData = new FormData();
  formData.append("bailId", input.bailId);
  if (input.paiementId) formData.append("paiementId", input.paiementId);
  formData.append("type", input.type);
  formData.append("montantOrigine", input.montantOrigine);
  formData.append("montantRembourse", input.montantRembourse);
  if (input.commentaire) formData.append("commentaire", input.commentaire);
  formData.append("dateRemboursement", input.dateRemboursement);
  formData.append("mode", input.mode);
  if (input.motifRetenue) formData.append("motifRetenue", input.motifRetenue);
  if (pieceJustificative) formData.append("pieceJustificative", pieceJustificative);
  return authenticatedFetch<Remboursement>("/remboursements", { method: "POST", body: formData });
}

export function archiveRemboursement(id: string): Promise<Remboursement> {
  return authenticatedFetch<Remboursement>(`/remboursements/${id}/archiver`, { method: "PATCH" });
}

export async function telechargerPieceJustificativeRemboursement(id: string): Promise<void> {
  const { blob, nomFichier } = await authenticatedFetchBlob(`/remboursements/${id}/piece-justificative`);
  const url = URL.createObjectURL(blob);
  const lien = document.createElement("a");
  lien.href = url;
  lien.download = nomFichier ?? "piece-justificative";
  lien.target = "_blank";
  lien.rel = "noopener noreferrer";
  document.body.appendChild(lien);
  lien.click();
  document.body.removeChild(lien);
  URL.revokeObjectURL(url);
}
