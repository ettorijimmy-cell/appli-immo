import { phaseSigneeNumeriquement, phasesDepuisEtatDesLieux } from "core";
import { Fragment, useEffect, useRef, useState } from "react";
import type { Appartement } from "../api/patrimoine";
import {
  signerEntree,
  signerSortie,
  cheminEtape,
  envoyerEtape,
  type SegmentEtape,
  type ElementInventaireMeuble,
  type EtatDesLieuxComplet
} from "../api/etats-des-lieux";
import { debutDeLecture, type BrouillonLocal } from "../brouillon/brouillon-local";
import { empreinteEtape } from "../brouillon/empreinte-etape";
import { classerEchec } from "../brouillon/file-envoi";
import type { PersistanceEtape } from "../brouillon/use-etat-persistant";
import { useFileEnvoi } from "../brouillon/use-file-envoi";
import { ApiError } from "../lib/authenticated-fetch";
import { BandeauEnvoi, libelleAttente } from "./BandeauEnvoi";
import { ChoixConflits } from "./ChoixConflits";
import { useEnLigne } from "../lib/use-en-ligne";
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

// Observations relues du brouillon (valeur non typée du téléphone).
function observationsDepuis(valeur: unknown): BrouillonObservations | null {
  if (typeof valeur !== "object" || valeur === null) {
    return null;
  }
  const { observationsBailleur, reservesLocataire } = valeur as Record<string, unknown>;
  return typeof observationsBailleur === "string" && typeof reservesLocataire === "string"
    ? { observationsBailleur, reservesLocataire }
    : null;
}

// Une entrée établie sur papier ne se signe jamais sur le téléphone : le
// parcours va toujours à la sortie, même si le statut n'était pas encore
// à jour.
function modeDe(etatDesLieux: EtatDesLieuxComplet): "entree" | "sortie" {
  return etatDesLieux.statut === "entree_terminee" || (etatDesLieux.entreePapier ?? null) !== null ? "sortie" : "entree";
}

