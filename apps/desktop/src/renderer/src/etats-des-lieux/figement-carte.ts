import { formaterDateCourteFr } from "core";

export interface Figement {
  phase: "entree" | "sortie";
  texte: string;
}

export interface DatesEtatDesLieux {
  dateEntree: string | null;
  dateSortie: string | null;
}

// Date affichée pour une phase signée : `date_entree` / `date_sortie`,
// posées par le serveur en heure de Paris à la dernière signature, celles
// que le document imprime (défaut C1 de l'audit du 2026-12-14). Jamais
// l'instant de la signature converti à l'heure du poste, qui pouvait
// donner la veille ou le lendemain autour de minuit.
export function dateAfficheePhase(dates: DatesEtatDesLieux, phase: "entree" | "sortie"): string | null {
  const date = phase === "entree" ? dates.dateEntree : dates.dateSortie;
  return date ? formaterDateCourteFr(date) : null;
}

// Une carte a toujours des champs de sortie : elle n'est entièrement figée
// qu'à la signature de sortie. Entre les deux signatures, seuls les champs
// d'entrée et les champs communs le sont, d'où la précision du libellé.
// Entrée établie sur papier (2026-11-06) : la date est celle portée sur le
// papier, pas celle d'une signature numérique (il n'y en a pas).
export function figementCarte(
  entreeSignee: boolean,
  sortieSignee: boolean,
  dates: DatesEtatDesLieux,
  entreePapier: { dateSignature: string } | null = null
): Figement | null {
  if (sortieSignee) {
    const date = dateAfficheePhase(dates, "sortie");
    return { phase: "sortie", texte: `Figé par la signature de sortie${date ? ` du ${date}` : ""}` };
  }
  if (entreeSignee && entreePapier) {
    return {
      phase: "entree",
      texte: `Figé par la déclaration papier du ${formaterDateCourteFr(entreePapier.dateSignature)} (champs d'entrée)`
    };
  }
  if (entreeSignee) {
    const date = dateAfficheePhase(dates, "entree");
    return { phase: "entree", texte: `Figé par la signature d'entrée${date ? ` du ${date}` : ""} (champs d'entrée)` };
  }
  return null;
}

// À combiner avec `rounded border` : la bordure transparente garde la même
// taille de champ dans les deux états.
export function classeChamp(editable: boolean): string {
  return editable ? "border-slate-300 bg-white text-slate-900" : "resize-none border-transparent bg-slate-100 text-slate-600";
}

export const CLASSE_SELECT =
  "rounded border border-slate-300 bg-white px-1 py-0.5 text-sm text-slate-900 disabled:appearance-none disabled:border-transparent disabled:bg-slate-100 disabled:text-slate-600 disabled:opacity-100";
