import { useCallback, useEffect, useRef, useState } from "react";
import { envoyerPhoto } from "../api/documents";
import { envoyerEtape } from "../api/etats-des-lieux";
import type { Attente, Conflit, RefusEnvoi } from "./brouillon";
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
  conflits: Conflit[];
}

const AUCUNE_ATTENTE: Attente = { etapes: 0, photos: 0 };

// Vidage de la file d'envoi du brouillon : à l'ouverture, au retour du
// réseau, au retour de l'application au premier plan, et toutes les
// 30 secondes tant qu'il reste des étapes ou des photos en attente.
// rafraichir relit les données du serveur et les rapproche du brouillon
// (conflits, décision 13) AVANT tout envoi ; false si le serveur est
// injoignable (rien n'est alors tenté).
export function useFileEnvoi(
  brouillon: BrouillonLocal | null,
  rafraichir: () => Promise<boolean>,
  apresVidage: () => void
): { etat: EtatFileEnvoi; lancerVidage: () => void; reessayer: () => void } {
  const [attente, setAttente] = useState<Attente>(() => brouillon?.attente ?? AUCUNE_ATTENTE);
  const [refus, setRefus] = useState<RefusEnvoi | null>(() => brouillon?.refus ?? null);
  const [conflits, setConflits] = useState<Conflit[]>(() => brouillon?.conflits ?? []);
  const [envoiEnCours, setEnvoiEnCours] = useState(false);
  const [toutEnvoye, setToutEnvoye] = useState(false);
  const apresVidageCourant = useRef(apresVidage);
  apresVidageCourant.current = apresVidage;
  const rafraichirCourant = useRef(rafraichir);
  rafraichirCourant.current = rafraichir;
  const vidageEnCours = useRef(false);
  // Demande reçue pendant un vidage (réseau revenu pendant un essai qui
  // n'a pas encore échoué) : un nouveau vidage suit la fin de celui-ci,
  // sans attendre l'essai périodique.
  const relancerApres = useRef(false);
  const lancerVidageCourant = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!brouillon) {
      return;
    }
    const actualiser = (): void => {
      setAttente(brouillon.attente);
      setRefus(brouillon.refus);
      setConflits(brouillon.conflits);
    };
    actualiser();
    return brouillon.abonner(actualiser);
  }, [brouillon]);

  const lancerVidage = useCallback(() => {
    if (brouillon && vidageEnCours.current) {
      relancerApres.current = true;
      return;
    }
    if (
      !brouillon ||
      brouillon.nombreEnAttente === 0 ||
      brouillon.refus ||
      brouillon.conflits.length > 0
    ) {
      return;
    }
    vidageEnCours.current = true;
    setEnvoiEnCours(true);
    setToutEnvoye(false);
    void (async () => {
      try {
        if (!(await rafraichirCourant.current())) {
          return;
        }
        const issue = await viderFile(brouillon, envoyerEtape, envoyerPhoto);
        if (issue === "vide") {
          setToutEnvoye(true);
          apresVidageCourant.current();
        }
      } finally {
        vidageEnCours.current = false;
        setEnvoiEnCours(false);
        if (relancerApres.current) {
          relancerApres.current = false;
          lancerVidageCourant.current();
        }
      }
    })();
  }, [brouillon]);
  lancerVidageCourant.current = lancerVidage;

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
    etat: { enAttente: attente.etapes + attente.photos, attente, envoiEnCours, toutEnvoye, refus, conflits },
    lancerVidage,
    reessayer
  };
}
