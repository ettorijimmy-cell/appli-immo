import { authenticatedFetch } from "../lib/authenticated-fetch";

// Correspond exactement aux étapes "piece-*" du parcours pas-à-pas
// (stepper-config.ts), sans le préfixe "piece-".
export type EtatDesLieuxPieceType = "entree" | "sejour" | "cuisine" | "chambre" | "salle_de_bain" | "wc" | "autre";

export interface DocumentMetier {
  id: string;
  entiteType: "etat_des_lieux";
  entiteId: string;
  categorie: "photo";
  nomFichier: string;
  etatDesLieuxPieceType: EtatDesLieuxPieceType | null;
  etatDesLieuxPieceNumero: number | null;
}

// Réutilise le module Documents existant (aucun nouveau mécanisme de
// stockage) — même endpoint et même champ multipart "fichier" que
// apps/desktop/src/renderer/src/documents/api.ts. Bouton "+ Photo" par
// pièce (pas par élément) : une photo par appel, entiteId = l'état des
// lieux (le header, seul id garanti d'exister au moment de la prise — la
// ligne de pièce précise peut ne pas encore être créée, upsert-by-id à la
// soumission de l'étape seulement). pieceType/pieceNumero rattachent
// précisément la photo à sa pièce pour la vue de relecture desktop, sans
// dépendre de cette ligne — voir docs/error-log.md, [2026-08-07] Photos
// état des lieux non rattachées aux pièces.
//
// identifiantClient (UUID v7, décision 12 du 2026-12-12) : créé par le
// téléphone à la prise de la photo ; renvoyer la même photo (réponse
// perdue, file d'envoi du brouillon) rend le document déjà créé.
export interface PhotoAEnvoyer {
  identifiantClient: string;
  etatDesLieuxId: string;
  pieceType: string;
  pieceNumero: number | null;
  nomFichier: string;
  fichier: Blob;
}

// Une photo en taille d'origine peut être lourde : délai bien plus long
// que pour une étape. Au-delà, traité comme une panne réseau (photo gardée
// sur le téléphone, renvoyée plus tard sans doublon).
export const DELAI_ENVOI_PHOTO_MS = 120_000;

export async function envoyerPhoto(photo: PhotoAEnvoyer): Promise<void> {
  const formData = new FormData();
  formData.append("fichier", photo.fichier, photo.nomFichier);
  formData.append("entiteType", "etat_des_lieux");
  formData.append("entiteId", photo.etatDesLieuxId);
  formData.append("categorie", "photo");
  formData.append("etatDesLieuxPieceType", photo.pieceType);
  if (photo.pieceNumero !== null) {
    formData.append("etatDesLieuxPieceNumero", String(photo.pieceNumero));
  }
  formData.append("identifiantClient", photo.identifiantClient);
  const controleur = new AbortController();
  const minuteur = setTimeout(() => controleur.abort(), DELAI_ENVOI_PHOTO_MS);
  try {
    await authenticatedFetch<DocumentMetier>("/documents", {
      method: "POST",
      body: formData,
      signal: controleur.signal
    });
  } finally {
    clearTimeout(minuteur);
  }
}
