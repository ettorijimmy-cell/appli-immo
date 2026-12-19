import {
  choixReparationPreavis,
  classerPreavisARegulariser,
  dateFinPreavisProposee,
  dureePreavisProposee,
  estDateIsoValide,
  formaterDateCourteFr,
  motifClotureReparationPreavis,
  type PreavisARegulariser
} from "core";
import { useEffect, useState, type FormEvent } from "react";
import { ConfirmationActionModal } from "../components/ConfirmationActionModal";
import { aujourdHuiParis } from "../lib/date-paris";
import {
  avertissementPreavisEcoule,
  libelleChoixReparationPreavis,
  libelleDureePreavis,
  LIBELLES_AUTEUR_PREAVIS,
  LIBELLES_MODE_REMISE_PREAVIS,
  LIBELLES_MOTIF_PREAVIS_REDUIT,
  texteAnnulationPreavis,
  texteCorrectionPreavis,
  texteDateFinProposee,
  texteDeclarationPreavis,
  texteEncadreReparationPreavis,
  texteRappelLoyerPreavis,
  texteReparationPreavis,
  texteResultatPreavis,
  type ReparationAConfirmer
} from "../lib/textes-preavis";
import {
  annulerPreavis,
  apercuReparationPreavis,
  corrigerPreavis,
  declarerPreavis,
  reparerPreavis,
  type AnnulationPreavisInput,
  type AuteurPreavis,
  type Bail,
  type DeclarationPreavisInput,
  type ModeRemisePreavis,
  type MotifPreavisReduit,
  type Preavis,
  type PreavisDuBail,
  type ReparationPreavisInput,
  type ResultatActionPreavis
} from "../locataires/api";

type ActionEnAttente =
  | { type: "declaration"; input: DeclarationPreavisInput }
  | { type: "correction"; input: DeclarationPreavisInput }
  | { type: "annulation"; input: AnnulationPreavisInput }
  | { type: "reparation"; input: ReparationPreavisInput };

type PreavisIncoherent = Extract<PreavisARegulariser, { motif: "preavis_incoherent" }>;

