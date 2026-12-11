import { authenticatedFetch, authenticatedFetchBlob } from "../lib/authenticated-fetch";
import type { ContexteRevision } from "../lib/textes-revision-loyer";

export type TacheType =
  | "impaye"
  | "entretien_equipement"
  | "document_expire"
  | "quittance_mensuelle"
  | "revision_loyer"
  | "sinistre_stagnation"
  | "regularisation_charges"
  | "autre";
export type TacheStatut = "a_faire" | "en_cours" | "fait" | "annulee";
export type TacheOrigine = "alerte" | "planifiee" | "manuelle";

export interface Tache {
  id: string;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
  version: number;
  archivedAt: string | null;
  type: TacheType;
  statut: TacheStatut;
  origine: TacheOrigine;
  alerteSourceId: string | null;
  bailId: string | null;
  appartementId: string | null;
  bienId: string | null;
  locataireId: string | null;
  paiementId: string | null;
  sinistreId: string | null;
  dateEcheance: string | null;
  dateCompletion: string | null;
  periodeRecurrence: string | null;
  notes: string | null;
  metadata: unknown;
  organisationId: string;
}

export function listTaches(filtres: { statut?: TacheStatut; type?: TacheType } = {}): Promise<Tache[]> {
  const params = new URLSearchParams();
  if (filtres.statut) params.set("statut", filtres.statut);
  if (filtres.type) params.set("type", filtres.type);
  const query = params.toString();
  return authenticatedFetch<Tache[]>(`/taches${query ? `?${query}` : ""}`);
}

// Déclenchement manuel du job quotidien (même code que le @Cron réel,
// apps/backend/src/taches/taches-job.service.ts) — même principe que
// executerJobAlertes (alertes/api.ts).
export function executerJobTaches(): Promise<Tache[]> {
  return authenticatedFetch<Tache[]>("/taches/executer-job", { method: "POST" });
}

export function marquerTacheFait(id: string): Promise<Tache> {
  return authenticatedFetch<Tache>(`/taches/${id}/marquer-fait`, { method: "PATCH" });
}

export function marquerTacheAnnulee(id: string): Promise<Tache> {
  return authenticatedFetch<Tache>(`/taches/${id}/marquer-annulee`, { method: "PATCH" });
}

// Action dédiée pour une tâche type='revision_loyer' — jamais marquerFait,
// le montant proposé par le job doit pouvoir être ajusté avant application
// (apps/backend/src/taches/taches.service.ts, appliquerRevision).
export function appliquerRevisionTache(id: string, nouveauLoyerValide: string, dateDemande: string): Promise<Tache> {
  return authenticatedFetch<Tache>(`/taches/${id}/appliquer-revision`, {
    method: "PATCH",
    body: JSON.stringify({ nouveauLoyerValide, dateDemande })
  });
}

// Lot B3 : date convenue, limite d'un an et classe DPE du logement, pour
// prévenir sur la carte avant l'envoi (TachesService.contexteRevision).
export function lireContexteRevision(id: string): Promise<ContexteRevision> {
  return authenticatedFetch<ContexteRevision>(`/taches/${id}/contexte-revision`);
}

// Forme de tache.metadata pour type='revision_loyer', posée par
// TachesJobService.genererTachesRevisionLoyer — non garantie par le type
// (metadata est jsonb, unknown), vérifiée au runtime par
// lireMetadataRevisionLoyer avant tout affichage.
export interface MetadataRevisionLoyer {
  loyerActuel: string;
  loyerPropose: string;
}

export function lireMetadataRevisionLoyer(metadata: unknown): MetadataRevisionLoyer | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const m = metadata as Record<string, unknown>;
  if (typeof m.loyerActuel !== "string" || typeof m.loyerPropose !== "string") return null;
  return { loyerActuel: m.loyerActuel, loyerPropose: m.loyerPropose };
}

// Forme de tache.metadata une fois la notification résolue (posée par
// TachesJobService pour impaye/entretien_equipement/document_expire/
// quittance_mensuelle, par TachesService.appliquerRevision pour
// revision_loyer) — même garde runtime que lireMetadataRevisionLoyer, voir
// TachesService.extraireMetadataNotificationEnvoi côté backend (source de
// vérité des noms de champs).
export interface MetadataNotification {
  notificationObjet: string;
  notificationCorps: string;
}

export function lireMetadataNotification(metadata: unknown): MetadataNotification | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const m = metadata as Record<string, unknown>;
  if (typeof m.notificationObjet !== "string" || typeof m.notificationCorps !== "string") return null;
  return { notificationObjet: m.notificationObjet, notificationCorps: m.notificationCorps };
}

// Motif explicite quand la résolution de la notification a échoué en amont
// (aucun titulaire actif, etc.) — jamais un envoi silencieux, voir
// TachesJobService.signalNotificationIndisponible.
export function lireMotifNotificationIndisponible(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const m = metadata as Record<string, unknown>;
  if (m.notificationIndisponible !== true) return null;
  return typeof m.motifNotificationIndisponible === "string" ? m.motifNotificationIndisponible : "raison inconnue";
}

// Action générique (Module Tâches, Étape 3 — intégration Gmail) : envoie la
// notification déjà résolue en metadata et marque la tâche fait — jamais
// fait sur un échec d'envoi (voir TachesService.envoyerNotification).
export function envoyerNotificationTache(id: string): Promise<Tache> {
  return authenticatedFetch<Tache>(`/taches/${id}/envoyer-notification`, { method: "PATCH" });
}

// Même pattern que genererDocumentBail (locataires/api.ts) : blob streamé,
// jamais persisté côté serveur (apps/backend/src/quittance-document-docx/
// quittance-document-docx.service.ts), puis ouvert directement avec
// l'application par défaut du système via le canal IPC
// documents:ouvrirTemporaire (main/documents-temp.ts) — plus de
// téléchargement navigateur.
export async function genererDocumentQuittance(paiementId: string): Promise<void> {
  const { blob, nomFichier } = await authenticatedFetchBlob(`/paiements/${paiementId}/document-quittance-docx`, {
    method: "POST"
  });
  await window.api.documents.ouvrirTemporaire(await blob.arrayBuffer(), nomFichier ?? "quittance.docx");
}
