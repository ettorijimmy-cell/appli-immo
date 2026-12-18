import type { Attente, BrouillonEtatDesLieux, PhotoEnAttente } from "./brouillon";
import type { StockageBrouillons } from "./brouillon-local";
import type { ContexteEtatDesLieux, StockageContextes } from "./contexte-local";
import { attenteDuCompte, duCompte, rienEnAttente, type StockageCompte } from "./deconnexion";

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

type PhotoEnregistree = Omit<PhotoEnAttente, "fichier"> & { fichier: ArrayBuffer; typeFichier: string };

// Relu tel quel (validé ensuite par photoUtilisable) ; le fichier redevient
// un Blob. Un ancien enregistrement déjà en Blob (versions de dev avant le
// 2026-12-13) passe sans changement.
function enPhotoEnAttente(valeur: unknown): unknown {
  if (typeof valeur !== "object" || valeur === null) {
    return valeur;
  }
  const { fichier, typeFichier, ...reste } = valeur as Record<string, unknown>;
  if (fichier instanceof ArrayBuffer) {
    return { ...reste, fichier: new Blob([fichier], { type: typeof typeFichier === "string" ? typeFichier : "" }) };
  }
  return { ...reste, fichier };
}

// Déconnexion (décision 58) : lecture, contrôle et effacement dans UNE
// transaction sur les trois magasins. Aucune écriture (étape mise en file,
// photo gardée) ne peut se glisser entre le contrôle et l'effacement.
function effacerCompteSiRienEnAttente(utilisateurId: string): Promise<Attente> {
  return ouvrirBase().then(
    (base) =>
      new Promise<Attente>((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = base.transaction([MAGASIN_BROUILLONS, MAGASIN_PHOTOS, MAGASIN_CONTEXTES], "readwrite");
        } catch (erreur) {
          baseOuverte = null;
          reject(erreur);
          return;
        }
        let attente: Attente = { etapes: 0, photos: 0 };
        transaction.oncomplete = () => resolve(attente);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error ?? new Error("Effacement local annulé"));

        const brouillons = transaction.objectStore(MAGASIN_BROUILLONS);
        const photos = transaction.objectStore(MAGASIN_PHOTOS);
        const contextes = transaction.objectStore(MAGASIN_CONTEXTES);
        const lectureBrouillons = brouillons.getAll();
        lectureBrouillons.onsuccess = () => {
          const lecturePhotos = photos.getAll();
          lecturePhotos.onsuccess = () => {
            attente = attenteDuCompte(lectureBrouillons.result, lecturePhotos.result, utilisateurId);
            if (!rienEnAttente(attente)) {
              return;
            }
            for (const brouillon of lectureBrouillons.result) {
              if (duCompte(brouillon, utilisateurId)) {
                brouillons.delete((brouillon as { cle: string }).cle);
              }
            }
            for (const photo of lecturePhotos.result) {
              if (duCompte(photo, utilisateurId)) {
                photos.delete((photo as { identifiantClient: IDBValidKey }).identifiantClient);
              }
            }
            const lectureContextes = contextes.getAll();
            lectureContextes.onsuccess = () => {
              for (const contexte of lectureContextes.result) {
                if (duCompte(contexte, utilisateurId)) {
                  contextes.delete((contexte as { cle: string }).cle);
                }
              }
            };
          };
        };
      })
  );
}

export const stockageIndexedDb: StockageBrouillons & StockageCompte = {
  effacerCompteSiRienEnAttente,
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
  // Le fichier est gardé en taille d'origine (décision 11), en ArrayBuffer
  // et non en Blob : WebKit refuse d'écrire un Blob ou un File dans
  // IndexedDB en session éphémère (navigation privée de Safari sur
  // iPhone ; constaté sous le WebKit de Playwright le 2026-12-13 :
  // « Error preparing Blob/File data to be stored in object store »).
  // Le reste de l'appli manipule toujours un Blob.
  async ajouterPhoto(photo: PhotoEnAttente) {
    const enregistrement: PhotoEnregistree = {
      ...photo,
      fichier: await photo.fichier.arrayBuffer(),
      typeFichier: photo.fichier.type
    };
    await avecMagasin("readwrite", (magasin) => magasin.put(enregistrement), MAGASIN_PHOTOS);
  },
  async photosDe(cle) {
    const enregistrements = await avecMagasin<unknown[]>(
      "readonly",
      (magasin) => magasin.index(INDEX_PHOTOS_PAR_CLE).getAll(cle),
      MAGASIN_PHOTOS
    );
    return enregistrements.map(enPhotoEnAttente);
  },
  async retirerPhoto(identifiantClient) {
    await avecMagasin("readwrite", (magasin) => magasin.delete(identifiantClient), MAGASIN_PHOTOS);
  },
  async compterPhotos() {
    return avecMagasin<number>("readonly", (magasin) => magasin.count(), MAGASIN_PHOTOS);
  },
  async compterPhotosDe(cle) {
    return avecMagasin<number>("readonly", (magasin) => magasin.index(INDEX_PHOTOS_PAR_CLE).count(cle), MAGASIN_PHOTOS);
  }
};

export const contextesIndexedDb: StockageContextes = {
  async lireContexte(cle) {
    return (await avecMagasin<unknown>("readonly", (magasin) => magasin.get(cle), MAGASIN_CONTEXTES)) ?? null;
  },
  async lireTousContextes() {
    return avecMagasin<unknown[]>("readonly", (magasin) => magasin.getAll(), MAGASIN_CONTEXTES);
  },
  async ecrireContexte(contexte: ContexteEtatDesLieux) {
    await avecMagasin("readwrite", (magasin) => magasin.put(contexte), MAGASIN_CONTEXTES);
  },
  async effacerContexte(cle) {
    await avecMagasin("readwrite", (magasin) => magasin.delete(cle), MAGASIN_CONTEXTES);
  }
};
