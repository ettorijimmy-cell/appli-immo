import { centimesVersMontant, type ObligationEnAttente, type PreremplissageRestitution } from "core";
import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ConfirmationActionModal } from "../components/ConfirmationActionModal";
import { aujourdHuiParis } from "../lib/date-paris";
import { messageErreurApi } from "../lib/message-erreur-api";
import {
  AIDE_DATE_LRAR,
  AIDE_ETAT_DES_LIEUX_SORTIE,
  citationDelaiArt22,
  LIBELLE_BOUTON_RESTITUER,
  LIBELLE_LIEN_CHARGES,
  lienEcranCharges,
  LIBELLE_SOLDE_IMMEDIAT,
  LIBELLES_ETAT_DES_LIEUX_SORTIE,
  LIBELLES_MODE_REMISE_CLES,
  libelleDateRemiseCles,
  MENTION_INDICATIF,
  MESSAGE_ERREUR_SORTIE,
  obligationsAAfficher,
  texteArchivageSortie,
  texteMajoration,
  texteObligation,
  textePlafondProvision,
  texteRegularisationSortie,
  texteRemiseCles,
  TITRE_SORTIE_LOCATAIRE
} from "../lib/textes-sortie-locataire";
import {
  archiverSortie,
  consulterSortie,
  enregistrerSortie,
  modifierSortie,
  type Bail,
  type EtatDesLieuxSortie,
  type ModeRemiseCles,
  type SaisieSortieInput,
  type SortieDuBail
} from "../locataires/api";

// Ce que la section passe au formulaire de remboursement existant (rendu par
// BailTabs, NewRemboursementDepotForm) : préremplissage et rappel de la
// date limite et de la majoration indicative.
export interface RestitutionAPreremplir {
  paiementId: string;
  preremplissage: PreremplissageRestitution;
  obligation: ObligationEnAttente | null;
  loyerHorsChargesCentimes: number | null;
}

