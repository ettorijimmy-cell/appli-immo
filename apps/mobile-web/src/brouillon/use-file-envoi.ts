import { useCallback, useEffect, useRef, useState } from "react";
import { envoyerPhoto } from "../api/documents";
import { envoyerEtape } from "../api/etats-des-lieux";
import type { Attente, RefusEnvoi } from "./brouillon";
import type { BrouillonLocal } from "./brouillon-local";
import { viderFile } from "./file-envoi";

// Essai périodique tant que des étapes attendent (en plus des événements
// « réseau revenu » et « application revenue au premier plan », qui ne
// sont pas fiables sur tous les téléphones).
export const INTERVALLE_ESSAI_MS = 30_000;
const DUREE_TOUT_ENVOYE_MS = 4_000;

export interface EtatFileEnvoi {
  enAttente: number;
  attente: Attente;
  envoiEnCours: boolean;
  toutEnvoye: boolean;
  refus: RefusEnvoi | null;
}

const AUCUNE_ATTENTE: Attente = { etapes: 0, photos: 0 };

// Vidage de la file d'envoi du brouillon : à l'ouverture, au retour du
// réseau, au retour de l'application au premier plan, et toutes les
// 30 secondes tant qu'il reste des étapes ou des photos en attente.
export function useFileEnvoi(
  brouillon: BrouillonLocal | null,
  apresVidage: () => void
): { etat: EtatFileEnvoi; lancerVidage: () => void; reessayer: () => void } {
  const [attente, setAttente] = useState<Attente>(() => brouillon?.attente ?? AUCUNE_ATTENTE);
  const [refus, setRefus] = useState<RefusEnvoi | null>(() => brouillon?.refus ?? null);
  const [envoiEnCours, setEnvoiEnCours] = useState(false);
  const [toutEnvoye, setToutEnvoye] = useState(false);
  const apresVidageCourant = useRef(apresVidage);
  apresVidageCourant.current = apresVidage;

  useEffect(() => {
    if (!brouillon) {
      return;
    }
    const actualiser = (): void => {
      setAttente(brouillon.attente);
      setRefus(brouillon.refus);
    };
    actualiser();
    return brouillon.abonner(actualiser);
  }, [brouillon]);

  const lancerVidage = useCallback(() => {
    if (!brouillon || brouillon.nombreEnAttente === 0 || brouillon.refus) {
      return;
    }
    setEnvoiEnCours(true);
    setToutEnvoye(false);
    void viderFile(brouillon, envoyerEtape, envoyerPhoto).then((issue) => {
      if (issue === "occupe") {
        return;
      }
      setEnvoiEnCours(false);
      if (issue === "vide") {
        setToutEnvoye(true);
        apresVidageCourant.current();
      }
    });
  }, [brouillon]);

  useEffect(() => {
    if (!toutEnvoye) {
      return;
    }
    const minuteur = setTimeout(() => setToutEnvoye(false), DUREE_TOUT_ENVOYE_MS);
    return () => clearTimeout(minuteur);
  }, [toutEnvoye]);

  useEffect(() => {
    if (!brouillon) {
      return;
    }
    lancerVidage();
    const auPremierPlan = (): void => {
      if (document.visibilityState === "visible") {
        lancerVidage();
      }
    };
    window.addEventListener("online", lancerVidage);
    document.addEventListener("visibilitychange", auPremierPlan);
    const minuteur = setInterval(lancerVidage, INTERVALLE_ESSAI_MS);
    return () => {
      window.removeEventListener("online", lancerVidage);
      document.removeEventListener("visibilitychange", auPremierPlan);
      clearInterval(minuteur);
    };
  }, [brouillon, lancerVidage]);

  const reessayer = useCallback(() => {
    brouillon?.leverRefus();
    lancerVidage();
  }, [brouillon, lancerVidage]);

  return {
    etat: { enAttente: attente.etapes + attente.photos, attente, envoiEnCours, toutEnvoye, refus },
    lancerVidage,
    reessayer
  };
}
