import {
  brouillonAbandonnable,
  champModifiable,
  CLASSIFICATION_ETATS_DES_LIEUX,
  CLASSIFICATION_PIECE_AUTRE,
  CLASSIFICATION_PIECE_CHAMBRE,
  CLASSIFICATION_PIECE_CUISINE,
  CLASSIFICATION_PIECE_ENTREE,
  CLASSIFICATION_PIECE_SALLE_DE_BAIN,
  CLASSIFICATION_PIECE_SEJOUR,
  CLASSIFICATION_PIECE_WC,
  phaseSigneeNumeriquement,
  phasesDepuisEtatDesLieux
} from "core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArchiveToggle } from "../components/ArchiveFilter";
import { listDocuments, type DocumentEtatDesLieuxPieceType, type DocumentMetier } from "../documents/api";
import { ApiError } from "../lib/authenticated-fetch";
import { dateOuTiret } from "../lib/dates-affichees";
import type { Bail } from "../locataires/api";
import { listEquipements, type Appartement } from "../patrimoine/api";
import {
  createEtatDesLieux,
  genererDocumentEtatDesLieux,
  getCatalogueInventaire,
  getEtatDesLieuxParBail,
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
  updateEtatDesLieuxHeader,
  type ElementInventaireMeuble,
  type EtatDesLieuxComplet,
  type PieceRow,
  type StatutEtatDesLieux
} from "./api";
import { AbandonBrouillonModal, BrouillonsAbandonnesCard, ConfirmationCreationModal } from "./BrouillonEtatDesLieux";
import { ClesSection } from "./ClesSection";
import { CompteursCard } from "./CompteursCard";
import { DocumentsFigesCard } from "./DocumentsFigesCard";
import { BadgeFigement } from "./BadgeFigement";
import { classeChamp, figementCarte, type Figement } from "./figement-carte";
import { affichagePieceAutre, MENTION_PIECE_AJOUTEE } from "./piece-autre-affichage";
import { EquipementsDiversSection } from "./EquipementsDiversSection";
import { InventaireSection } from "./InventaireSection";
import { photosHorsPiece } from "./photos-hors-piece";
import { MultiPieceSection, PhotosPiece, PieceCard } from "./PieceGrid";
import {
  ELEMENTS_AUTRE,
  ELEMENTS_CHAMBRE,
  ELEMENTS_CUISINE,
  ELEMENTS_ENTREE,
  ELEMENTS_SALLE_DE_BAIN,
  ELEMENTS_SEJOUR,
  ELEMENTS_WC
} from "./pieces-config";
import { EntreePapierSection } from "./EntreePapierCard";
import { SignaturesCard } from "./SignaturesCard";
import { useSignaturesPosees } from "./use-signatures-posees";

// Regroupe les photos par pièce (voir documents/api.ts,
// etatDesLieuxPieceType/Numero) — pièces à instance unique (numero null)
// vs. multi-instances (numero requis, une Map par pièce).
function photosPieceUnique(photos: DocumentMetier[], type: DocumentEtatDesLieuxPieceType): DocumentMetier[] {
  return photos.filter((p) => p.etatDesLieuxPieceType === type && p.etatDesLieuxPieceNumero === null);
}

function photosParNumero(photos: DocumentMetier[], type: DocumentEtatDesLieuxPieceType): Map<number, DocumentMetier[]> {
  const map = new Map<number, DocumentMetier[]>();
  for (const photo of photos) {
    if (photo.etatDesLieuxPieceType === type && photo.etatDesLieuxPieceNumero !== null) {
      const liste = map.get(photo.etatDesLieuxPieceNumero) ?? [];
      liste.push(photo);
      map.set(photo.etatDesLieuxPieceNumero, liste);
    }
  }
  return map;
}

const LABEL_STATUT: Record<StatutEtatDesLieux, string> = {
  non_commence: "Non commencé",
  entree_terminee: "Entrée renseignée",
  complet: "Entrée et sortie renseignées"
};

