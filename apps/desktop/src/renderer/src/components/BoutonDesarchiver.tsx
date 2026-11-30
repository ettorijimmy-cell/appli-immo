import { useState } from "react";
import type { TexteConfirmation } from "../lib/textes-confirmation";
import { ConfirmationActionModal } from "./ConfirmationActionModal";

// Bouton « Désarchiver » d'une fiche archivée (commit 10 des petites
// suites) : pour les 9 fiches désarchivables seulement (SCI, bien,
// appartement, équipement, candidat, sinistre, événement, locataire,
// contact). Confirmation (textes-confirmation.ts, texteDesarchivage…) ; un
// refus du serveur (parent archivé, fiche déjà désarchivée) reste affiché
// dans la modale, qui reste ouverte. `onDesarchive` après un succès : à
// l'appelant de rafraîchir son écran.
export function BoutonDesarchiver({
  texte,
  action,
  onDesarchive
}: {
  texte: TexteConfirmation;
  action: () => Promise<unknown>;
  onDesarchive: () => void;
}): React.JSX.Element {
  const [ouvert, setOuvert] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOuvert(true)} className="text-sm font-medium text-indigo-700 hover:text-indigo-900">
        Désarchiver
      </button>
      {ouvert && (
        <ConfirmationActionModal
          {...texte}
          action={action}
          onTermine={() => {
            setOuvert(false);
            onDesarchive();
          }}
          onAnnuler={() => setOuvert(false)}
        />
      )}
    </>
  );
}
