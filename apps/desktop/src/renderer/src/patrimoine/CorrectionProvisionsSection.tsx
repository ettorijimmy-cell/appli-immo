import { useState, type FormEvent } from "react";
import { aujourdHuiParis } from "../lib/date-paris";
import { messageErreurApi } from "../lib/message-erreur-api";
import { corrigerProvisions, type Bail } from "../locataires/api";

// « Corriger les provisions » (lot 5, défaut D2, décision 13 ; réponses de
// Jimmy du 2026-12-18). Hors brouillon, les provisions pour charges ne se
// modifient plus dans « Modifier » : correction tracée (date d'effet,
// motif, historique). Le serveur recalcule les échéances impayées au mois
// plein datées à partir de la date d'effet et liste les autres à revoir ;
// les règles et les messages restent côté serveur (packages/core).
export function CorrectionProvisionsSection({ bail, onChanged }: { bail: Bail; onChanged: () => void }): React.JSX.Element | null {
  const [ouvert, setOuvert] = useState(false);
  const [dateEffet, setDateEffet] = useState("");
  const [nouvellesProvisions, setNouvellesProvisions] = useState("");
  const [motif, setMotif] = useState("");
  const [erreur, setErreur] = useState<string | null>(null);
  const [envoiEnCours, setEnvoiEnCours] = useState(false);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [messageEcheances, setMessageEcheances] = useState<string | null>(null);

  if (bail.statut === "brouillon" || bail.statut === "archive") {
    return null;
  }

  function ouvrir(): void {
    setOuvert(true);
    setDateEffet("");
    setNouvellesProvisions("");
    setMotif("");
    setErreur(null);
    setConfirmation(null);
    setMessageEcheances(null);
  }

  async function envoyer(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setErreur(null);
    setEnvoiEnCours(true);
    try {
      const resultat = await corrigerProvisions(bail.id, { dateEffet, nouvellesProvisions, motif });
      setConfirmation(`Provisions pour charges corrigées : ${resultat.bail.provisionsCharges ?? ""} €.`);
      setMessageEcheances(resultat.messageEcheances);
      setOuvert(false);
      onChanged();
    } catch (err) {
      setErreur(messageErreurApi(err, "Impossible de corriger les provisions pour charges"));
    } finally {
      setEnvoiEnCours(false);
    }
  }

  return (
    <section aria-labelledby="correction-provisions-titre" className="space-y-3 rounded-lg border border-slate-200 p-4">
      <div className="flex items-center justify-between">
        <h4 id="correction-provisions-titre" className="text-sm font-semibold text-slate-700">
          Provisions
        </h4>
        <button type="button" onClick={ouvrir} className="text-sm text-slate-600 underline hover:text-slate-800">
          Corriger les provisions
        </button>
      </div>

      {confirmation && (
        <p role="status" className="text-sm text-emerald-700">
          {confirmation}
        </p>
      )}
      {messageEcheances && (
        <p
          role="note"
          aria-label="Échéances et provisions"
          className="rounded-md bg-amber-50 p-2 text-sm text-amber-800"
        >
          {messageEcheances}
        </p>
      )}

      {ouvert && (
        <form
          aria-label="Corriger les provisions"
          onSubmit={(event) => {
            void envoyer(event);
          }}
          className="space-y-3"
        >
          <p className="text-xs text-slate-500">
            {`Provisions actuelles : ${bail.provisionsCharges === null ? "aucune" : `${bail.provisionsCharges} €`}. Les échéances impayées datées à partir de la date d'effet sont recalculées ; celles déjà payées, au prorata ou du mois de fin sont listées à revoir.`}
          </p>
          <div className="space-y-1">
            <label htmlFor="correction-provisions-date-effet" className="text-sm font-medium text-slate-700">
              Date d'effet
            </label>
            <input
              id="correction-provisions-date-effet"
              type="date"
              required
              min={bail.dateDebut}
              max={aujourdHuiParis()}
              value={dateEffet}
              onChange={(event) => setDateEffet(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="correction-provisions-montant" className="text-sm font-medium text-slate-700">
              Nouvelles provisions
            </label>
            <input
              id="correction-provisions-montant"
              required
              value={nouvellesProvisions}
              onChange={(event) => setNouvellesProvisions(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="correction-provisions-motif" className="text-sm font-medium text-slate-700">
              Motif (obligatoire)
            </label>
            <textarea
              id="correction-provisions-motif"
              required
              maxLength={500}
              value={motif}
              onChange={(event) => setMotif(event.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          {erreur && (
            <p role="alert" className="text-sm text-red-600">
              {erreur}
            </p>
          )}
          <div className="flex gap-3">
            <button
              type="submit"
              disabled={envoiEnCours}
              className="rounded-md bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-50"
            >
              Enregistrer
            </button>
            <button type="button" onClick={() => setOuvert(false)} className="text-sm text-slate-500 hover:text-slate-700">
              Annuler
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
