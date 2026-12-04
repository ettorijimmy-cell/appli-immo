import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { libelleBailPreavisARegulariser, lienBailPreavisARegulariser } from "../lib/textes-preavis";
import {
  LIBELLE_LIEN_CHARGES,
  lienEcranCharges,
  MESSAGE_ERREUR_SORTIES_A_REGULARISER,
  texteLigneRestitution,
  texteRegularisationSortie,
  TITRE_SORTIES_A_REGULARISER
} from "../lib/textes-sortie-locataire";
import { getSortiesARegulariser, type LigneSortieARegulariser } from "./api";

// Carte « Sorties à régulariser » (petites suites, commit 11, décision
// 11.16 ; élargie et renommée au commit 8, décision Q1) : une ligne par
// bail tant qu'une restitution du dépôt est due OU qu'une régularisation
// des charges de sortie est à faire OU que le solde a été réglé avant la
// saisie de la date d'approbation des comptes (signalement Q2 du
// 2026-12-04), calculée à chaque affichage par le
// backend. Masquée s'il n'y a rien. Majoration seulement INDICATIVE
// (décision 11.15). « Ouvrir » mène à la fiche du bail (mêmes libellé et
// lien que « Préavis à régulariser ») ; « Ouvrir l'écran Charges »
// présélectionne le bail.
export function SortiesARegulariserCard(): React.JSX.Element | null {
  const [lignes, setLignes] = useState<LigneSortieARegulariser[] | null>(null);
  const [erreur, setErreur] = useState(false);

  useEffect(() => {
    getSortiesARegulariser()
      .then((resultat) => {
        setLignes(resultat);
        setErreur(false);
      })
      .catch(() => setErreur(true));
  }, []);

  if (erreur) {
    return (
      <p role="alert" className="text-sm text-red-600">
        {MESSAGE_ERREUR_SORTIES_A_REGULARISER}
      </p>
    );
  }
  if (!lignes || lignes.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
      <h2 className="text-sm font-semibold text-amber-900">
        {TITRE_SORTIES_A_REGULARISER} ({lignes.length})
      </h2>
      <ul className="space-y-3">
        {lignes.map((ligne) => (
          <li key={ligne.bailId} className="flex items-center justify-between gap-4 text-sm">
            <span className="space-y-1 text-amber-900">
              <strong>{libelleBailPreavisARegulariser(ligne)}</strong>
              {ligne.restitution && <span className="block">{texteLigneRestitution(ligne.restitution)}</span>}
              {ligne.regularisationCharges && <span className="block">{texteRegularisationSortie(ligne.regularisationCharges)}</span>}
              {ligne.signalementApprobation && <span className="block">{ligne.signalementApprobation}</span>}
              {ligne.anomalie && <span className="block">{ligne.anomalie}</span>}
            </span>
            <span className="flex shrink-0 flex-col gap-1">
              <Link
                to={lienBailPreavisARegulariser(ligne)}
                className="rounded-md border border-amber-300 px-3 py-1.5 text-center text-sm font-medium text-amber-900 hover:bg-amber-100"
              >
                Ouvrir
              </Link>
              {ligne.regularisationCharges?.etat === "a_faire" && (
                <Link
                  to={lienEcranCharges(ligne.bailId)}
                  className="rounded-md border border-amber-300 px-3 py-1.5 text-center text-sm font-medium text-amber-900 hover:bg-amber-100"
                >
                  {LIBELLE_LIEN_CHARGES}
                </Link>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
