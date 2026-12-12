import { phaseSigneeNumeriquement, phasesDepuisEtatDesLieux } from "core";
import { useEffect, useRef, useState } from "react";
import type { Appartement } from "../api/patrimoine";
import {
  signerEntree,
  signerSortie,
  submitCles,
  submitCompteurs,
  submitEquipementsDivers,
  submitInventaire,
  submitPieceAutre,
  submitPieceChambre,
  submitPieceCuisine,
  submitPieceEntree,
  submitPieceSalleDeBain,
  submitPieceSejour,
  submitPieceWc,
  type ElementInventaireMeuble,
  type EtatDesLieuxComplet
} from "../api/etats-des-lieux";
import type { BrouillonLocal } from "../brouillon/brouillon-local";
import type { PersistanceEtape } from "../brouillon/use-etat-persistant";
import { ApiError } from "../lib/authenticated-fetch";
import { ChampsEntreeVidesAvertissement } from "./ChampsEntreeVidesAvertissement";
import { ClesStepScreen } from "./ClesStepScreen";
import { CompteursStepScreen } from "./CompteursStepScreen";
import type { EtapeHandle } from "./etape-handle";
import { EquipementsDiversStepScreen } from "./EquipementsDiversStepScreen";
import { InventaireStepScreen } from "./InventaireStepScreen";
import { PhotoButton } from "./PhotoButton";
import {
  ELEMENTS_AUTRE,
  ELEMENTS_CHAMBRE,
  ELEMENTS_CUISINE,
  ELEMENTS_ENTREE,
  ELEMENTS_SALLE_DE_BAIN,
  ELEMENTS_SEJOUR,
  ELEMENTS_WC
} from "./pieces-config";
import { PieceStepScreen } from "./PieceStepScreen";
import { RecapStepScreen } from "./RecapStepScreen";
import { SignatureStepScreen, type BrouillonObservations } from "./SignatureStepScreen";
import { construireEtapes, pieceTypePourEtape, type Etape } from "./stepper-config";

// Même clé que celle qui monte l'écran de l'étape : une chambre, une salle
// de bain… a sa propre saisie dans le brouillon.
function cleEtape(etape: Etape): string {
  return `${etape.type}-${etape.numero ?? ""}`;
}

