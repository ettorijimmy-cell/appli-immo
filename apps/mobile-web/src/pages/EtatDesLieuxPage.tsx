import { formaterDateCourteFr, phaseSigneeNumeriquement, phasesDepuisEtatDesLieux } from "core";
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { getAppartement, getBail, type Appartement, type Bail } from "../api/patrimoine";
import {
  createEtatDesLieux,
  getCatalogueInventaire,
  getEtatDesLieuxParBail,
  type ElementInventaireMeuble,
  type EtatDesLieuxComplet,
  type PhaseEtatDesLieux
} from "../api/etats-des-lieux";
import { TOKEN_STORAGE_KEY } from "../auth/auth-events";
import { utilisateurDepuisJeton } from "../auth/jeton";
import { BrouillonLocal } from "../brouillon/brouillon-local";
import { demanderStockagePersistant } from "../brouillon/espace-stockage";
import { stockageIndexedDb } from "../brouillon/stockage-indexeddb";
import { EtatDesLieuxStepper } from "../etat-des-lieux/EtatDesLieuxStepper";
import { RemiseEtatDesLieuxPanel } from "../etat-des-lieux/RemiseEtatDesLieuxPanel";
import { ApiError } from "../lib/authenticated-fetch";

function BoutonsRemise({
  etatDesLieux,
  onOuvrir
}: {
  etatDesLieux: EtatDesLieuxComplet;
  onOuvrir: (phase: PhaseEtatDesLieux) => void;
}): React.JSX.Element | null {
  // Famille B : on n'envoie que le PDF d'une phase signée numériquement.
  const signees = phasesDepuisEtatDesLieux(etatDesLieux);
  const phases: { phase: PhaseEtatDesLieux; libelle: string }[] = [
    ...(phaseSigneeNumeriquement(signees, "entree") ? [{ phase: "entree" as const, libelle: "d'entrée" }] : []),
    ...(phaseSigneeNumeriquement(signees, "sortie") ? [{ phase: "sortie" as const, libelle: "de sortie" }] : [])
  ];
  if (phases.length === 0) {
    return null;
  }
  return (
    <div className="mx-auto max-w-md space-y-2 px-4 pt-4">
      {phases.map(({ phase, libelle }) => (
        <button
          key={phase}
          type="button"
          onClick={() => onOuvrir(phase)}
          className="w-full rounded-md border border-indigo-700 py-3 text-base font-medium text-indigo-700"
        >
          Envoyer l'état des lieux {libelle}
        </button>
      ))}
    </div>
  );
}

// Entrée établie et signée sur papier (2026-11-06) : rien à signer ni à
// envoyer pour l'entrée sur le téléphone, la sortie se fait normalement.
function ExplicationEntreePapier({ etatDesLieux }: { etatDesLieux: EtatDesLieuxComplet }): React.JSX.Element | null {
  const papier = etatDesLieux.entreePapier ?? null;
  if (!papier) {
    return null;
  }
  return (
    <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-left text-sm text-emerald-900">
      <p className="font-medium">
        Entrée signée sur papier le {formaterDateCourteFr(papier.dateSignature)} à {papier.lieu}
      </p>
      <p className="mt-1">
        L'original est conservé par le bailleur : l'entrée ne se signe pas et ne s'envoie pas ici. La sortie se fait
        normalement sur le téléphone ; le scan de l'entrée sera joint à l'envoi de la sortie.
      </p>
    </div>
  );
}

