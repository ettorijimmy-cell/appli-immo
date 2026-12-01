import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { libelleBailPreavisARegulariser, lienBailPreavisARegulariser } from "../lib/textes-preavis";
import { MESSAGE_ERREUR_DEPOTS_A_RESTITUER, texteLigneDepotARestituer, TITRE_DEPOTS_A_RESTITUER } from "../lib/textes-sortie-locataire";
import { getDepotsARestituer, type LigneDepotARestituer } from "./api";

// Carte « Dépôts à restituer » (petites suites, commit 11, décision 11.16) :
// sorties du locataire enregistrées dont une restitution reste due (date
// limite la plus proche d'abord), calculées à chaque affichage par le
// backend. Masquée s'il n'y a rien. Majoration seulement INDICATIVE
// (décision 11.15). « Ouvrir » mène à la fiche du bail, comme la carte
// « Préavis à régulariser » (mêmes libellé et lien, réutilisés).
export function DepotsARestituerCard(): React.JSX.Element | null {
  const [lignes, setLignes] = useState<LigneDepotARestituer[] | null>(null);
  const [erreur, setErreur] = useState(false);

  useEffect(() => {
    getDepotsARestituer()
      .then((resultat) => {
        setLignes(resultat);
        setErreur(false);
      })
      .catch(() => setErreur(true));
  }, []);

  if (erreur) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {MESSAGE_ERREUR_DEPOTS_A_RESTITUER}
      </p>
    );
  }
  if (!lignes || lignes.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
      <h2 className="text-sm font-semibold text-amber-900">
        {TITRE_DEPOTS_A_RESTITUER} ({lignes.length})
      </h2>
      <ul className="space-y-3">
        {lignes.map((ligne) => (
          <li key={ligne.bailId} className="flex items-center justify-between gap-4 text-sm">
            <span className="text-amber-900">
              <strong>{libelleBailPreavisARegulariser(ligne)}</strong> — {texteLigneDepotARestituer(ligne)}
              {ligne.anomalie && <> {ligne.anomalie}</>}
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