// Vue de relecture desktop (tableau dense, même pattern que Patrimoine /
// Finances) : sert à relire/corriger l'état des lieux après la visite —
// la capture initiale se fait sur le parcours mobile pas-à-pas. Un seul
// état des lieux par bail (bail_id unique).
export function EtatDesLieuxSection({
  bail,
  appartement
}: {
  bail: Bail;
  appartement: Appartement;
}): React.JSX.Element {
  const navigate = useNavigate();
  const [etatDesLieux, setEtatDesLieux] = useState<EtatDesLieuxComplet | null>(null);
  const [photos, setPhotos] = useState<DocumentMetier[]>([]);
  const [catalogue, setCatalogue] = useState<ElementInventaireMeuble[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [confirmationCreation, setConfirmationCreation] = useState(false);
  const [abandonEnCours, setAbandonEnCours] = useState(false);
  // Distingue le tout premier chargement (seul cas où on démonte l'arbre
  // entier au profit de "Chargement…") des rafraîchissements silencieux
  // après chaque sauvegarde/ajout. Sans cette distinction, chaque clic sur
  // "Ajouter" ou "Enregistrer" (tous appellent refresh()) démonte
  // brièvement tout le contenu dense de la section — la page perd sa
  // hauteur de défilement, le navigateur ramène le scroll en haut, et rien
  // ne le restaure quand le contenu réapparaît. Bug remonté en test manuel
  // (2026-08-06) : "Ajouter" fonctionnait mais faisait remonter la page.
  const premierChargementEffectue = useRef(false);
  // Famille B : seules les phases signées numériquement ont des signatures
  // à relire.
  const phasesEtat = etatDesLieux ? phasesDepuisEtatDesLieux(etatDesLieux) : null;
  const { signatures, erreur: erreurSignatures } = useSignaturesPosees(
    etatDesLieux?.id ?? null,
    phasesEtat ? phaseSigneeNumeriquement(phasesEtat, "entree") : false,
    phasesEtat ? phaseSigneeNumeriquement(phasesEtat, "sortie") : false
  );

  const refresh = useCallback(async () => {
    if (!premierChargementEffectue.current) {
      setIsLoading(true);
    }
    try {
      const donnees = await getEtatDesLieuxParBail(bail.id, showArchived);
      setEtatDesLieux(donnees);
      setPhotos(
        donnees
          ? await listDocuments({ entiteType: "etat_des_lieux", entiteId: donnees.id, categorie: "photo" })
          : []
      );
      setError(null);
    } catch {
      setError("Impossible de charger l'état des lieux");
    } finally {
      setIsLoading(false);
      premierChargementEffectue.current = true;
    }
  }, [bail.id, showArchived]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Catalogue chargé une seule fois (indépendant du toggle des archives
  // et des rafraîchissements après chaque sauvegarde) dès qu'un état des
  // lieux existe pour un bail meublé.
  useEffect(() => {
    if (etatDesLieux && bail.typeBail === "meuble" && catalogue.length === 0) {
      void getCatalogueInventaire().then(setCatalogue);
    }
  }, [etatDesLieux, bail.typeBail, catalogue.length]);

  async function handleCreer(): Promise<void> {
    setError(null);
    setIsCreating(true);
    try {
      await createEtatDesLieux(bail.id);
      setConfirmationCreation(false);
      await refresh();
    } catch (err) {
      // Le backend renvoie déjà un message complet et lisible (liste des
      // champs manquants incluse) quand la composition de l'appartement
      // est incomplète — voir EtatsDesLieuxService.create,
      // validerCompletudeEtatDesLieux.
      setError(err instanceof ApiError ? err.message : "Impossible de créer l'état des lieux");
    } finally {
      setIsCreating(false);
    }
  }

  if (isLoading) {
    return <p className="text-sm text-slate-500">Chargement…</p>;
  }

  if (!etatDesLieux) {
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-slate-200 p-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-500">Aucun état des lieux pour ce bail.</p>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setConfirmationCreation(true);
              }}
              className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800"
            >
              Créer l'état des lieux
            </button>
          </div>
          {error && !confirmationCreation && (
            <p role="alert" className="mt-2 text-sm text-red-600">
              {error}
            </p>
          )}
        </div>
        <div className="flex justify-end">
          <ArchiveToggle show={showArchived} onToggle={() => setShowArchived((v) => !v)} />
        </div>
        {showArchived && <BrouillonsAbandonnesCard bailId={bail.id} />}
        {confirmationCreation && (
          <ConfirmationCreationModal
            bail={bail}
            appartement={appartement}
            enCours={isCreating}
            erreur={error}
            onAnnuler={() => setConfirmationCreation(false)}
            onConfirmer={() => void handleCreer()}
          />
        )}
      </div>
    );
  }

  // Famille A (verrou des cartes, figement, abandon) : entrée numérique ou
  // papier. Famille B (cartes Signatures et Documents PDF) : signature
  // numérique seulement.
  const { entreeSigneeParTous: entreeSignee, sortieSigneeParTous: sortieSignee } = etatDesLieux;
  const phases = phasesDepuisEtatDesLieux(etatDesLieux);
  const entreeSigneeNumeriquement = phaseSigneeNumeriquement(phases, "entree");
  const figement = figementCarte(entreeSignee, sortieSignee, etatDesLieux, etatDesLieux.entreePapier);
  const numeros = (rows: PieceRow[]): number[] => rows.map((r) => r.numero ?? 0);
  const photosSansPiece = photosHorsPiece(photos, {
    chambre: numeros(etatDesLieux.chambres),
    salle_de_bain: numeros(etatDesLieux.sallesDeBain),
    wc: numeros(etatDesLieux.wc),
    // Même règle d'affichage que AutresPiecesSection : une ligne n'apparaît
    // que si son emplacement est encore configuré sur l'appartement.
    autre: numeros(etatDesLieux.autres).filter(
      (n) => (n === 1 && appartement.autrePiece1) || (n === 2 && appartement.autrePiece2)
    )
  });

  return (
    <div className="space-y-4">
      <EnTeteEtatDesLieux etatDesLieux={etatDesLieux} figement={figement} onSaved={refresh} />

      <EntreePapierSection
        etatDesLieux={etatDesLieux}
        bail={bail}
        appartement={appartement}
        photos={photos}
        onChange={refresh}
      />

      <SignaturesCard
        signatures={signatures}
        error={erreurSignatures}
        entreeSigneeNumeriquement={entreeSigneeNumeriquement}
        entreePapier={etatDesLieux.entreePapier}
        sortieSignee={sortieSignee}
        dateEntree={etatDesLieux.dateEntree}
        dateSortie={etatDesLieux.dateSortie}
        lieuEntree={etatDesLieux.lieuEntree}
        lieuSortie={etatDesLieux.lieuSortie}
        observationsBailleurEntree={etatDesLieux.observationsBailleurEntree}
        reservesLocataireEntree={etatDesLieux.reservesLocataireEntree}
        observationsBailleurSortie={etatDesLieux.observationsBailleurSortie}
        reservesLocataireSortie={etatDesLieux.reservesLocataireSortie}
      />

      <DocumentsFigesCard
        etatDesLieuxId={etatDesLieux.id}
        entreeSigneeNumeriquement={entreeSigneeNumeriquement}
        entreePapier={etatDesLieux.entreePapier}
        sortieSignee={sortieSignee}
      />

      <div className="flex items-center justify-between">
        {brouillonAbandonnable(etatDesLieux) ? (
          <button
            type="button"
            onClick={() => setAbandonEnCours(true)}
            className="text-sm font-medium text-red-700 hover:text-red-800"
          >
            Abandonner le brouillon
          </button>
        ) : (
          <span />
        )}
        <ArchiveToggle show={showArchived} onToggle={() => setShowArchived((v) => !v)} />
      </div>
      {showArchived && <BrouillonsAbandonnesCard bailId={bail.id} />}
      {abandonEnCours && (
        <AbandonBrouillonModal
          etatDesLieuxId={etatDesLieux.id}
          onAnnuler={() => setAbandonEnCours(false)}
          onAbandonne={() => {
            setAbandonEnCours(false);
            void refresh();
          }}
        />
      )}

      <PieceCard
        titre="Entrée"
        elements={ELEMENTS_ENTREE}
        classification={CLASSIFICATION_PIECE_ENTREE}
        row={etatDesLieux.entree}
        photos={photosPieceUnique(photos, "entree")}
        onPhotoArchivee={refresh}
        entreeSignee={entreeSignee}
        sortieSignee={sortieSignee}
        figement={figement}
        onSave={async (payload) => {
          await submitPieceEntree(etatDesLieux.id, payload);
          await refresh();
        }}
      />
      <PieceCard
        titre="Séjour"
        elements={ELEMENTS_SEJOUR}
        classification={CLASSIFICATION_PIECE_SEJOUR}
        row={etatDesLieux.sejour}
        photos={photosPieceUnique(photos, "sejour")}
        onPhotoArchivee={refresh}
        entreeSignee={entreeSignee}
        sortieSignee={sortieSignee}
        figement={figement}
        onSave={async (payload) => {
          await submitPieceSejour(etatDesLieux.id, payload);
          await refresh();
        }}
      />
      <PieceCard
        titre="Cuisine"
        elements={ELEMENTS_CUISINE}
        classification={CLASSIFICATION_PIECE_CUISINE}
        row={etatDesLieux.cuisine}
        photos={photosPieceUnique(photos, "cuisine")}
        onPhotoArchivee={refresh}
        entreeSignee={entreeSignee}
        sortieSignee={sortieSignee}
        figement={figement}
        onSave={async (payload) => {
          await submitPieceCuisine(etatDesLieux.id, payload);
          await refresh();
        }}
      />

      <div>
        <h4 className="mb-2 text-sm font-semibold text-slate-700">Chambres</h4>
        <MultiPieceSection
          titrePrefixe="Chambre"
          elements={ELEMENTS_CHAMBRE}
          classification={CLASSIFICATION_PIECE_CHAMBRE}
          rows={etatDesLieux.chambres}
          max={appartement.nombreChambres ?? 3}
          photosParNumero={photosParNumero(photos, "chambre")}
          onPhotoArchivee={refresh}
          entreeSignee={entreeSignee}
          sortieSignee={sortieSignee}
          figement={figement}
          onSave={async (numero, payload) => {
            await submitPieceChambre(etatDesLieux.id, { numero, ...payload });
            await refresh();
          }}
        />
      </div>

      <div>
        <h4 className="mb-2 text-sm font-semibold text-slate-700">Salles de bain</h4>
        <MultiPieceSection
          titrePrefixe="Salle de bain"
          elements={ELEMENTS_SALLE_DE_BAIN}
          classification={CLASSIFICATION_PIECE_SALLE_DE_BAIN}
          rows={etatDesLieux.sallesDeBain}
          max={appartement.nombreSallesDeBain ?? 2}
          photosParNumero={photosParNumero(photos, "salle_de_bain")}
          onPhotoArchivee={refresh}
          entreeSignee={entreeSignee}
          sortieSignee={sortieSignee}
          figement={figement}
          onSave={async (numero, payload) => {
            await submitPieceSalleDeBain(etatDesLieux.id, { numero, ...payload });
            await refresh();
          }}
        />
      </div>

      <div>
        <h4 className="mb-2 text-sm font-semibold text-slate-700">WC</h4>
        <MultiPieceSection
          titrePrefixe="WC"
          elements={ELEMENTS_WC}
          classification={CLASSIFICATION_PIECE_WC}
          rows={etatDesLieux.wc}
          max={appartement.nombreWc ?? 2}
          photosParNumero={photosParNumero(photos, "wc")}
          onPhotoArchivee={refresh}
          entreeSignee={entreeSignee}
          sortieSignee={sortieSignee}
          figement={figement}
          onSave={async (numero, payload) => {
            await submitPieceWc(etatDesLieux.id, { numero, ...payload });
            await refresh();
          }}
        />
      </div>

      <AutresPiecesSection
        appartement={appartement}
        rows={etatDesLieux.autres}
        photosParNumero={photosParNumero(photos, "autre")}
        onPhotoArchivee={refresh}
        entreeSignee={entreeSignee}
        sortieSignee={sortieSignee}
        figement={figement}
        onSave={async (numero, payload) => {
          await submitPieceAutre(etatDesLieux.id, { numero, ...payload });
          await refresh();
        }}
      />

      {photosSansPiece.length > 0 && (
        <div className="rounded-lg border border-slate-200 p-4">
          <h4 className="mb-1 text-sm font-semibold text-slate-700">Photos sans pièce affichée</h4>
          <p className="mb-2 text-xs text-slate-500">
            Ces photos ne sont rattachées à aucune pièce affichée ci-dessus.
          </p>
          <PhotosPiece
            photos={photosSansPiece}
            entreeSignee={entreeSignee}
            sortieSignee={sortieSignee}
            onPhotoArchivee={refresh}
          />
        </div>
      )}

      <CompteursCard
        compteurs={etatDesLieux.compteurs}
        entreeSignee={entreeSignee}
        sortieSignee={sortieSignee}
        figement={figement}
        onSave={async (payload) => {
          await submitCompteurs(etatDesLieux.id, payload);
          await refresh();
        }}
      />

      <ChauffageLinks appartementId={appartement.id} navigate={navigate} />

      <ClesSection
        lignes={etatDesLieux.cles}
        entreeSignee={entreeSignee}
        sortieSignee={sortieSignee}
        figement={figement}
        onSaveLigne={async (ligne) => {
          await submitCles(etatDesLieux.id, [ligne]);
          await refresh();
        }}
        onArchiver={async (id) => {
          await submitCles(etatDesLieux.id, [], [id]);
          await refresh();
        }}
      />

      <EquipementsDiversSection
        lignes={etatDesLieux.equipementsDivers}
        entreeSignee={entreeSignee}
        sortieSignee={sortieSignee}
        figement={figement}
        onSaveLigne={async (ligne) => {
          await submitEquipementsDivers(etatDesLieux.id, [ligne]);
          await refresh();
        }}
        onArchiver={async (id) => {
          await submitEquipementsDivers(etatDesLieux.id, [], [id]);
          await refresh();
        }}
      />

      {bail.typeBail === "meuble" && (
        <InventaireSection
          catalogue={catalogue}
          lignes={etatDesLieux.inventaire}
          entreeSignee={entreeSignee}
          sortieSignee={sortieSignee}
          figement={figement}
          onSaveLigne={async (ligne) => {
            await submitInventaire(etatDesLieux.id, [ligne]);
            await refresh();
          }}
          onArchiver={async (elementId) => {
            await submitInventaire(etatDesLieux.id, [], [elementId]);
            await refresh();
          }}
        />
      )}
    </div>
  );
}

