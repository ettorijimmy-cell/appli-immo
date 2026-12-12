import { useRef, useState } from "react";
import { uuidv7 } from "uuidv7";
import { envoyerPhoto, type EtatDesLieuxPieceType } from "../api/documents";
import type { NouvellePhoto, PhotoEnAttente } from "../brouillon/brouillon";
import type { BrouillonLocal } from "../brouillon/brouillon-local";
import { espaceInsuffisant } from "../brouillon/espace-stockage";
import { classerEchec } from "../brouillon/file-envoi";
import { ApiError } from "../lib/authenticated-fetch";

export const MESSAGE_ESPACE_FAIBLE =
  "Espace du téléphone presque plein : les photos sont gardées en taille d'origine, envoyez-les dès que possible.";
export const MESSAGE_ESPACE_PLEIN =
  "Espace du téléphone insuffisant : cette photo n'a pas pu être gardée sur le téléphone.";

// Bouton "+ Photo" par pièce (pas par élément), décision actée — envoi
// immédiat dès la sélection, indépendant du cycle Suivant/Précédent
// (jamais bloquant sur la saisie des éléments de la pièce).
// capture="environment" : ouvre directement l'appareil photo arrière sur
// mobile plutôt que la galerie, plus rapide en visite. pieceType/
// pieceNumero identifient la pièce active pour que la relecture desktop
// puisse afficher la photo au bon endroit (voir api/documents.ts).
//
// Brouillon local (décisions 11 et 12, 2026-12-12) : la photo est d'abord
// écrite dans le téléphone, en taille d'origine, avec son identifiant
// client, puis envoyée. Sans réseau (ou derrière d'autres éléments en
// attente), elle reste dans le téléphone et part avec la file d'envoi.
export function PhotoButton({
  etatDesLieuxId,
  pieceType,
  pieceNumero,
  titre,
  brouillon,
  onMiseEnFile
}: {
  etatDesLieuxId: string;
  pieceType: EtatDesLieuxPieceType;
  pieceNumero?: number;
  titre: string;
  brouillon: BrouillonLocal | null;
  onMiseEnFile: () => void;
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [avertissement, setAvertissement] = useState<string | null>(null);
  const [nombrePrises, setNombrePrises] = useState(0);

  // null : la photo n'a pas pu être écrite dans le téléphone (ou pas de
  // brouillon), elle doit partir tout de suite.
  async function garder(nouvelle: NouvellePhoto): Promise<PhotoEnAttente | null> {
    if (!brouillon) {
      return null;
    }
    if (await espaceInsuffisant(nouvelle.fichier.size)) {
      setAvertissement(MESSAGE_ESPACE_FAIBLE);
    }
    try {
      return await brouillon.garderPhoto(nouvelle);
    } catch {
      setAvertissement(MESSAGE_ESPACE_PLEIN);
      return null;
    }
  }

  async function handleChange(event: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const fichier = event.target.files?.[0];
    if (!fichier) {
      return;
    }
    setError(null);
    setAvertissement(null);
    setIsUploading(true);
    const identifiantClient = uuidv7();
    const nouvelle: NouvellePhoto = {
      identifiantClient,
      pieceType,
      pieceNumero: pieceNumero ?? null,
      titre,
      nomFichier: fichier.name || `${identifiantClient}.jpg`,
      fichier
    };
    try {
      const gardee = await garder(nouvelle);
      // Derrière d'autres éléments en attente, ou sans réseau : la file
      // d'envoi s'en charge (gardee compte elle-même pour 1).
      if (gardee && brouillon && (brouillon.nombreEnAttente > 1 || navigator.onLine === false)) {
        setNombrePrises((n) => n + 1);
        onMiseEnFile();
        return;
      }
      try {
        await envoyerPhoto({ ...nouvelle, etatDesLieuxId });
      } catch (err) {
        if (gardee && classerEchec(err) !== "refus") {
          // Gardée dans le téléphone : partira au retour du réseau (ou
          // après reconnexion).
          setNombrePrises((n) => n + 1);
          return;
        }
        // Refusée par le serveur (état des lieux signé…), comme avant :
        // message affiché, rien n'est gardé.
        if (gardee && brouillon) {
          await brouillon.abandonnerPhoto(gardee);
        }
        setError(err instanceof ApiError ? err.message : "Envoi impossible — réessayez");
        return;
      }
      if (gardee && brouillon) {
        await brouillon.photoAcceptee(gardee);
      }
      setNombrePrises((n) => n + 1);
    } finally {
      setIsUploading(false);
      if (inputRef.current) {
        inputRef.current.value = "";
      }
    }
  }

  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={isUploading}
        className="w-full rounded-md border border-slate-300 bg-white py-3 text-base font-medium text-slate-700 disabled:opacity-50"
      >
        {isUploading ? "Envoi…" : `+ Photo${nombrePrises > 0 ? ` (${nombrePrises})` : ""}`}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        data-testid="photo-fichier"
        onChange={(event) => void handleChange(event)}
      />
      {avertissement && (
        <p role="status" className="text-sm text-amber-800">
          {avertissement}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
