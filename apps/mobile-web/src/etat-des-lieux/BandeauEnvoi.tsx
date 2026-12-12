import type { Attente } from "../brouillon/brouillon";
import type { EtatFileEnvoi } from "../brouillon/use-file-envoi";

function pluriel(nombre: number, mot: string): string {
  return `${nombre} ${mot}${nombre > 1 ? "s" : ""}`;
}

// « 1 étape », « 2 photos », « 1 étape et 2 photos ».
export function libelleAttente({ etapes, photos }: Attente): string {
  const parties = [
    ...(etapes > 0 || photos === 0 ? [pluriel(etapes, "étape")] : []),
    ...(photos > 0 ? [pluriel(photos, "photo")] : [])
  ];
  return parties.join(" et ");
}

// État de la file d'envoi du brouillon local, sous la barre de
// progression. Avec du réseau et sans panne, rien ne s'affiche
// (décision 3 : avec du réseau, rien ne change).
export function BandeauEnvoi({
  etat,
  onReessayer,
  onAbandonner
}: {
  etat: EtatFileEnvoi;
  onReessayer: () => void;
  onAbandonner: () => void;
}): React.JSX.Element | null {
  if (etat.refus) {
    return (
      <div data-testid="bandeau-envoi" role="status" className="mt-2 rounded-md bg-red-50 p-2 text-sm text-red-800">
        <p className="font-medium">
          Envoi refusé pour « {etat.refus.titre} » : {etat.refus.message}
        </p>
        <p className="mt-1">
          La saisie reste sur le téléphone ({libelleAttente(etat.attente)} en attente). Corrigez l'étape puis appuyez
          sur « Suivant », ou réessayez l'envoi.
        </p>
        <div className="mt-1 flex flex-wrap gap-x-4">
          <button type="button" onClick={onReessayer} className="text-sm font-medium underline underline-offset-2">
            Réessayer l'envoi
          </button>
          {/* Choix explicite : l'élément refusé quitte le téléphone. */}
          <button type="button" onClick={onAbandonner} className="text-sm font-medium underline underline-offset-2">
            {etat.refus.cleEtape.startsWith("photo:") ? "Abandonner cette photo" : "Abandonner ma saisie de cette étape"}
          </button>
        </div>
      </div>
    );
  }
  if (etat.enAttente > 0) {
    return (
      <p data-testid="bandeau-envoi" role="status" className="mt-2 rounded-md bg-amber-50 p-2 text-sm text-amber-900">
        {etat.envoiEnCours
          ? `Envoi en cours… (${libelleAttente(etat.attente)})`
          : `Enregistré sur le téléphone, en attente d'envoi : ${libelleAttente(etat.attente)}`}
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
