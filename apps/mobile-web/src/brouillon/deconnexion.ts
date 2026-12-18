import { BrouillonLocal, type StockageBrouillons } from "./brouillon-local";
import type { Attente } from "./brouillon";

// Bouton « Se déconnecter » de l'appli mobile (décision 58, 2026-12-18).
//
// Refusé tant que des saisies d'état des lieux du compte attendent d'être
// envoyées (étapes en file, photos non envoyées), quel que soit l'état du
// réseau : rien n'est effacé. Sinon, toutes les données gardées sur le
// téléphone pour ce compte sont effacées (brouillons, copies d'ouverture
// de la liste « Gardés sur ce téléphone », photos), puis le jeton est
// oublié. Les données d'un autre compte ne sont jamais touchées
// (décision 10 du chantier hors connexion).
//
// Côté serveur, rien : le jeton (JWT sans état) est seulement oublié par
// le téléphone ; il reste valable jusqu'à son expiration.
//
// La déconnexion automatique sur un 401 (jeton expiré) n'efface rien :
// les saisies partent après la reconnexion avec le même compte.

export interface StockageCompte {
  // Dans une seule transaction : compte ce qui attend d'être envoyé pour
  // ce compte ; si rien n'attend, efface toutes ses données. Rend
  // l'attente trouvée (rien n'est effacé si elle n'est pas vide).
  effacerCompteSiRienEnAttente(utilisateurId: string): Promise<Attente>;
}

export type ResultatDeconnexion = { statut: "faite" } | { statut: "refusee"; attente: Attente } | { statut: "echec" };

// Enregistrement rangé sous ce compte : clé « <compte>:<…> » (brouillons,
// photos, copies d'ouverture ; voir cleBrouillon, cleContexte).
export function duCompte(valeur: unknown, utilisateurId: string): boolean {
  if (typeof valeur !== "object" || valeur === null) {
    return false;
  }
  const cle = (valeur as { cle?: unknown }).cle;
  return typeof cle === "string" && cle.startsWith(`${utilisateurId}:`);
}

// Ce qui attend d'être envoyé pour ce compte. Toute fiche du compte qui
// porte des envois compte, même d'un format inconnu : dans le doute, la
// déconnexion est refusée plutôt qu'une saisie perdue.
export function attenteDuCompte(brouillons: unknown[], photos: unknown[], utilisateurId: string): Attente {
  const etapes = brouillons
    .filter((b) => duCompte(b, utilisateurId))
    .reduce<number>((total, b) => {
      const envois = (b as { envois?: unknown }).envois;
      return total + (typeof envois === "object" && envois !== null ? Object.keys(envois).length : 0);
    }, 0);
  return { etapes, photos: photos.filter((p) => duCompte(p, utilisateurId)).length };
}

export function rienEnAttente(attente: Attente): boolean {
  return attente.etapes + attente.photos === 0;
}

export const MESSAGE_SAISIES_EN_ATTENTE =
  "Des saisies d'état des lieux attendent d'être envoyées. Reconnectez le téléphone au réseau et attendez l'envoi avant de vous déconnecter.";

export const MESSAGE_ECHEC_DECONNEXION =
  "Impossible de vérifier les saisies gardées sur ce téléphone : déconnexion annulée, rien n'a été effacé. Réessayez.";

export async function deconnecter(
  stockage: StockageCompte & StockageBrouillons,
  utilisateurId: string | null,
  oublierJeton: () => void
): Promise<ResultatDeconnexion> {
  try {
    if (utilisateurId === null) {
      // Jeton illisible (ne devrait pas arriver) : aucun compte à effacer ;
      // refus si quoi que ce soit attend sur le téléphone.
      const attente = await BrouillonLocal.compterEnvoisEnAttente(stockage);
      if (!rienEnAttente(attente)) {
        return { statut: "refusee", attente };
      }
    } else {
      const attente = await stockage.effacerCompteSiRienEnAttente(utilisateurId);
      if (!rienEnAttente(attente)) {
        return { statut: "refusee", attente };
      }
    }
  } catch {
    return { statut: "echec" };
  }
  oublierJeton();
  return { statut: "faite" };
}
