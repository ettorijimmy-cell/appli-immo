// Service worker de l'appli mobile (chantier hors connexion, décision 14,
// 2026-12-12). Modèle : le plugin serviceWorkerPlugin (vite.config.ts)
// remplace la version et la liste des fichiers au build, puis l'émet en
// sw.js à la racine du build (portée : /mobile/).
//
// Règles :
// - le cache ne contient QUE l'appli (page et fichiers du build), jamais
//   une réponse de l'API : seuls les fichiers de cette liste sont servis
//   depuis le cache, tout le reste va au réseau sans être gardé ;
// - la page (index.html) est demandée au réseau d'abord ; la copie gardée
//   ne sert que si le réseau ne répond pas (ou trop lentement) ;
// - la copie de la page est celle de l'installation de cette version,
//   jamais une page plus récente lue en route : elle référence toujours
//   des fichiers présents dans le même cache.

const VERSION = "__VERSION__";
const PREFIXE_CACHE = "appli-mobile-";
const NOM_CACHE = PREFIXE_CACHE + VERSION;
const FICHIERS = /*__FICHIERS__*/ [];
// Au-delà, la page gardée est servie (réseau trop lent sur place) ; sans
// page gardée, on attend le réseau.
const DELAI_PAGE_MS = 4000;

// "page", "fichier" ou "reseau" (jamais gardé). Exposée pour les tests.
function strategie(requete, portee) {
  if (requete.method !== "GET") {
    return "reseau";
  }
  const url = new URL(requete.url);
  const base = new URL(portee);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
    return "reseau";
  }
  if (requete.mode === "navigate") {
    return "page";
  }
  const relatif = url.pathname.slice(base.pathname.length);
  return url.search === "" && FICHIERS.includes(relatif) ? "fichier" : "reseau";
}

function urlPage() {
  return new URL("./", self.registration.scope).href;
}

async function servirPage(requete) {
  const cache = await caches.open(NOM_CACHE);
  const reseau = fetch(requete);
  const gardee = await cache.match(urlPage(), { ignoreVary: true });
  if (!gardee) {
    return reseau;
  }
  // Copie servie au délai : un échec du réseau ensuite n'est plus attendu.
  reseau.catch(() => undefined);
  let minuterie;
  const delai = new Promise((resoudre) => {
    minuterie = setTimeout(() => resoudre(gardee), DELAI_PAGE_MS);
  });
  try {
    return await Promise.race([reseau, delai]);
  } catch {
    return gardee;
  } finally {
    clearTimeout(minuterie);
  }
}

// Recherche par adresse, sans tenir compte de Vary : le serveur répond
// « Vary: Origin » (CORS), et un script module est demandé avec un en-tête
// Origin que n'avait pas la copie faite à l'installation.
async function servirFichier(requete) {
  const cache = await caches.open(NOM_CACHE);
  return (await cache.match(requete.url, { ignoreVary: true })) ?? fetch(requete);
}

self.addEventListener("install", (evenement) => {
  evenement.waitUntil(
    (async () => {
      const cache = await caches.open(NOM_CACHE);
      await cache.addAll([urlPage(), ...FICHIERS.map((f) => new URL(f, self.registration.scope).href)]);
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (evenement) => {
  evenement.waitUntil(
    (async () => {
      const noms = await caches.keys();
      await Promise.all(
        noms.filter((nom) => nom.startsWith(PREFIXE_CACHE) && nom !== NOM_CACHE).map((nom) => caches.delete(nom))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (evenement) => {
  const choix = strategie(evenement.request, self.registration.scope);
  if (choix === "page") {
    evenement.respondWith(servirPage(evenement.request));
  } else if (choix === "fichier") {
    evenement.respondWith(servirFichier(evenement.request));
  }
  // "reseau" : pas de respondWith, le navigateur fait la requête lui-même.
});

self.__strategieAppliMobile = strategie;