// Le vrai outil de capture (parcours pas-à-pas, décisions actées) :
// - une étape à la fois, jamais un long formulaire qui scrolle
// - indicateur de progression global ("Entrée 1/N")
// - résilience réseau : soumission indépendante à chaque "Suivant",
//   bloque avec "Réessayer" en cas d'échec, jamais d'avancée silencieuse
//   sur un état non confirmé enregistré côté serveur
// - brouillon local (chantier hors connexion, 2026-12-12) : la saisie de
//   chaque étape est gardée dans le téléphone jusqu'à ce que le serveur
//   l'accepte, et le parcours reprend à l'étape en cours après une
//   fermeture ou un rechargement
export function EtatDesLieuxStepper({
  etatDesLieux,
  appartement,
  typeBail,
  catalogue,
  onSubmitted,
  onTermine,
  brouillon
}: {
  etatDesLieux: EtatDesLieuxComplet;
  appartement: Appartement;
  typeBail: "vide" | "meuble";
  catalogue: ElementInventaireMeuble[];
  onSubmitted: () => Promise<EtatDesLieuxComplet | null>;
  onTermine: (phase: "entree" | "sortie") => void;
  // Brouillon local (chantier hors connexion) : null sans compte
  // identifiable ou sans stockage disponible, le parcours marche alors
  // exactement comme avant.
  brouillon: BrouillonLocal | null;
}): React.JSX.Element {
  const etapes = construireEtapes(appartement, typeBail);
  // Une entrée établie sur papier ne se signe jamais sur le téléphone : le
  // parcours va toujours à la sortie, même si le statut n'était pas encore
  // à jour.
  const mode: "entree" | "sortie" =
    etatDesLieux.statut === "entree_terminee" || (etatDesLieux.entreePapier ?? null) !== null ? "sortie" : "entree";
  // Reprise après fermeture : l'étape où l'on était, si une saisie restait
  // à envoyer ; sinon le début, comme avant.
  const [index, setIndex] = useState(() => brouillon?.indexDeReprise(etapes.length) ?? 0);
  const [donnees, setDonnees] = useState(etatDesLieux);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Seule l'étape signature se signale "non prête" (tant que toutes les
  // cartes ne sont pas complètes) — valeur par défaut true pour toutes
  // les autres étapes, jamais bloquantes. Remise à true à chaque
  // changement d'étape : une signature inachevée ne doit jamais geler le
  // bouton d'une étape précédente/suivante sans rapport.
  const [etapeEstPrete, setEtapeEstPrete] = useState(true);
  const handleRef = useRef<EtapeHandle>(null);
  const brouillonObservations = useRef<BrouillonObservations>({ observationsBailleur: "", reservesLocataire: "" });

  useEffect(() => {
    setEtapeEstPrete(true);
  }, [index]);

  const etape = etapes[index];
  if (!etape) {
    return <p className="p-4 text-sm text-red-600">Erreur : étape introuvable.</p>;
  }

  // Réponse de signature perdue en route : la signature a pu être enregistrée.
  // « Réessayer » reçoit alors un 409, qui n'est pas un échec.
  async function signatureDejaAcquise(): Promise<boolean> {
    try {
      const fraiches = await onSubmitted();
      // Famille B : c'est la signature numérique de cette phase qui doit
      // être acquise, pas une entrée établie entre-temps sur papier.
      return fraiches ? phaseSigneeNumeriquement(phasesDepuisEtatDesLieux(fraiches), mode) : false;
    } catch {
      return false;
    }
  }

  async function handleSuivant(): Promise<void> {
    setError(null);
    setIsSubmitting(true);
    const cle = cleEtape(etape as Etape);
    const saisieEnvoyee = brouillon?.instantane(cle);
    try {
      await handleRef.current?.submit();
      // Le serveur a accepté l'étape : sa saisie n'a plus à rester dans le
      // téléphone (sauf si elle a changé pendant l'envoi).
      brouillon?.confirmerEtape(cle, saisieEnvoyee);
      if (index === etapes.length - 1) {
        // La signature est acquise : un rechargement en échec ne doit
        // jamais laisser croire le contraire ni la faire rejouer.
        onTermine(mode);
        return;
      }
      const fraiches = await onSubmitted();
      if (fraiches) {
        setDonnees(fraiches);
      }
      brouillon?.allerA(index + 1);
      setIndex(index + 1);
    } catch (err) {
      if (index === etapes.length - 1 && (await signatureDejaAcquise())) {
        onTermine(mode);
        return;
      }
      setError(err instanceof ApiError ? err.message : "Envoi impossible — vérifiez votre connexion");
    } finally {
      setIsSubmitting(false);
    }
  }

  function handlePrecedent(): void {
    setError(null);
    const precedent = Math.max(0, index - 1);
    brouillon?.allerA(precedent);
    setIndex(precedent);
  }

  // Saisie gardée dans le téléphone pour cette étape et cette phase, et
  // enregistrement de chaque changement. Sans brouillon (aucun compte
  // identifiable), les écrans fonctionnent comme avant.
  const persistance: PersistanceEtape | undefined = brouillon
    ? {
        etatInitial: brouillon.saisie(cleEtape(etape), mode),
        enregistrer: (etat) => brouillon.enregistrerSaisie(cleEtape(etape), mode, etat)
      }
    : undefined;

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col">
      <div className="sticky top-0 z-10 border-b border-slate-200 bg-white px-4 py-3">
        <div className="flex items-center justify-between">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
            {etape.titre} {index + 1}/{etapes.length}
          </p>
          {donnees.entreeSigneeParTous && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">
              {donnees.entreePapier ? "Entrée signée sur papier" : "Entrée signée"}
            </span>
          )}
        </div>
        <div className="mt-1 h-1.5 w-full rounded-full bg-slate-100">
          <div
            className="h-1.5 rounded-full bg-indigo-700 transition-all"
            style={{ width: `${((index + 1) / etapes.length) * 100}%` }}
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4">
        {pieceTypePourEtape(etape) && (
          <div className="mb-4">
            <PhotoButton
              etatDesLieuxId={donnees.id}
              pieceType={pieceTypePourEtape(etape)!}
              {...(etape.numero !== undefined && { pieceNumero: etape.numero })}
            />
          </div>
        )}

        {etape.type === "signature" && mode === "entree" && (
          <ChampsEntreeVidesAvertissement donnees={donnees} appartement={appartement} />
        )}

        {renderEtape(etape, donnees, mode, catalogue, handleRef, setEtapeEstPrete, brouillonObservations, persistance)}

        {error && (
          <div className="mt-4 rounded-md border border-red-200 bg-red-50 p-3">
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          </div>
        )}
      </div>

      <div className="sticky bottom-0 flex gap-3 border-t border-slate-200 bg-white px-4 py-3">
        <button
          type="button"
          onClick={handlePrecedent}
          disabled={index === 0 || isSubmitting}
          className="flex-1 rounded-md border border-slate-300 py-3 text-base font-medium text-slate-700 disabled:opacity-40"
        >
          Précédent
        </button>
        <button
          type="button"
          onClick={() => void handleSuivant()}
          disabled={isSubmitting || !etapeEstPrete}
          className="flex-1 rounded-md bg-indigo-700 py-3 text-base font-medium text-white disabled:opacity-50"
        >
          {isSubmitting ? "Envoi…" : error ? "Réessayer" : index === etapes.length - 1 ? "Terminer" : "Suivant"}
        </button>
      </div>
    </div>
  );
}