// Sortie du locataire (petites suites, commit 11, décisions de Jimmy du
// 2026-11-30) : remise des clés, état des lieux de sortie déclaré,
// nouvelle adresse, provision en immeuble collectif. Sur un bail en préavis
// ou résilié (ou si une sortie active existe encore). Délais, plafond et
// majoration INDICATIVE : calculés côté backend par packages/core.
export function SortieLocataireSection({
  bail,
  version,
  onChanged,
  renderRestitution
}: {
  bail: Bail;
  // Incrémenté à chaque création ou archivage de remboursement : la
  // situation (règlements) est relue.
  version: number;
  onChanged: () => void;
  renderRestitution: (restitution: RestitutionAPreremplir, fermer: () => void) => React.JSX.Element;
}): React.JSX.Element | null {
  const [sortie, setSortie] = useState<SortieDuBail | null>(null);
  const [erreurChargement, setErreurChargement] = useState(false);
  const [formulaire, setFormulaire] = useState<"aucun" | "saisie" | "modification">("aucun");
  const [archivage, setArchivage] = useState(false);
  const [restitution, setRestitution] = useState(false);

  const charger = useCallback(async () => {
    try {
      setSortie(await consulterSortie(bail.id));
      setErreurChargement(false);
    } catch {
      setErreurChargement(true);
    }
  }, [bail.id]);

  useEffect(() => {
    void charger();
  }, [charger, version, bail.updatedAt]);

  const actif = sortie?.actif ?? null;
  if (bail.statut !== "preavis" && bail.statut !== "resilie" && actif === null) {
    return null;
  }

  const apresEcriture = (resultat: SortieDuBail) => {
    setSortie(resultat);
    setFormulaire("aucun");
    onChanged();
  };

  const situation = sortie?.situation ?? null;
  const contexte = sortie?.contexte ?? null;
  const obligations: ObligationEnAttente[] = obligationsAAfficher(situation);

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-4">
      <h3 className="text-sm font-semibold text-slate-700">{TITRE_SORTIE_LOCATAIRE}</h3>

      {erreurChargement && (
        <p role="alert" className="text-sm text-red-600">
          {MESSAGE_ERREUR_SORTIE}
        </p>
      )}

      {sortie && !actif && formulaire === "aucun" && (
        <button
          type="button"
          onClick={() => setFormulaire("saisie")}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Remise des clés
        </button>
      )}

      {sortie && formulaire !== "aucun" && (
        <FormulaireSortie
          sortie={sortie}
          modification={formulaire === "modification"}
          onValider={async (input) => {
            const resultat =
              formulaire === "modification" && actif
                ? await modifierSortie(bail.id, { ...input, version: actif.version })
                : await enregistrerSortie(bail.id, input);
            apresEcriture(resultat);
          }}
          onAbandon={() => setFormulaire("aucun")}
        />
      )}

      {actif && formulaire === "aucun" && (
        <div className="space-y-2 text-sm text-slate-700">
          <p>{texteRemiseCles(actif)}</p>
          <p className="text-xs text-slate-500">{citationDelaiArt22(actif.etatDesLieuxSortie)}</p>

          {sortie?.anomalie && (
            <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">
              {sortie.anomalie}
            </p>
          )}

          {/* Régularisation des charges de sortie (petites suites, commit 8). */}
          {sortie?.regularisationCharges && (
            <div className="flex items-center justify-between gap-3 rounded-md bg-slate-50 px-3 py-2">
              <p>{texteRegularisationSortie(sortie.regularisationCharges)}</p>
              {sortie.regularisationCharges.etat === "a_faire" && (
                <Link
                  to={lienEcranCharges(bail.id)}
                  className="shrink-0 rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
                >
                  {LIBELLE_LIEN_CHARGES}
                </Link>
              )}
            </div>
          )}

          {/* Signalement Q2 (décision du 2026-12-04), jamais bloquant. */}
          {sortie?.signalementApprobation && (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">{sortie.signalementApprobation}</p>
          )}

          {obligations.map((obligation) => (
            <div key={obligation.nature} className="space-y-1 rounded-md bg-slate-50 px-3 py-2">
              <p>{texteObligation(obligation)}</p>
              {obligation.majoration && contexte?.loyerHorsChargesCentimes != null && (
                <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-amber-900">
                  <p>
                    <span className="mr-1 rounded bg-amber-200 px-1 text-xs font-semibold uppercase">indicatif</span>
                    {texteMajoration(obligation.majoration, contexte.loyerHorsChargesCentimes)}
                  </p>
                  {obligation.majoration.signalementAdresse && <p>{obligation.majoration.signalementAdresse}</p>}
                  <p className="text-xs">{MENTION_INDICATIF}</p>
                </div>
              )}
            </div>
          ))}

          {restitution && sortie?.preremplissage && contexte?.paiementDepotId ? (
            // Défaut T7 (audit du 2026-12-14) : rouvert juste après une
            // restitution, le formulaire gardait le préremplissage d'avant le
            // rechargement. La clé suit le préremplissage : le formulaire est
            // remonté dès que la sortie rechargée arrive.
            <Fragment key={JSON.stringify([contexte.paiementDepotId, sortie.preremplissage])}>
              {renderRestitution(
                {
                  paiementId: contexte.paiementDepotId,
                  preremplissage: sortie.preremplissage,
                  obligation: sortie.enAttente[0] ?? null,
                  loyerHorsChargesCentimes: contexte.loyerHorsChargesCentimes
                },
                () => setRestitution(false)
              )}
            </Fragment>
          ) : (
            <div className="flex flex-wrap gap-2">
              {sortie?.preremplissage && contexte?.paiementDepotId && (
                <button
                  type="button"
                  onClick={() => setRestitution(true)}
                  className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800"
                >
                  {LIBELLE_BOUTON_RESTITUER}
                </button>
              )}
              {/* Bail archivé compris : date d'approbation des comptes saisie après l'archivage. */}
              {(bail.statut === "preavis" || bail.statut === "resilie" || bail.statut === "archive") && (
                <button
                  type="button"
                  onClick={() => setFormulaire("modification")}
                  className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Modifier
                </button>
              )}
              <button
                type="button"
                onClick={() => setArchivage(true)}
                className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Archiver
              </button>
            </div>
          )}
        </div>
      )}

      {archivage && actif && (
        <ConfirmationActionModal
          {...texteArchivageSortie(actif)}
          action={async () => apresEcriture(await archiverSortie(bail.id))}
          onTermine={() => setArchivage(false)}
          onAnnuler={() => setArchivage(false)}
        />
      )}
    </div>
  );
}

