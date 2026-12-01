import { ajouterJours, ajouterMois, estDateIsoValide, formaterDateCourteFr } from "../dates/calendrier";
import { formaterMontantChiffres } from "../texte/formater-montant";

// Restitution du dépôt de garantie à la sortie du locataire (petites suites,
// commit 11 ; loi n° 89-462, art. 22, texte intégral dans
// tmp/textes-legaux-art22-23.md, applicable au meublé par l'art. 25-3).
// Décisions de Jimmy du 2026-11-30 : en cas d'ambiguïté, la solution la plus
// prudente pour le bailleur (délai le plus court) ; la majoration n'est
// qu'INDICATIVE — affichée, jamais écrite. Rien n'est stocké : tout est
// recalculé depuis bail_sortie, les versements et les remboursements.
//
// Convention « + N mois » (décision 11.5) : même quantième, sinon dernier
// jour du mois (ajouterMois : 31/01 + 1 mois → 28/02, ou 29/02 une année
// bissextile). C'est déjà celle de la date de fin de préavis proposée
// (dateFinPreavisProposee).

export type EtatDesLieuxSortieDeclare = "conforme" | "non_conforme" | "non_renseigne";
export type TypeHabitat = "collectif" | "individuel";

// Somme réglée au locataire à une date : remboursée, ou retenue et dûment
// justifiée (« déduction faite… des sommes restant dues au bailleur »,
// al. 3). La provision de l'immeuble collectif n'en fait PAS partie : elle
// est l'objet du solde.
export interface Reglement {
  date: string;
  montantCentimes: number;
}

export interface Majoration {
  periodes: number;
  debutsDesPeriodes: string[];
  montantCentimes: number;
  // Pas encore restitué : calculée jusqu'à aujourd'hui, elle augmente encore.
  enCours: boolean;
  signalementAdresse: string | null;
}

export interface ObligationRestitution {
  montantDuCentimes: number;
  // null : date de départ inconnue (solde sans date d'approbation des comptes).
  dateLimite: string | null;
  libelleDateManquante: string | null;
  // Jour où le cumul des règlements a atteint la somme due ; null sinon.
  dateReglement: string | null;
  // null : aucune période de retard commencée.
  majoration: Majoration | null;
}

export interface SituationRestitution {
  principal: ObligationRestitution;
  // Immeuble collectif avec provision conservée seulement.
  solde: ObligationRestitution | null;
}

export interface EntreeSituationRestitution {
  dateRemiseCles: string;
  etatDesLieuxSortie: EtatDesLieuxSortieDeclare;
  // bien.type_habitat (décision 11.7).
  typeHabitat: TypeHabitat | null;
  // Versements actifs de l'échéance depot_garantie (décision 11.8).
  depotRecuCentimes: number;
  provisionConserveeCentimes: number | null;
  soldeImmediatConvenu: boolean;
  dateApprobationComptesImmeuble: string | null;
  // Loyer hors charges en vigueur à la remise des clés (décision 11.11),
  // fourni par l'appelant.
  loyerHorsChargesCentimes: number;
  nouvelleAdresseLocataire: string | null;
  adresseTransmiseLe: string | null;
  reglements: Reglement[];
  aujourdHui: string;
}

// Refus d'une saisie (provision hors plafond, date invalide…) : 400 côté
// backend.
export class RefusRestitutionDepot extends Error {}

export const MESSAGE_TYPE_HABITAT_NON_RENSEIGNE =
  "Type d'habitat non renseigné sur le bien : renseignez-le pour savoir si une provision de 20 % est possible.";
const MESSAGE_HABITAT_INDIVIDUEL =
  "Le logement n'est pas dans un immeuble collectif (type d'habitat « individuel ») : aucune provision ne peut être conservée sur le dépôt (loi n° 89-462, art. 22).";
export const LIBELLE_DATE_APPROBATION_A_SAISIR = "Date d'approbation des comptes à saisir";
const SUITE_SIGNALEMENT =
  "la majoration n'est pas due si le retard de restitution vient de là (loi n° 89-462, art. 22). À vous d'en juger.";

function verifierDate(date: string, libelle: string): void {
  if (!estDateIsoValide(date)) {
    throw new RefusRestitutionDepot(`${libelle} invalide : ${date}.`);
  }
}

function verifierCentimes(montant: number, libelle: string): void {
  if (!Number.isInteger(montant) || montant < 0) {
    throw new RefusRestitutionDepot(`${libelle} invalide : ${montant}.`);
  }
}

/**
 * Art. 22, al. 4 : « dans un délai maximal d'un mois à compter de la remise
 * des clés par le locataire lorsque l'état des lieux de sortie est conforme
 * à l'état des lieux d'entrée » ; sinon al. 3 : « dans un délai maximal de
 * deux mois à compter de la remise… des clés ». Un mois seulement si
 * « conforme » est déclaré (décision 11.6).
 */
