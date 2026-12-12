import type { Conflit } from "../brouillon/brouillon";

// Décision 13 (2026-12-12) : une étape modifiée ailleurs (sur l'ordinateur)
// depuis la saisie faite sur le téléphone n'est jamais écrasée en
// silence. Rien ne part tant que l'utilisateur n'a pas choisi, étape par
// étape.
export function ChoixConflits({
  conflits,
  onGarderMaSaisie,
  onVersionServeur
}: {
  conflits: Conflit[];
  onGarderMaSaisie: (cleEtape: string) => void;
  onVersionServeur: (cleEtape: string) => void;
}): React.JSX.Element | null {
  if (conflits.length === 0) {
    return null;
  }
  return (
    <div data-testid="choix-conflits" role="alert" className="mt-2 space-y-2 rounded-md bg-orange-50 p-2 text-sm text-orange-900">
      {conflits.map((conflit) =>
        conflit.phaseDepassee ? (
          <div key={conflit.cleEtape} className="space-y-1">
            <p>
              « {conflit.titre} » : saisie {conflit.phaseDepassee === "entree" ? "de l'entrée" : "de la sortie"} gardée
              sur ce téléphone, jamais envoyée ; l'entrée a été signée entre-temps (sur l'ordinateur). Elle ne peut plus
              être envoyée.
            </p>
            <button
              type="button"
              onClick={() => onVersionServeur(conflit.cleEtape)}
              className="w-full rounded-md border border-orange-300 bg-white py-2 font-medium"
            >
              Abandonner cette saisie
            </button>
          </div>
        ) : (
          <div key={conflit.cleEtape} className="space-y-1">
            <p>
              {/* Deux causes possibles, indiscernables pour le téléphone :
                  modification sur l'ordinateur, ou envoi de ce téléphone
                  arrivé au serveur sans que sa réponse soit reçue (réseau
                  coupé, application fermée pendant l'envoi). */}
              « {conflit.titre} » a changé sur le serveur depuis votre saisie sur ce téléphone : modifié sur
              l'ordinateur, ou envoyé depuis ce téléphone sans que la réponse soit arrivée. Rien n'est envoyé tant que
              vous n'avez pas choisi.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onGarderMaSaisie(conflit.cleEtape)}
                className="flex-1 rounded-md border border-orange-300 bg-white py-2 font-medium"
              >
                Garder ma saisie du téléphone
              </button>
              <button
                type="button"
                onClick={() => onVersionServeur(conflit.cleEtape)}
                className="flex-1 rounded-md border border-orange-300 bg-white py-2 font-medium"
              >
                Reprendre la version enregistrée
              </button>
            </div>
          </div>
        )
      )}
    </div>
  );
}