// Préavis d'un bail (résiliation, conception 2 « vrai préavis ») : bouton
// « Préavis reçu » sur un bail actif ; carte « Préavis » (corriger, annuler,
// historique) sur un bail en préavis. Chaque action passe par une
// confirmation (ConfirmationActionModal), qui affiche aussi les refus de
// l'API (409, dont « déjà remboursé »).
// Préavis incohérent (commit 9 des petites suites) : même classement que la
// carte « Préavis à régulariser » ; un encadré par forme et un seul bouton
// « Réparer le préavis » remplacent les actions normales (refusées par le
// serveur). La section s'affiche aussi pour un bail ni actif ni en préavis
// dès qu'une ligne de préavis est restée ouverte.
export function PreavisSection({
  bail,
  numeroAppartement,
  preavis,
  onChanged
}: {
  bail: Bail;
  numeroAppartement: string;
  // null tant que non chargé.
  preavis: PreavisDuBail | null;
  onChanged: () => void;
}): React.JSX.Element | null {
  const [formulaire, setFormulaire] = useState<"aucun" | "declaration" | "correction" | "annulation" | "reparation">("aucun");
  const [enAttente, setEnAttente] = useState<ActionEnAttente | null>(null);
  // `avertissement` : lot 5, P1 (révision de loyer intervenue pendant les
  // mois recalculés ou recréés par une correction ou une annulation).
  const [resultat, setResultat] = useState<{ texte: string | null; avertissement: string | null } | null>(null);
  // Aperçu des échéances à créer, demandé avant la confirmation d'une
  // réparation (refus du serveur affiché ici, rien n'est écrit).
  const [apercuEnCours, setApercuEnCours] = useState(false);
  const [erreurApercu, setErreurApercu] = useState<string | null>(null);

  const actif = preavis?.actif ?? null;
  if (bail.statut !== "actif" && bail.statut !== "preavis" && actif === null) {
    return null;
  }
  const historique = preavis?.historique ?? [];
  // null tant que le préavis n'est pas chargé : aucune action proposée.
  const classement =
    preavis === null
      ? null
      : classerPreavisARegulariser(
          { statut: bail.statut, dateFin: bail.dateFin },
          actif ? { dateFin: actif.dateFin } : null,
          aujourdHuiParis()
        );
  const incoherent: PreavisIncoherent | null = classement?.motif === "preavis_incoherent" ? classement : null;
  const datesVues = { dateFinBailVue: bail.dateFin, dateFinPreavisVue: actif?.dateFin ?? null };

  async function preparerReparation(input: Omit<ReparationPreavisInput, "echeancesACreerVues">): Promise<void> {
    setErreurApercu(null);
    setApercuEnCours(true);
    try {
      const { echeancesACreer } = await apercuReparationPreavis(bail.id, {
        choix: input.choix,
        ...(input.declaration ? { dateFin: input.declaration.dateFin } : {})
      });
      setEnAttente({
        type: "reparation",
        input: { ...input, echeancesACreerVues: echeancesACreer.map(({ dateEcheance, montant }) => ({ dateEcheance, montant })) }
      });
    } catch (erreur) {
      setErreurApercu(erreur instanceof Error ? erreur.message : "Impossible de préparer la réparation du préavis.");
    } finally {
      setApercuEnCours(false);
    }
  }

  async function executer(action: ActionEnAttente): Promise<ResultatActionPreavis> {
    const reponse =
      action.type === "declaration"
        ? await declarerPreavis(bail.id, action.input)
        : action.type === "correction"
          ? await corrigerPreavis(bail.id, action.input)
          : action.type === "reparation"
            ? await reparerPreavis(bail.id, action.input)
            : await annulerPreavis(bail.id, action.input);
    setResultat({ texte: texteResultatPreavis(reponse.realignement), avertissement: reponse.avertissement ?? null });
    return reponse;
  }

  const texteConfirmation = (() => {
    if (!enAttente) {
      return null;
    }
    if (enAttente.type === "declaration") {
      return texteDeclarationPreavis({ numeroAppartement, auteur: enAttente.input.auteur, dateFin: enAttente.input.dateFin });
    }
    if (enAttente.type === "correction" && actif) {
      return texteCorrectionPreavis({ numeroAppartement, ancienneFin: actif.dateFin, nouvelleFin: enAttente.input.dateFin });
    }
    if (enAttente.type === "reparation") {
      const reparation = reparationAConfirmer(enAttente.input, bail, actif);
      return reparation ? texteReparationPreavis({ numeroAppartement, ...reparation }) : null;
    }
    if (enAttente.type === "annulation" && actif) {
      return texteAnnulationPreavis({
        numeroAppartement,
        dateFinPreavis: actif.dateFin,
        dateFinBailAvant: actif.dateFinBailAvant,
        dateAccord: enAttente.input.dateAccord
      });
    }
    return null;
  })();

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-4">
      <h3 className="text-sm font-semibold text-slate-700">Préavis</h3>

      {resultat?.texte && (
        <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {resultat.texte}
        </p>
      )}
      {resultat?.avertissement && (
        <p
          role="note"
          aria-label="Avertissement du préavis"
          className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          {resultat.avertissement}
        </p>
      )}

      {bail.statut === "actif" &&
        !incoherent &&
        (formulaire === "declaration" ? (
          <FormulairePreavis
            typeBail={bail.typeBail}
            initial={null}
            libelleValider="Continuer"
            onValider={(input) => setEnAttente({ type: "declaration", input })}
            onAbandon={() => setFormulaire("aucun")}
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              setResultat(null);
              setFormulaire("declaration");
            }}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Préavis reçu
          </button>
        ))}

      {incoherent && (
        <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p role="alert">{texteEncadreReparationPreavis(incoherent)}</p>
          {erreurApercu && <p className="rounded-md bg-red-50 px-3 py-2 text-red-800">{erreurApercu}</p>}
          {apercuEnCours && <p className="text-amber-800">Calcul des échéances…</p>}
          {formulaire === "reparation" && incoherent.forme === "sans_preavis_actif" ? (
            <FormulairePreavis
              typeBail={bail.typeBail}
              initial={null}
              dateFinInitiale={bail.dateFin}
              libelleValider="Continuer"
              onValider={(declaration) =>
                void preparerReparation({ forme: incoherent.forme, choix: "enregistrer_preavis_manquant", ...datesVues, declaration })
              }
              onAbandon={() => setFormulaire("aucun")}
            />
          ) : formulaire === "reparation" && incoherent.forme === "date_fin_divergente" ? (
            <ChoixDateReparation
              incoherent={incoherent}
              onValider={(choix) => void preparerReparation({ forme: incoherent.forme, choix, ...datesVues })}
              onAbandon={() => setFormulaire("aucun")}
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                setResultat(null);
                setErreurApercu(null);
                if (incoherent.forme === "preavis_actif_hors_preavis") {
                  void preparerReparation({ forme: incoherent.forme, choix: "clore_preavis", ...datesVues });
                } else {
                  setFormulaire("reparation");
                }
              }}
              disabled={apercuEnCours}
              className="rounded-md border border-amber-400 bg-white px-3 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
            >
              Réparer le préavis
            </button>
          )}
        </div>
      )}

      {actif && (bail.statut === "preavis" || incoherent) && (
        <>
          <CartePreavis preavis={actif} />
          {(() => {
            const avertissement = incoherent ? null : avertissementPreavisEcoule(actif.dateFin, aujourdHuiParis());
            return avertissement ? (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">{avertissement}</p>
            ) : null;
          })()}
          {incoherent ? null : formulaire === "correction" ? (
            <FormulairePreavis
              typeBail={bail.typeBail}
              initial={actif}
              libelleValider="Continuer"
              onValider={(input) => setEnAttente({ type: "correction", input })}
              onAbandon={() => setFormulaire("aucun")}
            />
          ) : formulaire === "annulation" ? (
            <FormulaireAccordAnnulation
              preavis={actif}
              onValider={(input) => setEnAttente({ type: "annulation", input })}
              onAbandon={() => setFormulaire("aucun")}
            />
          ) : (
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => {
                  setResultat(null);
                  setFormulaire("correction");
                }}
                className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Corriger
              </button>
              <button
                type="button"
                onClick={() => {
                  setResultat(null);
                  setFormulaire("annulation");
                }}
                className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Annuler le préavis
              </button>
            </div>
          )}
        </>
      )}

      {historique.length > 0 && (
        <details className="text-sm text-slate-600">
          <summary className="cursor-pointer">Historique du préavis ({historique.length})</summary>
          <ul className="mt-2 space-y-1">
            {historique.map((ligne) => (
              <li key={ligne.id}>
                {LIBELLES_AUTEUR_PREAVIS[ligne.auteur]}, reçu le {formaterDateCourteFr(ligne.dateReception)}, fin au{" "}
                {formaterDateCourteFr(ligne.dateFin)} — {libelleMotifFin(ligne.motifFin)}
                {ligne.dateAccordAnnulation && `, accord de l'autre partie obtenu le ${formaterDateCourteFr(ligne.dateAccordAnnulation)}`}
              </li>
            ))}
          </ul>
        </details>
      )}

      {enAttente && texteConfirmation && (
        <ConfirmationActionModal
          {...texteConfirmation}
          action={() => executer(enAttente)}
          onTermine={() => {
            setEnAttente(null);
            setFormulaire("aucun");
            onChanged();
          }}
          onAnnuler={() => setEnAttente(null)}
        />
      )}
    </div>
  );
}

