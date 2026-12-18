import type { Attente, BrouillonEtatDesLieux, PhotoEnAttente } from "./brouillon";
import type { StockageBrouillons } from "./brouillon-local";
import type { ContexteEtatDesLieux, StockageContextes } from "./contexte-local";
import { attenteDuCompte, duCompte, rienEnAttente, type StockageCompte } from "./deconnexion";

// Stockage en mémoire pour les tests unitaires (le vrai : IndexedDB,
// stockage-indexeddb.ts, vérifié par les tests navigateur). Copie chaque
// valeur comme le ferait IndexedDB (jamais de référence partagée).
export class StockageMemoire implements StockageBrouillons, StockageContextes, StockageCompte {
  readonly contenu = new Map<string, unknown>();
  readonly photos = new Map<string, PhotoEnAttente>();
  readonly contextes = new Map<string, unknown>();

  async lireContexte(cle: string): Promise<unknown> {
    return structuredClone(this.contextes.get(cle) ?? null);
  }

  async lireTousContextes(): Promise<unknown[]> {
    return [...this.contextes.values()].map((v) => structuredClone(v));
  }

  async ecrireContexte(contexte: ContexteEtatDesLieux): Promise<void> {
    this.contextes.set(contexte.cle, structuredClone(contexte));
  }

  async effacerContexte(cle: string): Promise<void> {
    this.contextes.delete(cle);
  }
  ecritures = 0;
  echecEcriture = false;
  echecPhoto = false;

  async lire(cle: string): Promise<unknown> {
    return structuredClone(this.contenu.get(cle) ?? null);
  }

  async lireTous(): Promise<unknown[]> {
    return [...this.contenu.values()].map((v) => structuredClone(v));
  }

  async ecrire(brouillon: BrouillonEtatDesLieux): Promise<void> {
    this.ecritures++;
    if (this.echecEcriture) {
      throw new Error("quota dépassé");
    }
    this.contenu.set(brouillon.cle, structuredClone(brouillon));
  }

  async effacer(cle: string): Promise<void> {
    this.contenu.delete(cle);
  }

  async ajouterPhoto(photo: PhotoEnAttente): Promise<void> {
    if (this.echecPhoto) {
      throw new DOMException("quota dépassé", "QuotaExceededError");
    }
    this.photos.set(photo.identifiantClient, { ...photo });
  }

  async photosDe(cle: string): Promise<unknown[]> {
    return [...this.photos.values()].filter((p) => p.cle === cle).map((p) => ({ ...p }));
  }

  async retirerPhoto(identifiantClient: string): Promise<void> {
    this.photos.delete(identifiantClient);
  }

  async compterPhotos(): Promise<number> {
    return this.photos.size;
  }

  async compterPhotosDe(cle: string): Promise<number> {
    return [...this.photos.values()].filter((p) => p.cle === cle).length;
  }

  // Même règle que stockage-indexeddb.ts (décision 58).
  async effacerCompteSiRienEnAttente(utilisateurId: string): Promise<Attente> {
    const attente = attenteDuCompte([...this.contenu.values()], [...this.photos.values()], utilisateurId);
    if (!rienEnAttente(attente)) {
      return attente;
    }
    for (const magasin of [this.contenu, this.photos, this.contextes] as Map<string, unknown>[]) {
      for (const [cle, valeur] of magasin) {
        if (duCompte(valeur, utilisateurId)) {
          magasin.delete(cle);
        }
      }
    }
    return attente;
  }
}