// "Chaudière" et "Chauffe-eau" du modèle Word réel sont deux champs texte
// libre, jamais rattachés à une donnée structurée (voir le document
// généré : lignes en pointillés, hors périmètre de saisie de l'app). Pour
// vérifier leur présence/état réels, le propriétaire doit se référer à la
// fiche équipement de l'appartement (Module 2, onglet Équipements —
// types "chaudiere"/"ballon_eau_chaude") : un lien direct évite d'y
// naviguer manuellement pendant une relecture à l'écran.
// Nombre réel d'équipements chaudière/chauffe-eau déclarés — calculé à
// chaque affichage depuis le module Équipements (jamais stocké côté état
// des lieux, même principe que le document Word généré). Équipements
// archivés exclus. Récupéré indépendamment du reste de la section
// (domaine Module 2, sans lien avec etatDesLieux) plutôt que remonté dans
// EtatDesLieuxSection : évite d'entremêler deux sources de données sans
// rapport entre elles.
function ChauffageLinks({
  appartementId,
  navigate
}: {
  appartementId: string;
  navigate: (chemin: string) => void;
}): React.JSX.Element {
  const [nombreChaudieres, setNombreChaudieres] = useState<number | null>(null);
  const [nombreChauffeEau, setNombreChauffeEau] = useState<number | null>(null);

  useEffect(() => {
    void listEquipements(appartementId).then((equipements) => {
      const actifs = equipements.filter((e) => e.archivedAt === null);
      setNombreChaudieres(actifs.filter((e) => e.type === "chaudiere").length);
      setNombreChauffeEau(actifs.filter((e) => e.type === "ballon_eau_chaude").length);
    });
  }, [appartementId]);

  const ouvrirEquipements = (): void => navigate(`/patrimoine?appartementId=${appartementId}&onglet=equipements`);

  return (
    <div className="rounded-lg border border-slate-200 p-4">
      <h4 className="mb-2 text-sm font-semibold text-slate-700">Chauffage</h4>
      <dl className="space-y-1 text-sm">
        <div className="flex items-center justify-between">
          <dt className="text-slate-500">Chaudière</dt>
          <dd className="flex items-center gap-3">
            <span className="font-medium text-slate-700">{nombreChaudieres ?? "…"}</span>
            <button
              type="button"
              onClick={ouvrirEquipements}
              className="text-indigo-700 hover:text-indigo-800 hover:underline"
            >
              Voir dans Équipements →
            </button>
          </dd>
        </div>
        <div className="flex items-center justify-between">
          <dt className="text-slate-500">Chauffe-eau</dt>
          <dd className="flex items-center gap-3">
            <span className="font-medium text-slate-700">{nombreChauffeEau ?? "…"}</span>
            <button
              type="button"
              onClick={ouvrirEquipements}
              className="text-indigo-700 hover:text-indigo-800 hover:underline"
            >
              Voir dans Équipements →
            </button>
          </dd>
        </div>
      </dl>
    </div>
  );
}

