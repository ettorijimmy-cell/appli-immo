import type { EtatFileEnvoi } from "../brouillon/use-file-envoi";

export function libelleEtapes(nombre: number): string {
  return `${nombre} étape${nombre > 1 ? "s" : ""}`;
}

// État de la file d'envoi du brouillon local, sous la barre de
// progression. Avec du réseau et sans panne, rien ne s'affiche
// (décision 3 : avec du réseau, rien ne change).
export function BandeauEnvoi({
  etat,
  onReessayer
}: {
  etat: EtatFileEnvoi;
  onReessayer: () => void;
}): React.JSX.Element | null {
  if (etat.refus) {
    return (
      <div data-testid="bandeau-envoi" role="status" className="mt-2 rounded-md bg-red-50 p-2 text-sm text-red-800">
        <p className="font-medium">
          Envoi refusé pour « {etat.refus.titre} » : {etat.refus.message}
        </p>
        <p className="mt-1">
          La saisie reste sur le téléphone ({libelleEtapes(etat.enAttente)} en attente). Corrigez l'étape puis appuyez
          sur « Suivant », ou réessayez l'envoi.
        </p>
        <button type="button" onClick={onReessayer} className="mt-1 text-sm font-medium underline underline-offset-2">
          Réessayer l'envoi
        </button>
      </div>
    );
  }
  if (etat.enAttente > 0) {
    return (
      <p data-testid="bandeau-envoi" role="status" className="mt-2 rounded-md bg-amber-50 p-2 text-sm text-amber-900">
        {etat.envoiEnCours
          ? `Envoi en cours… (${libelleEtapes(etat.enAttente)})`
          : `Enregistré sur le téléphone, en attente d'envoi : ${libelleEtapes(etat.enAttente)}`}
      </p>
    );
  }
  if (etat.toutEnvoye) {
    return (
      <p data-testid="bandeau-envoi" role="status" className="mt-2 rounded-md bg-emerald-50 p-2 text-sm text-emerald-800">
        Tout est envoyé.
      </p>
    );
  }
  return null;
}