// Ce que la confirmation doit décrire, d'après la saisie et l'état affiché.
function reparationAConfirmer(
  input: ReparationPreavisInput,
  bail: Bail,
  actif: Preavis | null
): ReparationAConfirmer | null {
  const echeancesACreer = input.echeancesACreerVues;
  switch (input.choix) {
    case "enregistrer_preavis_manquant":
      return input.declaration
        ? {
            choix: input.choix,
            dateFinBail: bail.dateFin,
            auteur: input.declaration.auteur,
            dateFin: input.declaration.dateFin,
            echeancesACreer
          }
        : null;
    case "date_du_preavis":
      return actif ? { choix: input.choix, dateFinBail: bail.dateFin, dateFinPreavis: actif.dateFin, echeancesACreer } : null;
    case "date_du_bail":
      return actif && bail.dateFin
        ? { choix: input.choix, dateFinBail: bail.dateFin, dateFinPreavis: actif.dateFin, echeancesACreer }
        : null;
    case "clore_preavis":
      return actif && bail.statut !== "preavis"
        ? {
            choix: input.choix,
            dateFinPreavis: actif.dateFin,
            motifFin: motifClotureReparationPreavis(bail.statut, bail.dateResiliation),
            bailActif: bail.statut === "actif",
            echeancesACreer
          }
        : null;
  }
}

