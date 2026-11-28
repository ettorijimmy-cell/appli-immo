import { ajouterJours, debutPeriodeRegularisationApres, formaterDateCourteFr } from "core";

export interface PeriodeParDefaut {
  periodeDebut: string;
  periodeFin: string;
}

// Module Régularisation des charges, Sous-commit F — extrait de ChargesView
// pour rester testable indépendamment du cycle de vie React (le bug
// rapporté par Jimmy était une fuite de l'historique du bail PRÉCÉDEMMENT
// sélectionné pendant le chargement du nouveau, pas une erreur dans cette
// formule elle-même — voir le correctif dans ChargesView.tsx, effet de
// chargement de l'historique). Cette fonction reste la source de vérité
// unique du calcul, pour que ce genre de confusion reste détectable par un
// test unitaire pur, sans dépendre du rendu React.
//
// periodeDebut : reprend le LENDEMAIN de la fin de la dernière période déjà
// couverte par un bilan (commit 7 des petites suites, jour frontière :
// bornes incluses des deux côtés, reprendre le même jour le comptait dans
// les deux bilans ; debutPeriodeRegularisationApres, packages/core),
// quel que soit son sens — une période en équilibre ou en faveur du
// locataire a quand même été réellement couverte —, ou le
// début du bail si aucun bilan n'existe encore pour CE bail précisément —
// jamais une date arbitraire qui laisserait un angle mort sur les premiers
// mois jamais régularisés.
//
// periodeFin : la date de fin réelle du bail (`bail.dateFin`, posée une
// seule fois par BauxService.resilier()) si elle est antérieure à hier,
// sinon hier. Jamais "aujourd'hui" sans condition : calculerBilanPourBail
// (backend) filtre les charges par appartementId, pas par bailId — si un
// nouveau locataire occupe déjà le même logement, couvrir jusqu'à
// aujourd'hui inclurait à tort ses propres charges dans la régularisation
// du bail parti.
export function calculerPeriodeParDefaut(
  bilanLePlusRecent: { periodeFin: string } | null,
  bail: { dateDebut: string; dateFin: string | null } | null,
  aujourdhui: string
): PeriodeParDefaut {
  return {
    periodeDebut: bail ? debutPeriodeRegularisationApres(bilanLePlusRecent?.periodeFin ?? null, bail.dateDebut) : "",
    // Au plus tard HIER : le serveur refuse une fin à partir d'aujourd'hui
    // (commit 7 des petites suites, décision du 2026-11-28 : les versements
    // et dépenses du jour peuvent encore être saisis) — y compris pour un
    // bail en préavis dont la date de fin est à venir.
    periodeFin: bail?.dateFin && bail.dateFin < ajouterJours(aujourdhui, -1) ? bail.dateFin : ajouterJours(aujourdhui, -1)
  };
}

// Écran Charges (compléments du 2026-11-28) : quand le début proposé (le
// lendemain du dernier bilan) dépasse la fin possible, il ne reste rien à
// régulariser — le dire au lieu de proposer une période impossible.
export function messagePeriodeDejaRegularisee(
  periode: PeriodeParDefaut,
  bilanLePlusRecent: { periodeFin: string } | null,
  bail: { dateFin: string | null } | null
): string | null {
  if (!bail || !bilanLePlusRecent || !periode.periodeDebut || periode.periodeDebut <= periode.periodeFin) {
    return null;
  }
  const jusquAu = formaterDateCourteFr(bilanLePlusRecent.periodeFin);
  if (bail.dateFin !== null && bilanLePlusRecent.periodeFin === bail.dateFin) {
    return `Toute la période de ce bail est déjà régularisée (jusqu'au ${jusquAu}, date de fin du bail).`;
  }
  if (bail.dateFin !== null && bilanLePlusRecent.periodeFin > bail.dateFin) {
    return `Toute la période de ce bail est déjà régularisée (bilan calculé jusqu'au ${jusquAu}, date de fin du bail : ${formaterDateCourteFr(bail.dateFin)}).`;
  }
  return `La période est déjà régularisée jusqu'au ${jusquAu} : un nouveau bilan pourra commencer le ${formaterDateCourteFr(ajouterJours(bilanLePlusRecent.periodeFin, 1))}.`;
}
