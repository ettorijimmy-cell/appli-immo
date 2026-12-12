import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

// Lien entre un écran de saisie et le brouillon local : l'état restitué au
// montage (s'il existe) et l'enregistrement à chaque changement.
export interface PersistanceEtape {
  etatInitial: unknown;
  enregistrer: (etat: unknown) => void;
}

// useState dont la valeur est recopiée dans le brouillon local à chaque
// changement fait par l'utilisateur. Le simple montage d'un écran
// n'écrit rien : seul un vrai changement crée une saisie.
export function useEtatPersistant<T>(
  initialiser: () => T,
  persistance: PersistanceEtape | undefined
): [T, Dispatch<SetStateAction<T>>] {
  const [etat, setEtat] = useState<T>(() =>
    persistance?.etatInitial !== undefined ? (persistance.etatInitial as T) : initialiser()
  );
  const etatDeDepart = useRef(etat);
  const persistanceCourante = useRef(persistance);
  persistanceCourante.current = persistance;

  useEffect(() => {
    if (etat !== etatDeDepart.current) {
      persistanceCourante.current?.enregistrer(etat);
    }
  }, [etat]);

  return [etat, setEtat];
}
