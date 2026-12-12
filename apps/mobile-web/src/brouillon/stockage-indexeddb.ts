import type { BrouillonEtatDesLieux, PhotoEnAttente } from "./brouillon";
import type { StockageBrouillons } from "./brouillon-local";
import type { ContexteEtatDesLieux, StockageContextes } from "./contexte-local";

// IndexedDB plutôt que localStorage : plus de place, et les photos (Blob)
// y seront gardées aussi. Petite couche maison, sans dépendance.
export const NOM_BASE_LOCALE = "briky-mobile";
// 2 (2026-12-12) : magasin « photos » (photos en attente d'envoi, une par
// enregistrement, rangées par clé de brouillon).
// 3 (2026-12-12) : magasin « contextes » (copie locale des données
// d'ouverture d'un état des lieux, contexte-local.ts).
const VERSION_BASE_LOCALE = 3;
const MAGASIN_BROUILLONS = "brouillons";
const MAGASIN_PHOTOS = "photos";
const MAGASIN_CONTEXTES = "contextes";
const INDEX_PHOTOS_PAR_CLE = "par_cle";
type Magasin = typeof MAGASIN_BROUILLONS | typeof MAGASIN_PHOTOS | typeof MAGASIN_CONTEXTES;

let baseOuverte: Promise<IDBDatabase> | null = null;

function ouvrirBase(): Promise<IDBDatabase> {
  if (baseOuverte) {
    return baseOuverte;
  }
  const ouverture = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB indisponible"));
      return;
    }
    const requete = indexedDB.open(NOM_BASE_LOCALE, VERSION_BASE_LOCALE);
    requete.onupgradeneeded = () => {
      const base = requete.result;
      if (!base.objectStoreNames.contains(MAGASIN_BROUILLONS)) {
        base.createObjectStore(MAGASIN_BROUILLONS, { keyPath: "cle" });
      }
      if (!base.objectStoreNames.contains(MAGASIN_PHOTOS)) {
        const photos = base.createObjectStore(MAGASIN_PHOTOS, { keyPath: "identifiantClient" });
        photos.createIndex(INDEX_PHOTOS_PAR_CLE, "cle");
      }
      if (!base.objectStoreNames.contains(MAGASIN_CONTEXTES)) {
        base.createObjectStore(MAGASIN_CONTEXTES, { keyPath: "cle" });
      }
    };
    requete.onsuccess = () => {
      const base = requete.result;
      // Une version plus récente de l'application (autre onglet) veut
      // changer la base : on rend la main, la prochaine opération rouvrira.
      base.onversionchange = () => {
        base.close();
        baseOuverte = null;
      };
      // Connexion fermée par le navigateur (iOS peut la perdre quand
      // l'application passe en arrière-plan) : rouvrir à la prochaine
      // opération plutôt que réutiliser une connexion morte.
      base.onclose = () => {
        baseOuverte = null;
      };
      resolve(base);
    };
    requete.onerror = () => reject(requete.error);
    requete.onblocked = () => reject(new Error("Base locale bloquée par un autre onglet"));
  });
  baseOuverte = ouverture;
  ouverture.catch(() => {
    baseOuverte = null;
  });
  return ouverture;
}

async function avecMagasin<T>(
  mode: IDBTransactionMode,
  action: (magasin: IDBObjectStore) => IDBRequest<T>,
  nomMagasin: Magasin = MAGASIN_BROUILLONS
): Promise<T> {
  const base = await ouvrirBase();
  let transaction: IDBTransaction;
  try {
    transaction = base.transaction(nomMagasin, mode);
  } catch (erreur) {
    // Connexion devenue inutilisable sans événement close : la suivante
    // repartira d'une connexion neuve.
    baseOuverte = null;
    throw erreur;
  }
  const requete = action(transaction.objectStore(nomMagasin));
  // La transaction doit être terminée (oncomplete) pour que l'écriture
  // soit réellement acquise, pas seulement la requête.
  const [resultat] = await Promise.all([
    new Promise<T>((resolve, reject) => {
      requete.onsuccess = () => resolve(requete.result);
      requete.onerror = () => reject(requete.error);
    }),
    new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error ?? new Error("Écriture locale annulée"));
    })
  ]);
  return resultat;
}

export const stockageIndexedDb: StockageBrouillons = {
  async lire(cle) {
    return (await avecMagasin<unknown>("readonly", (magasin) => magasin.get(cle))) ?? null;
  },
  async lireTous() {
    return avecMagasin<unknown[]>("readonly", (magasin) => magasin.getAll());
  },
  async ecrire(brouillon: BrouillonEtatDesLieux) {
    await avecMagasin("readwrite", (magasin) => magasin.put(brouillon));
  },
  async effacer(cle) {
    await avecMagasin("readwrite", (magasin) => magasin.delete(cle));
  },
  // Le fichier (Blob) est gardé tel quel, en taille d'origine (décision 11).
  async ajouterPhoto(photo: PhotoEnAttente) {
    await avecMagasin("readwrite", (magasin) => magasin.put(photo), MAGASIN_PHOTOS);
  },
  async photosDe(cle) {
    return avecMagasin<unknown[]>(
      "readonly",
      (magasin) => magasin.index(INDEX_PHOTOS_PAR_CLE).getAll(cle),
      MAGASIN_PHOTOS
    );
  },
  async retirerPhoto(identifiantClient) {
    await avecMagasin("readwrite", (magasin) => magasin.delete(identifiantClient), MAGASIN_PHOTOS);
  },
  async compterPhotos() {
    return avecMagasin<number>("readonly", (magasin) => magasin.count(), MAGASIN_PHOTOS);
  }
};

export const contextesIndexedDb: StockageContextes = {
  async lireContexte(cle) {
    return (await avecMagasin<unknown>("readonly", (magasin) => magasin.get(cle), MAGASIN_CONTEXTES)) ?? null;
  },
  async ecrireContexte(contexte: ContexteEtatDesLieux) {
    await avecMagasin("readwrite", (magasin) => magasin.put(contexte), MAGASIN_CONTEXTES);
  },
  async effacerContexte(cle) {
    await avecMagasin("readwrite", (magasin) => magasin.delete(cle), MAGASIN_CONTEXTES);
  }
};
