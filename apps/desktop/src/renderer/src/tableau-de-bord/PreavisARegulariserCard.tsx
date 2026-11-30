import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  libelleBailPreavisARegulariser,
  lienBailPreavisARegulariser,
  MESSAGE_ERREUR_PREAVIS_A_REGULARISER,
  textePreavisARegulariser,
  TITRE_PREAVIS_A_REGULARISER
} from "../lib/textes-preavis";
import { getPreavisARegulariser, type LignePreavisARegulariser } from "./api";

// Carte « Préavis à régulariser » (commit 6 des petites suites, décision 1
// et compléments du 2026-11-28) : préavis échus non résiliés et préavis
// incohérents, calculés à chaque affichage par le backend. Masquée s'il n'y
// a rien ; un bail en sort dès qu'il est régularisé (résiliation, données
// redevenues cohérentes). « Ouvrir » mène à la fiche de l'appartement,
// onglet Bail actuel (préavis et résiliation), sur le bail concerné même
// s'il n'est pas le bail affiché par défaut (commit 9 : bail résilié plus
// ancien ou archivé dont le préavis est resté ouvert).
export function PreavisARegulariserCard(): React.JSX.Element | null {
  const [lignes, setLignes] = useState<LignePreavisARegulariser[] | null>(null);
  const [erreur, setErreur] = useState(false);

  useEffect(() => {
    getPreavisARegulariser()
      .then((resultat) => {
        setLignes(resultat);
        setErreur(false);
      })
      .catch(() => setErreur(true));
  }, []);

  if (erreur) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {MESSAGE_ERREUR_PREAVIS_A_REGULARISER}
      </p>
    );
  }
  if (!lignes || lignes.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
      <h2 className="text-sm font-semibold text-amber-900">
        {TITRE_PREAVIS_A_REGULARISER} ({lignes.length})
      </h2>
      <ul className="space-y-3">
        {lignes.map((ligne) => (
          <li key={ligne.bailId} className="flex items-center justify-between gap-4 text-sm">
            <span className="text-amber-900">
              <strong>{libelleBailPreavisARegulariser(ligne)}</strong> — {textePreavisARegulariser(ligne)}
            </span>
            <Link
              to={lienBailPreavisARegulariser(ligne)}
              className="shrink-0 rounded-md border border-amber-300 px-3 py-1.5 text-sm font-medium text-amber-900 hover:bg-amber-100"
            >
              Ouvrir
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