function FormulaireSortie({
  sortie,
  modification,
  onValider,
  onAbandon
}: {
  sortie: SortieDuBail;
  modification: boolean;
  onValider: (input: SaisieSortieInput) => Promise<void>;
  onAbandon: () => void;
}): React.JSX.Element {
  const actif = modification ? sortie.actif : null;
  const { contexte } = sortie;
  const [mode, setMode] = useState<ModeRemiseCles>(actif?.modeRemiseCles ?? "main_propre");
  const [dateRemise, setDateRemise] = useState(actif?.dateRemiseCles ?? aujourdHuiParis());
  const [etat, setEtat] = useState<EtatDesLieuxSortie>(actif?.etatDesLieuxSortie ?? "non_renseigne");
  // Préremplie depuis l'état des lieux (décision de Jimmy), modifiable.
  const [adresse, setAdresse] = useState(actif ? (actif.nouvelleAdresseLocataire ?? "") : (contexte.adresseEtatDesLieux ?? ""));
  const [adresseTransmiseLe, setAdresseTransmiseLe] = useState(actif?.adresseTransmiseLe ?? "");
  const [provision, setProvision] = useState(actif?.provisionConservee ?? "");
  const [dateApprobation, setDateApprobation] = useState(actif?.dateApprobationComptesImmeuble ?? "");
  const [soldeImmediat, setSoldeImmediat] = useState(actif?.soldeImmediatConvenu ?? false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, setEnCours] = useState(false);

  async function soumettre(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setErreur(null);
    setEnCours(true);
    try {
      await onValider({
        dateRemiseCles: dateRemise,
        modeRemiseCles: mode,
        nouvelleAdresseLocataire: adresse.trim() === "" ? null : adresse.trim(),
        adresseTransmiseLe: adresseTransmiseLe === "" ? null : adresseTransmiseLe,
        etatDesLieuxSortie: etat,
        provisionConservee: contexte.provisionPossible.possible && !soldeImmediat && provision.trim() !== "" ? provision.trim() : null,
        dateApprobationComptesImmeuble: contexte.provisionPossible.possible && dateApprobation !== "" ? dateApprobation : null,
        soldeImmediatConvenu: soldeImmediat
      });
    } catch (e) {
      setErreur(messageErreurApi(e, "Impossible d'enregistrer la sortie du locataire."));
    } finally {
      setEnCours(false);
    }
  }

  const champ = "w-full rounded-md border border-slate-300 px-2 py-1 text-sm";
  const etiquette = "text-xs font-medium text-slate-700";
  return (
    <form
      onSubmit={(event) => {
        void soumettre(event);
      }}
      className="space-y-3 rounded-md border border-slate-200 p-3"
    >
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label htmlFor="sortie-mode" className={etiquette}>
            Remise des clés
          </label>
          <select id="sortie-mode" value={mode} onChange={(e) => setMode(e.target.value as ModeRemiseCles)} className={champ}>
            {(Object.keys(LIBELLES_MODE_REMISE_CLES) as ModeRemiseCles[]).map((valeur) => (
              <option key={valeur} value={valeur}>
                {LIBELLES_MODE_REMISE_CLES[valeur]}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="sortie-date" className={etiquette}>
            {libelleDateRemiseCles(mode)}
          </label>
          <input id="sortie-date" type="date" required value={dateRemise} onChange={(e) => setDateRemise(e.target.value)} className={champ} />
          {mode === "lrar" && <p className="text-xs text-slate-500">{AIDE_DATE_LRAR}</p>}
        </div>
        <div className="col-span-2 space-y-1">
          <label htmlFor="sortie-edl" className={etiquette}>
            État des lieux de sortie
          </label>
          <select id="sortie-edl" value={etat} onChange={(e) => setEtat(e.target.value as EtatDesLieuxSortie)} className={champ}>
            {(Object.keys(LIBELLES_ETAT_DES_LIEUX_SORTIE) as EtatDesLieuxSortie[]).map((valeur) => (
              <option key={valeur} value={valeur}>
                {LIBELLES_ETAT_DES_LIEUX_SORTIE[valeur]}
              </option>
            ))}
          </select>
          <p className="text-xs text-slate-500">{AIDE_ETAT_DES_LIEUX_SORTIE}</p>
        </div>
        <div className="space-y-1">
          <label htmlFor="sortie-adresse" className={etiquette}>
            Nouvelle adresse du locataire
          </label>
          <textarea id="sortie-adresse" rows={2} value={adresse} onChange={(e) => setAdresse(e.target.value)} className={champ} />
        </div>
        <div className="space-y-1">
          <label htmlFor="sortie-adresse-le" className={etiquette}>
            Adresse transmise le
          </label>
          <input
            id="sortie-adresse-le"
            type="date"
            value={adresseTransmiseLe}
            onChange={(e) => setAdresseTransmiseLe(e.target.value)}
            className={champ}
          />
        </div>
      </div>

      {contexte.provisionPossible.possible ? (
        <div className="grid grid-cols-2 gap-3 rounded-md border border-slate-200 p-2">
          <label className="col-span-2 flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={soldeImmediat} onChange={(e) => setSoldeImmediat(e.target.checked)} />
            {LIBELLE_SOLDE_IMMEDIAT}
          </label>
          {!soldeImmediat && (
            <>
              <div className="space-y-1">
                <label htmlFor="sortie-provision" className={etiquette}>
                  Provision conservée (immeuble collectif)
                </label>
                <input
                  id="sortie-provision"
                  value={provision}
                  onChange={(e) => setProvision(e.target.value)}
                  placeholder={centimesVersMontant(contexte.plafondProvisionCentimes)}
                  className={champ}
                />
                <p className="text-xs text-slate-500">
                  {textePlafondProvision(contexte.plafondProvisionCentimes, contexte.depotRecuCentimes)}
                </p>
              </div>
              <div className="space-y-1">
                <label htmlFor="sortie-approbation" className={etiquette}>
                  Approbation des comptes de l'immeuble
                </label>
                <input
                  id="sortie-approbation"
                  type="date"
                  value={dateApprobation}
                  onChange={(e) => setDateApprobation(e.target.value)}
                  className={champ}
                />
              </div>
            </>
          )}
        </div>
      ) : (
        contexte.typeHabitat === null &&
        contexte.provisionPossible.message && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">{contexte.provisionPossible.message}</p>
        )
      )}

      {erreur && (
        <p role="alert" className="text-sm text-red-600">
          {erreur}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={enCours}
          className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
        >
          {enCours ? "Enregistrement…" : "Enregistrer"}
        </button>
        <button
          type="button"
          onClick={onAbandon}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Annuler
        </button>
      </div>
    </form>
  );
}