// Les 2 emplacements libres du modèle réel ont des libellés FIXES, définis
// une fois pour toutes sur la fiche appartement (autre_piece_1/2) — plus
// de saisie d'un libellé à la volée depuis l'état des lieux (revu le
// 2026-08-07, voir packages/db/src/schema/appartements.ts). Convention :
// numero 1 correspond toujours à autrePiece1, numero 2 à autrePiece2.
function AutresPiecesSection({
  appartement,
  rows,
  photosParNumero,
  onPhotoArchivee,
  entreeSignee,
  sortieSignee,
  figement,
  onSave
}: {
  appartement: Appartement;
  rows: PieceRow[];
  photosParNumero?: Map<number, DocumentMetier[]>;
  onPhotoArchivee: () => Promise<void>;
  entreeSignee: boolean;
  sortieSignee: boolean;
  figement: Figement | null;
  onSave: (numero: number, payload: Record<string, unknown>) => Promise<void>;
}): React.JSX.Element | null {
  const [ajoutEnCours, setAjoutEnCours] = useState<number | null>(null);
  const [erreurAjout, setErreurAjout] = useState<string | null>(null);

  const slots: { numero: number; libelle: string }[] = [];
  if (appartement.autrePiece1) {
    slots.push({ numero: 1, libelle: appartement.autrePiece1 });
  }
  if (appartement.autrePiece2) {
    slots.push({ numero: 2, libelle: appartement.autrePiece2 });
  }

  if (slots.length === 0) {
    // Aucune "autre pièce" configurée sur l'appartement — rien à afficher,
    // pas de mécanisme de saisie libre en remplacement (voir data-
    // dictionary.md, section appartements).
    return null;
  }

  async function handleAjouter(numero: number, libelle: string): Promise<void> {
    setErreurAjout(null);
    setAjoutEnCours(numero);
    try {
      await onSave(numero, { libelle });
    } catch (err) {
      setErreurAjout(err instanceof ApiError ? err.message : "Impossible d'ajouter cette pièce");
    } finally {
      setAjoutEnCours(null);
    }
  }

  return (
    <div>
      <h4 className="mb-2 text-sm font-semibold text-slate-700">Autres pièces</h4>
      <div className="space-y-3">
        {slots.map(({ numero, libelle }) => {
          const row = rows.find((r) => r.numero === numero) ?? null;
          const affichage = affichagePieceAutre(row, sortieSignee);
          if (row) {
            // libelle capturé à la création (row.libelle), pas la valeur
            // courante de l'appartement — voir data-dictionary.md,
            // appartements : si la disposition change, seules les
            // FUTURES captures suivent, jamais un renommage rétroactif.
            // SubmitPieceAutreDto exige `libelle` à chaque soumission
            // (pas seulement à la création), d'où le réinjecter ici.
            return (
              <div key={numero}>
                {row.ajouteeApresSignatureEntree && (
                  <p className="mb-1 text-xs text-amber-800">{MENTION_PIECE_AJOUTEE}</p>
                )}
                <PieceCard
                  titre={row.libelle || libelle}
                  elements={ELEMENTS_AUTRE}
                  classification={CLASSIFICATION_PIECE_AUTRE}
                  row={row}
                  photos={photosParNumero?.get(numero) ?? []}
                  onPhotoArchivee={onPhotoArchivee}
                  entreeSignee={entreeSignee}
                  sortieSignee={sortieSignee}
                  figement={figement}
                  onSave={(payload) => onSave(numero, { ...payload, libelle: row.libelle })}
                />
              </div>
            );
          }
          // Après l'entrée signée, une pièce neuve se crée avec son seul
          // libellé, comme une ligne de clé ajoutée après coup.
          if (affichage === "rien") {
            return null;
          }
          return (
            <button
              key={numero}
              type="button"
              onClick={() => void handleAjouter(numero, libelle)}
              disabled={ajoutEnCours === numero}
              className="text-sm text-indigo-700 hover:text-indigo-800 disabled:opacity-50"
            >
              {ajoutEnCours === numero ? "Ajout…" : `+ Ajouter ${libelle}`}
            </button>
          );
        })}
      </div>
      {erreurAjout && (
        <p role="alert" className="mt-2 text-xs text-red-600">
          {erreurAjout}
        </p>
      )}
    </div>
  );
}