function renderEtape(
  etape: Etape,
  donnees: EtatDesLieuxComplet,
  mode: "entree" | "sortie",
  catalogue: ElementInventaireMeuble[],
  ref: React.RefObject<EtapeHandle>,
  onEtapeEstPreteChange: (pret: boolean) => void,
  brouillonObservations: React.MutableRefObject<BrouillonObservations>,
  persistance: PersistanceEtape | undefined
): React.JSX.Element {
  const key = cleEtape(etape);

  switch (etape.type) {
    case "piece-entree":
      return (
        <PieceStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          elements={ELEMENTS_ENTREE}
          row={donnees.entree}
          mode={mode}
          onSubmit={(payload) => submitPieceEntree(donnees.id, payload).then(() => undefined)}
        />
      );
    case "piece-sejour":
      return (
        <PieceStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          elements={ELEMENTS_SEJOUR}
          row={donnees.sejour}
          mode={mode}
          onSubmit={(payload) => submitPieceSejour(donnees.id, payload).then(() => undefined)}
        />
      );
    case "piece-cuisine":
      return (
        <PieceStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          elements={ELEMENTS_CUISINE}
          row={donnees.cuisine}
          mode={mode}
          onSubmit={(payload) => submitPieceCuisine(donnees.id, payload).then(() => undefined)}
        />
      );
    case "piece-chambre": {
      const row = donnees.chambres.find((r) => r.numero === etape.numero) ?? null;
      return (
        <PieceStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          elements={ELEMENTS_CHAMBRE}
          row={row}
          mode={mode}
          ajoutableApresEntree
          onSubmit={(payload) =>
            submitPieceChambre(donnees.id, { numero: etape.numero, ...payload }).then(() => undefined)
          }
        />
      );
    }
    case "piece-salle-de-bain": {
      const row = donnees.sallesDeBain.find((r) => r.numero === etape.numero) ?? null;
      return (
        <PieceStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          elements={ELEMENTS_SALLE_DE_BAIN}
          row={row}
          mode={mode}
          ajoutableApresEntree
          onSubmit={(payload) =>
            submitPieceSalleDeBain(donnees.id, { numero: etape.numero, ...payload }).then(() => undefined)
          }
        />
      );
    }
    case "piece-wc": {
      const row = donnees.wc.find((r) => r.numero === etape.numero) ?? null;
      return (
        <PieceStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          elements={ELEMENTS_WC}
          row={row}
          mode={mode}
          ajoutableApresEntree
          onSubmit={(payload) => submitPieceWc(donnees.id, { numero: etape.numero, ...payload }).then(() => undefined)}
        />
      );
    }
    case "piece-autre": {
      const row = donnees.autres.find((r) => r.numero === etape.numero) ?? null;
      return (
        <PieceStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          elements={ELEMENTS_AUTRE}
          row={row}
          mode={mode}
          libelleFixe={etape.titre}
          ajoutableApresEntree
          onSubmit={(payload) =>
            submitPieceAutre(donnees.id, { numero: etape.numero, ...payload }).then(() => undefined)
          }
        />
      );
    }
    case "compteurs":
      return (
        <CompteursStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          compteurs={donnees.compteurs}
          mode={mode}
          onSubmit={(payload) => submitCompteurs(donnees.id, payload).then(() => undefined)}
        />
      );
    case "cles":
      return (
        <ClesStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          lignes={donnees.cles}
          mode={mode}
          entreeSignee={donnees.entreeSigneeParTous}
          sortieSignee={donnees.sortieSigneeParTous}
          onSubmit={(lignes) => submitCles(donnees.id, lignes).then(() => undefined)}
        />
      );
    case "equipements-divers":
      return (
        <EquipementsDiversStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          lignes={donnees.equipementsDivers}
          mode={mode}
          entreeSignee={donnees.entreeSigneeParTous}
          sortieSignee={donnees.sortieSigneeParTous}
          onSubmit={(lignes) => submitEquipementsDivers(donnees.id, lignes).then(() => undefined)}
        />
      );
    case "inventaire":
      return (
        <InventaireStepScreen
          key={key}
          ref={ref}
          persistance={persistance}
          catalogue={catalogue}
          lignes={donnees.inventaire}
          mode={mode}
          entreeSignee={donnees.entreeSigneeParTous}
          sortieSignee={donnees.sortieSigneeParTous}
          onSubmit={(lignes) => submitInventaire(donnees.id, lignes).then(() => undefined)}
        />
      );
    case "recap":
      return <RecapStepScreen key={key} ref={ref} mode={mode} />;
    case "signature":
      return (
        <SignatureStepScreen
          key={key}
          ref={ref}
          etatDesLieuxId={donnees.id}
          mode={mode}
          brouillonObservations={brouillonObservations.current}
          onBrouillonObservationsChange={(brouillon) => {
            brouillonObservations.current = brouillon;
          }}
          onPretChange={onEtapeEstPreteChange}
          onSubmit={(input) =>
            (mode === "entree" ? signerEntree(donnees.id, input) : signerSortie(donnees.id, input)).then(
              () => undefined
            )
          }
        />
      );
  }
}
