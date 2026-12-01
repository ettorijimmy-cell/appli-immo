type StatutBail = "brouillon" | "actif" | "preavis" | "resilie" | "archive";

// Statuts pour lesquels une régularisation a un sens : un bail jamais
// activé (brouillon) n'a aucun mouvement à régulariser. "resilie" reste
// inclus — un départ de locataire déclenche justement le calcul final
// APRÈS la résiliation. Un bail ARCHIVÉ n'est proposé que s'il a une
// sortie du locataire active (petites suites, commit 8) : un bail résilié
// peut être archivé avant sa régularisation de sortie.
const STATUTS_SELECTIONNABLES: ReadonlyArray<StatutBail> = ["actif", "preavis", "resilie"];

export function bauxSelectionnablesCharges<T extends { id: string; statut: StatutBail }>(
  baux: readonly T[],
  archivesAvecSortieActive: ReadonlySet<string>
): T[] {
  return baux.filter(
    (bail) => STATUTS_SELECTIONNABLES.includes(bail.statut) || (bail.statut === "archive" && archivesAvecSortieActive.has(bail.id))
  );
}

export const MESSAGE_SORTIES_ARCHIVEES_ILLISIBLES =
  "Impossible de vérifier la sortie du locataire de certains baux archivés : ils ne sont pas proposés. Rechargez la page.";

// Présélection par ?bailId= (lien « Ouvrir l'écran Charges » de la sortie
// du locataire et de la carte « Sorties à régulariser ») : seulement un
// bail de la liste proposée, sinon aucune.
export function bailPreselectionnable(bailId: string | null, proposes: readonly { id: string }[]): string {
  return bailId !== null && proposes.some((bail) => bail.id === bailId) ? bailId : "";
}
