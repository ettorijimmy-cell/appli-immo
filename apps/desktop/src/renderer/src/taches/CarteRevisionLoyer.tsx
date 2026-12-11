import { useEffect, useState } from "react";
import { aujourdHuiParis } from "../lib/date-paris";
import { messageErreurApi } from "../lib/message-erreur-api";
import { etatCarteRevision, type ContexteRevision } from "../lib/textes-revision-loyer";
import { appliquerRevisionTache, lireContexteRevision, type MetadataRevisionLoyer, type Tache } from "./api";

// Révision de loyer à appliquer (lot B3, décisions de Jimmy du 2026-12-11
// 10 h 47) : montant ajustable, date de la demande au locataire
// (aujourd'hui par défaut), date d'effet calculée, refus et avertissements
// affichés avant l'envoi (mêmes règles que le serveur, packages/core).
export function CarteRevisionLoyer({
  tache,
  metadata,
  onChanged
}: {
  tache: Tache;
  metadata: MetadataRevisionLoyer;
  onChanged: () => Promise<void>;
}): React.JSX.Element {
  const aujourdHui = aujourdHuiParis();
  const [loyerAjuste, setLoyerAjuste] = useState(metadata.loyerPropose);
  const [dateDemande, setDateDemande] = useState(aujourdHui);
  const [contexte, setContexte] = useState<ContexteRevision | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let actif = true;
    lireContexteRevision(tache.id)
      .then((lu) => {
        if (actif) setContexte(lu);
      })
      .catch((erreur: unknown) => {
        if (actif) setError(messageErreurApi(erreur, "Impossible de lire la date limite de la révision"));
      });
    return () => {
      actif = false;
    };
  }, [tache.id]);

  const etat = contexte ? etatCarteRevision({ contexte, dateDemande, aujourdHui }) : null;

  async function handleAppliquer(): Promise<void> {
    setIsSubmitting(true);
    setError(null);
    try {
      await appliquerRevisionTache(tache.id, loyerAjuste, dateDemande);
      await onChanged();
    } catch (erreur) {
      setError(messageErreurApi(erreur, "Impossible d'appliquer la révision"));
      setIsSubmitting(false);
    }
  }

  return (
    <div className="flex max-w-xl flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <span className="text-xs text-slate-500">Loyer actuel {metadata.loyerActuel} €</span>
        <input
          value={loyerAjuste}
          onChange={(event) => setLoyerAjuste(event.target.value)}
          className="w-24 rounded-md border border-slate-300 px-2 py-1 text-sm"
          aria-label="Nouveau loyer proposé"
        />
        <label className="flex items-center gap-1 text-xs text-slate-500">
          Date de la demande au locataire
          <input
            type="date"
            value={dateDemande}
            min={contexte?.dateDebutBail}
            max={aujourdHui}
            onChange={(event) => setDateDemande(event.target.value)}
            className="rounded-md border border-slate-300 px-2 py-1 text-sm"
          />
        </label>
        <button
          type="button"
          onClick={() => {
            void handleAppliquer();
          }}
          disabled={isSubmitting || !etat || etat.blocage !== null}
          className="text-sm text-indigo-700 hover:text-indigo-800 disabled:opacity-50"
        >
          Appliquer la révision
        </button>
      </div>
      {etat?.texteDateEffet && <p className="text-xs text-slate-600">{etat.texteDateEffet}</p>}
      {etat?.avertissements.map((avertissement) => (
        <p key={avertissement} role="status" className="text-xs text-amber-700">
          {avertissement}
        </p>
      ))}
      {etat?.blocage && (
        <p role="alert" className="text-xs text-red-600">
          {etat.blocage}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
