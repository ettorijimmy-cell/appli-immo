import {
  calculerMontantRecuTotal,
  centimesVersMontant,
  formaterDateCourteFr,
  libelleStatutBail,
  montantEnCentimes,
  type ObligationEnAttente
} from "core";
import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import { ARCHIVED_ROW_CLASSNAME, ArchiveBadge, ArchiveToggle, MentionFicheArchivee } from "../components/ArchiveFilter";
import { ConfirmationActionModal } from "../components/ConfirmationActionModal";
import { estArchive } from "../lib/archives";
import { texteArchivageBailBrouillon, texteArchivageRemboursement } from "../lib/textes-confirmation";
import { DocumentsForEntite } from "../documents/DocumentsForEntite";
import { EtatDesLieuxSection } from "../etats-des-lieux/EtatDesLieuxSection";
import {
  archiveRemboursement,
  createRemboursement,
  listPaiements,
  listRemboursements,
  listVersements,
  REMBOURSEMENT_MOTIFS_RETENUE,
  telechargerPieceJustificativeRemboursement,
  type Paiement,
  type PaiementMode,
  type Remboursement,
  type RemboursementMotifRetenue
} from "../finances/api";
import { ApiError } from "../lib/authenticated-fetch";
import {
  bauxHistoriqueVisibles,
  libelleBoutonRemboursements,
  remboursementsParBail,
  sectionRemboursementsVisible
} from "../lib/remboursements-visibles";
import { aujourdHuiParis } from "../lib/date-paris";
import { dateOuTiret } from "../lib/dates-affichees";
import { messageErreurApi } from "../lib/message-erreur-api";
import { texteResiliationBail, texteResultatResiliation, texteRetraitGarant } from "../lib/textes-confirmation";
import { dateMaxResiliation } from "../lib/textes-preavis";
import { alertePlafondDepot, indicationPlafondDepot, texteVerrouDepot } from "../lib/textes-plafond-depot";
import {
  AIDE_RETENUE_REGULARISATION_DEFINITIVE,
  MENTION_INDICATIF,
  MESSAGE_REMBOURSEMENT_PAR_SORTIE,
  texteMajoration,
  texteObligation
} from "../lib/textes-sortie-locataire";
import { ChangementLoyerSection } from "./ChangementLoyerSection";
import { CorrectionProvisionsSection } from "./CorrectionProvisionsSection";
import { PreavisSection } from "./PreavisSection";
import { SortieLocataireSection } from "./SortieLocataireSection";
import { lignesAvertissementsGaranties } from "./avertissements-garanties";
import { resoudreAffichageChampManquant } from "./libelles-champs-manquants";
import { telechargerNoticeInformation } from "../references/api";
import { getRemboursementsEnAttente, type RemboursementEnAttente } from "../tableau-de-bord/api";
import {
  activerBail,
  archiveBail,
  archiveBailLocataire,
  archiveGarant,
  chargerSuivisCautions,
  consulterPreavis,
  consulterSortie,
  createBail,
  createBailLocataire,
  genererDocumentBail,
  getLocataire,
  getVerificationGaranties,
  listBailLocataires,
  listBaux,
  listGarants,
  listLocataires,
  resilierBail,
  updateBail,
  updateDateEffetConge,
  type Bail,
  type BailLocataire,
  type BailLocataireRole,
  type BailTypeBail,
  type Garant,
  type Locataire,
  type PreavisDuBail,
  type SuiviCaution,
  type VerificationGarantiesBail
} from "../locataires/api";
import {
  BoutonActeCautionnement,
  EditGarantForm,
  LibelleTypeGarant,
  MentionCautionDe,
  NewGarantForm
} from "../locataires/GarantForms";
import { mentionCautionDe, nomAfficheGarant } from "../locataires/garant-formulaire";
import {
  lienRetireDuGaranti,
  lignesRemiseNonDeclaree,
  proposerDateEffetConge,
  type LigneRemiseNonDeclaree
} from "../locataires/suivi-caution";
import { BlocSuiviCaution, ChampDateEffetConge, ConfirmationRetraitColocataire } from "../locataires/SuiviCaution";
import type { Appartement } from "./api";

const BAIL_TYPES: BailTypeBail[] = ["vide", "meuble"];
const ROLES: BailLocataireRole[] = ["titulaire", "colocataire"];

const STATUTS_BAIL_EN_COURS = new Set(["brouillon", "actif", "preavis"]);

