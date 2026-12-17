/**
 * Vérifie que les données nécessaires à la génération du document de
 * quittance sont bien renseignées, AVANT de générer quoi que ce soit —
 * même discipline que validerCompletudeGenerationBail (packages/core/src/
 * baux/valider-completude-generation-bail.ts) : jamais un champ absent
 * inséré silencieusement dans un document à valeur probante (Module
 * Tâches, Étape 4, docs/backlog.md).
 *
 * `loyerHorsCharges`/`charges` proviennent des colonnes FIGÉES de
 * `paiements` (jamais recalculées depuis les valeurs actuelles du bail —
 * voir packages/db/src/schema/paiements.ts). Elles sont nulles sur une
 * échéance saisie à la main (« Nouveau paiement » : un seul montant) et sur
 * une échéance créée avant l'ajout de ces colonnes (2026-08-31) : la
 * génération bloque alors explicitement plutôt que d'imprimer un montant
 * recalculé potentiellement faux.
 */
export interface DonneesCompletudeQuittance {
  nomBailleur: string | null;
  nomLocataire: string | null;
  libelleBien: string | null;
  periode: string | null;
  loyerHorsCharges: string | null;
  charges: string | null;
  dateReglement: string | null;
  villeEmission: string | null;
}

const ECHEANCE_SANS_DETAIL = "(échéance saisie à la main, ou antérieure au 31/08/2026)";

export function validerCompletudeGenerationQuittance(donnees: DonneesCompletudeQuittance): string[] {
  const manquants: string[] = [];

  if (donnees.nomBailleur === null) {
    manquants.push("Nom du bailleur");
  }
  if (donnees.nomLocataire === null) {
    manquants.push("Nom du locataire");
  }
  if (donnees.libelleBien === null) {
    manquants.push("Logement");
  }
  if (donnees.periode === null) {
    manquants.push("Période");
  }
  if (donnees.loyerHorsCharges === null) {
    manquants.push(`Montant du loyer hors charges ${ECHEANCE_SANS_DETAIL}`);
  }
  if (donnees.charges === null) {
    manquants.push(`Montant des charges ${ECHEANCE_SANS_DETAIL}`);
  }
  if (donnees.dateReglement === null) {
    manquants.push("Date de règlement");
  }
  if (donnees.villeEmission === null) {
    manquants.push("Ville d'émission");
  }

  return manquants;
}