// Forme 2 : la date du préavis ou celle du bail (si elle est renseignée).
function ChoixDateReparation({
  incoherent,
  onValider,
  onAbandon
}: {
  incoherent: PreavisIncoherent;
  onValider: (choix: "date_du_preavis" | "date_du_bail") => void;
  onAbandon: () => void;
}): React.JSX.Element {
  const choix = choixReparationPreavis(incoherent).filter(
    (valeur): valeur is "date_du_preavis" | "date_du_bail" => valeur === "date_du_preavis" || valeur === "date_du_bail"
  );
  // Aucun choix présélectionné : la portée est financière (relecture du
  // commit 9).
  const [retenu, setRetenu] = useState<"date_du_preavis" | "date_du_bail" | null>(null);
  return (
    <fieldset className="space-y-2">
      <legend className="font-medium">Quelle date est la bonne ?</legend>
      {choix.map((valeur) => (
        <label key={valeur} className="flex items-center gap-2">
          <input type="radio" name="reparation-preavis-date" value={valeur} checked={retenu === valeur} onChange={() => setRetenu(valeur)} />
          {libelleChoixReparationPreavis(valeur, incoherent)}
        </label>
      ))}
      <div className="flex gap-3">
        <button
          type="button"
          disabled={retenu === null}
          onClick={() => {
            if (retenu !== null) {
              onValider(retenu);
            }
          }}
          className="rounded-md bg-slate-700 px-3 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          Continuer
        </button>
        <button type="button" onClick={onAbandon} className="text-slate-500 hover:text-slate-700">
          Abandonner
        </button>
      </div>
    </fieldset>
  );
}

