/**
 * Valeur de l'IRL telle qu'imprimée dans les documents (bail, acte de
 * cautionnement) : virgule décimale, comme en français (décision 9 de
 * Jimmy, défaut C5 de l'audit du 2026-12-14). « 146.23 » → « 146,23 ».
 * La valeur stockée (`indices_irl.valeur`, decimal) n'est jamais arrondie
 * ni complétée : seul le séparateur change.
 */
export function formaterValeurIrl(valeur: string): string {
  return valeur.replace(".", ",");
}
