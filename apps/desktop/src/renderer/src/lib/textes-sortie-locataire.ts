import { formaterDateCourteFr, formaterMontantChiffres, type Majoration, type ObligationEnAttente } from "core";
import type { EtatDesLieuxSortie, ModeRemiseCles, SortieLocataire } from "../locataires/api";
import type { TexteConfirmation } from "./textes-confirmation";

// Sortie du locataire : remise des clés et restitution du dépôt de garantie
// (petites suites, commit 11, décisions de Jimmy du 2026-11-30). Délais,
// plafond et majoration calculés par packages/core (baux/restitution-
// depot*.ts) côté backend ; ici, seulement les phrases. La majoration est
// INDICATIVE : affichée, jamais enregistrée (décision 11.15). Citations
// exactes de la loi n° 89-462, art. 22 (tmp/textes-legaux-art22-23.md),
// applicable au meublé par l'art. 25-3.

export const TITRE_SORTIE_LOCATAIRE = "Sortie du locataire";

export const LIBELLES_MODE_REMISE_CLES: Record<ModeRemiseCles, string> = {
  main_propre: "En main propre",
  lrar: "Par lettre recommandée avec avis de réception"
};

export const LIBELLES_ETAT_DES_LIEUX_SORTIE: Record<EtatDesLieuxSortie, string> = {
  conforme: "Conforme à l'état des lieux d'entrée",
  non_conforme: "Non conforme",
  non_renseigne: "Non renseigné"
};

// Décision 11.1 : pour une LRAR, date de réception saisie librement.
export const AIDE_DATE_LRAR =
  "Date à laquelle vous avez reçu les clés envoyées par lettre recommandée : en cas de doute, retenez la plus ancienne.";

// Décision 11.6.
export const AIDE_ETAT_DES_LIEUX_SORTIE =
  "Délai d'un mois seulement si vous déclarez l'état des lieux de sortie conforme à celui d'entrée ; sinon, deux mois.";

export const LIBELLE_SOLDE_IMMEDIAT = "Solde immédiat convenu avec le locataire (aucune provision conservée)";
export const MENTION_INDICATIF = "Indicatif : Briky n'enregistre aucune majoration, c'est à vous de décider.";
export const LIBELLE_BOUTON_RESTITUER = "Restituer le dépôt";
// Section « Dépôt de garantie » quand une sortie est enregistrée : l'ancien
// bouton (montant d'origine = tout le reçu) obligerait à saisir une fausse
// retenue pour le solde (relecture du commit 11, point 2).
export const MESSAGE_REMBOURSEMENT_PAR_SORTIE =
  "Sortie du locataire enregistrée : restituez le dépôt depuis la section « Sortie du locataire » (bouton « Restituer le dépôt », montants préremplis selon la provision et ce qui est déjà réglé).";
export const TITRE_DEPOTS_A_RESTITUER = "Dépôts à restituer";
export const MESSAGE_ERREUR_DEPOTS_A_RESTITUER = "Impossible de charger les dépôts à restituer.";
export const MESSAGE_ERREUR_SORTIE = "Impossible de charger la sortie du locataire.";

const SOURCE = "(loi n° 89-462, art. 22).";

export function libelleDateRemiseCles(mode: ModeRemiseCles): string {
  return mode === "lrar" ? "Date de réception" : "Date de remise des clés";
}

// Al. 4 si « conforme » est déclaré, sinon al. 3 (décision 11.6).
export function citationDelaiArt22(etat: EtatDesLieuxSortie): string {
  return etat === "conforme"
    ? `« Il est restitué dans un délai maximal d'un mois à compter de la remise des clés par le locataire lorsque l'état des lieux de sortie est conforme à l'état des lieux d'entrée » ${SOURCE}`
    : `« Il est restitué dans un délai maximal de deux mois à compter de la remise en main propre, ou par lettre recommandée avec demande d'avis de réception, des clés au bailleur ou à son mandataire » ${SOURCE}`;
}