// Le vrai outil de capture (parcours pas-à-pas, décisions actées) :
// - une étape à la fois, jamais un long formulaire qui scrolle
// - indicateur de progression global ("Entrée 1/N")
// - résilience réseau : soumission indépendante à chaque "Suivant". Sans
//   brouillon, bloque avec "Réessayer" en cas d'échec. Avec un brouillon,
//   une étape qui ne peut pas partir faute de réseau est gardée dans le
//   téléphone (file d'envoi) et le parcours avance ; le bandeau dit
//   toujours ce qui attend, et la signature reste impossible tant que
//   tout n'est pas parti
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
  brouillon,
  donneesFraiches = true,
  lectureCommenceeLe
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
  // Faux : etatDesLieux vient de la copie gardée sur le téléphone (ouvert
  // sans réseau), pas d'une lecture du serveur. Jamais de rapprochement ni
  // de signature sur ces données.
  donneesFraiches?: boolean;
  // Début de la lecture de etatDesLieux (BrouillonLocal.rapprocher).
  lectureCommenceeLe?: Date | undefined;
}): React.JSX.Element {
  const etapes = construireEtapes(appartement, typeBail);
  const mode = modeDe(etatDesLieux);
  const enLigne = useEnLigne();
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

  // Vrai si la dernière soumission a été gardée dans le téléphone au lieu
  // d'être acceptée par le serveur (voir soumettre).
  const miseEnFileRef = useRef(false);
  // Vrai si la dernière soumission a été arrêtée par un conflit.
  const conflitRef = useRef(false);
  // Change quand une saisie est abandonnée au profit de la version du
  // serveur : l'écran de l'étape repart alors des données du serveur.
  const [generationEcran, setGenerationEcran] = useState(0);

  // Empreinte des données du serveur pour chaque étape de saisie
  // (décision 13 : conflits détectés sur le téléphone).
  function empreintesServeur(d: EtatDesLieuxComplet): Map<string, { empreinte: string; titre: string }> {
    return new Map(
      etapes
        .filter((e) => e.type !== "recap" && e.type !== "signature")
        .map((e) => [cleEtape(e), { empreinte: empreinteEtape(d, e), titre: e.titre }])
    );
  }

  // Données fraîches du serveur : affichées, et rapprochées du brouillon
  // (saisies acceptées oubliées, conflits relevés).
  // debutLecture : pris avant la lecture, pour ne pas juger une étape
  // acceptée pendant celle-ci (BrouillonLocal.rapprocher).
  function appliquerDonneesServeur(fraiches: EtatDesLieuxComplet, debutLecture: Date): void {
    setDonnees(fraiches);
    brouillon?.rapprocher(empreintesServeur(fraiches), modeDe(fraiches), debutLecture);
  }

  const { etat: etatFile, lancerVidage, reessayer } = useFileEnvoi(
    brouillon,
    async () => {
      try {
        const debutLecture = debutDeLecture();
        const fraiches = await onSubmitted();
        if (fraiches) {
          appliquerDonneesServeur(fraiches, debutLecture);
        }
        return true;
      } catch {
        return false;
      }
    },
    () => {
      // Tout est parti : les données du serveur remplacent celles affichées
      // (un échec de rechargement n'a pas d'importance, la saisie est sûre).
      const debutLecture = debutDeLecture();
      void onSubmitted()
        .then((fraiches) => {
          if (fraiches) {
            appliquerDonneesServeur(fraiches, debutLecture);
          }
        })
        .catch(() => undefined);
    }
  );

  // Données lues sur le serveur par la page (ouverture, retour du réseau
  // après une ouverture depuis la copie du téléphone) : affichées et
  // rapprochées. Jamais avec la copie : elle peut être plus ancienne que
  // ce que le serveur a déjà accepté.
  useEffect(() => {
    if (!donneesFraiches) {
      return;
    }
    setDonnees(etatDesLieux);
    // Cet effet peut s'exécuter APRÈS l'acceptation d'un envoi lancé
    // pendant la lecture (constaté sous WebKit) : l'heure de début de
    // lecture évite d'oublier la saisie acceptée sur ces données.
    brouillon?.rapprocher(empreintesServeur(etatDesLieux), modeDe(etatDesLieux), lectureCommenceeLe);
  }, [brouillon, etatDesLieux, donneesFraiches, lectureCommenceeLe]);

  useEffect(() => {
    setEtapeEstPrete(true);
  }, [index]);

  // Empreinte des données du serveur affichées par l'écran de l'étape,
  // prise quand il est monté (il ne relit pas les données ensuite) : c'est
  // la base de la saisie qu'on y fait, même si les données sont relues
  // entre-temps.
  const ecranRef = useRef<{ cle: string; generation: number; base: string } | null>(null);

  const etape = etapes[index];
  if (!etape) {
    return <p className="p-4 text-sm text-red-600">Erreur : étape introuvable.</p>;
  }
  if (ecranRef.current?.cle !== cleEtape(etape) || ecranRef.current.generation !== generationEcran) {
    ecranRef.current = { cle: cleEtape(etape), generation: generationEcran, base: empreinteEtape(donnees, etape) };
  }
  const baseEcran = ecranRef.current.base;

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

  // Envoi d'une étape de saisie. Avec un brouillon, l'étape est gardée
  // dans le téléphone (file d'envoi) au lieu d'être perdue :
  // - sans réseau, ou si l'envoi échoue faute de réseau (délai dépassé,
  //   serveur injoignable ou en panne) ;
  // - si d'autres étapes attendent déjà : elle part derrière elles, pour
  //   que le serveur reçoive les étapes dans l'ordre du parcours.
  // Un refus du serveur (validation…) reste affiché sur l'étape, comme
  // avant : la rejouer telle quelle ne servirait à rien.
  async function soumettre(segment: SegmentEtape, corps: unknown): Promise<void> {
    const etapeCourante = etape as Etape;
    const chemin = cheminEtape(donnees.id, segment);
    const envoi = {
      cleEtape: cleEtape(etapeCourante),
      titre: etapeCourante.titre,
      ordre: index,
      chemin,
      corps,
      base: baseEcran
    };
    // Données relues depuis l'affichage de l'étape et modifiées ailleurs :
    // rien ne part, le choix est demandé (décision 13).
    if (brouillon?.verifierAvantEnvoi(envoi.cleEtape, envoi.titre, baseEcran, empreinteEtape(donnees, etapeCourante))) {
      conflitRef.current = true;
      return;
    }
    if (brouillon && (brouillon.nombreEnAttente > 0 || navigator.onLine === false)) {
      brouillon.mettreEnFile(envoi);
      miseEnFileRef.current = true;
      lancerVidage();
      return;
    }
    try {
      await envoyerEtape(chemin, corps);
    } catch (err) {
      if (brouillon && classerEchec(err) === "reseau") {
        brouillon.mettreEnFile(envoi);
        miseEnFileRef.current = true;
        return;
      }
      throw err;
    }
  }

  // Données du serveur après une étape acceptée. Avec un brouillon, une
  // panne réseau au rechargement n'empêche pas d'avancer : la saisie est
  // déjà sur le serveur et reste restituée par le brouillon tant que les
  // données n'ont pas été relues.
  async function recharger(): Promise<void> {
    try {
      const debutLecture = debutDeLecture();
      const fraiches = await onSubmitted();
      if (fraiches) {
        appliquerDonneesServeur(fraiches, debutLecture);
      }
    } catch (err) {
      if (!brouillon || classerEchec(err) !== "reseau") {
        throw err;
      }
    }
  }

  // Signature acquise : elle n'est possible que tout envoyé et sans
  // conflit, il ne reste que des saisies acceptées (dont les observations
  // de la signature) ; le brouillon est effacé (décision 10).
  function terminerBrouillon(): void {
    brouillon?.rapprocher(new Map());
  }

  async function handleSuivant(): Promise<void> {
    setError(null);
    setIsSubmitting(true);
    const cle = cleEtape(etape as Etape);
    miseEnFileRef.current = false;
    conflitRef.current = false;
    try {
      await handleRef.current?.submit();
      if (conflitRef.current) {
        // Conflit relevé : on reste sur l'étape, le choix est affiché.
        return;
      }
      if (miseEnFileRef.current) {
        // Gardée dans le téléphone : la saisie y reste jusqu'à l'envoi,
        // le parcours continue.
        brouillon?.allerA(index + 1);
        setIndex(index + 1);
        return;
      }
      // Le serveur a accepté l'étape : sa saisie ne reste pas dans le
      // téléphone et ne repartira jamais (voir BrouillonLocal.confirmerEtape).
      brouillon?.confirmerEtape(cle);
      if (index === etapes.length - 1) {
        // La signature est acquise : un rechargement en échec ne doit
        // jamais laisser croire le contraire ni la faire rejouer.
        terminerBrouillon();
        onTermine(mode);
        return;
      }
      await recharger();
      brouillon?.allerA(index + 1);
      setIndex(index + 1);
    } catch (err) {
      if (index === etapes.length - 1 && (await signatureDejaAcquise())) {
        brouillon?.confirmerEtape(cle);
        terminerBrouillon();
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
        enregistrer: (etat) => brouillon.enregistrerSaisie(cleEtape(etape), mode, etat, baseEcran)
      }
    : undefined;

  // Une signature ne porte que sur ce que le serveur a reçu : jamais tant
  // qu'une étape attend dans le téléphone ou qu'un conflit attend un choix.
  // Ni sans réseau, ni sur la copie du téléphone (données peut-être plus
  // anciennes que celles du serveur) : on ne signe que ce que le serveur a.
  const signatureSansReseau = etape.type === "signature" && (!enLigne || !donneesFraiches);
  const signatureBloquee =
    etape.type === "signature" && (etatFile.enAttente > 0 || etatFile.conflits.length > 0 || signatureSansReseau);
  // Étape modifiée ailleurs : « Suivant » écraserait la version du serveur
  // sans que l'utilisateur l'ait choisi.
  const etapeEnConflit = etatFile.conflits.some((c) => c.cleEtape === cleEtape(etape));

  function choisirVersionServeur(cle: string): void {
    brouillon?.reprendreVersionServeur(cle);
    // L'écran affiché repart des données du serveur.
    setGenerationEcran((g) => g + 1);
    lancerVidage();
  }

  function choisirMaSaisie(cle: string): void {
    const conflit = etatFile.conflits.find((c) => c.cleEtape === cle);
    if (conflit && ecranRef.current?.cle === cle) {
      // Ce qui est affiché remplacera la version du serveur, même sans
      // saisie gardée (sinon la vérification avant envoi rebouclerait).
      ecranRef.current.base = conflit.empreinteServeur;
    }
    brouillon?.garderMaSaisie(cle);
    lancerVidage();
  }

  async function abandonnerElementRefuse(cleAffichee: string): Promise<void> {
    const cle = brouillon?.refus?.cleEtape;
    await brouillon?.abandonnerElementRefuse();
    if (cle === cleAffichee) {
      setGenerationEcran((g) => g + 1);
    }
    lancerVidage();
  }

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
        <BandeauEnvoi etat={etatFile} onReessayer={reessayer} onAbandonner={() => void abandonnerElementRefuse(cleEtape(etape))} />
        <ChoixConflits conflits={etatFile.conflits} onGarderMaSaisie={choisirMaSaisie} onVersionServeur={choisirVersionServeur} />
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4">
        {pieceTypePourEtape(etape) && (
          <div className="mb-4">
            <PhotoButton
              etatDesLieuxId={donnees.id}
              pieceType={pieceTypePourEtape(etape)!}
              {...(etape.numero !== undefined && { pieceNumero: etape.numero })}
              titre={etape.titre}
              brouillon={brouillon}
              onMiseEnFile={lancerVidage}
            />
          </div>
        )}

        {signatureSansReseau && (
          <p role="status" className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            Signature impossible sans réseau : le document signé doit être établi avec les données du serveur. La
            saisie est gardée sur ce téléphone ; signez au retour du réseau.
          </p>
        )}

        {signatureBloquee && !signatureSansReseau && (
          <p role="status" className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            Signature impossible tant que des étapes attendent d'être envoyées
            {etatFile.enAttente > 0 ? ` (${libelleAttente(etatFile.attente)})` : ""}
            {etatFile.conflits.length > 0 ? " ou qu'une étape modifiée ailleurs attend votre choix" : ""}. Le document
            signé doit contenir toute la saisie : attendez « Tout est envoyé ».
          </p>
        )}

        {etape.type === "signature" && mode === "entree" && (
          <ChampsEntreeVidesAvertissement donnees={donnees} appartement={appartement} />
        )}

        <Fragment key={generationEcran}>
          {renderEtape(etape, donnees, mode, catalogue, handleRef, setEtapeEstPrete, brouillonObservations, persistance, soumettre)}
        </Fragment>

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
          disabled={isSubmitting || !etapeEstPrete || signatureBloquee || etapeEnConflit}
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
  persistance: PersistanceEtape | undefined,
  soumettre: (segment: SegmentEtape, corps: unknown) => Promise<void>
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
          onSubmit={(payload) => soumettre("piece-entree", payload)}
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
          onSubmit={(payload) => soumettre("piece-sejour", payload)}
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
          onSubmit={(payload) => soumettre("piece-cuisine", payload)}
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
            soumettre("piece-chambre", { numero: etape.numero, ...payload })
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
            soumettre("piece-salle-de-bain", { numero: etape.numero, ...payload })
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
          onSubmit={(payload) => soumettre("piece-wc", { numero: etape.numero, ...payload })}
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
            soumettre("piece-autre", { numero: etape.numero, ...payload })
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
          onSubmit={(payload) => soumettre("compteurs", payload)}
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
          onSubmit={(lignes) => soumettre("cles", { lignes, idsASupprimer: [] })}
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
          onSubmit={(lignes) => soumettre("equipements-divers", { lignes, idsASupprimer: [] })}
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
          onSubmit={(lignes) => soumettre("inventaire", { lignes, elementsASupprimer: [] })}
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
          // Observations et réserves gardées dans le téléphone (brouillon)
          // jusqu'à la signature : un rechargement (appareil photo sur
          // iPhone) ne les perd pas.
          brouillonObservations={observationsDepuis(persistance?.etatInitial) ?? brouillonObservations.current}
          onBrouillonObservationsChange={(observations) => {
            brouillonObservations.current = observations;
            persistance?.enregistrer(observations);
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