export function dateLimiteRestitution(dateRemiseCles: string, etat: EtatDesLieuxSortieDeclare): string {
  verifierDate(dateRemiseCles, "Date de remise des clés");
  return ajouterMois(dateRemiseCles, etat === "conforme" ? 1 : 2);
}

/**
 * Art. 22, al. 5 : la restitution du solde est effectuée « dans le mois qui
 * suit l'approbation définitive des comptes de l'immeuble ».
 */
export function dateLimiteSolde(dateApprobation: string): string {
  verifierDate(dateApprobation, "Date d'approbation des comptes");
  return ajouterMois(dateApprobation, 1);
}

/**
 * Art. 22, al. 5 : provision « ne pouvant excéder 20 % du montant du dépôt
 * de garantie », calculée sur le dépôt RÉELLEMENT REÇU (décision 11.8).
 * Arrondi au centime inférieur : jamais au-delà de 20 %.
 */
export function plafondProvisionCentimes(depotRecuCentimes: number): number {
  verifierCentimes(depotRecuCentimes, "Dépôt reçu");
  return Math.floor((depotRecuCentimes * 20) / 100);
}

/** Immeuble collectif = bien.type_habitat « collectif » (décision 11.7). */
export function provisionPossible(typeHabitat: TypeHabitat | null): { possible: boolean; message: string | null } {
  if (typeHabitat === "collectif") {
    return { possible: true, message: null };
  }
  return { possible: false, message: typeHabitat === null ? MESSAGE_TYPE_HABITAT_NON_RENSEIGNE : MESSAGE_HABITAT_INDIVIDUEL };
}

/** Contrôle d'une provision saisie (une provision nulle passe toujours). */
export function verifierProvision(entree: {
  typeHabitat: TypeHabitat | null;
  depotRecuCentimes: number;
  provisionCentimes: number;
  soldeImmediatConvenu: boolean;
}): void {
  if (!Number.isInteger(entree.provisionCentimes)) {
    throw new RefusRestitutionDepot(`Provision invalide : ${entree.provisionCentimes}.`);
  }
  if (entree.provisionCentimes < 0) {
    throw new RefusRestitutionDepot("La provision conservée ne peut pas être négative.");
  }
  if (entree.provisionCentimes === 0) {
    return;
  }
  const possible = provisionPossible(entree.typeHabitat);
  if (!possible.possible) {
    throw new RefusRestitutionDepot(possible.message ?? "");
  }
  // Art. 22, al. 5 : « les parties peuvent amiablement convenir de solder
  // immédiatement l'ensemble des comptes » — alors plus de provision.
  if (entree.soldeImmediatConvenu) {
    throw new RefusRestitutionDepot("Un solde immédiat a été convenu avec le locataire : aucune provision ne peut être conservée.");
  }
  const plafond = plafondProvisionCentimes(entree.depotRecuCentimes);
  if (entree.provisionCentimes > plafond) {
    throw new RefusRestitutionDepot(
      `La provision conservée (${formaterMontantChiffres(entree.provisionCentimes)} €) dépasse 20 % du dépôt réellement reçu : ${formaterMontantChiffres(plafond)} € au plus (loi n° 89-462, art. 22).`
    );
  }
}

/** Premier jour où le cumul des règlements atteint la somme due ; null sinon. */
export function dateDeReglement(montantDuCentimes: number, reglements: Reglement[]): string | null {
  if (montantDuCentimes <= 0) {
    return null;
  }
  let cumul = 0;
  for (const reglement of [...reglements].sort((a, b) => a.date.localeCompare(b.date))) {
    cumul += reglement.montantCentimes;
    if (cumul >= montantDuCentimes) {
      return reglement.date;
    }
  }
  return null;
}

/**
 * Art. 22, al. 7 : « Cette majoration n'est pas due lorsque l'origine du
 * défaut de restitution dans les délais résulte de l'absence de
 * transmission par le locataire de l'adresse de son nouveau domicile. »
 * Briky ne peut pas juger « l'origine du défaut » : il SIGNALE seulement une
 * adresse absente ou transmise après la remise des clés (décision 11.2).
 */
export function signalementAdresse(
  dateRemiseCles: string,
  nouvelleAdresse: string | null,
  adresseTransmiseLe: string | null
): string | null {
  if (nouvelleAdresse === null || nouvelleAdresse.trim() === "") {
    return `Nouvelle adresse du locataire non transmise : ${SUITE_SIGNALEMENT}`;
  }
  if (adresseTransmiseLe !== null && adresseTransmiseLe > dateRemiseCles) {
    return `Nouvelle adresse du locataire transmise le ${formaterDateCourteFr(adresseTransmiseLe)}, après la remise des clés du ${formaterDateCourteFr(dateRemiseCles)} : ${SUITE_SIGNALEMENT}`;
  }
  return null;
}

