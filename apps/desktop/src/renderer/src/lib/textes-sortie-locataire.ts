import {
  formaterDateCourteFr,
  formaterMontantChiffres,
  type Majoration,
  type ObligationEnAttente,
  type RegularisationSortie,
  type SituationRestitution
} from "core";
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
// Q4 (décision de Jimmy du 2026-12-04, 08 h 40) : la retenue de
// régularisation définitive, saisie sur le SOLDE du dépôt (immeuble
// collectif, art. 22, al. 5), utilise le motif existant « Charges
// impayées » ; justificatif attendu : décompte / comptes approuvés de
// l'immeuble. Formulation prudente : l'application ne contrôle pas le
// document joint.
export const AIDE_RETENUE_REGULARISATION_DEFINITIVE =
  "Solde du dépôt (régularisation définitive des charges) : si cette régularisation fait apparaître des charges dues par le locataire, vous pouvez les retenir sur ce solde, dans sa limite, avec le motif « Charges impayées ». Justificatif attendu : le décompte de régularisation établi d'après les comptes approuvés de l'immeuble. L'application accepte tout document : vérifiez qu'il justifie bien le montant retenu.";
export const MENTION_INDICATIF = "Indicatif : Briky n'enregistre aucune majoration, c'est à vous de décider.";
export const LIBELLE_BOUTON_RESTITUER = "Restituer le dépôt";
// Section « Dépôt de garantie » quand une sortie est enregistrée : l'ancien
// bouton (montant d'origine = tout le reçu) obligerait à saisir une fausse
// retenue pour le solde (relecture du commit 11, point 2).
export const MESSAGE_REMBOURSEMENT_PAR_SORTIE =
  "Sortie du locataire enregistrée : restituez le dépôt depuis la section « Sortie du locataire » (bouton « Restituer le dépôt », montants préremplis selon la provision et ce qui est déjà réglé).";
// Carte du tableau de bord (commit 11, élargie et renommée au commit 8,
// décision Q1).
export const TITRE_SORTIES_A_REGULARISER = "Sorties à régulariser";
export const MESSAGE_ERREUR_SORTIES_A_REGULARISER = "Impossible de charger les sorties à régulariser.";
export const LIBELLE_LIEN_CHARGES = "Ouvrir l'écran Charges";

export function lienEcranCharges(bailId: string): string {
  return `/charges?bailId=${encodeURIComponent(bailId)}`;
}

// Régularisation des charges de sortie (petites suites, commit 8,
// décisions de Jimmy du 2026-12-01). Q2 : seulement la date limite de
// restitution du dépôt, sans conseil. Q5 : en immeuble collectif avec une
// provision, la régularisation définitive se saisit comme solde du dépôt.
export function texteRegularisationSortie(regularisation: RegularisationSortie | null): string | null {
  if (regularisation === null) {
    return null;
  }
  switch (regularisation.etat) {
    case "a_faire": {
      const quoi = regularisation.nature === "provisoire" ? "Régularisation provisoire des charges de sortie" : "Régularisation des charges de sortie";
      return `${quoi} à faire (période du ${formaterDateCourteFr(regularisation.periodeDebut)} au ${formaterDateCourteFr(regularisation.periodeFin)}). Date limite de restitution du dépôt : ${formaterDateCourteFr(regularisation.dateLimiteRestitution)}.`;
    }
    case "definitive_a_faire": {
      const debut = "Régularisation définitive des charges de sortie à faire, à saisir comme solde du dépôt";
      return regularisation.dateLimite === null
        ? `${debut}. ${regularisation.libelleDateManquante ?? ""}.`
        : `${debut} : au plus tard le ${formaterDateCourteFr(regularisation.dateLimite)}.`;
    }
    case "sans_provisions":
      return "Aucune régularisation des charges de sortie : aucune provision pour charges n'a été versée sur ce bail.";
    case "faite":
      return "Régularisation des charges de sortie faite.";
  }
}
export const MESSAGE_ERREUR_SORTIE = "Impossible de charger la sortie du locataire.";

// Obligations affichées dans la section « Sortie du locataire » : principal
// puis solde, montants nuls masqués comme dans la carte « Sorties à
// régulariser » (obligationsEnAttente, packages/core) — un bail sans dépôt
// affichait « Dépôt à restituer … : 0,00 € ». Contrairement à la carte,
// une obligation déjà réglée reste affichée (« restitué le … »).
export function obligationsAAfficher(situation: SituationRestitution | null): ObligationEnAttente[] {
  if (!situation) {
    return [];
  }
  const toutes: ObligationEnAttente[] = [
    { nature: "principal", ...situation.principal },
    ...(situation.solde ? [{ nature: "solde" as const, ...situation.solde }] : [])
  ];
  return toutes.filter((obligation) => obligation.montantDuCentimes > 0);
}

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

// Restitution d'une ligne de la carte « Sorties à régulariser ».
export function texteLigneRestitution(obligation: ObligationEnAttente): string {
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
