import { formaterDateCourteFr, formaterMontantChiffres, montantEnCentimes } from "core";
import { useState, type FormEvent } from "react";
import { Modale } from "../components/Modale";
import { messageErreurApi } from "../lib/message-erreur-api";
import { completerDetailPaiement, type Paiement } from "./api";
import { ChampDontCharges, useLoyerPrevu, valeurCharges } from "./ChampDontCharges";

// « Compléter loyer / charges » (décision 41) : depuis Finances, et depuis
// la tâche de quittance refusée. Le total est affiché, jamais modifiable.
export function CompleterDetailLoyerModal({
  paiement,
  onTermine,
  onAnnuler
}: {
  paiement: Paiement;
  onTermine: () => void;
  onAnnuler: () => void;
}): React.JSX.Element {
  const [saisie, setSaisie] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [enCours, setEnCours] = useState(false);
  const loyerPrevu = useLoyerPrevu(paiement.bailId, paiement.dateEcheance, true);

  async function enregistrer(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setEnCours(true);
    try {
      await completerDetailPaiement(paiement.id, valeurCharges(saisie, loyerPrevu));
      onTermine();
    } catch (erreur) {
      setError(messageErreurApi(erreur, "Impossible de compléter l'échéance"));
      setEnCours(false);
    }
  }

  return (
    <Modale titre="Compléter loyer / charges">
      <form
        onSubmit={(event) => {
          void enregistrer(event);
        }}
        className="space-y-4"
      >
        <p className="text-sm text-slate-700">
          Échéance du {formaterDateCourteFr(paiement.dateEcheance)}, total{" "}
          {formaterMontantChiffres(montantEnCentimes(paiement.montant))} €.
        </p>
        <p className="text-sm text-slate-600">
          Le total ne change pas. Une fois enregistrés, le loyer et les charges ne se modifient plus ici.
        </p>
        <ChampDontCharges
          id="completer-charges"
          montant={paiement.montant}
          saisie={saisie}
          etat={loyerPrevu}
          onChange={setSaisie}
        />
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onAnnuler}
            disabled={enCours}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={enCours}
            className="rounded-md bg-indigo-700 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
          >
            {enCours ? "Enregistrement…" : "Enregistrer"}
          </button>
        </div>
      </form>
    </Modale>
  );
}