export function BailActuelTab({
  appartement,
  ouvrirFormulaireInitial = false,
  bailIdCible = null
}: {
  appartement: Appartement;
  // Pré-ouvre le formulaire de création (parcours "Nouveau bail" de la
  // palette de commandes, Module 8) quand il n'y a pas déjà de bail en
  // cours — sans effet sinon, la fiche affiche simplement le bail actuel.
  ouvrirFormulaireInitial?: boolean;
  // Bail ouvert depuis la carte « Préavis à régulariser » (commit 9 des
  // petites suites) : s'il n'est pas le bail affiché (bail résilié plus
  // ancien, bail archivé), sa section préavis est affichée en tête.
  bailIdCible?: string | null;
}): React.JSX.Element {
  const [baux, setBaux] = useState<Bail[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(ouvrirFormulaireInitial);
  // Appartement archivé : aucun bail ne peut y être créé, même brouillon
  // (409 côté serveur, compléments du 2026-11-22, commit 4) : ni bouton
  // « Nouveau bail » ni formulaire, même pré-ouvert par la palette.
  const peutCreerBail = !estArchive(appartement);

  const refresh = useCallback(async () => {
    try {
      setBaux(await listBaux({ appartementId: appartement.id }));
      setError(null);
    } catch {
      setError("Impossible de charger le bail");
    }
  }, [appartement.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (error) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {error}
      </p>
    );
  }

  // Un bail résilié doit aussi atteindre BailActuelDetail (et non
  // basculer directement sur "Aucun bail en cours") : c'est ce composant
  // qui affiche le dépôt de garantie et les remboursements restant à
  // traiter après résiliation. Priorité au bail encore en cours s'il y
  // en a un — un bail résilié ne doit jamais masquer un bail actif/brouillon
  // créé depuis (STATUTS_BAIL_EN_COURS reste inchangé, réutilisé aussi par
  // HistoriqueBauxTab). Un appartement peut avoir PLUSIEURS baux résiliés
  // (historique de locataires successifs) : on prend celui dont
  // dateResiliation est la plus récente, jamais un ordre de scan SQL non
  // garanti (bug réel constaté : un bail résilié plus ancien pouvait
  // s'afficher à la place de celui qu'on venait de résilier). Repli sur
  // updatedAt UNIQUEMENT pour les baux résiliés avant l'introduction de
  // dateResiliation (docs/data-dictionary.md) — jamais la méthode normale.
  const bauxResilies = baux
    .filter((bail) => bail.statut === "resilie")
    .sort(
      (a, b) =>
        new Date(b.dateResiliation ?? b.updatedAt).getTime() -
        new Date(a.dateResiliation ?? a.updatedAt).getTime()
    );
  const bailActuel =
    baux.find((bail) => STATUTS_BAIL_EN_COURS.has(bail.statut)) ?? bauxResilies[0] ?? null;
  const bailCible = bailIdCible ? baux.find((bail) => bail.id === bailIdCible && bail.id !== bailActuel?.id) : undefined;
  const sectionBailCible = bailCible ? (
    <>
      <PreavisBailCible bail={bailCible} numeroAppartement={appartement.numero} onChanged={refresh} />
      <SortieBailCible bail={bailCible} onChanged={refresh} />
    </>
  ) : null;

  if (!bailActuel) {
    return (
      <div>
        {sectionBailCible}
        <div className="flex items-center justify-between">
          <p className="text-sm text-slate-500">Aucun bail en cours.</p>
          {peutCreerBail && (
            <button
              type="button"
              onClick={() => setShowForm((value) => !value)}
              className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800"
            >
              {showForm ? "Annuler" : "Nouveau bail"}
            </button>
          )}
        </div>

        {showForm && peutCreerBail && (
          <NewBailForm
            appartement={appartement}
            onCreated={() => {
              setShowForm(false);
              void refresh();
            }}
          />
        )}
      </div>
    );
  }

  if (bailActuel.statut !== "resilie") {
    return (
      <div className="space-y-4">
        {sectionBailCible}
        <BailActuelDetail bail={bailActuel} appartement={appartement} onChanged={refresh} />
      </div>
    );
  }

  // Un bail résilié reste affiché (dépôt de garantie, remboursements) mais
  // ne doit pas bloquer la création d'un nouveau bail pour le même
  // appartement — c'était déjà possible avant ce correctif (bailActuel
  // valait alors null), un bail résilié n'étant jamais archivé
  // automatiquement.
  return (
    <div className="space-y-4">
      {sectionBailCible}
      <BailActuelDetail bail={bailActuel} appartement={appartement} onChanged={refresh} />

      <div className="flex items-center justify-between border-t border-slate-200 pt-4">
        <p className="text-sm text-slate-500">Ce bail est résilié.</p>
        {peutCreerBail && (
          <button
            type="button"
            onClick={() => setShowForm((value) => !value)}
            className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800"
          >
            {showForm ? "Annuler" : "Nouveau bail"}
          </button>
        )}
      </div>

      {showForm && peutCreerBail && (
        <NewBailForm
          appartement={appartement}
          onCreated={() => {
            setShowForm(false);
            void refresh();
          }}
        />
      )}
    </div>
  );
}

// Assurance loyers impayés (chantier garants, 2026-11-08) : aide courte,
// partagée par la création et la modification du bail.
const AIDE_ASSURANCE_LOYERS_IMPAYES =
  "Interdit de demander une caution personne physique en plus, sauf locataire étudiant ou apprenti — loi n° 89-462, art. 22-1";

function CaseAssuranceLoyersImpayes({
  id,
  coche,
  onChange
}: {
  id: string;
  coche: boolean;
  onChange: (coche: boolean) => void;
}): React.JSX.Element {
  return (
    <div className="col-span-2 space-y-1">
      <label htmlFor={id} className="flex items-center gap-2 text-sm font-medium text-slate-700">
        <input id={id} type="checkbox" checked={coche} onChange={(event) => onChange(event.target.checked)} />
        Assurance loyers impayés souscrite
      </label>
      <p className="text-xs text-slate-500">{AIDE_ASSURANCE_LOYERS_IMPAYES}</p>
    </div>
  );
}

function NewBailForm({
  appartement,
  onCreated
}: {
  appartement: Appartement;
  onCreated: () => void;
}): React.JSX.Element {
  const [typeBail, setTypeBail] = useState<BailTypeBail>("vide");
  const [dateDebut, setDateDebut] = useState("");
  const [dateSignature, setDateSignature] = useState("");
  const [loyerMensuel, setLoyerMensuel] = useState(appartement.loyerReference ?? "");
  const [depotGarantie, setDepotGarantie] = useState("");
  const [provisionsCharges, setProvisionsCharges] = useState("");
  const [jourEcheance, setJourEcheance] = useState("");
  const [assuranceLoyersImpayes, setAssuranceLoyersImpayes] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      await createBail({
        ...(assuranceLoyersImpayes && { assuranceLoyersImpayes }),
        appartementId: appartement.id,
        typeBail,
        dateDebut,
        ...(dateSignature && { dateSignature }),
        ...(loyerMensuel && { loyerMensuel }),
        ...(depotGarantie && { depotGarantie }),
        ...(provisionsCharges && { provisionsCharges }),
        ...(jourEcheance && { jourEcheance: Number(jourEcheance) })
      });
      onCreated();
    } catch (erreur) {
      setError(messageErreurApi(erreur, "Impossible de créer le bail"));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      className="mt-2 space-y-4 rounded-lg border border-slate-200 p-4"
    >
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1">
          <label htmlFor="bail-type" className="text-sm font-medium text-slate-700">
            Type
          </label>
          <select
            id="bail-type"
            value={typeBail}
            onChange={(event) => setTypeBail(event.target.value as BailTypeBail)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          >
            {BAIL_TYPES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-date-debut" className="text-sm font-medium text-slate-700">
            Date de début
          </label>
          <input
            id="bail-date-debut"
            type="date"
            required
            value={dateDebut}
            onChange={(event) => setDateDebut(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-date-signature" className="text-sm font-medium text-slate-700">
            Date de signature
          </label>
          <input
            id="bail-date-signature"
            type="date"
            value={dateSignature}
            onChange={(event) => setDateSignature(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-loyer" className="text-sm font-medium text-slate-700">
            Loyer mensuel
          </label>
          <input
            id="bail-loyer"
            value={loyerMensuel}
            onChange={(event) => setLoyerMensuel(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-depot" className="text-sm font-medium text-slate-700">
            Dépôt de garantie
          </label>
          <input
            id="bail-depot"
            value={depotGarantie}
            onChange={(event) => setDepotGarantie(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
          <AidePlafondDepot typeBail={typeBail} loyer={loyerMensuel} depot={depotGarantie} />
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-provisions-charges" className="text-sm font-medium text-slate-700">
            Provisions pour charges
          </label>
          <input
            id="bail-provisions-charges"
            value={provisionsCharges}
            onChange={(event) => setProvisionsCharges(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-jour-echeance" className="text-sm font-medium text-slate-700">
            Jour d'échéance (1-28)
          </label>
          <input
            id="bail-jour-echeance"
            type="number"
            min={1}
            max={28}
            value={jourEcheance}
            onChange={(event) => setJourEcheance(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <CaseAssuranceLoyersImpayes
          id="bail-assurance-loyers-impayes"
          coche={assuranceLoyersImpayes}
          onChange={setAssuranceLoyersImpayes}
        />
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={isSubmitting}
        className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
      >
        {isSubmitting ? "Création…" : "Créer le bail"}
      </button>
    </form>
  );
}

// Section préavis d'un bail qui n'est pas le bail affiché (ouvert depuis la
// carte « Préavis à régulariser ») : rien si son préavis est cohérent.
function PreavisBailCible({
  bail,
  numeroAppartement,
  onChanged
}: {
  bail: Bail;
  numeroAppartement: string;
  onChanged: () => void;
}): React.JSX.Element | null {
  const [preavis, setPreavis] = useState<PreavisDuBail | null>(null);
  const charger = useCallback(async () => {
    setPreavis(await consulterPreavis(bail.id).catch(() => null));
  }, [bail.id, bail.updatedAt]);
  useEffect(() => {
    void charger();
  }, [charger]);
  if (!preavis?.actif && bail.statut !== "preavis") {
    return null;
  }
  return (
    <div className="space-y-2 rounded-lg border border-amber-200 p-3">
      <p className="text-sm text-slate-600">
        Bail du {formaterDateCourteFr(bail.dateDebut)}
        {bail.dateFin ? ` au ${formaterDateCourteFr(bail.dateFin)}` : ""} ({libelleStatutBail(bail.statut).toLowerCase()}), ouvert
        depuis « Préavis à régulariser » :
      </p>
      <PreavisSection
        bail={bail}
        numeroAppartement={numeroAppartement}
        preavis={preavis}
        onChanged={() => {
          void charger();
          onChanged();
        }}
      />
    </div>
  );
}

// Sortie du locataire d'un bail ciblé par ?bailId= qui n'est pas le bail
// affiché (bail archivé, ou bail résilié remplacé par un nouveau bail),
// ouvert depuis « Sorties à régulariser » (lien « Ouvrir ») : sans cela,
// la sortie d'un bail archivé n'était visible nulle part, alors que la
// date d'approbation des comptes (art. 22, al. 5) se saisit souvent après
// l'archivage. Affichée seulement si la sortie est active ; même section
// et même restitution que sur le bail affiché.
function SortieBailCible({ bail, onChanged }: { bail: Bail; onChanged: () => void }): React.JSX.Element | null {
  const [sortieActive, setSortieActive] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    void consulterSortie(bail.id)
      .then((sortie) => setSortieActive(sortie.actif !== null))
      .catch(() => setSortieActive(false));
  }, [bail.id, bail.updatedAt, version]);
  if (!sortieActive) {
    return null;
  }
  return (
    <div className="space-y-2 rounded-lg border border-amber-200 p-3">
      <p className="text-sm text-slate-600">
        Bail du {formaterDateCourteFr(bail.dateDebut)}
        {bail.dateFin ? ` au ${formaterDateCourteFr(bail.dateFin)}` : ""} ({libelleStatutBail(bail.statut).toLowerCase()}), ouvert
        depuis « Sorties à régulariser » :
      </p>
      <SortieLocataireSection
        bail={bail}
        version={version}
        onChanged={() => {
          setVersion((v) => v + 1);
          onChanged();
        }}
        renderRestitution={(restitution, fermer) => (
          <NewRemboursementDepotForm
            bailId={bail.id}
            paiementId={restitution.paiementId}
            montantOrigine={centimesVersMontant(restitution.preremplissage.montantOrigineCentimes)}
            suggestion={centimesVersMontant(restitution.preremplissage.montantRembourseCentimes)}
            motifInitial={restitution.preremplissage.motifRetenue}
            obligation={restitution.obligation}
            loyerHorsChargesCentimes={restitution.loyerHorsChargesCentimes}
            onCreated={() => {
              fermer();
              setVersion((v) => v + 1);
            }}
            onCancel={fermer}
          />
        )}
      />
    </div>
  );
}

function BailActuelDetail({
  bail,
  appartement,
  onChanged
}: {
  bail: Bail;
  appartement: Appartement;
  onChanged: () => void;
}): React.JSX.Element {
  const [colocataires, setColocataires] = useState<
    Array<{ lien: BailLocataire; locataire: Locataire | null }>
  >([]);
  const [garants, setGarants] = useState<Garant[]>([]);
  // Règles d'acceptation et pièces manquantes (GET
  // /baux/:id/verification-garanties) ; null si non chargées.
  const [verificationGaranties, setVerificationGaranties] = useState<VerificationGarantiesBail | null>(null);
  // Préavis du bail (vrai préavis) : actif et historique, lus par l'API ;
  // null si non chargé ou bail ni actif ni en préavis.
  const [preavisDuBail, setPreavisDuBail] = useState<PreavisDuBail | null>(null);
  // Remise du bail et fin d'engagement de chaque caution personne physique
  // (chantier garants, commit 6).
  const [suivisCautions, setSuivisCautions] = useState<Map<string, SuiviCaution>>(new Map());
  // Tous les liens du bail, retirés compris : date d'effet du congé d'un
  // colocataire garanti déjà retiré, saisie depuis sa caution.
  const [tousLesLiens, setTousLesLiens] = useState<BailLocataire[]>([]);
  // Colocataire dont le retrait attend confirmation (lien).
  const [retraitAConfirmer, setRetraitAConfirmer] = useState<string | null>(null);
  // Noms de tous les locataires passés par ce bail, liens archivés compris
  // (« caution de X (n'est plus au bail) »).
  const [nomsLocataires, setNomsLocataires] = useState<Map<string, string>>(new Map());
  const [locatairesDisponibles, setLocatairesDisponibles] = useState<Locataire[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showAttachForm, setShowAttachForm] = useState(false);
  const [showGarantForm, setShowGarantForm] = useState(false);
  const [editingGarantId, setEditingGarantId] = useState<string | null>(null);
  // Garant dont le retrait attend confirmation.
  const [garantARetirer, setGarantARetirer] = useState<Garant | null>(null);
  const [garantsDocumentsOuverts, setGarantsDocumentsOuverts] = useState<Set<string>>(new Set());
  const [showEditForm, setShowEditForm] = useState(false);
  const [dateFinResiliation, setDateFinResiliation] = useState("");
  const [isActionInProgress, setIsActionInProgress] = useState(false);
  const [tropPercuMessage, setTropPercuMessage] = useState<string | null>(null);
  const [resiliationAConfirmer, setResiliationAConfirmer] = useState(false);
  const [isGeneratingDocument, setIsGeneratingDocument] = useState(false);
  const [documentError, setDocumentError] = useState<string | null>(null);
  const [documentChampsManquants, setDocumentChampsManquants] = useState<string[] | null>(null);
  const [isDownloadingNotice, setIsDownloadingNotice] = useState(false);
  const [noticeError, setNoticeError] = useState<string | null>(null);
  // Un remboursement peut être créé depuis DepotGarantieSection (dépôt) ou
  // ailleurs (carte "Remboursements en attente" du Tableau de bord, pour un
  // trop-perçu — dans ce cas ce compteur ne bouge qu'au prochain montage de
  // cette fiche). L'incrémenter force RemboursementsSection à se
  // rafraîchir immédiatement après une création locale via
  // DepotGarantieSection.
  const [remboursementsVersion, setRemboursementsVersion] = useState(0);
  // Archivage d'un bail en brouillon abandonné (commit 5 des petites
  // suites, décision 6) : jamais d'un seul clic.
  const [brouillonAArchiver, setBrouillonAArchiver] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [liens, garantsData, tousLesLocataires] = await Promise.all([
        listBailLocataires({ bailId: bail.id }),
        listGarants(bail.id),
        listLocataires()
      ]);
      const liensResolus = await Promise.all(
        liens.map(async (lien) => ({
          lien,
          locataire: await getLocataire(lien.locataireId).catch(() => null)
        }))
      );
      setColocataires(liensResolus.filter(({ lien }) => lien.archivedAt === null));
      setTousLesLiens(liens);
      setNomsLocataires(
        new Map(liensResolus.flatMap(({ locataire }) => (locataire ? [[locataire.id, `${locataire.prenom} ${locataire.nom}`] as const] : [])))
      );
      setGarants(garantsData);
      setSuivisCautions(await chargerSuivisCautions(garantsData));
      setLocatairesDisponibles(tousLesLocataires);
      setError(null);
    } catch {
      setError("Impossible de charger les détails du bail");
    }
    // À part : un échec de la vérification masque seulement l'encadré,
    // jamais le détail du bail (la génération bloque de toute façon).
    setVerificationGaranties(await getVerificationGaranties(bail.id).catch(() => null));
    // À part aussi : un échec masque seulement la carte « Préavis ». Lu
    // quel que soit le statut : un préavis resté ouvert sur un bail qui
    // n'est plus en préavis se répare depuis cette fiche (commit 9).
    setPreavisDuBail(await consulterPreavis(bail.id).catch(() => null));
    // bail.updatedAt : recharge aussi après une modification du bail
    // (assurance loyers impayés), qui remplace l'objet bail sans changer
    // son id.
  }, [bail.id, bail.updatedAt, bail.statut]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleActiver(): Promise<void> {
    setActionError(null);
    setIsActionInProgress(true);
    try {
      await activerBail(bail.id);
      onChanged();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Impossible d'activer le bail");
    } finally {
      setIsActionInProgress(false);
    }
  }

  // Appelée seulement depuis la confirmation (ConfirmationActionModal) :
  // un refus de l'API y reste affiché, la modale ne se ferme qu'après
  // succès (voir onTermine, qui appelle onChanged()).
  async function resilier(): Promise<void> {
    setActionError(null);
    const resultat = await resilierBail(bail.id, dateFinResiliation);
    // Résumé de la clôture : échéances après la fin archivées ou gardées,
    // reste à rembourser (mois de fin + mois gardés, moins les
    // remboursements déjà saisis). Signalé seulement,
    // jamais remboursé automatiquement (décision D3,
    // docs/data-dictionary.md) — reste visible durablement sur le Tableau
    // de bord ("Remboursements en attente") au-delà de ce message.
    setTropPercuMessage(
      texteResultatResiliation({
        echeancesArchivees: resultat.echeancesArchivees,
        echeancesConservees: resultat.echeancesConservees.length,
        resteARembourser: resultat.resteARembourserTotal
      })
    );
  }

  async function handleGenererDocument(): Promise<void> {
    setDocumentError(null);
    setDocumentChampsManquants(null);
    setIsGeneratingDocument(true);
    try {
      await genererDocumentBail(bail.id);
    } catch (err) {
      // instanceof Error (pas seulement ApiError) : couvre aussi l'échec du
      // canal IPC documents:ouvrirTemporaire (ex. aucune application
      // associée à .docx sur le système) — message clair plutôt qu'un
      // générique qui masquerait que la génération a réussi mais que
      // l'ouverture a échoué. champsManquants n'existe que sur ApiError
      // (BadRequestException de la génération de bail, voir
      // bail-document-docx.service.ts) — jamais sur l'échec IPC.
      setDocumentError(err instanceof Error ? err.message : "Impossible de générer le document");
      setDocumentChampsManquants(
        err instanceof ApiError && err.champsManquants && err.champsManquants.length > 0 ? err.champsManquants : null
      );
    } finally {
      setIsGeneratingDocument(false);
    }
  }

  async function handleTelechargerNotice(): Promise<void> {
    setNoticeError(null);
    setIsDownloadingNotice(true);
    try {
      await telechargerNoticeInformation();
    } catch (err) {
      setNoticeError(err instanceof ApiError ? err.message : "Impossible de télécharger la notice");
    } finally {
      setIsDownloadingNotice(false);
    }
  }

  async function handleRetirerColocataire(lienId: string, dateEffetConge: string | undefined): Promise<void> {
    await archiveBailLocataire(lienId, dateEffetConge);
    setRetraitAConfirmer(null);
    await refresh();
  }

  async function handleEnregistrerConge(lienId: string, valeur: string | null): Promise<void> {
    await updateDateEffetConge(lienId, valeur);
    await refresh();
  }

  const locatairesDuBail = colocataires.flatMap(({ locataire }) => (locataire ? [locataire] : []));
  const locataireIdsAuBail = colocataires.map(({ lien }) => lien.locataireId);

  if (error) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {error}
      </p>
    );
  }

  const locatairesNonAttaches = locatairesDisponibles.filter(
    (locataire) => !colocataires.some((c) => c.lien.locataireId === locataire.id)
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-700">Détail du bail</h3>
        {bail.statut === "archive" ? (
          <MentionFicheArchivee />
        ) : (
          <button
            type="button"
            onClick={() => setShowEditForm((value) => !value)}
            className="text-sm text-slate-500 hover:text-slate-700"
          >
            {showEditForm ? "Annuler" : "Modifier"}
          </button>
        )}
      </div>

      {showEditForm ? (
        <EditBailForm
          bail={bail}
          onSaved={() => {
            setShowEditForm(false);
            onChanged();
          }}
        />
      ) : (
        <dl className="grid grid-cols-2 gap-x-8 text-sm">
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Statut</dt>
            <dd>{libelleStatutBail(bail.statut)}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Type</dt>
            <dd>{bail.typeBail}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Loyer</dt>
            <dd>{bail.loyerMensuel ? `${bail.loyerMensuel} €` : "—"}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Dépôt de garantie</dt>
            <dd>{bail.depotGarantie ? `${bail.depotGarantie} €` : "—"}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Provisions pour charges</dt>
            <dd>{bail.provisionsCharges ? `${bail.provisionsCharges} €` : "—"}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Jour d'échéance</dt>
            <dd>{bail.jourEcheance ?? "—"}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Trimestre IRL de référence</dt>
            <dd>{bail.trimestreReferenceRevision ?? "—"}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Début</dt>
            <dd>{formaterDateCourteFr(bail.dateDebut)}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Fin</dt>
            <dd>{dateOuTiret(bail.dateFin)}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Signature</dt>
            <dd>{dateOuTiret(bail.dateSignature)}</dd>
          </div>
          <div className="flex justify-between border-b border-slate-100 py-1">
            <dt className="text-slate-500">Assurance loyers impayés</dt>
            <dd>{bail.assuranceLoyersImpayes ? "Souscrite" : "Non"}</dd>
          </div>
        </dl>
      )}

      <AvertissementPlafondDepotFiche bail={bail} />

      <ChangementLoyerSection bail={bail} onChanged={onChanged} />

      <CorrectionProvisionsSection bail={bail} onChanged={onChanged} />

      <PreavisSection
        bail={bail}
        numeroAppartement={appartement.numero}
        preavis={preavisDuBail}
        onChanged={() => {
          // Relu ici : la réparation « date du bail » et la clôture d'un
          // préavis resté ouvert n'écrivent pas la ligne du bail, son
          // rafraîchissement ne relancerait pas la lecture du préavis
          // (relecture financial-logic-reviewer du commit 9).
          void consulterPreavis(bail.id)
            .catch(() => null)
            .then(setPreavisDuBail);
          onChanged();
        }}
      />

      {actionError && (
        <p role="alert" className="text-sm text-red-600">
          {actionError}
        </p>
      )}

      {documentError && (
        <div role="alert" className="text-sm text-red-600">
          <p>{documentError}</p>
          {documentChampsManquants && (
            <ul className="mt-1 list-disc pl-5">
              {documentChampsManquants.map((champ) => {
                const { libelle, lieu } = resoudreAffichageChampManquant(champ);
                return (
                  <li key={champ}>
                    {libelle}
                    {lieu && <span className="text-slate-500"> — {lieu}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {noticeError && (
        <p role="alert" className="text-sm text-red-600">
          {noticeError}
        </p>
      )}

      {tropPercuMessage && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">{tropPercuMessage}</p>
      )}

      <div className="flex items-center gap-4">
        {bail.statut === "brouillon" && (
          <button
            type="button"
            onClick={() => {
              void handleActiver();
            }}
            disabled={isActionInProgress}
            className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
          >
            {isActionInProgress ? "Activation…" : "Activer le bail"}
          </button>
        )}

        {bail.statut === "brouillon" && (
          <button
            type="button"
            onClick={() => setBrouillonAArchiver(true)}
            disabled={isActionInProgress}
            className="text-sm text-slate-500 hover:text-red-600 disabled:opacity-50"
          >
            Archiver le brouillon
          </button>
        )}

        {(bail.statut === "actif" || bail.statut === "preavis") && (
          <>
            <input
              id="bail-resiliation-date-fin"
              type="date"
              value={dateFinResiliation}
              onChange={(event) => setDateFinResiliation(event.target.value)}
              // Une date de fin future est refusée par le backend (on
              // résilie le jour du départ ou après) : le sélecteur s'arrête
              // à aujourd'hui — et, pour un bail en préavis, à la fin du
              // préavis si elle est plus tôt (décision 10). Une saisie au
              // clavier au-delà reste possible, le refus de l'API s'affiche
              // alors dans la confirmation.
              max={dateMaxResiliation(aujourdHuiParis(), bail.statut === "preavis" ? bail.dateFin : null)}
              required
              aria-label="Date de fin du bail (obligatoire pour résilier)"
              placeholder="Date de fin"
              className="rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="button"
              onClick={() => setResiliationAConfirmer(true)}
              // Date de fin obligatoire (chantier financier de la
              // résiliation) : sans elle, rien ne s'ouvre.
              disabled={isActionInProgress || dateFinResiliation === ""}
              title={dateFinResiliation === "" ? "Indiquez d'abord la date de fin (date de départ du locataire)." : undefined}
              className="rounded-md bg-slate-700 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Résilier le bail
            </button>
          </>
        )}
      </div>

      {/* Bail en brouillon seulement : un bail résilié, que le backend
          accepterait aussi, porte l'historique financier et reste affiché. */}
      {brouillonAArchiver && bail.statut === "brouillon" && (
        <ConfirmationActionModal
          {...texteArchivageBailBrouillon(bail, appartement.numero)}
          action={() => archiveBail(bail.id)}
          onTermine={() => {
            setBrouillonAArchiver(false);
            onChanged();
          }}
          onAnnuler={() => setBrouillonAArchiver(false)}
        />
      )}

      {/* Résiliation : définitive, jamais d'un seul clic. Le texte décrit ce
          que fait BauxService.resilier() pour la date saisie (ou son
          absence) — voir texteResiliationBail. */}
      {resiliationAConfirmer && dateFinResiliation !== "" && (
        <ConfirmationActionModal
          {...texteResiliationBail({
            numeroAppartement: appartement.numero,
            dateDebut: bail.dateDebut,
            dateFin: dateFinResiliation,
            preavis:
              bail.statut === "preavis" && preavisDuBail?.actif
                ? { auteur: preavisDuBail.actif.auteur, dateFin: preavisDuBail.actif.dateFin }
                : null
          })}
          ton="danger"
          action={resilier}
          onTermine={() => {
            setResiliationAConfirmer(false);
            onChanged();
          }}
          onAnnuler={() => setResiliationAConfirmer(false)}
        />
      )}

      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => {
            void handleGenererDocument();
          }}
          disabled={isGeneratingDocument}
          className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
        >
          {isGeneratingDocument ? "Génération…" : "Générer le document"}
        </button>
        <button
          type="button"
          onClick={() => {
            void handleTelechargerNotice();
          }}
          disabled={isDownloadingNotice}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {isDownloadingNotice ? "Téléchargement…" : "Télécharger la notice d'information"}
        </button>
      </div>

      <div>
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-700">Colocataires</h3>
          <button
            type="button"
            onClick={() => setShowAttachForm((value) => !value)}
            className="text-sm text-slate-500 hover:text-slate-700"
          >
            {showAttachForm ? "Annuler" : "Rattacher un locataire"}
          </button>
        </div>

        {showAttachForm && (
          <AttachLocataireForm
            bailId={bail.id}
            locatairesDisponibles={locatairesNonAttaches}
            onAttached={() => {
              setShowAttachForm(false);
              void refresh();
            }}
          />
        )}

        {colocataires.length === 0 ? (
          <p className="mt-1 text-sm text-slate-500">Aucun locataire rattaché.</p>
        ) : (
          <ul className="mt-1 text-sm">
            {colocataires.map(({ lien, locataire }) => (
              <li key={lien.id} className="py-0.5">
                <div className="flex items-center justify-between">
                  <span>
                    {locataire ? `${locataire.prenom} ${locataire.nom}` : "—"}{" "}
                    <span className="text-slate-400">({lien.role})</span>
                  </span>
                  {retraitAConfirmer !== lien.id && (
                    <button
                      type="button"
                      onClick={() => setRetraitAConfirmer(lien.id)}
                      className="text-xs text-slate-500 hover:text-red-600"
                    >
                      Retirer
                    </button>
                  )}
                </div>
                {retraitAConfirmer === lien.id && (
                  <ConfirmationRetraitColocataire
                    nom={locataire ? `${locataire.prenom} ${locataire.nom}` : "ce locataire"}
                    dateEffetConge={lien.dateEffetConge}
                    onConfirmer={(date) => handleRetirerColocataire(lien.id, date)}
                    onAnnuler={() => setRetraitAConfirmer(null)}
                  />
                )}
                {/* Colocation (art. 8-1, VI) : fin d'engagement de la caution
                    de ce colocataire. Clé avec la valeur : le champ repart de
                    la date enregistrée après chaque rechargement. */}
                {retraitAConfirmer !== lien.id && proposerDateEffetConge(colocataires.length, lien.dateEffetConge) && (
                  <ChampDateEffetConge
                    key={`${lien.id}-${lien.dateEffetConge ?? ""}`}
                    dateEffetConge={lien.dateEffetConge}
                    onEnregistrer={(valeur) => handleEnregistrerConge(lien.id, valeur)}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-700">Garants</h3>
          <button
            type="button"
            onClick={() => setShowGarantForm((value) => !value)}
            className="text-sm text-slate-500 hover:text-slate-700"
          >
            {showGarantForm ? "Annuler" : "Ajouter un garant"}
          </button>
        </div>

        <AvertissementsGaranties
          verification={verificationGaranties}
          remisesNonDeclarees={lignesRemiseNonDeclaree(bail, garants, suivisCautions)}
        />

        {showGarantForm && (
          <NewGarantForm
            bailId={bail.id}
            locatairesDuBail={locatairesDuBail}
            idPrefix="bail-garant"
            onCreated={() => {
              setShowGarantForm(false);
              void refresh();
            }}
          />
        )}

        {garants.filter((garant) => garant.archivedAt === null).length === 0 ? (
          <p className="mt-1 text-sm text-slate-500">Aucun garant.</p>
        ) : (
          <ul className="mt-1 space-y-1 text-sm">
            {garants
              .filter((garant) => garant.archivedAt === null)
              .map((garant) => {
                if (editingGarantId === garant.id) {
                  return (
                    <li key={garant.id} className="py-0.5">
                      <EditGarantForm
                        garant={garant}
                        locatairesDuBail={locatairesDuBail}
                        nomsLocataires={nomsLocataires}
                        onSaved={() => {
                          setEditingGarantId(null);
                          void refresh();
                        }}
                        onCancel={() => setEditingGarantId(null)}
                      />
                    </li>
                  );
                }
                const documentsOuverts = garantsDocumentsOuverts.has(garant.id);
                return (
                  <li key={garant.id} className="rounded-md border border-transparent py-0.5">
                    <div className="flex items-start justify-between">
                      <span>
                        {nomAfficheGarant(garant)} <LibelleTypeGarant garant={garant} />
                        <MentionCautionDe texte={mentionCautionDe(garant.locataireId, locataireIdsAuBail, nomsLocataires)} />
                      </span>
                      <span className="flex items-start gap-3">
                        <BoutonActeCautionnement garant={garant} />
                        <button
                          type="button"
                          onClick={() =>
                            setGarantsDocumentsOuverts((precedent) => {
                              const suivant = new Set(precedent);
                              if (suivant.has(garant.id)) {
                                suivant.delete(garant.id);
                              } else {
                                suivant.add(garant.id);
                              }
                              return suivant;
                            })
                          }
                          className="text-xs text-slate-500 hover:text-slate-700"
                        >
                          {documentsOuverts ? "▾ Documents" : "▸ Documents"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingGarantId(garant.id)}
                          className="text-xs text-slate-500 hover:text-slate-700"
                        >
                          Modifier
                        </button>
                        <button
                          type="button"
                          onClick={() => setGarantARetirer(garant)}
                          className="text-xs text-slate-500 hover:text-red-600"
                        >
                          Retirer
                        </button>
                      </span>
                    </div>
                    <BlocSuiviCaution
                      garant={garant}
                      suivi={suivisCautions.get(garant.id)}
                      lienColocataireRetire={lienRetireDuGaranti(garant, tousLesLiens)}
                      onEnregistrerConge={handleEnregistrerConge}
                      onChanged={() => {
                        void refresh();
                      }}
                    />
                    {documentsOuverts && (
                      <div className="mt-2 rounded-md border border-slate-200 bg-slate-50 p-2">
                        {/* Clé avec le type : la pièce attendue change avec lui
                            (pièce d'identité ou contrat Visale). */}
                        <DocumentsForEntite
                          key={`${garant.id}-${garant.typeGarantie}`}
                          entiteType="garant"
                          entiteId={garant.id}
                          onChanged={() => {
                            void refresh();
                          }}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
          </ul>
        )}
      </div>
      {/* Engagement de la caution (fin, colocation) : celui déjà lu avec le bail (GET
          /garants/:id/engagement, chargerSuivisCautions) — jamais un appel
          qui retarderait l'ouverture ; absente si la lecture a échoué. */}
      {garantARetirer && (
        <ConfirmationActionModal
          {...texteRetraitGarant(
            garantARetirer,
            suivisCautions.get(garantARetirer.id)?.engagement ?? null
          )}
          action={() => archiveGarant(garantARetirer.id)}
          onTermine={() => {
            setGarantARetirer(null);
            void refresh();
          }}
          onAnnuler={() => setGarantARetirer(null)}
        />
      )}

      <EtatDesLieuxSection bail={bail} appartement={appartement} />

      {/* Sortie du locataire (petites suites, commit 11) : « Restituer le dépôt »
          préremplit le formulaire de remboursement existant. */}
      <SortieLocataireSection
        bail={bail}
        version={remboursementsVersion}
        onChanged={() => setRemboursementsVersion((v) => v + 1)}
        renderRestitution={(restitution, fermer) => (
          <NewRemboursementDepotForm
            bailId={bail.id}
            paiementId={restitution.paiementId}
            montantOrigine={centimesVersMontant(restitution.preremplissage.montantOrigineCentimes)}
            suggestion={centimesVersMontant(restitution.preremplissage.montantRembourseCentimes)}
            motifInitial={restitution.preremplissage.motifRetenue}
            obligation={restitution.obligation}
            loyerHorsChargesCentimes={restitution.loyerHorsChargesCentimes}
            onCreated={() => {
              fermer();
              setRemboursementsVersion((v) => v + 1);
            }}
            onCancel={fermer}
          />
        )}
      />

      <DepotGarantieSection
        bail={bail}
        version={remboursementsVersion}
        onRemboursementCreated={() => setRemboursementsVersion((v) => v + 1)}
      />
      <RemboursementsSection
        bail={bail}
        version={remboursementsVersion}
        onRemboursementArchive={() => setRemboursementsVersion((v) => v + 1)}
      />
    </div>
  );
}

// Encadré « Garanties » : violations des règles d'acceptation et pièces
// manquantes, telles que la génération du bail les bloquera, puis remises
// du bail non déclarées (jamais bloquantes, bail signé seulement). Rien si
// tout va bien (ou si rien n'a pu être chargé).
function AvertissementsGaranties({
  verification,
  remisesNonDeclarees
}: {
  verification: VerificationGarantiesBail | null;
  remisesNonDeclarees: LigneRemiseNonDeclaree[];
}): React.JSX.Element | null {
  const lignes = lignesAvertissementsGaranties(verification);
  if (lignes.length === 0 && remisesNonDeclarees.length === 0) {
    return null;
  }
  return (
    <div
      role="status"
      aria-label="Avertissements sur les garanties"
      className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
    >
      {lignes.length > 0 && (
        <>
          <p className="font-medium">Garanties : à régler avant la génération du bail</p>
          <ul className="mt-1 list-disc pl-5">
            {lignes.map((ligne) => (
              <li key={ligne.cle}>
                {ligne.libelle}
                {ligne.lieu && <span className="text-amber-800/70"> — {ligne.lieu}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {remisesNonDeclarees.length > 0 && (
        <>
          <p className={lignes.length > 0 ? "mt-2 font-medium" : "font-medium"}>Garanties : à faire (non bloquant)</p>
          <ul className="mt-1 list-disc pl-5">
            {remisesNonDeclarees.map((ligne) => (
              <li key={ligne.cle}>
                {ligne.libelle}
                <span className="text-amber-800/70"> — {ligne.lieu}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const PAIEMENT_MODES_REMBOURSEMENT: PaiementMode[] = ["virement", "cheque", "especes", "caf"];

function libelleMotifRetenue(motif: RemboursementMotifRetenue | null): string | null {
  return REMBOURSEMENT_MOTIFS_RETENUE.find((m) => m.value === motif)?.libelle ?? null;
}

// Ligne d'historique d'un remboursement (dépôt de garantie avec ou sans
// retenue, ou trop-perçu) : ajoute le motif + un lien de téléchargement du
// justificatif quand la retenue en a un — jamais les deux sans l'autre
// (RemboursementsService.create()).
function LigneRemboursement({ remboursement }: { remboursement: Remboursement }): React.JSX.Element {
  const motif = libelleMotifRetenue(remboursement.motifRetenue);
  return (
    <span>
      {remboursement.montantRembourse} € {remboursement.commentaire ? `(${remboursement.commentaire})` : ""}
      {motif && <span className="text-amber-800"> — Retenue : {motif}</span>}
      {remboursement.pieceJustificativeNomFichier && (
        <>
          {" "}
          <button
            type="button"
            onClick={() => {
              void telechargerPieceJustificativeRemboursement(remboursement.id);
            }}
            className="text-indigo-700 underline hover:text-indigo-900"
          >
            Voir le justificatif
          </button>
        </>
      )}
    </span>
  );
}

// Uniquement une fois le bail résilié (docs/data-dictionary.md, section
// "versements & remboursements") : rembourser un dépôt encore en cours de
// bail n'a pas de sens. Plusieurs remboursements partiels successifs sont
// autorisés (décision D4), la somme ne pouvant jamais dépasser ce qui a
// été réellement reçu (rejet strict côté backend).
function DepotGarantieSection({
  bail,
  version,
  onRemboursementCreated
}: {
  bail: Bail;
  // Incrémenté à chaque création ou archivage de remboursement sur cette
  // fiche : le reste à rembourser du dépôt est relu.
  version: number;
  onRemboursementCreated: () => void;
}): React.JSX.Element | null {
  const [paiementDepot, setPaiementDepot] = useState<Paiement | null>(null);
  const [montantRecu, setMontantRecu] = useState("0.00");
  const [remboursementsActifs, setRemboursementsActifs] = useState<Remboursement[]>([]);
  const [showForm, setShowForm] = useState(false);
  // Date limite et majoration indicative de la sortie du locataire, si
  // elle est enregistrée (petites suites, commit 11).
  const [restitutionEnAttente, setRestitutionEnAttente] = useState<{
    sortieActive: boolean;
    obligation: ObligationEnAttente | null;
    loyerHorsChargesCentimes: number | null;
  }>({ sortieActive: false, obligation: null, loyerHorsChargesCentimes: null });

  const refresh = useCallback(async () => {
    void consulterSortie(bail.id)
      .then((sortie) =>
        setRestitutionEnAttente({
          sortieActive: sortie.actif !== null,
          obligation: sortie.enAttente[0] ?? null,
          loyerHorsChargesCentimes: sortie.contexte.loyerHorsChargesCentimes
        })
      )
      .catch(() => setRestitutionEnAttente({ sortieActive: false, obligation: null, loyerHorsChargesCentimes: null }));
    const paiements = await listPaiements({ bailId: bail.id });
    const depot = paiements.find((p) => p.type === "depot_garantie") ?? null;
    setPaiementDepot(depot);
    if (!depot) {
      return;
    }
    const [versementsDepot, tousLesRemboursements] = await Promise.all([
      listVersements({ paiementId: depot.id }),
      listRemboursements({ bailId: bail.id })
    ]);
    setMontantRecu(calculerMontantRecuTotal(versementsDepot.filter((v) => v.archivedAt === null)));
    setRemboursementsActifs(
      tousLesRemboursements.filter((r) => r.paiementId === depot.id && r.archivedAt === null)
    );
  }, [bail.id]);

  useEffect(() => {
    void refresh();
  }, [refresh, version]);

  if (bail.statut !== "resilie" || !paiementDepot) {
    return null;
  }

  const centimesDejaRembourses = remboursementsActifs.reduce(
    (total, r) => total + montantEnCentimes(r.montantRembourse),
    0
  );
  const resteARembourser = centimesVersMontant(montantEnCentimes(montantRecu) - centimesDejaRembourses);

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-4">
      <h3 className="text-sm font-semibold text-slate-700">Dépôt de garantie</h3>
      <p className="text-sm text-slate-500">
        Reçu : {montantRecu} € — Déjà remboursé : {centimesVersMontant(centimesDejaRembourses)} € — Reste à
        rembourser : {resteARembourser} €
      </p>

      {remboursementsActifs.length > 0 && (
        <ul className="text-sm text-slate-600">
          {remboursementsActifs.map((r) => (
            <li key={r.id}>
              {formaterDateCourteFr(r.dateRemboursement)} — <LigneRemboursement remboursement={r} />
            </li>
          ))}
        </ul>
      )}

      {montantEnCentimes(resteARembourser) > 0 && restitutionEnAttente.sortieActive ? (
        <p className="text-sm text-slate-600">{MESSAGE_REMBOURSEMENT_PAR_SORTIE}</p>
      ) : montantEnCentimes(resteARembourser) > 0 ? (
        showForm ? (
          <NewRemboursementDepotForm
            // Défaut T7 (audit du 2026-12-14) : remonté dès que les montants
            // rechargés arrivent, jamais l'ancien préremplissage.
            key={`${paiementDepot.id}|${montantRecu}|${resteARembourser}`}
            bailId={bail.id}
            paiementId={paiementDepot.id}
            montantOrigine={montantRecu}
            suggestion={resteARembourser}
            obligation={restitutionEnAttente.obligation}
            loyerHorsChargesCentimes={restitutionEnAttente.loyerHorsChargesCentimes}
            onCreated={() => {
              setShowForm(false);
              void refresh();
              onRemboursementCreated();
            }}
            onCancel={() => setShowForm(false)}
          />
        ) : (
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800"
          >
            Rembourser le dépôt de garantie
          </button>
        )
      ) : montantEnCentimes(montantRecu) === 0 ? (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Dépôt non encore encaissé : aucun versement n'a été enregistré sur cette échéance. Enregistrez le
          versement du dépôt de garantie (échéance du {formaterDateCourteFr(paiementDepot.dateEcheance)}) depuis Finances avant de
          pouvoir le rembourser.
        </p>
      ) : (
        <p className="text-sm text-slate-500">Dépôt intégralement remboursé.</p>
      )}
    </div>
  );
}

// Seule trace visible, en dehors d'une requête directe en base, qu'un
// remboursement (trop-perçu ou dépôt de garantie) a bien été créé — la
// carte "Remboursements en attente" du Tableau de bord ne montre que ceux
// encore NON couverts (décision D3), elle ne sert pas d'historique.
function RemboursementsSection({
  bail,
  version,
  onRemboursementArchive
}: {
  bail: Bail;
  version: number;
  onRemboursementArchive: () => void;
}): React.JSX.Element | null {
  const [remboursements, setRemboursements] = useState<Remboursement[]>([]);
  // Plusieurs lignes possibles pour un même bail depuis le chantier
  // financier de la résiliation : mois de fin ET échéances gardées après
  // la fin, une par paiement.
  const [enAttente, setEnAttente] = useState<RemboursementEnAttente[]>([]);
  // Paiement dont le formulaire de remboursement est ouvert.
  const [formulairePaiementId, setFormulairePaiementId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [tous, tousEnAttente] = await Promise.all([
      listRemboursements({ bailId: bail.id }),
      // Calculé à la volée côté backend, jamais stocké (décision D3) — pas
      // d'endpoint filtré par bail, on récupère tout et on filtre ici
      // (option A retenue, volume négligeable à l'échelle de l'app).
      getRemboursementsEnAttente()
    ]);
    setRemboursements(tous.filter((r) => r.archivedAt === null));
    setEnAttente(tousEnAttente.filter((r) => r.bailId === bail.id));
  }, [bail.id]);

  useEffect(() => {
    void refresh();
  }, [refresh, version]);

  // Toujours sur un bail résilié ; sur un autre statut (préavis surtout)
  // dès qu'un remboursement actif existe, pour que le remède des refus
  // (« archivez d'abord ce remboursement ») soit accessible (commit 5b des
  // petites suites). Création et « en attente » : bail résilié seulement.
  if (!sectionRemboursementsVisible(bail.statut, remboursements)) {
    return null;
  }
  const bailResilie = bail.statut === "resilie";

  return (
    <div className="space-y-2 rounded-lg border border-slate-200 p-4">
      <h3 className="text-sm font-semibold text-slate-700">Remboursements</h3>

      {(bailResilie ? enAttente : []).map((ligne) =>
        formulairePaiementId === ligne.paiementId ? (
          <NewRemboursementTropPercuForm
            key={ligne.paiementId}
            enAttente={ligne}
            onCreated={() => {
              setFormulairePaiementId(null);
              void refresh();
            }}
            onCancel={() => setFormulairePaiementId(null)}
          />
        ) : (
          <div
            key={ligne.paiementId}
            className="flex items-center justify-between rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm"
          >
            <span className="text-amber-900">
              <span className="mr-2 rounded-full bg-amber-200 px-2 py-0.5 text-xs font-semibold text-amber-900">
                En attente
              </span>
              Trop-perçu signalé (calculé automatiquement, aucun remboursement créé) : {ligne.montant} €
            </span>
            <button
              type="button"
              onClick={() => setFormulairePaiementId(ligne.paiementId)}
              className="shrink-0 rounded-md border border-amber-300 px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-100"
            >
              Créer le remboursement
            </button>
          </div>
        ))}

      <ListeRemboursements
        remboursements={remboursements}
        onArchive={() => {
          void refresh();
          onRemboursementArchive();
        }}
      />
    </div>
  );
}

// Liste des remboursements d'un bail avec « Archiver » sur chaque ligne
// active (commit 5 des petites suites, décision 6), partagée par la fiche du
// bail (section Remboursements) et « Historique des baux » (commit 5b). Une
// ligne archivée (affichée seulement avec « Afficher les archivés ») est
// grisée, sans bouton. Confirmation qui dit l'effet sur le reste à
// rembourser (texteArchivageRemboursement).
function ListeRemboursements({
  remboursements,
  onArchive
}: {
  remboursements: Remboursement[];
  onArchive: () => void;
}): React.JSX.Element {
  const [remboursementAArchiver, setRemboursementAArchiver] = useState<Remboursement | null>(null);

  return (
    <>
      {remboursements.length === 0 ? (
        <p className="text-sm text-slate-500">Aucun remboursement enregistré.</p>
      ) : (
        <ul className="text-sm text-slate-600">
          {remboursements.map((r) => {
            const motif = libelleMotifRetenue(r.motifRetenue);
            const archive = r.archivedAt !== null;
            return (
              <li
                key={r.id}
                className={`flex items-center justify-between border-b border-slate-100 py-1 ${archive ? ARCHIVED_ROW_CLASSNAME : ""}`}
              >
                <span>
                  {formaterDateCourteFr(r.dateRemboursement)} — {r.type === "trop_percu" ? "Trop-perçu" : "Dépôt de garantie"}
                  {r.commentaire ? ` (${r.commentaire})` : ""}
                  {motif && <span className="text-amber-800"> — Retenue : {motif}</span>}
                  {r.pieceJustificativeNomFichier && (
                    <>
                      {" "}
                      <button
                        type="button"
                        onClick={() => {
                          void telechargerPieceJustificativeRemboursement(r.id);
                        }}
                        className="text-indigo-700 underline hover:text-indigo-900"
                      >
                        Voir le justificatif
                      </button>
                    </>
                  )}
                  {archive && <ArchiveBadge />}
                </span>
                <span className="flex items-center gap-3">
                  <span className="font-medium">{r.montantRembourse} €</span>
                  {!archive && (
                    <button
                      type="button"
                      onClick={() => setRemboursementAArchiver(r)}
                      className="text-xs text-slate-500 hover:text-red-600"
                    >
                      Archiver
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {remboursementAArchiver && (
        <ConfirmationActionModal
          {...texteArchivageRemboursement(remboursementAArchiver)}
          action={() => archiveRemboursement(remboursementAArchiver.id)}
          onTermine={() => {
            setRemboursementAArchiver(null);
            onArchive();
          }}
          onAnnuler={() => setRemboursementAArchiver(null)}
        />
      )}
    </>
  );
}

const PAIEMENT_MODES_TROP_PERCU: PaiementMode[] = ["virement", "cheque", "especes", "caf"];

function NewRemboursementTropPercuForm({
  enAttente,
  onCreated,
  onCancel
}: {
  enAttente: RemboursementEnAttente;
  onCreated: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [montantRembourse, setMontantRembourse] = useState(enAttente.montant);
  const [dateRemboursement, setDateRemboursement] = useState(() => aujourdHuiParis());
  const [mode, setMode] = useState<PaiementMode>("virement");
  const [commentaire, setCommentaire] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(): Promise<void> {
    setError(null);
    setIsSubmitting(true);
    try {
      await createRemboursement({
        bailId: enAttente.bailId,
        paiementId: enAttente.paiementId,
        type: "trop_percu",
        montantOrigine: enAttente.montant,
        montantRembourse,
        ...(commentaire ? { commentaire } : {}),
        dateRemboursement,
        mode
      });
      onCreated();
    } catch (erreur) {
      setError(messageErreurApi(erreur, "Impossible de créer le remboursement"));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="flex flex-wrap items-end gap-2 rounded-md border border-amber-300 bg-white p-2">
      <div className="space-y-0.5">
        <label htmlFor="trop-percu-montant" className="text-xs font-medium text-slate-700">
          Montant remboursé
        </label>
        <input
          id="trop-percu-montant"
          value={montantRembourse}
          onChange={(e) => setMontantRembourse(e.target.value)}
          className="w-24 rounded-md border border-slate-300 px-2 py-1 text-sm"
        />
      </div>
      <div className="space-y-0.5">
        <label htmlFor="trop-percu-date" className="text-xs font-medium text-slate-700">
          Date
        </label>
        <input
          id="trop-percu-date"
          type="date"
          max={aujourdHuiParis()}
          value={dateRemboursement}
          onChange={(e) => setDateRemboursement(e.target.value)}
          className="rounded-md border border-slate-300 px-2 py-1 text-sm"
        />
      </div>
      <div className="space-y-0.5">
        <label htmlFor="trop-percu-mode" className="text-xs font-medium text-slate-700">
          Mode
        </label>
        <select
          id="trop-percu-mode"
          value={mode}
          onChange={(e) => setMode(e.target.value as PaiementMode)}
          className="rounded-md border border-slate-300 px-2 py-1 text-sm"
        >
          {PAIEMENT_MODES_TROP_PERCU.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-0.5">
        <label htmlFor="trop-percu-commentaire" className="text-xs font-medium text-slate-700">
          Commentaire (si écart)
        </label>
        <input
          id="trop-percu-commentaire"
          value={commentaire}
          onChange={(e) => setCommentaire(e.target.value)}
          placeholder="Optionnel"
          className="w-48 rounded-md border border-slate-300 px-2 py-1 text-sm"
        />
      </div>
      <button
        type="button"
        onClick={() => {
          void handleSubmit();
        }}
        disabled={isSubmitting}
        className="rounded-md bg-indigo-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
      >
        {isSubmitting ? "Création…" : "Valider"}
      </button>
      <button type="button" onClick={onCancel} className="text-sm text-slate-500 hover:text-slate-700">
        Annuler
      </button>
      {error && (
        <p role="alert" className="w-full text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

function NewRemboursementDepotForm({
  bailId,
  paiementId,
  montantOrigine,
  suggestion,
  motifInitial = null,
  obligation = null,
  loyerHorsChargesCentimes = null,
  onCreated,
  onCancel
}: {
  bailId: string;
  paiementId: string;
  montantOrigine: string;
  suggestion: string;
  // Préremplissage depuis « Restituer le dépôt » (sortie du locataire,
  // petites suites, commit 11) : motif « provision immeuble collectif »
  // pour la restitution provisoire.
  motifInitial?: RemboursementMotifRetenue | null;
  // Restitution encore due : date limite et majoration INDICATIVE, affichées
  // seulement, jamais enregistrées (décision 11.15).
  obligation?: ObligationEnAttente | null;
  loyerHorsChargesCentimes?: number | null;
  onCreated: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  const [montantRembourse, setMontantRembourse] = useState(suggestion);
  const [dateRemboursement, setDateRemboursement] = useState(() => aujourdHuiParis());
  const [mode, setMode] = useState<PaiementMode>("virement");
  const [commentaire, setCommentaire] = useState("");
  const [motifRetenue, setMotifRetenue] = useState<RemboursementMotifRetenue | "">(motifInitial ?? "");
  const [pieceJustificative, setPieceJustificative] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Toute retenue sur un dépôt de garantie (montant remboursé < montant
  // reçu) exige un motif structuré et un justificatif — même règle que
  // RemboursementsService.create() côté backend (docs/backlog.md, motif de
  // retenue dépôt de garantie).
  const retenueDetectee = montantEnCentimes(montantRembourse) < montantEnCentimes(montantOrigine);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    if (retenueDetectee && (!motifRetenue || !pieceJustificative)) {
      setError("Motif de retenue et justificatif requis : le montant remboursé est inférieur au montant reçu.");
      return;
    }
    setIsSubmitting(true);
    try {
      await createRemboursement(
        {
          bailId,
          paiementId,
          type: "depot_garantie",
          montantOrigine,
          montantRembourse,
          ...(commentaire ? { commentaire } : {}),
          dateRemboursement,
          mode,
          ...(retenueDetectee && motifRetenue ? { motifRetenue } : {})
        },
        retenueDetectee && pieceJustificative ? pieceJustificative : undefined
      );
      onCreated();
    } catch (erreur) {
      setError(messageErreurApi(erreur, "Impossible de créer le remboursement (dépasse-t-il le montant reçu ?)"));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      className="space-y-3 rounded-md border border-slate-200 p-3"
    >
      {obligation && (
        <div className="space-y-1 rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">
          <p>{texteObligation(obligation)}</p>
          <p className="text-xs text-slate-500">Montant reçu à l'origine (base de ce remboursement) : {montantOrigine} €.</p>
          {obligation.majoration && loyerHorsChargesCentimes !== null && (
            <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-amber-900">
              <p>
                <span className="mr-1 rounded bg-amber-200 px-1 text-xs font-semibold uppercase">indicatif</span>
                {texteMajoration(obligation.majoration, loyerHorsChargesCentimes)}
              </p>
              {obligation.majoration.signalementAdresse && <p>{obligation.majoration.signalementAdresse}</p>}
              <p className="text-xs">{MENTION_INDICATIF}</p>
            </div>
          )}
          {/* Q4 (décision du 2026-12-04) : aide à la retenue de régularisation
              définitive, sur le solde du dépôt seulement. */}
          {obligation.nature === "solde" && <p className="text-xs text-slate-600">{AIDE_RETENUE_REGULARISATION_DEFINITIVE}</p>}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label htmlFor="remboursement-depot-montant" className="text-xs font-medium text-slate-700">
            Montant remboursé
          </label>
          <input
            id="remboursement-depot-montant"
            value={montantRembourse}
            onChange={(e) => setMontantRembourse(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-2 py-1 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="remboursement-depot-date" className="text-xs font-medium text-slate-700">
            Date
          </label>
          <input
            id="remboursement-depot-date"
            type="date"
            max={aujourdHuiParis()}
            value={dateRemboursement}
            onChange={(e) => setDateRemboursement(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-2 py-1 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="remboursement-depot-mode" className="text-xs font-medium text-slate-700">
            Mode
          </label>
          <select
            id="remboursement-depot-mode"
            value={mode}
            onChange={(e) => setMode(e.target.value as PaiementMode)}
            className="w-full rounded-md border border-slate-300 px-2 py-1 text-sm"
          >
            {PAIEMENT_MODES_REMBOURSEMENT.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="remboursement-depot-commentaire" className="text-xs font-medium text-slate-700">
            Commentaire (recommandé si écart avec le montant reçu)
          </label>
          <input
            id="remboursement-depot-commentaire"
            value={commentaire}
            onChange={(e) => setCommentaire(e.target.value)}
            placeholder="Ex. retenue pour dégradations constatées"
            className="w-full rounded-md border border-slate-300 px-2 py-1 text-sm"
          />
        </div>
      </div>

      {retenueDetectee && (
        <div className="grid grid-cols-2 gap-3 rounded-md border border-amber-200 bg-amber-50 p-2">
          <div className="space-y-1">
            <label htmlFor="remboursement-depot-motif" className="text-xs font-medium text-amber-900">
              Motif de la retenue
            </label>
            <select
              id="remboursement-depot-motif"
              required
              value={motifRetenue}
              onChange={(e) => setMotifRetenue(e.target.value as RemboursementMotifRetenue)}
              className="w-full rounded-md border border-slate-300 px-2 py-1 text-sm"
            >
              <option value="">— Sélectionner —</option>
              {REMBOURSEMENT_MOTIFS_RETENUE.map(({ value, libelle }) => (
                <option key={value} value={value}>
                  {libelle}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="remboursement-depot-justificatif" className="text-xs font-medium text-amber-900">
              Justificatif (photo, devis...)
            </label>
            <input
              id="remboursement-depot-justificatif"
              type="file"
              required
              onChange={(e) => setPieceJustificative(e.target.files?.[0] ?? null)}
              className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
            />
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <div className="flex gap-3">
        <button
          type="submit"
          disabled={isSubmitting}
          className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
        >
          {isSubmitting ? "Création…" : "Valider le remboursement"}
        </button>
        <button type="button" onClick={onCancel} className="text-sm text-slate-500 hover:text-slate-700">
          Annuler
        </button>
      </div>
    </form>
  );
}

// Bail existant (saisi avant le contrôle) au-delà du plafond légal : jamais
// bloqué ni réécrit (décision 2 du lot A, 2026-12-11), seulement signalé.
// Comparé au loyer hors charges à la signature, avant toute révision ou
// correction (point 39, décision 2 du 2026-12-19), calculé par le serveur.
function AvertissementPlafondDepotFiche({ bail }: { bail: Bail }): React.JSX.Element | null {
  const alerte = alertePlafondDepot(bail.typeBail, bail.loyerSignature, bail.depotGarantie);
  if (alerte === null) {
    return null;
  }
  return (
    <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
      <p className="font-medium">Dépôt supérieur au plafond légal</p>
      <p>{alerte}</p>
      <p className="text-xs">Ce bail n'est ni bloqué ni modifié. Le bail Word ne peut pas être généré avec ce montant.</p>
    </div>
  );
}

// Indication du plafond légal sous le champ dépôt, et avertissement si la
// saisie le dépasse (lot A du 2026-12-11). Le serveur reste l'arbitre.
function AidePlafondDepot({
  typeBail,
  loyer,
  depot
}: {
  typeBail: BailTypeBail;
  loyer: string;
  depot: string;
}): React.JSX.Element {
  const alerte = alertePlafondDepot(typeBail, loyer, depot);
  return (
    <>
      <p className="text-xs text-slate-500">{indicationPlafondDepot(typeBail, loyer)}</p>
      {/* Pas de role="alert" : seule l'erreur du serveur en porte un. */}
      {alerte && <p className="text-xs text-amber-800">{alerte}</p>}
    </>
  );
}

function EditBailForm({ bail, onSaved }: { bail: Bail; onSaved: () => void }): React.JSX.Element {
  const estBrouillon = bail.statut === "brouillon";
  const loyerModifiable = estBrouillon || bail.loyerMensuel === null;
  const [typeBail, setTypeBail] = useState<BailTypeBail>(bail.typeBail);
  const [dateDebut, setDateDebut] = useState(bail.dateDebut);
  const [dateFin, setDateFin] = useState(bail.dateFin ?? "");
  const [dateSignature, setDateSignature] = useState(bail.dateSignature ?? "");
  const [loyerMensuel, setLoyerMensuel] = useState(bail.loyerMensuel ?? "");
  const [depotGarantie, setDepotGarantie] = useState(bail.depotGarantie ?? "");
  const [provisionsCharges, setProvisionsCharges] = useState(bail.provisionsCharges ?? "");
  const [jourEcheance, setJourEcheance] = useState(bail.jourEcheance?.toString() ?? "");
  const [trimestreReferenceRevision, setTrimestreReferenceRevision] = useState(
    bail.trimestreReferenceRevision?.toString() ?? ""
  );
  const [assuranceLoyersImpayes, setAssuranceLoyersImpayes] = useState(bail.assuranceLoyersImpayes);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      await updateBail(bail.id, {
        // Dépôt et type verrouillés hors brouillon (lot A du 2026-12-11,
        // art. 22, al. 6) : jamais envoyés, le serveur les refuserait.
        ...(estBrouillon && { typeBail }),
        // Date de début figée hors brouillon (serveur, 409) : l'envoyer
        // faisait échouer toute modification d'un bail actif depuis cet
        // écran (défaut trouvé au lot A, 2026-12-11).
        ...(estBrouillon && { dateDebut }),
        // Bail en préavis : la date de fin se modifie depuis la carte
        // « Préavis » (le backend la refuse ici, décision 12).
        ...(dateFin && bail.statut !== "preavis" && { dateFin }),
        ...(dateSignature && { dateSignature }),
        // Lot B4 : loyer verrouillé hors brouillon (« Corriger le loyer »
        // ou une révision) ; un ancien bail sans loyer peut recevoir le sien.
        ...(loyerModifiable && loyerMensuel && { loyerMensuel }),
        ...(estBrouillon && depotGarantie && { depotGarantie }),
        // Lot 5, D2 : provisions verrouillées hors brouillon (« Corriger les
        // provisions », fiche du bail).
        ...(estBrouillon && provisionsCharges && { provisionsCharges }),
        ...(jourEcheance && { jourEcheance: Number(jourEcheance) }),
        ...(trimestreReferenceRevision && { trimestreReferenceRevision: Number(trimestreReferenceRevision) }),
        assuranceLoyersImpayes
      });
      onSaved();
    } catch (erreur) {
      setError(messageErreurApi(erreur, "Impossible de modifier le bail"));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      className="space-y-4 rounded-lg border border-slate-200 p-4"
    >
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1">
          <label htmlFor="bail-edit-type" className="text-sm font-medium text-slate-700">
            Type
          </label>
          <select
            id="bail-edit-type"
            value={typeBail}
            onChange={(event) => setTypeBail(event.target.value as BailTypeBail)}
            disabled={!estBrouillon}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-slate-500"
          >
            {BAIL_TYPES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-edit-date-debut" className="text-sm font-medium text-slate-700">
            Date de début
          </label>
          <input
            id="bail-edit-date-debut"
            type="date"
            required
            value={dateDebut}
            onChange={(event) => setDateDebut(event.target.value)}
            disabled={!estBrouillon}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-slate-500"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-edit-date-fin" className="text-sm font-medium text-slate-700">
            Date de fin
          </label>
          <input
            id="bail-edit-date-fin"
            type="date"
            value={dateFin}
            onChange={(event) => setDateFin(event.target.value)}
            disabled={bail.statut === "preavis"}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-slate-500"
          />
          {bail.statut === "preavis" && (
            <p className="text-xs text-slate-500">Bail en préavis : la date de fin se modifie depuis la carte « Préavis ».</p>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-edit-date-signature" className="text-sm font-medium text-slate-700">
            Date de signature
          </label>
          <input
            id="bail-edit-date-signature"
            type="date"
            value={dateSignature}
            onChange={(event) => setDateSignature(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-edit-loyer" className="text-sm font-medium text-slate-700">
            Loyer mensuel
          </label>
          <input
            id="bail-edit-loyer"
            value={loyerMensuel}
            onChange={(event) => setLoyerMensuel(event.target.value)}
            disabled={!loyerModifiable}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-slate-500"
          />
          {!loyerModifiable && (
            <p className="text-xs text-slate-500">
              Hors brouillon, le loyer se change par « Corriger le loyer » ou « Révision faite hors Briky » (fiche du bail), ou par la révision proposée dans Tâches.
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-edit-depot" className="text-sm font-medium text-slate-700">
            Dépôt de garantie
          </label>
          <input
            id="bail-edit-depot"
            value={depotGarantie}
            onChange={(event) => setDepotGarantie(event.target.value)}
            disabled={!estBrouillon}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-slate-500"
          />
          {estBrouillon ? (
            <AidePlafondDepot typeBail={typeBail} loyer={loyerMensuel} depot={depotGarantie} />
          ) : (
            <p className="text-xs text-slate-500">{texteVerrouDepot()}</p>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-edit-provisions-charges" className="text-sm font-medium text-slate-700">
            Provisions pour charges
          </label>
          <input
            id="bail-edit-provisions-charges"
            value={provisionsCharges}
            onChange={(event) => setProvisionsCharges(event.target.value)}
            disabled={!estBrouillon}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-slate-500"
          />
          {!estBrouillon && (
            <p className="text-xs text-slate-500">
              Hors brouillon, les provisions se changent par « Corriger les provisions » (fiche du bail), avec une date d'effet et un motif.
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-edit-jour-echeance" className="text-sm font-medium text-slate-700">
            Jour d'échéance (1-28)
          </label>
          <input
            id="bail-edit-jour-echeance"
            type="number"
            min={1}
            max={28}
            value={jourEcheance}
            onChange={(event) => setJourEcheance(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="bail-edit-trimestre-revision" className="text-sm font-medium text-slate-700">
            Trimestre IRL de référence (1-4)
          </label>
          <input
            id="bail-edit-trimestre-revision"
            type="number"
            min={1}
            max={4}
            value={trimestreReferenceRevision}
            onChange={(event) => setTrimestreReferenceRevision(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <CaseAssuranceLoyersImpayes
          id="bail-edit-assurance-loyers-impayes"
          coche={assuranceLoyersImpayes}
          onChange={setAssuranceLoyersImpayes}
        />
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={isSubmitting}
        className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
      >
        {isSubmitting ? "Enregistrement…" : "Enregistrer"}
      </button>
    </form>
  );
}

function AttachLocataireForm({
  bailId,
  locatairesDisponibles,
  onAttached
}: {
  bailId: string;
  locatairesDisponibles: Locataire[];
  onAttached: () => void;
}): React.JSX.Element {
  const [locataireId, setLocataireId] = useState(locatairesDisponibles[0]?.id ?? "");
  const [role, setRole] = useState<BailLocataireRole>("titulaire");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      await createBailLocataire({ bailId, locataireId, role });
      onAttached();
    } catch {
      setError("Impossible de rattacher ce locataire");
    } finally {
      setIsSubmitting(false);
    }
  }

  if (locatairesDisponibles.length === 0) {
    return <p className="mt-1 text-sm text-slate-500">Tous les locataires existants sont déjà rattachés.</p>;
  }

  return (
    <form
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
      className="mt-2 flex items-center gap-3 rounded-md border border-slate-200 p-3"
    >
      <select
        id="bail-attach-locataire"
        value={locataireId}
        onChange={(event) => setLocataireId(event.target.value)}
        className="rounded-md border border-slate-300 px-2 py-1 text-sm"
      >
        {locatairesDisponibles.map((locataire) => (
          <option key={locataire.id} value={locataire.id}>
            {locataire.prenom} {locataire.nom}
          </option>
        ))}
      </select>
      <select
        id="bail-attach-role"
        value={role}
        onChange={(event) => setRole(event.target.value as BailLocataireRole)}
        className="rounded-md border border-slate-300 px-2 py-1 text-sm"
      >
        {ROLES.map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={isSubmitting}
        className="rounded-md bg-indigo-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
      >
        {isSubmitting ? "Ajout…" : "Rattacher"}
      </button>
    </form>
  );
}

export function HistoriqueBauxTab({ appartement }: { appartement: Appartement }): React.JSX.Element {
  const [baux, setBaux] = useState<Bail[]>([]);
  // Remboursements des baux de l'historique (commit 5b des petites suites) :
  // le remède « archivez d'abord le remboursement » reste accessible quand
  // le bail n'est plus le bail en cours (nouveau bail, bail archivé).
  const [remboursements, setRemboursements] = useState<Remboursement[]>([]);
  const [bauxDeplies, setBauxDeplies] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  // Échec de chargement des remboursements d'un bail : signalé à part, la
  // liste des baux reste affichée (relecture du commit 5b).
  const [erreurRemboursements, setErreurRemboursements] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const refresh = useCallback(async () => {
    let historique: Bail[];
    try {
      const tous = await listBaux({ appartementId: appartement.id });
      historique = tous.filter((bail) => !STATUTS_BAIL_EN_COURS.has(bail.statut));
      setBaux(historique);
      setError(null);
    } catch {
      setError("Impossible de charger l'historique des baux");
      return;
    }
    const parBail = await Promise.allSettled(historique.map((bail) => listRemboursements({ bailId: bail.id })));
    setRemboursements(parBail.flatMap((resultat) => (resultat.status === "fulfilled" ? resultat.value : [])));
    setErreurRemboursements(parBail.some((resultat) => resultat.status === "rejected"));
  }, [appartement.id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (error) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {error}
      </p>
    );
  }

  const visibles = bauxHistoriqueVisibles(baux, remboursements, showArchived);
  const remboursementsVisibles = remboursementsParBail(remboursements, showArchived);
  const basculer = (bailId: string): void =>
    setBauxDeplies((actuels) => {
      const suivants = new Set(actuels);
      if (suivants.has(bailId)) {
        suivants.delete(bailId);
      } else {
        suivants.add(bailId);
      }
      return suivants;
    });

  return (
    <div>
      <div className="flex items-center justify-end">
        <ArchiveToggle show={showArchived} onToggle={() => setShowArchived((value) => !value)} />
      </div>

      {erreurRemboursements && (
        <p role="alert" className="mt-2 text-sm text-red-600">
          Impossible de charger les remboursements de certains baux.
        </p>
      )}

      {visibles.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">Aucun bail antérieur.</p>
      ) : (
        <table className="mt-2 w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-slate-500">
              <th className="py-2 font-medium">Type</th>
              <th className="py-2 font-medium">Début</th>
              <th className="py-2 font-medium">Fin</th>
              <th className="py-2 font-medium">Loyer</th>
              <th className="py-2 font-medium">Statut</th>
              <th className="py-2 font-medium" />
            </tr>
          </thead>
          <tbody>
            {visibles.map((bail) => {
              const duBail = remboursementsVisibles.get(bail.id);
              const deplie = duBail !== undefined && bauxDeplies.has(bail.id);
              return (
                <Fragment key={bail.id}>
                  <tr
                    className={`border-b border-slate-100 ${bail.statut === "archive" ? ARCHIVED_ROW_CLASSNAME : ""}`}
                  >
                    <td className="py-2">{bail.typeBail}</td>
                    <td className="py-2">{formaterDateCourteFr(bail.dateDebut)}</td>
                    <td className="py-2">{dateOuTiret(bail.dateFin)}</td>
                    <td className="py-2">{bail.loyerMensuel ? `${bail.loyerMensuel} €` : "—"}</td>
                    <td className="py-2">
                      {libelleStatutBail(bail.statut)}
                      {bail.statut === "archive" && <ArchiveBadge />}
                    </td>
                    <td className="py-2 text-right">
                      {duBail && (
                        <button
                          type="button"
                          onClick={() => basculer(bail.id)}
                          aria-expanded={deplie}
                          className="text-xs text-indigo-700 underline hover:text-indigo-900"
                        >
                          {libelleBoutonRemboursements(duBail.nbActifs)}
                        </button>
                      )}
                    </td>
                  </tr>
                  {deplie && (
                    <tr className="border-b border-slate-100">
                      <td colSpan={6} className="py-2 pl-4">
                        <ListeRemboursements remboursements={duBail.lignes} onArchive={() => void refresh()} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
