// Service worker (chantier hors connexion, décision 14) : seulement dans
// le build servi (jamais en dev ni dans les harnais de test), pour que
// l'appli s'ouvre sans réseau. updateViaCache "none" : le navigateur
// vérifie toujours sw.js sur le serveur, jamais dans son cache HTTP.
// Un échec (navigateur sans service worker, verrou Basic Auth…) ne gêne
// jamais l'appli : elle marche alors comme avant, avec du réseau.
export function enregistrerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) {
    return;
  }
  const base = import.meta.env.BASE_URL;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${base}sw.js`, { scope: base, updateViaCache: "none" }).catch(() => undefined);
  });
}