// Annulation d'un préavis (point 32, décision 2 de Jimmy du 2026-12-19) :
// un congé délivré ne s'annule qu'avec l'accord de l'autre partie. Case
// obligatoire et date de l'accord (pas avant la réception du congé, pas
// après aujourd'hui) ; le serveur reste l'arbitre. Puis la confirmation.
function FormulaireAccordAnnulation({
  preavis,
  onValider,
  onAbandon
}: {
  preavis: Preavis;
  onValider: (input: AnnulationPreavisInput) => void;
  onAbandon: () => void;
}): React.JSX.Element {
  const [accord, setAccord] = useState(false);
  const [dateAccord, setDateAccord] = useState("");
  const autrePartie = preavis.auteur === "locataire" ? "le bailleur" : "le locataire";
  const pret = accord && estDateIsoValide(dateAccord);

  function valider(event: FormEvent): void {
    event.preventDefault();
    if (pret) {
      onValider({ accordAutrePartie: true, dateAccord });
    }
  }

  return (
    <form onSubmit={valider} aria-label="Accord pour annuler le préavis" className="space-y-2 rounded-md border border-slate-200 p-3 text-sm">
      <p className="text-slate-600">
        Un congé délivré ne s'annule qu'avec l'accord de l'autre partie ({autrePartie}, le congé venant{" "}
        {preavis.auteur === "locataire" ? "du locataire" : "du bailleur"}).
      </p>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={accord} onChange={(event) => setAccord(event.target.checked)} />
        Accord de l'autre partie obtenu
      </label>
      <label className="block space-y-1">
        <span className="text-slate-700">Date de l'accord</span>
        <input
          type="date"
          value={dateAccord}
          min={preavis.dateReception}
          max={aujourdHuiParis()}
          onChange={(event) => setDateAccord(event.target.value)}
          className="block rounded-md border border-slate-300 px-3 py-2"
        />
      </label>
      <div className="flex gap-3">
        <button
          type="submit"
          disabled={!pret}
          className="rounded-md bg-slate-900 px-3 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          Continuer
        </button>
        <button type="button" onClick={onAbandon} className="text-slate-500 hover:text-slate-700">
          Abandonner
        </button>
      </div>
    </form>
  );
}

function libelleMotifFin(motif: Preavis["motifFin"]): string {
  switch (motif) {
    case "corrige":
      return "corrigé";
    case "annule":
      return "annulé";
    case "resilie":
      return "clos par la résiliation";
    default:
      return "en cours";
  }
}

function CartePreavis({ preavis }: { preavis: Preavis }): React.JSX.Element {
  return (
    <dl className="grid grid-cols-2 gap-x-8 text-sm">
      <div className="flex justify-between border-b border-slate-100 py-1">
        <dt className="text-slate-500">Auteur</dt>
        <dd>{LIBELLES_AUTEUR_PREAVIS[preavis.auteur]}</dd>
      </div>
      <div className="flex justify-between border-b border-slate-100 py-1">
        <dt className="text-slate-500">Reçu le</dt>
        <dd>{formaterDateCourteFr(preavis.dateReception)}</dd>
      </div>
      <div className="flex justify-between border-b border-slate-100 py-1">
        <dt className="text-slate-500">Mode de remise</dt>
        <dd>{preavis.modeRemise ? LIBELLES_MODE_REMISE_PREAVIS[preavis.modeRemise] : "—"}</dd>
      </div>
      <div className="flex justify-between border-b border-slate-100 py-1">
        <dt className="text-slate-500">Durée</dt>
        <dd>{libelleDureePreavis(preavis.dureeMois)}</dd>
      </div>
      <div className="flex justify-between border-b border-slate-100 py-1">
        <dt className="text-slate-500">Motif de préavis réduit</dt>
        <dd>{preavis.motifReduit ? LIBELLES_MOTIF_PREAVIS_REDUIT[preavis.motifReduit] : "—"}</dd>
      </div>
      <div className="flex justify-between border-b border-slate-100 py-1">
        <dt className="text-slate-500">Fin du préavis</dt>
        <dd>
          {formaterDateCourteFr(preavis.dateFin)}
          {preavis.dateFin !== preavis.dateFinProposee && (
            <span className="text-slate-500"> (proposée : {formaterDateCourteFr(preavis.dateFinProposee)})</span>
          )}
        </dd>
      </div>
    </dl>
  );
}

