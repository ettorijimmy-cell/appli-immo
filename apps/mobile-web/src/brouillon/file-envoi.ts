import { ApiError } from "../lib/authenticated-fetch";
import type { PhotoEnAttente } from "./brouillon";
import type { BrouillonLocal } from "./brouillon-local";

// Nature d'un échec d'envoi :
// - reseau : rejouable plus tard tel quel (pas de réseau, délai dépassé,
//   erreur 5xx, 408, 429) ;
// - connexion : jeton expiré (401), il faut se reconnecter ; rien n'est
//   perdu ni marqué comme refusé ;
// - refus : le serveur a examiné la requête et la refuse (validation,
//   champ figé par une signature, brouillon abandonné) ; la rejouer telle
//   quelle ne servirait à rien.
export type NatureEchec = "reseau" | "connexion" | "refus";

export function classerEchec(erreur: unknown): NatureEchec {
  if (!(erreur instanceof ApiError)) {
    return "reseau";
  }
  if (erreur.status === 401) {
    return "connexion";
  }
  if (erreur.status >= 500 || erreur.status === 408 || erreur.status === 429) {
    return "reseau";
  }
  return "refus";
}

// conflit : une étape a été modifiée ailleurs, rien ne part tant que
// l'utilisateur n'a pas choisi (décision 13).
export type IssueVidage = "vide" | NatureEchec | "occupe" | "conflit";

export type EnvoyerEtape = (chemin: string, corps: unknown) => Promise<void>;
export type EnvoyerPhoto = (photo: PhotoEnAttente) => Promise<void>;

async function sansEnvoiDePhoto(): Promise<void> {
  throw new Error("Aucun envoi de photo fourni à viderFile");
}

function messageRefus(erreur: unknown): string {
  return erreur instanceof ApiError ? erreur.message : "Envoi refusé par le serveur";
}

const vidagesEnCours = new WeakSet<BrouillonLocal>();

// Envoie les étapes en attente une par une, dans l'ordre du parcours, la
// suivante seulement après la réponse de la précédente, puis les photos
// une par une. S'arrête au premier échec ; un refus est mémorisé et bloque
// la file jusqu'à ce que l'utilisateur corrige l'étape (ou demande un
// nouvel essai).
export async function viderFile(
  brouillon: BrouillonLocal,
  envoyer: EnvoyerEtape,
  envoyerPhoto: EnvoyerPhoto = sansEnvoiDePhoto
): Promise<IssueVidage> {
  if (vidagesEnCours.has(brouillon)) {
    return "occupe";
  }
  vidagesEnCours.add(brouillon);
  try {
    for (;;) {
      if (brouillon.conflits.length > 0) {
        return "conflit";
      }
      if (brouillon.refus) {
        return "refus";
      }
      const [envoi] = brouillon.envoisEnAttente();
      if (envoi) {
        try {
          await envoyer(envoi.chemin, envoi.corps);
        } catch (erreur) {
          const nature = classerEchec(erreur);
          if (nature === "refus") {
            brouillon.marquerRefus(envoi, messageRefus(erreur));
          }
          return nature;
        }
        brouillon.envoiAccepte(envoi);
        continue;
      }
      const [photo] = brouillon.photosEnAttente();
      if (!photo) {
        return "vide";
      }
      try {
        await envoyerPhoto(photo);
      } catch (erreur) {
        const nature = classerEchec(erreur);
        if (nature === "refus") {
          brouillon.marquerRefus(
            { cleEtape: `photo:${photo.identifiantClient}`, titre: `Photo (${photo.titre})` },
            messageRefus(erreur)
          );
        }
        return nature;
      }
      await brouillon.photoAcceptee(photo);
    }
  } finally {
    vidagesEnCours.delete(brouillon);
  }
}