// Résout bail + appartement + état des lieux existant (ou propose sa
// création, bloquée côté backend si la composition de l'appartement est
// incomplète — validerCompletudeEtatDesLieux) avant de lancer le
// parcours pas-à-pas.
export function EtatDesLieuxPage(): React.JSX.Element {
  const { bailId } = useParams<{ bailId: string }>();
  const navigate = useNavigate();

  const [bail, setBail] = useState<Bail | null>(null);
  const [appartement, setAppartement] = useState<Appartement | null>(null);
  const [etatDesLieux, setEtatDesLieux] = useState<EtatDesLieuxComplet | null>(null);
  const [catalogue, setCatalogue] = useState<ElementInventaireMeuble[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [confirmationCreation, setConfirmationCreation] = useState(false);
  const [termine, setTermine] = useState(false);
  const [phaseRemise, setPhaseRemise] = useState<PhaseEtatDesLieux | null>(null);

  const charger = useCallback(async () => {
    if (!bailId) {
      return null;
    }
    const bailData = await getBail(bailId);
    const appartementData = await getAppartement(bailData.appartementId);
    const edl = await getEtatDesLieuxParBail(bailId);
    setBail(bailData);
    setAppartement(appartementData);
    setEtatDesLieux(edl);
    if (edl && bailData.typeBail === "meuble") {
      setCatalogue(await getCatalogueInventaire());
    }
    return edl;
  }, [bailId]);

  useEffect(() => {
    setIsLoading(true);
    charger()
      .catch(() => setError("Impossible de charger l'état des lieux"))
      .finally(() => setIsLoading(false));
  }, [charger]);

  // Brouillon local de cet état des lieux pour le compte connecté, ouvert
  // avant de monter le parcours (qui reprend à l'étape et avec la saisie
  // gardées dans le téléphone).
  const etatDesLieuxId = etatDesLieux?.id ?? null;
  const [brouillonOuvert, setBrouillonOuvert] = useState<{
    etatDesLieuxId: string;
    brouillon: BrouillonLocal | null;
  } | null>(null);
  useEffect(() => {
    if (!etatDesLieuxId || !bailId) {
      return;
    }
    let abandonne = false;
    void ouvrirBrouillonLocal(etatDesLieuxId, bailId).then((brouillon) => {
      if (!abandonne) {
        setBrouillonOuvert({ etatDesLieuxId, brouillon });
      }
    });
    return () => {
      abandonne = true;
    };
  }, [etatDesLieuxId, bailId]);

  async function handleCreer(): Promise<void> {
    if (!bailId) {
      return;
    }
    setError(null);
    setIsCreating(true);
    try {
      await createEtatDesLieux(bailId);
      await charger();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Impossible de créer l'état des lieux");
    } finally {
      setIsCreating(false);
    }
  }

  // Le panneau de remise n'a pas besoin de ce rechargement : son échec
  // éventuel ne doit jamais masquer une signature déjà acquise.
  function handleTermine(phase: PhaseEtatDesLieux): void {
    setTermine(true);
    setPhaseRemise(phase);
    charger().catch(() => undefined);
  }

  if (isLoading) {
    return <p className="p-4 text-sm text-slate-500">Chargement…</p>;
  }

  if (error) {
    return (
      <div className="mx-auto max-w-md p-4">
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
        <button
          type="button"
          onClick={() => navigate("/")}
          className="mt-4 text-sm text-indigo-700 underline underline-offset-2"
        >
          Retour à la liste
        </button>
      </div>
    );
  }

  if (!bail || !appartement) {
    return <p className="p-4 text-sm text-red-600">Bail introuvable.</p>;
  }

  if (!etatDesLieux) {
    // Confirmation avant création (décision du 2026-11-05) : jamais d'état
    // des lieux créé d'un seul toucher, sans voir pour quel logement.
    if (confirmationCreation) {
      return (
        <div className="mx-auto max-w-md space-y-4 p-4 text-center">
          <p className="text-base font-medium text-slate-800">Démarrer l'état des lieux ?</p>
          <p className="text-base text-slate-700">
            Logement n° {appartement.numero}, bail du {formaterDateCourteFr(bail.dateDebut)}.
          </p>
          <p className="text-sm text-slate-500">
            Un seul état des lieux couvre l'entrée et la sortie de ce bail.
          </p>
          <button
            type="button"
            onClick={() => void handleCreer()}
            disabled={isCreating}
            className="w-full rounded-md bg-indigo-700 py-3 text-base font-medium text-white disabled:opacity-50"
          >
            {isCreating ? "Création…" : "Confirmer et démarrer"}
          </button>
          <button
            type="button"
            onClick={() => setConfirmationCreation(false)}
            disabled={isCreating}
            className="w-full rounded-md border border-slate-300 py-3 text-base font-medium text-slate-700 disabled:opacity-50"
          >
            Annuler
          </button>
        </div>
      );
    }
    return (
      <div className="mx-auto max-w-md space-y-4 p-4 text-center">
        <p className="text-base text-slate-700">Aucun état des lieux pour ce bail.</p>
        <button
          type="button"
          onClick={() => setConfirmationCreation(true)}
          className="w-full rounded-md bg-indigo-700 py-3 text-base font-medium text-white"
        >
          Démarrer l'état des lieux
        </button>
        <button
          type="button"
          onClick={() => navigate("/")}
          className="text-sm text-slate-500 underline underline-offset-2"
        >
          Retour à la liste
        </button>
      </div>
    );
  }

  const panneauRemise = phaseRemise ? (
    <RemiseEtatDesLieuxPanel
      key={phaseRemise}
      etatDesLieuxId={etatDesLieux.id}
      phase={phaseRemise}
      scanEntreeJoint={phaseRemise === "sortie" && (etatDesLieux.entreePapier ?? null) !== null}
      onRetour={() => setPhaseRemise(null)}
    />
  ) : null;

  if (etatDesLieux.statut === "complet" || termine) {
    if (panneauRemise) {
      return panneauRemise;
    }
    return (
      <div className="mx-auto max-w-md space-y-4 p-4 text-center">
        <p className="text-base text-slate-700">
          {termine ? "Visite enregistrée." : "Cet état des lieux est déjà complet (entrée et sortie renseignées)."}
        </p>
        <ExplicationEntreePapier etatDesLieux={etatDesLieux} />
        <BoutonsRemise etatDesLieux={etatDesLieux} onOuvrir={setPhaseRemise} />
        <p className="text-sm text-slate-500">
          Les corrections se font depuis l'application desktop, vue de relecture.
        </p>
        <button
          type="button"
          onClick={() => navigate("/")}
          className="w-full rounded-md bg-indigo-700 py-3 text-base font-medium text-white"
        >
          Retour à la liste
        </button>
      </div>
    );
  }

  if (brouillonOuvert?.etatDesLieuxId !== etatDesLieux.id) {
    return <p className="p-4 text-sm text-slate-500">Chargement…</p>;
  }

  // Le parcours reste monté pendant la remise : y revenir ne perd ni l'étape
  // en cours ni la saisie non validée.
  return (
    <>
      {panneauRemise}
      <div hidden={panneauRemise !== null}>
        <div className="mx-auto max-w-md px-4 pt-4 empty:hidden">
          <ExplicationEntreePapier etatDesLieux={etatDesLieux} />
        </div>
        <BoutonsRemise etatDesLieux={etatDesLieux} onOuvrir={setPhaseRemise} />
        <EtatDesLieuxStepper
          etatDesLieux={etatDesLieux}
          appartement={appartement}
          typeBail={bail.typeBail}
          catalogue={catalogue}
          onSubmitted={charger}
          onTermine={handleTermine}
          brouillon={brouillonOuvert.brouillon}
        />
      </div>
    </>
  );
}

// null sans compte identifiable dans le jeton, ou si le téléphone ne permet
// pas de stocker (IndexedDB indisponible) : le parcours marche alors comme
// avant, sans brouillon.
async function ouvrirBrouillonLocal(etatDesLieuxId: string, bailId: string): Promise<BrouillonLocal | null> {
  const utilisateurId = utilisateurDepuisJeton(localStorage.getItem(TOKEN_STORAGE_KEY));
  if (!utilisateurId) {
    return null;
  }
  // Décision 11 : demander au navigateur de ne pas effacer de lui-même les
  // saisies et photos gardées sur le téléphone.
  demanderStockagePersistant();
  try {
    return await BrouillonLocal.ouvrir(stockageIndexedDb, { utilisateurId, etatDesLieuxId, bailId });
  } catch {
    return null;
  }
}