// Formulaire de déclaration ou de correction (déclaration complète). La
// durée et la date de fin sont PROPOSÉES par Briky (packages/core,
// dureePreavisProposee et dateFinPreavisProposee), toujours modifiables ; la
// date de fin doit être confirmée explicitement (décision 1).
// dateFinInitiale : réparation d'un préavis manquant (commit 9), date de fin
// préremplie avec celle du bail et gardée telle quelle (la proposition
// reste affichée, la date reste modifiable).
export function FormulairePreavis({
  typeBail,
  initial,
  dateFinInitiale = null,
  libelleValider,
  onValider,
  onAbandon
}: {
  typeBail: Bail["typeBail"];
  initial: Preavis | null;
  dateFinInitiale?: string | null;
  libelleValider: string;
  onValider: (input: DeclarationPreavisInput) => void;
  onAbandon: () => void;
}): React.JSX.Element {
  const [auteur, setAuteur] = useState<AuteurPreavis>(initial?.auteur ?? "locataire");
  const [dateReception, setDateReception] = useState(initial?.dateReception ?? "");
  const [modeRemise, setModeRemise] = useState<ModeRemisePreavis | "">(initial?.modeRemise ?? "");
  const [motifReduit, setMotifReduit] = useState<MotifPreavisReduit | "">(initial?.motifReduit ?? "");
  // Décision 7 du 2026-12-19 (art. 15 I) : justificatif joint au congé.
  // Aide à la saisie seulement (rien en base) : décochée à l'ouverture, la
  // durée enregistrée d'une correction reste celle du préavis.
  const [justificatifJoint, setJustificatifJoint] = useState(false);
  const [dureeMois, setDureeMois] = useState(initial?.dureeMois ?? dureePreavisProposee(typeBail, "locataire"));
  const [dateFin, setDateFin] = useState(initial?.dateFin ?? dateFinInitiale ?? "");
  const [dateFinConfirmee, setDateFinConfirmee] = useState(false);

  // Motif seulement pour un congé du locataire sur un bail vide.
  const motifPossible = typeBail === "vide" && auteur === "locataire";
  const motif = motifPossible && motifReduit !== "" ? motifReduit : null;
  const dureeValide = Number.isInteger(dureeMois) && dureeMois >= 1 && dureeMois <= 6;
  const dateProposee = estDateIsoValide(dateReception) && dureeValide ? dateFinPreavisProposee(dateReception, dureeMois) : null;

  // Une nouvelle proposition (réception ou durée changée) remplace la date
  // de fin et redemande la confirmation.
  useEffect(() => {
    const remplacer = initial === null ? dateFinInitiale === null : dateProposee !== initial.dateFinProposee;
    if (dateProposee !== null && remplacer) {
      setDateFin(dateProposee);
      setDateFinConfirmee(false);
    }
    // Seule la proposition déclenche ce recalage (initial ne change pas
    // pendant la vie du formulaire).
  }, [dateProposee]);

  function changerAuteurOuMotif(
    nouvelAuteur: AuteurPreavis,
    nouveauMotif: MotifPreavisReduit | "",
    nouveauJustificatif: boolean = justificatifJoint
  ): void {
    setAuteur(nouvelAuteur);
    setMotifReduit(nouveauMotif);
    setJustificatifJoint(nouveauJustificatif);
    const motifRetenu = typeBail === "vide" && nouvelAuteur === "locataire" && nouveauMotif !== "" ? nouveauMotif : null;
    setDureeMois(dureePreavisProposee(typeBail, nouvelAuteur, motifRetenu, nouveauJustificatif));
  }

  const peutValider = estDateIsoValide(dateReception) && dureeValide && estDateIsoValide(dateFin) && dateFinConfirmee;

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!peutValider) {
      return;
    }
    onValider({
      auteur,
      dateReception,
      modeRemise: modeRemise === "" ? null : modeRemise,
      dureeMois,
      motifReduit: motif,
      dateFin
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
      <fieldset className="space-y-1">
        <legend className="font-medium text-slate-700">Qui donne congé ?</legend>
        {(["locataire", "bailleur"] as const).map((valeur) => (
          <label key={valeur} className="mr-4 inline-flex items-center gap-1">
            <input
              type="radio"
              name="preavis-auteur"
              value={valeur}
              checked={auteur === valeur}
              onChange={() => changerAuteurOuMotif(valeur, valeur === "locataire" ? motifReduit : "")}
            />
            {LIBELLES_AUTEUR_PREAVIS[valeur]}
          </label>
        ))}
      </fieldset>

      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1">
          <span className="block font-medium text-slate-700">Date de réception du congé</span>
          <input
            type="date"
            required
            value={dateReception}
            onChange={(event) => setDateReception(event.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2"
          />
        </label>
        <label className="space-y-1">
          <span className="block font-medium text-slate-700">Mode de remise (facultatif)</span>
          <select
            value={modeRemise}
            onChange={(event) => setModeRemise(event.target.value as ModeRemisePreavis | "")}
            className="w-full rounded-md border border-slate-300 px-3 py-2"
          >
            <option value="">Non précisé</option>
            {(Object.keys(LIBELLES_MODE_REMISE_PREAVIS) as ModeRemisePreavis[]).map((valeur) => (
              <option key={valeur} value={valeur}>
                {LIBELLES_MODE_REMISE_PREAVIS[valeur]}
              </option>
            ))}
          </select>
        </label>
      </div>

      {motifPossible && (
        <label className="block space-y-1">
          <span className="block font-medium text-slate-700">Motif de préavis réduit à un mois (si le locataire le précise et le justifie)</span>
          <select
            value={motifReduit}
            onChange={(event) => changerAuteurOuMotif(auteur, event.target.value as MotifPreavisReduit | "")}
            className="w-full rounded-md border border-slate-300 px-3 py-2"
          >
            <option value="">Aucun (préavis de 3 mois)</option>
            {(Object.keys(LIBELLES_MOTIF_PREAVIS_REDUIT) as MotifPreavisReduit[]).map((valeur) => (
              <option key={valeur} value={valeur}>
                {LIBELLES_MOTIF_PREAVIS_REDUIT[valeur]}
              </option>
            ))}
          </select>
        </label>
      )}
      {motifPossible && motifReduit !== "" && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={justificatifJoint}
            onChange={(event) => changerAuteurOuMotif(auteur, motifReduit, event.target.checked)}
          />
          <span className="text-slate-700">
            Justificatif joint au congé{" "}
            <span className="text-slate-500">(sans justificatif à l'envoi, le préavis reste de 3 mois, art. 15 I)</span>
          </span>
        </label>
      )}

      <label className="block space-y-1">
        <span className="block font-medium text-slate-700">Durée du préavis (mois, proposée, modifiable)</span>
        <input
          type="number"
          min={1}
          max={6}
          required
          value={dureeMois}
          onChange={(event) => setDureeMois(Number(event.target.value))}
          className="w-32 rounded-md border border-slate-300 px-3 py-2"
        />
      </label>

      {dateProposee && <p className="text-slate-600">{texteDateFinProposee(dateProposee)}</p>}

      <label className="block space-y-1">
        <span className="block font-medium text-slate-700">Date de fin du préavis</span>
        <input
          type="date"
          required
          value={dateFin}
          onChange={(event) => {
            setDateFin(event.target.value);
            setDateFinConfirmee(false);
          }}
          className="w-48 rounded-md border border-slate-300 px-3 py-2"
        />
      </label>
      <label className="inline-flex items-center gap-2">
        <input type="checkbox" checked={dateFinConfirmee} onChange={(event) => setDateFinConfirmee(event.target.checked)} />
        Je confirme cette date de fin du préavis
      </label>

      <p className="text-slate-500">{texteRappelLoyerPreavis(auteur, typeBail)}</p>

      <div className="flex gap-3">
        <button
          type="submit"
          disabled={!peutValider}
          className="rounded-md bg-slate-700 px-3 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {libelleValider}
        </button>
        <button type="button" onClick={onAbandon} className="text-slate-500 hover:text-slate-700">
          Abandonner
        </button>
      </div>
    </form>
  );
}