/**
 * Art. 22, al. 7 : « le dépôt de garantie restant dû au locataire est majoré
 * d'une somme égale à 10 % du loyer mensuel en principal, pour chaque période
 * mensuelle commencée en retard ». Période 1 : le lendemain de la date
 * limite ; période k : k − 1 mois plus tard, comptés depuis ce lendemain
 * (décision 11.12, convention de 11.5). Une période commence le jour même
 * du règlement compte. 10 % quel que soit le restant dû (> 0, décision
 * 11.13). Total arrondi au centime supérieur : indicatif, jamais sous-estimé.
 */
export function majorationIndicative(entree: {
  dateLimite: string;
  dateReglement: string | null;
  aujourdHui: string;
  loyerHorsChargesCentimes: number;
}): { periodes: number; debutsDesPeriodes: string[]; montantCentimes: number; enCours: boolean } {
  verifierDate(entree.dateLimite, "Date limite");
  verifierDate(entree.aujourdHui, "Date du jour");
  verifierCentimes(entree.loyerHorsChargesCentimes, "Loyer hors charges");
  const fin = entree.dateReglement ?? entree.aujourdHui;
  const debutsDesPeriodes: string[] = [];
  const lendemain = ajouterJours(entree.dateLimite, 1);
  for (let k = 0; ; k++) {
    const debut = ajouterMois(lendemain, k);
    if (debut > fin) {
      break;
    }
    debutsDesPeriodes.push(debut);
  }
  const periodes = debutsDesPeriodes.length;
  return {
    periodes,
    debutsDesPeriodes,
    montantCentimes: Math.ceil((periodes * entree.loyerHorsChargesCentimes) / 10),
    enCours: periodes > 0 && entree.dateReglement === null
  };
}

function obligation(
  montantDuCentimes: number,
  dateLimite: string | null,
  libelleDateManquante: string | null,
  reglementsCumules: { montantCumuleDuCentimes: number; reglements: Reglement[] },
  entree: EntreeSituationRestitution
): ObligationRestitution {
  const dateReglement = montantDuCentimes > 0 ? dateDeReglement(reglementsCumules.montantCumuleDuCentimes, reglementsCumules.reglements) : null;
  let majoration: Majoration | null = null;
  if (montantDuCentimes > 0 && dateLimite !== null) {
    const calcul = majorationIndicative({
      dateLimite,
      dateReglement,
      aujourdHui: entree.aujourdHui,
      loyerHorsChargesCentimes: entree.loyerHorsChargesCentimes
    });
    if (calcul.periodes > 0) {
      majoration = {
        ...calcul,
        signalementAdresse: signalementAdresse(entree.dateRemiseCles, entree.nouvelleAdresseLocataire, entree.adresseTransmiseLe)
      };
    }
  }
  return { montantDuCentimes, dateLimite, libelleDateManquante, dateReglement, majoration };
}

/**
 * Situation de la restitution : obligation principale (dépôt reçu moins la
 * provision éventuelle, dans le délai d'un ou deux mois) et, en immeuble
 * collectif avec provision, solde dans le mois qui suit l'approbation des
 * comptes (le délai du solde ouvre aussi la majoration, décision 11.14).
 * Les règlements sont cumulés dans l'ordre des dates : le principal est
 * réglé quand le cumul atteint reçu − provision, le solde quand il atteint
 * le reçu.
 */
export function situationRestitutionDepot(entree: EntreeSituationRestitution): SituationRestitution {
  verifierCentimes(entree.depotRecuCentimes, "Dépôt reçu");
  const provision = entree.provisionConserveeCentimes ?? 0;
  verifierProvision({
    typeHabitat: entree.typeHabitat,
    depotRecuCentimes: entree.depotRecuCentimes,
    provisionCentimes: provision,
    soldeImmediatConvenu: entree.soldeImmediatConvenu
  });
  const dateLimite = dateLimiteRestitution(entree.dateRemiseCles, entree.etatDesLieuxSortie);
  const montantPrincipal = entree.depotRecuCentimes - provision;
  const principal = obligation(
    montantPrincipal,
    dateLimite,
    null,
    { montantCumuleDuCentimes: montantPrincipal, reglements: entree.reglements },
    entree
  );
  if (provision === 0) {
    return { principal, solde: null };
  }
  const dateApprobation = entree.dateApprobationComptesImmeuble;
  const solde = obligation(
    provision,
    dateApprobation === null ? null : dateLimiteSolde(dateApprobation),
    dateApprobation === null ? LIBELLE_DATE_APPROBATION_A_SAISIR : null,
    { montantCumuleDuCentimes: entree.depotRecuCentimes, reglements: entree.reglements },
    entree
  );
  return { principal, solde };
}
