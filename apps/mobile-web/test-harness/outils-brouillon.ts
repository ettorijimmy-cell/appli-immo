import type { Page, Route } from "@playwright/test";

// Outils communs aux tests du brouillon local (brouillon.spec.ts,
// brouillon-file.spec.ts) : faux serveur, connexion simulée, lecture
// directe d'IndexedDB. La vraie page d'état des lieux tourne dans
// Chromium (remise.html), avec le vrai IndexedDB du navigateur.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS"
};
export const CLE_JETON = "appli-immo-mobile:access-token";
const BASE_LOCALE = "briky-mobile";

function json(route: Route, corps: unknown, status = 200): Promise<void> {
  return route.fulfill({ status, contentType: "application/json", headers: CORS, body: JSON.stringify(corps) });
}

export function jetonPour(sub: string): string {
  const base64Url = (objet: unknown): string =>
    Buffer.from(JSON.stringify(objet), "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${base64Url({ alg: "HS256" })}.${base64Url({ sub, email: `${sub}@exemple.fr` })}.signature`;
}

const EDL = {
  id: "edl-1",
  bailId: "bail-test",
  dateEntree: null,
  dateSortie: null,
  lieuEntree: null,
  lieuSortie: null,
  nouvelleAdresseLocataire: null,
  statut: "non_commence",
  archivedAt: null,
  entreeSigneeParTous: false,
  entreePapier: null,
  sortieSigneeParTous: false,
  entree: null,
  sejour: null,
  cuisine: null,
  chambres: [],
  sallesDeBain: [],
  wc: [],
  autres: [],
  compteurs: null,
  cles: [],
  equipementsDivers: [],
  inventaire: []
};

export interface LigneCleEnvoyee {
  id?: string;
  typeCle: string;
  nombreEntree?: number;
}

export interface Backend {
  // PATCH d'étape réellement acceptés, dans l'ordre d'arrivée.
  patchs: { segment: string; corps: unknown }[];
  // Réponse imposée au prochain PATCH (refus, erreur serveur, 401…).
  prochaineReponse: { status: number; message?: string } | null;
  // Réseau coupé pour les PATCH : la requête échoue comme sans réseau.
  coupure: boolean;
  // Réseau coupé (PATCH et rechargements) dès que ce nombre de PATCH a
  // été accepté.
  coupureApres: number | null;
  // Tout le serveur injoignable, lectures comprises (ouverture sans
  // réseau ; la page elle-même reste servie par Vite).
  coupureTotale: boolean;
  // Champs de l'état des lieux changés « ailleurs » (statut…).
  etatDesLieux: Record<string, unknown>;
  // Corps des signatures reçues (signer-entree, signer-sortie).
  signatures: unknown[];
  // Réponse du prochain PATCH retenue jusqu'à ce que le test la libère.
  retenirProchainPatch: Promise<void> | null;
  // Prochain PATCH coupé (coupure) : son échec n'arrive qu'à la libération
  // (réseau qui tombe lentement, l'essai d'envoi dure).
  retenirProchainEchec: Promise<void> | null;
  // Nombre de PATCH arrivés et retenus ainsi (le test attend qu'il y en ait un).
  echecsRetenus: number;
  // Comme le vrai serveur (upsertEtArchiverParId) : une ligne sans id est
  // toujours insérée ; un id neuf fourni par le téléphone est gardé.
  cles: (LigneCleEnvoyee & { id: string })[];
  // Lignes de pièce du serveur (entree, sejour, cuisine). Un envoi accepté
  // monte leur version, comme le vrai serveur ; un test peut aussi les
  // changer « ailleurs » (desktop).
  pieces: Record<string, { id: string; etatDesLieuxId: string; version: number } & Record<string, unknown>>;
  // Chaque POST /documents reçu (accepté ou non), et les photos acceptées.
  tentativesPhotos: PhotoRecue[];
  photos: PhotoRecue[];
  prochaineReponsePhoto: { status: number; message?: string } | null;
}

export interface PhotoRecue {
  identifiantClient: string | null;
  pieceType: string | null;
  octets: number;
}

// Lecture minimale du corps multipart envoyé par le téléphone.
function lirePhoto(corps: Buffer): PhotoRecue {
  const texte = corps.toString("latin1");
  const champ = (nom: string): string | null =>
    new RegExp(`name="${nom}"\\r\\n\\r\\n([^\\r]*)\\r\\n`).exec(texte)?.[1] ?? null;
  const fichier = /name="fichier"[^\r]*\r\n(?:[^\r]+\r\n)*\r\n/.exec(texte);
  let octets = 0;
  if (fichier) {
    const debut = fichier.index + fichier[0].length;
    const fin = texte.indexOf("\r\n--", debut);
    octets = fin - debut;
  }
  return { identifiantClient: champ("identifiantClient"), pieceType: champ("etatDesLieuxPieceType"), octets };
}

export async function simulerBackend(page: Page): Promise<Backend> {
  const backend: Backend = {
    patchs: [],
    prochaineReponse: null,
    coupure: false,
    coupureApres: null,
    coupureTotale: false,
    etatDesLieux: {},
    signatures: [],
    retenirProchainPatch: null,
    retenirProchainEchec: null,
    echecsRetenus: 0,
    cles: [],
    pieces: {},
    tentativesPhotos: [],
    photos: [],
    prochaineReponsePhoto: null
  };
  await page.route("http://localhost:3000/**", async (route) => {
    const requete = route.request();
    const { pathname } = new URL(requete.url());
    const methode = requete.method();
    if (methode === "OPTIONS") {
      return route.fulfill({ status: 204, headers: CORS });
    }
    if (backend.coupureTotale || (backend.coupureApres !== null && backend.patchs.length >= backend.coupureApres)) {
      return route.abort("internetdisconnected");
    }
    if (pathname === "/baux/bail-test") {
      return json(route, {
        id: "bail-test",
        appartementId: "appt",
        typeBail: "vide",
        statut: "actif",
        dateDebut: "2026-08-01",
        dateFin: null,
        archivedAt: null
      });
    }
    if (pathname === "/biens/bien") {
      return json(route, { id: "bien", sciId: null, nom: "Résidence Test", adresse: "3 rue de Lyon" });
    }
    if (pathname === "/appartements/appt") {
      return json(route, {
        id: "appt",
        bienId: "bien",
        numero: "12",
        nombreChambres: 0,
        nombreSallesDeBain: 0,
        nombreWc: 0,
        autrePiece1: null,
        autrePiece2: null
      });
    }
    if (pathname === "/etats-des-lieux" && methode === "GET") {
      return json(route, {
        ...EDL,
        ...backend.etatDesLieux,
        ...backend.pieces,
        cles: backend.cles.map((l) => ({
          etatDesLieuxId: "edl-1",
          libelleAutre: null,
          nombreSortie: null,
          commentaire: null,
          commentaireSortie: null,
          archivedAt: null,
          nombreEntree: null,
          ...l
        }))
      });
    }
    if (pathname === "/etats-des-lieux/edl-1/signataires") {
      return json(route, {
        villeLogement: "Lyon",
        bailleurNomPropose: "SCI Test",
        nouvelleAdresseLocataire: null,
        locataires: [{ locataireId: "loc-1", nomAffiche: "Jean Dupont" }],
        entreeSignee: false,
        sortieSignee: false
      });
    }
    if (/^\/etats-des-lieux\/edl-1\/envois\/(entree|sortie)\/destinataires$/.test(pathname)) {
      return json(route, {
        pdfDisponible: true,
        destinataires: [{ locataireId: "loc-1", nomAffiche: "Jean Dupont", email: "jean@exemple.fr", dernierEnvoi: null }]
      });
    }
    if (methode === "POST" && /^\/etats-des-lieux\/edl-1\/signer-(entree|sortie)$/.test(pathname)) {
      backend.signatures.push(requete.postDataJSON());
      return json(route, { ...EDL, ...backend.etatDesLieux, statut: "entree_terminee", entreeSigneeParTous: true });
    }
    if (methode === "POST" && pathname === "/documents") {
      if (backend.coupure) {
        return route.abort("internetdisconnected");
      }
      const photo = lirePhoto(requete.postDataBuffer() ?? Buffer.alloc(0));      backend.tentativesPhotos.push(photo);
      if (backend.prochaineReponsePhoto) {
        const { status, message } = backend.prochaineReponsePhoto;
        backend.prochaineReponsePhoto = null;
        return json(route, { statusCode: status, message: message ?? `Erreur ${status}` }, status);
      }
      backend.photos.push(photo);
      return json(route, { id: `doc-${backend.photos.length}`, entiteType: "etat_des_lieux", entiteId: "edl-1" }, 201);
    }
    if (methode === "PATCH" && pathname.startsWith("/etats-des-lieux/edl-1/")) {
      if (backend.coupure) {
        const retenue = backend.retenirProchainEchec;
        if (retenue) {
          backend.retenirProchainEchec = null;
          backend.echecsRetenus += 1;
          await retenue;
        }
        return route.abort("internetdisconnected");
      }
      if (backend.prochaineReponse) {
        const { status, message } = backend.prochaineReponse;
        backend.prochaineReponse = null;
        return json(route, { statusCode: status, message: message ?? `Erreur ${status}` }, status);
      }
      const segment = pathname.slice("/etats-des-lieux/edl-1/".length);
      const corps: unknown = requete.postDataJSON();
      backend.patchs.push({ segment, corps });
      const piece = /^piece-(entree|sejour|cuisine)$/.exec(segment)?.[1];
      if (piece) {
        const avant = backend.pieces[piece];
        backend.pieces[piece] = { id: `piece-${piece}`, etatDesLieuxId: "edl-1", version: (avant?.version ?? 0) + 1 };
      }
      if (segment === "cles") {
        for (const ligne of (corps as { lignes: LigneCleEnvoyee[] }).lignes) {
          const existante = ligne.id ? backend.cles.find((l) => l.id === ligne.id) : undefined;
          if (existante) {
            Object.assign(existante, ligne);
          } else {
            backend.cles.push({ ...ligne, id: ligne.id ?? `cle-${backend.cles.length + 1}` });
          }
        }
      }
      const retenue = backend.retenirProchainPatch;
      backend.retenirProchainPatch = null;
      if (retenue) {
        await retenue;
      }
      return json(route, {});
    }
    return json(route, []);
  });
  return backend;
}

// Le jeton n'est posé qu'une fois : un rechargement ne doit pas remettre
// l'utilisateur de départ si le test l'a changé entre-temps.
export async function connecter(page: Page, sub: string): Promise<void> {
  await page.addInitScript(
    ({ cle, jeton }) => {
      if (localStorage.getItem(cle) === null) {
        localStorage.setItem(cle, jeton);
      }
    },
    { cle: CLE_JETON, jeton: jetonPour(sub) }
  );
}

export interface BrouillonLu {
  cle: string;
  indexEtape: number;
  saisies: Record<string, unknown>;
  envois: Record<string, { chemin: string; corps: unknown }>;
  refus: { cleEtape: string; message: string } | null;
}

// Lecture directe d'IndexedDB, sans jamais créer la base si elle n'existe
// pas (une base créée vide par le test casserait l'ouverture par l'appli).
export async function brouillonsEnregistres(page: Page): Promise<BrouillonLu[]> {
  return page.evaluate(async (nomBase) => {
    const bases = await indexedDB.databases();
    if (!bases.some((b) => b.name === nomBase)) {
      return [];
    }
    return new Promise((resolve, reject) => {
      const ouverture = indexedDB.open(nomBase);
      ouverture.onerror = () => reject(ouverture.error);
      ouverture.onsuccess = () => {
        const base = ouverture.result;
        const lecture = base.transaction("brouillons", "readonly").objectStore("brouillons").getAll();
        lecture.onerror = () => reject(lecture.error);
        lecture.onsuccess = () => {
          base.close();
          resolve(lecture.result);
        };
      };
    });
  }, BASE_LOCALE);
}

// Photos encore gardées sur le téléphone (magasin « photos »), sans jamais
// créer la base.
export async function photosEnregistrees(page: Page): Promise<{ identifiantClient: string; taille: number }[]> {
  return page.evaluate(async (nomBase) => {
    const bases = await indexedDB.databases();
    if (!bases.some((b) => b.name === nomBase)) {
      return [];
    }
    return new Promise((resolve, reject) => {
      const ouverture = indexedDB.open(nomBase);
      ouverture.onerror = () => reject(ouverture.error);
      ouverture.onsuccess = () => {
        const base = ouverture.result;
        if (!base.objectStoreNames.contains("photos")) {
          base.close();
          resolve([]);
          return;
        }
        const lecture = base.transaction("photos", "readonly").objectStore("photos").getAll();
        lecture.onerror = () => reject(lecture.error);
        lecture.onsuccess = () => {
          base.close();
          resolve(
            // Fichier gardé en ArrayBuffer (stockage-indexeddb.ts) ; Blob
            // accepté aussi (anciens enregistrements).
            (lecture.result as { identifiantClient: string; fichier: ArrayBuffer | Blob }[]).map((p) => ({
              identifiantClient: p.identifiantClient,
              taille: p.fichier instanceof Blob ? p.fichier.size : p.fichier.byteLength
            }))
          );
        };
      };
    });
  }, BASE_LOCALE);
}

// Copies locales des données d'ouverture (magasin « contextes »), sans
// jamais créer la base.
export async function contextesEnregistres(page: Page): Promise<{ cle: string; etatDesLieux: { statut: string } }[]> {
  return page.evaluate(async (nomBase) => {
    const bases = await indexedDB.databases();
    if (!bases.some((b) => b.name === nomBase)) {
      return [];
    }
    return new Promise((resolve, reject) => {
      const ouverture = indexedDB.open(nomBase);
      ouverture.onerror = () => reject(ouverture.error);
      ouverture.onsuccess = () => {
        const base = ouverture.result;
        if (!base.objectStoreNames.contains("contextes")) {
          base.close();
          resolve([]);
          return;
        }
        const lecture = base.transaction("contextes", "readonly").objectStore("contextes").getAll();
        lecture.onerror = () => reject(lecture.error);
        lecture.onsuccess = () => {
          base.close();
          resolve(lecture.result);
        };
      };
    });
  }, BASE_LOCALE);
}

// Tracé au doigt réel (CDP), même méthode que signature.spec.ts : coche
// « Lu et approuvé » puis signe chaque carte.
export async function signerLesDeuxCartes(page: Page): Promise<void> {
  const client = await page.context().newCDPSession(page);
  const cases = page.getByRole("checkbox");
  await cases.nth(0).check();
  await cases.nth(1).check();
  for (const rang of [0, 1]) {
    const zone = page.getByRole("img", { name: "Zone de signature" }).nth(rang);
    await zone.scrollIntoViewIfNeeded();
    const boite = await zone.boundingBox();
    if (!boite) {
      throw new Error("Zone de signature introuvable");
    }
    const points = Array.from({ length: 11 }, (_, i) => ({
      x: boite.x + (boite.width * i) / 10,
      y: boite.y + boite.height * 0.3 + boite.height * 0.4 * Math.sin(i)
    }));
    const [premier, ...reste] = points;
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [premier ?? { x: 0, y: 0 }] });
    for (const p of reste) {
      await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [p] });
    }
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
}

export function boutonEtat(page: Page, etat: "M" | "P" | "B" | "TB"): ReturnType<Page["getByRole"]> {
  return page.getByRole("button", { name: etat, exact: true }).first();
}

export const SELECTIONNE = /bg-indigo-700/;