export function texteRemiseCles(sortie: Pick<SortieLocataire, "dateRemiseCles" | "modeRemiseCles" | "etatDesLieuxSortie">): string {
  const remise =
    sortie.modeRemiseCles === "lrar"
      ? `Clés reçues par lettre recommandée le ${formaterDateCourteFr(sortie.dateRemiseCles)}`
      : `Clés remises en main propre le ${formaterDateCourteFr(sortie.dateRemiseCles)}`;
  const etat = LIBELLES_ETAT_DES_LIEUX_SORTIE[sortie.etatDesLieuxSortie];
  return `${remise} ; état des lieux de sortie : ${etat.charAt(0).toLowerCase()}${etat.slice(1)}.`;
}

export function texteObligation(obligation: ObligationEnAttente): string {
  const objet = obligation.nature === "solde" ? "Solde (provision de l'immeuble collectif)" : "Dépôt";
  const montant = `${formaterMontantChiffres(obligation.montantDuCentimes)} €`;
  if (obligation.dateLimite === null) {
    return `${objet} : ${montant}. ${obligation.libelleDateManquante ?? ""}.`;
  }
  const debut = `${objet} à restituer au plus tard le ${formaterDateCourteFr(obligation.dateLimite)} : ${montant}`;
  return obligation.dateReglement === null ? `${debut}.` : `${debut}, restitué le ${formaterDateCourteFr(obligation.dateReglement)}.`;
}

// Art. 22, al. 7 : « majoré d'une somme égale à 10 % du loyer mensuel en
// principal, pour chaque période mensuelle commencée en retard ».
export function texteMajoration(majoration: Majoration, loyerHorsChargesCentimes: number): string {
  const periodes = majoration.periodes === 1 ? "1 période" : `${majoration.periodes} périodes`;
  const debut = majoration.debutsDesPeriodes[0];
  const depuis = debut ? `, depuis le ${formaterDateCourteFr(debut)}` : "";
  const texte = `Majoration indicative : ${formaterMontantChiffres(majoration.montantCentimes)} € (10 % du loyer hors charges de ${formaterMontantChiffres(loyerHorsChargesCentimes)} € par période mensuelle commencée en retard : ${periodes}${depuis}).`;
  return majoration.enCours ? `${texte} Elle augmente chaque mois tant que le dépôt n'est pas restitué.` : texte;
}

// Ligne de la carte « Dépôts à restituer » du tableau de bord.
export function texteLigneDepotARestituer(obligation: ObligationEnAttente): string {
  const texte = texteObligation(obligation);
  const debut = obligation.majoration?.debutsDesPeriodes[0];
  if (!obligation.majoration || !debut) {
    return texte;
  }
  return `${texte} En retard depuis le ${formaterDateCourteFr(debut)} : majoration indicative de ${formaterMontantChiffres(obligation.majoration.montantCentimes)} € à ce jour.`;
}

export function textePlafondProvision(plafondCentimes: number, depotRecuCentimes: number): string {
  return `Provision possible : ${formaterMontantChiffres(plafondCentimes)} € au plus (20 % du dépôt réellement reçu, ${formaterMontantChiffres(depotRecuCentimes)} €).`;
}

export function texteArchivageSortie(sortie: Pick<SortieLocataire, "dateRemiseCles">): TexteConfirmation {
  return {
    titre: "Archiver la sortie du locataire ?",
    objet: `Remise des clés du ${formaterDateCourteFr(sortie.dateRemiseCles)}`,
    explication:
      "La sortie passe dans l'historique du bail et n'apparaît plus dans « Dépôts à restituer ». Elle ne pourra pas être désarchivée : pour corriger une erreur, enregistrez ensuite une nouvelle sortie. Les remboursements déjà saisis ne sont pas modifiés.",
    libelleConfirmer: "Archiver",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver la sortie du locataire."
  };
}