function EnTeteEtatDesLieux({
  etatDesLieux,
  figement,
  onSaved
}: {
  etatDesLieux: EtatDesLieuxComplet;
  figement: Figement | null;
  onSaved: () => Promise<void>;
}): React.JSX.Element {
  const [showEditForm, setShowEditForm] = useState(false);
  const [nouvelleAdresseLocataire, setNouvelleAdresseLocataire] = useState(
    etatDesLieux.nouvelleAdresseLocataire ?? ""
  );
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);

  // Même classification que le verrou backend (CLASSIFICATION_ETATS_DES_LIEUX,
  // "core") : nouvelleAdresseLocataire se fige à la signature de sortie.
  // dateEntree/dateSortie ne se saisissent plus à la main (décision 11,
  // 2026-11-06) : la signature ou la déclaration de l'entrée papier les
  // pose, elles ne sont donc jamais des champs du formulaire.
  const champParams = { ligneExistante: true, entreeSignee: etatDesLieux.entreeSigneeParTous, sortieSignee: etatDesLieux.sortieSigneeParTous };
  const nouvelleAdresseEditable = champModifiable({
    nomChamp: "nouvelleAdresseLocataire",
    classification: CLASSIFICATION_ETATS_DES_LIEUX,
    ...champParams
  });
  // Plus rien à saisir : ni formulaire, ni bouton pour l'ouvrir.
  const toutFige = !nouvelleAdresseEditable;

  async function handleSave(): Promise<void> {
    setError(null);
    setIsSaving(true);
    try {
      await updateEtatDesLieuxHeader(etatDesLieux.id, {
        ...(nouvelleAdresseLocataire && { nouvelleAdresseLocataire })
      });
      setShowEditForm(false);
      await onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Impossible d'enregistrer");
    } finally {
      setIsSaving(false);
    }
  }

  // Actif dès "entrée renseignée" (dateEntree connue) — le backend
  // bloque de toute façon avec un message explicite (champsManquants) si
  // la composition de l'appartement ou l'entrée elle-même sont
  // incomplètes ; ce garde-fou côté bouton évite juste un clic inutile
  // tant qu'aucune donnée n'a encore été saisie.
  const peutGenerer = etatDesLieux.statut !== "non_commence";

  async function handleGenerer(): Promise<void> {
    setGenerationError(null);
    setIsGenerating(true);
    try {
      await genererDocumentEtatDesLieux(etatDesLieux.id);
    } catch (err) {
      // instanceof Error (pas seulement ApiError) : couvre aussi l'échec du
      // canal IPC documents:ouvrirTemporaire (ex. aucune application
      // associée à .docx) — même raison que BailTabs.handleGenererDocument.
      setGenerationError(err instanceof Error ? err.message : "Impossible de générer le document");
    } finally {
      setIsGenerating(false);
    }
  }

  return (
    <div className="rounded-lg border border-slate-200 p-4">
      <div className="flex items-center justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-slate-700">État des lieux</h3>
          {toutFige && <BadgeFigement figement={figement} />}
        </div>
        <div className="flex items-center gap-3">
          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-600">
            {LABEL_STATUT[etatDesLieux.statut]}
          </span>
          {etatDesLieux.entreeSigneeParTous && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">
              {etatDesLieux.entreePapier ? "Entrée signée sur papier" : "Entrée signée"}
            </span>
          )}
          {etatDesLieux.sortieSigneeParTous && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">
              Sortie signée
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleGenerer()}
            disabled={!peutGenerer || isGenerating}
            title={peutGenerer ? undefined : "L'entrée doit être renseignée avant de générer le document"}
            className="rounded-md bg-indigo-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
          >
            {isGenerating ? "Génération…" : "Générer le document"}
          </button>
          {!toutFige && (
            <button
              type="button"
              onClick={() => setShowEditForm((v) => !v)}
              className="text-sm text-slate-500 hover:text-slate-700"
            >
              {showEditForm ? "Annuler" : "Modifier"}
            </button>
          )}
        </div>
      </div>

      {generationError && (
        <p role="alert" className="mt-2 text-sm text-red-600">
          {generationError}
        </p>
      )}

      {showEditForm && !toutFige ? (
        <div className="mt-3 grid grid-cols-3 gap-4">
          <div className="space-y-1">
            <p className="text-sm font-medium text-slate-700">Date d'entrée</p>
            <p className={`rounded-md border px-3 py-2 text-sm ${classeChamp(false)}`}>
              {dateOuTiret(etatDesLieux.dateEntree)} (posée par la signature d'entrée)
            </p>
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium text-slate-700">Date de sortie</p>
            <p className={`rounded-md border px-3 py-2 text-sm ${classeChamp(false)}`}>
              {dateOuTiret(etatDesLieux.dateSortie)} (posée par la signature de sortie)
            </p>
          </div>
          <div className="space-y-1">
            <label htmlFor="edl-nouvelle-adresse" className="text-sm font-medium text-slate-700">
              Nouvelle adresse du locataire
            </label>
            {nouvelleAdresseEditable ? (
              <input
                id="edl-nouvelle-adresse"
                value={nouvelleAdresseLocataire}
                onChange={(e) => setNouvelleAdresseLocataire(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            ) : (
              <p className={`rounded-md border px-3 py-2 text-sm ${classeChamp(false)}`}>
                {etatDesLieux.nouvelleAdresseLocataire ?? "—"} (figée par la signature de sortie)
              </p>
            )}
          </div>
          {error && (
            <p role="alert" className="col-span-3 text-sm text-red-600">
              {error}
            </p>
          )}
          <div className="col-span-3">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={isSaving}
              className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
            >
              {isSaving ? "Enregistrement…" : "Enregistrer"}
            </button>
          </div>
        </div>
      ) : (
        <dl className="mt-2 grid grid-cols-3 gap-x-8 text-sm">
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Date d'entrée</dt>
            <dd>{dateOuTiret(etatDesLieux.dateEntree)}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Date de sortie</dt>
            <dd>{dateOuTiret(etatDesLieux.dateSortie)}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Nouvelle adresse</dt>
            <dd>{etatDesLieux.nouvelleAdresseLocataire ?? "—"}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}
