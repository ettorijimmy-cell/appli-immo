import { useEffect, useState } from "react";

// État du réseau vu par le navigateur (événements online / offline).
// false est sûr (aucun réseau) ; true veut seulement dire « peut-être » :
// le serveur peut rester injoignable, les appels le diront.
export function useEnLigne(): boolean {
  const [enLigne, setEnLigne] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const actualiser = (): void => setEnLigne(navigator.onLine !== false);
    window.addEventListener("online", actualiser);
    window.addEventListener("offline", actualiser);
    return () => {
      window.removeEventListener("online", actualiser);
      window.removeEventListener("offline", actualiser);
    };
  }, []);
  return enLigne;
}
