import { ajouterMois, estDateIsoValide, formaterDateCourteFr, libelleMoisDepuisDate } from "../dates/calendrier";
import { calculerMontantRecuTotal, type VersementActif } from "../paiements/calculer-montant-recu-total";
import { calculerStatutPaiement, type StatutPaiement } from "../paiements/calculer-statut-paiement";
import { centimesVersMontant, montantEnCentimes } from "../paiements/montant";
import { formaterMontantChiffres } from "../texte/formater-montant";
import { provisionsEnVigueur, type CorrectionProvisionsHistorique } from "./corrections-provisions";
import {
  calculerResteARembourser,
  deciderEcheanceApresFin,
  versementsActifsVerifies,
  type RemboursementSaisi,
  type StatutBail
} from "./cloture-financiere-resiliation";
import {
  calculerDateEcheanceRecurrente,
  calculerDecompositionEcheanceEntree,
  calculerDecompositionEcheanceFin,
  calculerMontantEcheanceLoyer,
  type DecompositionEcheanceEntree
} from "./echeances";

// Préavis (résiliation, conception 2 « vrai préavis », décisions de Jimmy
// du 2026-11-15 — tmp/decisions-preavis.md, reportées dans docs/backlog.md
// au commit de documentation). Fonctions pures : le backend lit les données,
// appelle ces fonctions et décide seul des écritures, sous le verrou du bail.
//
// Textes (loi n° 89-462, art. 15 pour le vide, art. 25-8 pour le meublé,
// versions en vigueur depuis la loi n° 2023-668) : Briky PROPOSE une durée
// et une date de fin, ne contrôle pas la validité du congé, et ne tranche
// aucun point juridique ouvert (dernier jour du préavis, LRAR non retirée…).
//
// Montants : chaînes décimales en entrée et en sortie, calculés en centimes
// entiers. Dates : AAAA-MM-JJ, vérifiées (erreur sinon).

export type TypeBail = "vide" | "meuble";
export type AuteurPreavis = "locataire" | "bailleur";

/**
 * Motifs de préavis réduit à un mois (bail vide, congé du locataire, art. 15
 * I, motifs que le locataire précise et justifie dans sa lettre).
 */
export const MOTIFS_PREAVIS_REDUIT = [
  "zone_tendue",
  "premier_emploi",
  "mutation",
  "perte_emploi",
  "nouvel_emploi_apres_perte",
  "sante",
  "violences",
  "rsa_aah",
  "logement_social"
] as const;
export type MotifPreavisReduit = (typeof MOTIFS_PREAVIS_REDUIT)[number];

/**
 * Durée PROPOSÉE (en mois), toujours modifiable par Jimmy (décision 1) :
 * vide — locataire 3 mois, ou 1 mois avec un motif de préavis réduit
 * JUSTIFIÉ au moment de l'envoi du congé (art. 15 I : « Le locataire
 * précise le motif invoqué et le justifie au moment de l'envoi de la
 * lettre de congé. A défaut, le délai de préavis applicable à ce congé est
 * de trois mois. » ; décision 7 du 2026-12-19 : case « Justificatif joint au
 * congé », aide à la saisie, rien en base) ; bailleur 6 mois. Meublé —
 * locataire 1 mois ; bailleur 3 mois. Un motif n'a de sens que pour un congé
 * du locataire sur un bail vide : erreur sinon.
 */
export function dureePreavisProposee(
  typeBail: TypeBail,
  auteur: AuteurPreavis,
  motifReduit: MotifPreavisReduit | null = null,
  justificatifJoint = false
): number {
  if (motifReduit !== null && !(typeBail === "vide" && auteur === "locataire")) {
    throw new Error("Un motif de préavis réduit ne vaut que pour un congé du locataire sur un bail vide.");
  }
  if (typeBail === "vide") {
    if (auteur === "bailleur") {
      return 6;
    }
    return motifReduit !== null && justificatifJoint ? 1 : 3;
  }
  return auteur === "bailleur" ? 3 : 1;
}

/**
 * Date de fin PROPOSÉE, à confirmer ou corriger par Jimmy (décision 1) :
 * date de réception + durée, au même quantième (ajouterMois), ramenée au
 * dernier jour du mois quand ce quantième n'existe pas (31/01 + 1 mois →
 * 28/02, ou 29/02 une année bissextile). Ce n'est PAS une date certaine : le
 * dernier jour exact du préavis (le 14 ou le 15 pour une réception le 15, la
 * réception un 31) est une question ouverte pour l'ADIL — l'interface la
 * présente comme proposée.
 */
export function dateFinPreavisProposee(dateReception: string, dureeMois: number): string {
  verifierDateIso(dateReception, "date de réception");
  verifierDuree(dureeMois);
  return ajouterMois(dateReception, dureeMois);
}

export interface DeclarationPreavis {
  typeBail: TypeBail;
  auteur: AuteurPreavis;
  motifReduit: MotifPreavisReduit | null;
  dureeMois: number;
  dateReception: string;
  /** Date de fin confirmée (ou corrigée) par Jimmy. */
  dateFin: string;
  /** Date de début du bail. */
  dateDebutBail: string;
}

/**
 * Cohérence d'une déclaration de préavis (décision 1) : liste des problèmes,
 * vide si la déclaration est cohérente. La durée et la date de fin restent
 * libres (proposées, modifiables) ; seules les incohérences sont refusées.
 * Aucun contrôle de validité juridique du congé (décision 5).
 */
export function validerDeclarationPreavis(declaration: DeclarationPreavis): string[] {
  const problemes: string[] = [];
  const dateReceptionValide = estDateIsoValide(declaration.dateReception);
  const dateFinValide = estDateIsoValide(declaration.dateFin);
  if (!dateReceptionValide) {
    problemes.push("La date de réception du congé doit être une date valide (AAAA-MM-JJ).");
  }
  if (!dateFinValide) {
    problemes.push("La date de fin du préavis doit être une date valide (AAAA-MM-JJ).");
  }
  if (!Number.isInteger(declaration.dureeMois) || declaration.dureeMois < 1 || declaration.dureeMois > 6) {
    problemes.push("La durée du préavis doit être un nombre entier de mois, de 1 à 6.");
  }
  if (declaration.motifReduit !== null && !(declaration.typeBail === "vide" && declaration.auteur === "locataire")) {
    problemes.push("Un motif de préavis réduit ne vaut que pour un congé du locataire sur un bail vide.");
  }
  if (dateReceptionValide && dateFinValide && declaration.dateFin < declaration.dateReception) {
    problemes.push("La date de fin du préavis ne peut pas précéder la date de réception du congé.");
  }
  if (dateReceptionValide && estDateIsoValide(declaration.dateDebutBail) && declaration.dateReception < declaration.dateDebutBail) {
    problemes.push("La date de réception du congé ne peut pas précéder la date de début du bail.");
  }
  return problemes;
}

/**
 * Décision 10 : un bail en préavis ne se résilie pas après la fin du
 * préavis — au-delà, l'occupation relève d'une indemnité d'occupation, à
 * gérer à part. À la date de fin du préavis ou avant : autorisé (avant =
 * relocation anticipée). null si la date est acceptée, ou si le bail n'a pas
 * de préavis (`finPreavis` null).
 */
export function refusDateFinResiliationApresPreavis(dateFin: string, finPreavis: string | null): string | null {
  if (finPreavis === null) {
    return null;
  }
  verifierDateIso(dateFin, "date de fin");
  verifierDateIso(finPreavis, "date de fin du préavis");
  if (dateFin <= finPreavis) {
    return null;
  }
  return `Résiliez au plus tard à la date de fin du préavis (${formaterDateCourteFr(finPreavis)}) : l'occupation au-delà relève d'une indemnité d'occupation, à gérer à part.`;
}

export interface BailGenerationEcheance {
  statut: StatutBail;
  loyerMensuel: string | null;
  provisionsCharges: string | null;
  dateDebut: string;
  dateFin: string | null;
  jourEcheance: number | null;
}

export type EcheanceRecurrente =
  | { type: "aucune" }
  | ({ type: "pleine" | "prorata"; dateEcheance: string } & DecompositionEcheanceEntree);

/**
 * Échéance de loyer que le job quotidien doit générer pour le mois de
 * `dateReference` (si aucune n'existe déjà ce mois-là — contrôle laissé au
 * job, qui le fait sous le verrou du bail) :
 * - bail ni actif ni en préavis, loyer ou jour d'échéance absent, ou mois
 *   antérieur au mois de date_debut : aucune ;
 * - bail en PRÉAVIS avec une date de fin (décisions 2, 3 et 8) : pleine
 *   avant le mois de fin, au prorata le mois de fin
 *   (calculerDecompositionEcheanceFin, même règle que la résiliation),
 *   aucune après — quel que soit l'auteur du congé (congé du bailleur : la
 *   date de fin est une limite, le départ réel passe par la résiliation) ;
 * - bail ACTIF : pleine, même s'il porte une date de fin (décision 8 :
 *   comportement actuel inchangé).
 */
export function echeanceRecurrenteAGenerer(bail: BailGenerationEcheance, dateReference: string): EcheanceRecurrente {
  verifierDateIso(dateReference, "date de référence");
  verifierDateIso(bail.dateDebut, "date de début");
  if (bail.statut !== "actif" && bail.statut !== "preavis") {
    return { type: "aucune" };
  }
  if (!bail.loyerMensuel || !bail.jourEcheance) {
    return { type: "aucune" };
  }
  const moisReference = moisDe(dateReference);
  if (moisReference < moisDe(bail.dateDebut)) {
    return { type: "aucune" };
  }
  const dateEcheance = calculerDateEcheanceRecurrente(dateReference, bail.jourEcheance);
  if (bail.statut === "preavis") {
    // Un bail en préavis a toujours une date de fin (posée par la
    // déclaration) : son absence est une incohérence, jamais un mois plein.
    if (bail.dateFin === null) {
      throw new Error("Bail en préavis sans date de fin.");
    }
    verifierDateIso(bail.dateFin, "date de fin");
    const moisFin = moisDe(bail.dateFin);
    if (moisReference > moisFin) {
      return { type: "aucune" };
    }
    if (moisReference === moisFin) {
      return {
        type: "prorata",
        dateEcheance,
        ...calculerDecompositionEcheanceFin(bail.loyerMensuel, bail.provisionsCharges, bail.dateDebut, bail.dateFin)
      };
    }
  }
  return { type: "pleine", dateEcheance, ...decompositionPleine(bail.loyerMensuel, bail.provisionsCharges) };
}

export interface BailRealignement {
  loyerMensuel: string;
  /** Provisions actuelles du bail. */
  provisionsCharges: string | null;
  dateDebut: string;
  jourEcheance: number;
  /**
   * Décision 53 : historique de « Corriger les provisions ». Chaque mois
   * recalculé ou recréé reçoit les provisions en vigueur à la date de son
   * échéance (provisionsEnVigueur), et non les actuelles. Absent : les
   * actuelles partout.
   */
  correctionsProvisions?: readonly CorrectionProvisionsHistorique[];
}

// Bail vu à la date d'une échéance : provisions en vigueur à cette date
// (décision 53) ; le loyer reste le loyer actuel (décision 49).
function bailALaDate(bail: BailRealignement, dateEcheance: string): BailRealignement {
  if (!bail.correctionsProvisions || bail.correctionsProvisions.length === 0) {
    return bail;
  }
  return { ...bail, provisionsCharges: provisionsEnVigueur(dateEcheance, bail.provisionsCharges, bail.correctionsProvisions) };
}

// Date d'échéance d'un mois créé par le réalignement : date de début pour
// le mois d'entrée (comme activer()), sinon le jour d'échéance du bail.
function dateEcheanceDuMois(bail: BailRealignement, mois: string): string {
  return mois === moisDe(bail.dateDebut) ? bail.dateDebut : calculerDateEcheanceRecurrente(`${mois}-01`, bail.jourEcheance);
}

/** Échéance de loyer NON archivée du bail, avec ses versements et remboursements. */
export interface EcheanceARealigner {
  id: string;
  dateEcheance: string;
  montant: string;
  loyerHorsCharges: string | null;
  charges: string | null;
  statut: StatutPaiement;
  versements: readonly VersementActif[];
  remboursements: readonly RemboursementSaisi[];
}

export interface ParametresRealignement {
  bail: BailRealignement;
  /** Date de fin du préavis avant l'action ; null pour une déclaration. */
  ancienneFin: string | null;
  /** Date de fin après l'action ; null pour une annulation. */
  nouvelleFin: string | null;
  /** Échéances de loyer NON archivées du bail (les archivées n'existent plus pour le calcul). */
  echeances: readonly EcheanceARealigner[];
  /**
   * Dates d'échéance des échéances de loyer ARCHIVÉES du bail (défaut B) :
   * seules celles des mois À VENIR comptent, pour recréer, à l'annulation
   * ou au recul, un mois redevenu dû que le job ne générerait jamais (une
   * échéance du mois, même archivée, l'arrête). Absent : aucune.
   */
  datesEcheancesArchivees?: readonly string[];
  /** Date du jour (Paris) : borne des mois créés. */
  dateReference: string;
}

export interface MiseAJourEcheance extends DecompositionEcheanceEntree {
  paiementId: string;
  statut: StatutPaiement;
}

export interface EcheanceConserveePreavis {
  paiementId: string;
  dateEcheance: string;
  montant: string;
  tropPercu: string;
  resteARembourser: string;
}

export interface EcheanceACreer extends DecompositionEcheanceEntree {
  dateEcheance: string;
}

/**
 * Refus métier du réalignement (le backend le traduit en 409, sans rien
 * écrire) — distinct d'une erreur de programmation ou d'une donnée invalide
 * (date mal formée, versement négatif), qui reste une erreur ordinaire.
 */
export class RefusRealignement extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusRealignement";
  }
}

export interface PlanRealignement {
  miseAJour: MiseAJourEcheance[];
  /** Ids des échéances à archiver (aucun versement actif). */
  archivages: string[];
  /** Échéances d'un mois après la fin gardées (au moins un versement actif). */
  conservations: EcheanceConserveePreavis[];
  creations: EcheanceACreer[];
  /** Trop-perçu sur l'échéance du nouveau mois de fin (null si aucun). */
  tropPercuMoisFin: { paiementId: string; tropPercu: string; resteARembourser: string } | null;
}

/**
 * Réalignement des échéances de loyer quand la date de fin d'un préavis est
 * posée, changée ou retirée (décisions 7 à 9 et 13) :
 * - DÉCLARATION (ancienneFin null) et date AVANCÉE : mêmes règles que la
 *   résiliation (conception 1) sur la nouvelle fin — mois de fin recalculé
 *   au prorata s'il est impayé ou partiel, laissé tel quel s'il est payé
 *   (trop-perçu signalé) ; mois suivants archivés sans versement actif,
 *   sinon gardés avec tout le reçu en trop-perçu ;
 * - date RECULÉE et ANNULATION (nouvelleFin null) : chaque mois redevenu dû
 *   en entier (de l'ancien mois de fin au nouveau mois de fin exclu, sans
 *   borne pour une annulation — y compris un mois gardé lors d'une fin
 *   avancée antérieure) est recalculé, et le nouveau mois de fin remis au
 *   nouveau prorata, MÊME PAYÉS (décision 9 : ils repassent alors
 *   partiels) ; les mois manquants à partir de l'ancien mois de fin sont
 *   créés jusqu'au mois courant (pleins, le nouveau mois de fin au
 *   prorata) ; un mois dont l'échéance a été archivée compte comme
 *   manquant, et l'échéance archivée n'est jamais désarchivée ; au-delà du
 *   mois courant, un mois redevenu dû (ou le nouveau mois de fin) est aussi
 *   créé s'il a une échéance ARCHIVÉE et aucune non archivée (défaut B :
 *   le job ne le générerait jamais) — un mois à venir sans aucune échéance
 *   reste laissé au job ;
 * - une échéance PAYÉE n'est jamais remontée hors recul ou annulation (même
 *   règle que la résiliation : trop-perçu signalé, montant inchangé).
 * Déclaration avec un mois de fin passé et sans échéance : rien n'est créé
 * — le job ne génère que le mois courant ; c'est la résiliation (Cas B) qui
 * créera ce mois au prorata.
 * Aucune échéance d'un mois antérieur à l'ancien mois de fin n'est touchée
 * (une révision de loyer a pu en changer le montant légitimement).
 * Erreur si deux échéances non archivées tombent dans un mois recalculé ;
 * plusieurs échéances après la fin sont traitées une à une.
 */
export function planRealignementEcheances(parametres: ParametresRealignement): PlanRealignement {
  const { bail, ancienneFin, nouvelleFin, echeances, dateReference } = parametres;
  const datesEcheancesArchivees = parametres.datesEcheancesArchivees ?? [];
  verifierDateIso(bail.dateDebut, "date de début");
  verifierDateIso(dateReference, "date de référence");
  for (const date of datesEcheancesArchivees) {
    verifierDateIso(date, "date d'échéance archivée");
  }
  if (ancienneFin === null && nouvelleFin === null) {
    throw new Error("Réalignement sans date de fin, ni ancienne ni nouvelle.");
  }
  for (const [date, libelle] of [
    [ancienneFin, "ancienne date de fin"],
    [nouvelleFin, "nouvelle date de fin"]
  ] as const) {
    if (date !== null) {
      verifierDateIso(date, libelle);
      if (date < bail.dateDebut) {
        throw new Error(`La ${libelle} (${date}) précède la date de début du bail (${bail.dateDebut}).`);
      }
    }
  }

  const parMois = new Map<string, EcheanceARealigner[]>();
  for (const echeance of echeances) {
    verifierDateIso(echeance.dateEcheance, "date d'échéance");
    const mois = moisDe(echeance.dateEcheance);
    parMois.set(mois, [...(parMois.get(mois) ?? []), echeance]);
  }
  const moisTries = [...parMois.keys()].sort();
  // Mois recalculés (fin ou remis pleins) : une seule échéance non archivée
  // attendue, sinon on ne sait pas laquelle corriger.
  const uniqueDuMois = (mois: string): EcheanceARealigner | undefined => {
    const liste = parMois.get(mois) ?? [];
    if (liste.length > 1) {
      throw new RefusRealignement(
        `Plusieurs échéances de loyer (${liste.length}) couvrent le mois ${mois} : gardez-en une seule (archivez les autres depuis Finances), puis recommencez.`
      );
    }
    return liste[0];
  };

  const plan: PlanRealignement = {
    miseAJour: [],
    archivages: [],
    conservations: [],
    creations: [],
    tropPercuMoisFin: null
  };
  const moisAncienneFin = ancienneFin === null ? null : moisDe(ancienneFin);
  const moisNouvelleFin = nouvelleFin === null ? null : moisDe(nouvelleFin);
  // Date reculée (ou annulation, recul « à l'infini ») : seuls cas où une
  // échéance PAYÉE peut être remontée (décision 9).
  const recul = ancienneFin !== null && (nouvelleFin === null || nouvelleFin > ancienneFin);

  // 1. Nouveau mois de fin, puis mois suivants.
  if (nouvelleFin !== null && moisNouvelleFin !== null) {
    const echeanceFin = uniqueDuMois(moisNouvelleFin);
    const bailFin = bailALaDate(bail, echeanceFin?.dateEcheance ?? dateEcheanceDuMois(bail, moisNouvelleFin));
    const cible = calculerDecompositionEcheanceFin(bailFin.loyerMensuel, bailFin.provisionsCharges, bail.dateDebut, nouvelleFin);
    if (echeanceFin) {
      const recu = calculerMontantRecuTotal(versementsActifsVerifies(echeanceFin.versements));
      const centimesCible = montantEnCentimes(cible.montant);
      // Payée : laissée telle quelle (règle de la résiliation, trop-perçu
      // signalé), SAUF hausse due à une date reculée (décision 9).
      const hausseParRecul = recul && centimesCible > montantEnCentimes(echeanceFin.montant);
      const laisserTelleQuelle = echeanceFin.statut === "paye" && !hausseParRecul;
      if (!laisserTelleQuelle && !memeDecomposition(echeanceFin, cible)) {
        if (hausseParRecul) {
          refuserSiDejaRemboursee(echeanceFin);
        }
        plan.miseAJour.push({ paiementId: echeanceFin.id, ...cible, statut: calculerStatutPaiement(cible.montant, recu) });
      }
      const tropPercu = centimesVersMontant(Math.max(0, montantEnCentimes(recu) - centimesCible));
      if (montantEnCentimes(tropPercu) > 0) {
        plan.tropPercuMoisFin = {
          paiementId: echeanceFin.id,
          tropPercu,
          resteARembourser: calculerResteARembourser(tropPercu, echeanceFin.remboursements)
        };
      }
    }

    // Mois après la fin : chaque échéance, même s'il y en a plusieurs dans
    // un mois (comme resilier()), archivée sans versement actif, gardée
    // sinon avec tout le reçu en trop-perçu.
    for (const mois of moisTries) {
      if (mois <= moisNouvelleFin) {
        continue;
      }
      for (const echeance of parMois.get(mois) ?? []) {
        const decision = deciderEcheanceApresFin(echeance.versements);
        if (decision.decision === "archiver") {
          plan.archivages.push(echeance.id);
        } else {
          plan.conservations.push({
            paiementId: echeance.id,
            dateEcheance: echeance.dateEcheance,
            montant: echeance.montant,
            tropPercu: decision.tropPercu,
            resteARembourser: calculerResteARembourser(decision.tropPercu, echeance.remboursements)
          });
        }
      }
    }
  }

  // 2. Date reculée ou annulation : tout mois redevenu dû en entier — de
  //    l'ancien mois de fin jusqu'au nouveau mois de fin exclu (sans borne
  //    pour une annulation) — est remis à son montant attendu MÊME payé
  //    (décision 9), y compris un mois gardé lors d'une fin avancée
  //    antérieure ; les mois manquants jusqu'au mois courant sont créés,
  //    l'ancien mois de fin compris s'il manque.
  if (recul && moisAncienneFin !== null) {
    const estRedevenuDu = (mois: string) =>
      mois >= moisAncienneFin && (moisNouvelleFin === null || mois < moisNouvelleFin);
    for (const mois of moisTries) {
      if (!estRedevenuDu(mois)) {
        continue;
      }
      const echeance = uniqueDuMois(mois);
      if (!echeance) {
        continue;
      }
      const cible = decompositionAttendueMoisPlein(bailALaDate(bail, echeance.dateEcheance), mois);
      if (!memeDecomposition(echeance, cible)) {
        refuserSiDejaRemboursee(echeance);
        const recu = calculerMontantRecuTotal(versementsActifsVerifies(echeance.versements));
        plan.miseAJour.push({ paiementId: echeance.id, ...cible, statut: calculerStatutPaiement(cible.montant, recu) });
      }
    }

    const echeanceACreer = (mois: string): EcheanceACreer => {
      const dateEcheance = dateEcheanceDuMois(bail, mois);
      const bailMois = bailALaDate(bail, dateEcheance);
      const decomposition =
        nouvelleFin !== null && mois === moisNouvelleFin
          ? calculerDecompositionEcheanceFin(bailMois.loyerMensuel, bailMois.provisionsCharges, bail.dateDebut, nouvelleFin)
          : decompositionAttendueMoisPlein(bailMois, mois);
      return { dateEcheance, ...decomposition };
    };

    const moisCourant = moisDe(dateReference);
    const dernierMoisACreer =
      moisNouvelleFin !== null && moisNouvelleFin < moisCourant ? moisNouvelleFin : moisCourant;
    for (let mois = moisAncienneFin; mois <= dernierMoisACreer; mois = moisSuivant(mois)) {
      if (parMois.has(mois)) {
        continue;
      }
      plan.creations.push(echeanceACreer(mois));
    }

    // Défaut B : mois À VENIR redevenus dus (ou nouveau mois de fin) dont
    // l'échéance a été archivée (par la déclaration ou une date avancée) et
    // qui n'en ont plus aucune non archivée. Le job ne les générerait jamais
    // (une échéance du mois, même archivée, l'arrête) : recréés maintenant,
    // pleins, le nouveau mois de fin au prorata. Strictement après le mois
    // courant : la boucle ci-dessus couvre déjà les mois passés et courant.
    const moisArchivesARecreer = [...new Set(datesEcheancesArchivees.map(moisDe))]
      .filter(
        (mois) =>
          mois > moisCourant && !parMois.has(mois) && (estRedevenuDu(mois) || (moisNouvelleFin !== null && mois === moisNouvelleFin))
      )
      .sort();
    for (const mois of moisArchivesARecreer) {
      plan.creations.push(echeanceACreer(mois));
    }
  }

  return plan;
}

/**
 * Décision 53 : avertissement quand le réalignement modifie une échéance
 * PAYÉE (statut ou montant) — en pratique un recul ou une annulation, qui
 * remet les mois redevenus dus au montant attendu même payés (décision 9),
 * avec les provisions en vigueur à leur date. null si aucune.
 */
export function avertissementEcheancesPayeesModifiees(
  plan: Pick<PlanRealignement, "miseAJour">,
  echeances: readonly Pick<EcheanceARealigner, "id" | "dateEcheance" | "montant" | "statut">[]
): string | null {
  const parId = new Map(echeances.map((echeance) => [echeance.id, echeance]));
  const libelleStatut: Record<StatutPaiement, string> = { paye: "payée", partiel: "partielle", impaye: "impayée" };
  const euros = (montant: string) => `${formaterMontantChiffres(montantEnCentimes(montant))} €`;
  const modifiees = plan.miseAJour
    .map((miseAJour) => ({ miseAJour, avant: parId.get(miseAJour.paiementId) }))
    .filter(
      (ligne): ligne is { miseAJour: MiseAJourEcheance; avant: Pick<EcheanceARealigner, "id" | "dateEcheance" | "montant" | "statut"> } =>
        ligne.avant !== undefined &&
        ligne.avant.statut === "paye" &&
        (ligne.miseAJour.statut !== "paye" || montantEnCentimes(ligne.miseAJour.montant) !== montantEnCentimes(ligne.avant.montant))
    )
    .sort((a, b) => (a.avant.dateEcheance < b.avant.dateEcheance ? -1 : a.avant.dateEcheance > b.avant.dateEcheance ? 1 : 0));
  if (modifiees.length === 0) {
    return null;
  }
  const liste = modifiees
    .map(
      ({ miseAJour, avant }) =>
        `${formaterDateCourteFr(avant.dateEcheance)} (${euros(avant.montant)} → ${euros(miseAJour.montant)}, ${libelleStatut[avant.statut]} → ${libelleStatut[miseAJour.statut]})`
    )
    .join(", ");
  return `${modifiees.length === 1 ? "Échéance déjà payée modifiée" : "Échéances déjà payées modifiées"} par cette action : ${liste}. Vérifiez-les dans Finances : reste dû à réclamer, ou trop-perçu à rembourser.`;
}

/** Ligne de bail_preavis du bail, active ou archivée. */
export interface LigneHistoriquePreavis {
  /** declaree_le, instant ISO 8601. */
  declareeLe: string;
  archivee: boolean;
  motifFin: "corrige" | "annule" | "resilie" | null;
}

/** Échéance de loyer archivée du bail. */
export interface EcheanceLoyerArchivee {
  dateEcheance: string;
  /** archived_at, instant ISO 8601. */
  archiveeLe: string;
}

/**
 * Option (b) du défaut B (décision de Jimmy du 2026-12-03, 14 h 32) :
 * dates des échéances de loyer archivées qui peuvent être recréées comme
 * mois à venir par planRealignementEcheances — seulement celles archivées
 * à partir de la déclaration du préavis EN COURS (archived_at >=
 * declaree_le). Une échéance archivée avant (franchise, mois volontairement
 * non dû, archivage d'un préavis antérieur) n'est jamais recréée.
 *
 * Préavis en cours : la ligne active, puis, en remontant dans le temps,
 * chaque ligne précédente close « corrige » (une correction archive la
 * ligne et en crée une nouvelle) ; la référence est la declaree_le de la
 * PREMIÈRE ligne de cette chaîne. Une ligne close « annule » ou « resilie »
 * arrête la chaîne. Sans ligne active (réparation 1a, préavis manquant ;
 * décision D2 (i) du 2026-12-03) ou sans aucune ligne : aucune date.
 *
 * Comparaison d'instants (les deux colonnes sont des timestamptz) : exacte,
 * sans passer par la date de Paris — une franchise archivée le matin d'une
 * déclaration faite l'après-midi reste exclue.
 */
export function datesArchiveesDuPreavisEnCours(
  echeancesArchivees: readonly EcheanceLoyerArchivee[],
  lignes: readonly LigneHistoriquePreavis[]
): string[] {
  const instant = (valeur: string, libelle: string): number => {
    const ms = Date.parse(valeur);
    if (Number.isNaN(ms)) {
      throw new Error(`${libelle} invalide : "${valeur}" (attendu un instant ISO 8601).`);
    }
    return ms;
  };
  // Du plus récent au plus ancien ; à instant égal, la ligne active
  // d'abord (une ligne close au même instant appartient au préavis
  // précédent).
  const triees = [...lignes]
    .map((ligne) => ({ ...ligne, ms: instant(ligne.declareeLe, "instant de déclaration") }))
    .sort((a, b) => b.ms - a.ms || Number(a.archivee) - Number(b.archivee));
  const indexActive = triees.findIndex((ligne) => !ligne.archivee);
  // D2 (i), décision du 2026-12-03 (14 h 58) : sans ligne active
  // (réparation 1a, préavis manquant), aucun préavis n'est en cours, donc
  // aucun mois à venir n'est recréé.
  if (indexActive === -1) {
    return [];
  }
  let index = indexActive;
  while (index + 1 < triees.length && triees[index + 1]!.motifFin === "corrige") {
    index += 1;
  }
  const reference = triees[index]!.ms;
  return echeancesArchivees
    .filter((echeance) => instant(echeance.archiveeLe, "instant d'archivage") >= reference)
    .map((echeance) => echeance.dateEcheance);
}

export interface EcheanceExistanteRattrapage {
  dateEcheance: string;
  archivee: boolean;
  montant: string;
  /** Somme des versements actifs reçus sur l'échéance. */
  montantRecu: string;
}

export interface ParametresEcheancesSautees {
  bail: BailRealignement;
  /** Date de fin retenue par la réparation (recopiée dans baux.date_fin). */
  nouvelleFin: string;
  /** TOUTES les échéances de loyer du bail, archivées comprises. */
  echeancesExistantes: readonly EcheanceExistanteRattrapage[];
  /** Date du jour (Paris) : borne des mois créés. */
  dateReference: string;
}

/** Nombre maximal d'échéances créées par un rattrapage (décision de Jimmy du 2026-11-29 soir). */
export const PLAFOND_ECHEANCES_SAUTEES = 12;

/**
 * Mois sautés par le job pendant qu'un bail en préavis n'avait pas de date
 * de fin (réparation des préavis incohérents, commit 9 des petites suites).
 * echeanceRecurrenteAGenerer lève alors « Bail en préavis sans date de
 * fin. » et le job saute le bail chaque mois ; planRealignementEcheances ne
 * les crée pas (ancienneFin = null, cas d'une déclaration, sans recul).
 *
 * Règle (décisions de Jimmy du 2026-11-29 soir, Q2 et Q3) : départ au
 * mois qui suit la dernière échéance de loyer NON archivée parmi les mois
 * <= min(mois de fin, mois courant) (au mois d'entrée s'il n'y en a
 * aucune). Dès qu'un mois est à rattraper, une échéance NON archivée datée
 * au-delà de cette borne est refusée (Q6 et Q7) : mal datée, elle ferait
 * payer un mois deux fois, ou serait gardée en trop-perçu pendant que le
 * mois rattrapé est créé impayé. Mois créés : jusqu'au mois de la
 * nouvelle fin, ou au mois
 * courant s'il est antérieur (le job crée les suivants) ; un mois déjà couvert par
 * une échéance, archivée comprise, est sauté, comme le fait le job (une
 * échéance archivée n'est jamais remplacée). Mois de fin au prorata, mois
 * d'entrée proratisé depuis l'entrée, les autres pleins ; même date
 * d'échéance que le job et le recul. Au-delà de 12 échéances à créer :
 * RefusRealignement (409), rien n'est créé.
 */
export function echeancesSauteesACreer(parametres: ParametresEcheancesSautees): EcheanceACreer[] {
  const { bail, nouvelleFin, echeancesExistantes, dateReference } = parametres;
  verifierDateIso(bail.dateDebut, "date de début");
  verifierDateIso(nouvelleFin, "nouvelle date de fin");
  verifierDateIso(dateReference, "date de référence");
  if (nouvelleFin < bail.dateDebut) {
    throw new Error(`La nouvelle date de fin (${nouvelleFin}) précède la date de début du bail (${bail.dateDebut}).`);
  }
  const moisFin = moisDe(nouvelleFin);
  const moisCourant = moisDe(dateReference);
  const dernierMois = moisFin < moisCourant ? moisFin : moisCourant;
  let dernierMoisNonArchive: string | null = null;
  const moisCouverts = new Set<string>();
  for (const echeance of echeancesExistantes) {
    verifierDateIso(echeance.dateEcheance, "date d'échéance");
    const mois = moisDe(echeance.dateEcheance);
    moisCouverts.add(mois);
    if (!echeance.archivee && mois <= dernierMois && (dernierMoisNonArchive === null || mois > dernierMoisNonArchive)) {
      dernierMoisNonArchive = mois;
    }
  }
  const premierMois = dernierMoisNonArchive === null ? moisDe(bail.dateDebut) : moisSuivant(dernierMoisNonArchive);

  const moisACreer: string[] = [];
  for (let mois = premierMois; mois <= dernierMois; mois = moisSuivant(mois)) {
    if (!moisCouverts.has(mois)) {
      moisACreer.push(mois);
    }
  }
  // Q6 et Q7 (décisions de Jimmy du 2026-11-29, 22 h 49) : dès qu'un
  // rattrapage est en jeu, une échéance NON archivée datée après la borne
  // est refusée : mal datée, elle ferait payer un mois deux fois (ou serait
  // gardée en trop-perçu pendant que le mois rattrapé est créé impayé).
  if (moisACreer.length > 0) {
    const auDela = echeancesExistantes
      .filter((echeance) => !echeance.archivee && moisDe(echeance.dateEcheance) > dernierMois)
      .sort((a, b) => (a.dateEcheance < b.dateEcheance ? -1 : a.dateEcheance > b.dateEcheance ? 1 : 0));
    const premiere = auDela[0];
    if (premiere) {
      const autres = auDela.length - 1;
      const phraseAutres =
        autres === 0
          ? ""
          : autres === 1
            ? " 1 autre échéance non archivée est aussi datée après cette période."
            : ` ${autres} autres échéances non archivées sont aussi datées après cette période.`;
      throw new RefusRealignement(
        `Rattrapage refusé : l'échéance de loyer du ${formaterDateCourteFr(premiere.dateEcheance)} (${formaterMontantChiffres(montantEnCentimes(premiere.montant))} €, versements reçus : ${formaterMontantChiffres(montantEnCentimes(premiere.montantRecu))} €) est datée après la période à rattraper (jusqu'à ${libelleMois(dernierMois)}).${phraseAutres} Rien n'a été modifié. Vérifiez-la et corrigez-la d'abord (Finances : corrigez sa date si elle est erronée, ou archivez-la si elle a été créée par erreur), ou attendez son mois si elle a été créée en avance, puis réparez le préavis.`
      );
    }
  }
  refuserSiPlafondEcheancesDepasse(moisACreer.map((mois) => `${mois}-01`));
  return moisACreer.map((mois) => {
    const dateEcheance = dateEcheanceDuMois(bail, mois);
    const bailMois = bailALaDate(bail, dateEcheance);
    const decomposition =
      mois === moisFin
        ? calculerDecompositionEcheanceFin(bailMois.loyerMensuel, bailMois.provisionsCharges, bail.dateDebut, nouvelleFin)
        : decompositionAttendueMoisPlein(bailMois, mois);
    return { dateEcheance, ...decomposition };
  });
}

/**
 * Plafond des échéances créées par UNE réparation de préavis (décisions de
 * Jimmy du 2026-11-29 soir, Q2 et Q4) : rattrapage des mois sautés et mois
 * créés par le recul (1a, 2a, 2b, clôture sur un bail actif). Au-delà de
 * 12 : RefusRealignement (409), rien n'est créé. annuler() et corriger()
 * ne sont pas plafonnés.
 */
export function refuserSiPlafondEcheancesDepasse(datesEcheances: readonly string[]): void {
  if (datesEcheances.length <= PLAFOND_ECHEANCES_SAUTEES) {
    return;
  }
  const mois = datesEcheances.map(moisDe).sort();
  throw new RefusRealignement(
    `Rattrapage refusé : ${datesEcheances.length} échéances de loyer impayées seraient créées (${deMois(mois[0]!)} à ${libelleMois(mois[mois.length - 1]!)}), au-delà du plafond de ${PLAFOND_ECHEANCES_SAUTEES} mois. Rien n'a été modifié. Vérifiez les échéances de ce bail ; au besoin, créez d'abord à la main les mois manquants les plus anciens (Finances, « Nouveau paiement »), jusqu'à ce qu'il en reste 12 au plus, puis réparez le préavis.`
  );
}

export interface RevisionLoyerAControler {
  /** revision_loyer.date_effet */
  dateEffet: string;
  /** Date d'application (revision_loyer.created_at, en date de Paris). */
  dateApplication: string;
}

/**
 * Q8 et Q9 (décisions de Jimmy du 2026-11-30, remplacent Q5) : une
 * réparation est refusée si une révision de loyer a une date retenue (la
 * plus tardive de date_effet et de la date d'application : le loyer du
 * bail change le jour où la révision est appliquée) au 1er jour du premier
 * mois TOUCHÉ par la réparation ou après, sans borne haute. Mois touchés :
 * créés ou recalculés (dans un recul, dès le mois de l'ancienne fin). Les
 * mois touchés seraient tous calculés au loyer actuel : en cas de doute,
 * refus. Aucune interprétation légale. Les modifications manuelles du
 * loyer ou des provisions ne sont pas historisées : non détectées
 * (backlog).
 */
export function refuserSiRevisionDepuisPremierMoisTouche(
  premierMoisTouche: string | null,
  revisions: readonly RevisionLoyerAControler[]
): void {
  const premiere = revisionDepuisPremierMoisTouche(premierMoisTouche, revisions);
  if (premiere !== null && premierMoisTouche !== null) {
    throw new RefusRealignement(
      `Rattrapage refusé : le loyer de ce bail a été révisé le ${formaterDateCourteFr(premiere)}, pendant ou après la période des échéances à créer ou recalculer (à partir ${deMois(premierMoisTouche)}). Rien n'a été modifié. Créez ou corrigez ces mois à la main avec le montant applicable à chacun (Finances, « Nouveau paiement »), puis réparez le préavis.`
    );
  }
}

/**
 * Date retenue (la plus tardive de date_effet et de la date d'application)
 * de la première révision tombée au 1er jour du premier mois touché ou
 * après ; null s'il n'y en a aucune ou si aucun mois n'est touché. Règle de
 * Q8 et Q9, partagée par la réparation (refus) et par la correction ou
 * l'annulation du préavis (avertissement, lot 5, P1).
 */
export function revisionDepuisPremierMoisTouche(
  premierMoisTouche: string | null,
  revisions: readonly RevisionLoyerAControler[]
): string | null {
  if (premierMoisTouche === null) {
    return null;
  }
  const retenues = revisions
    .map((revision) => {
      verifierDateIso(revision.dateEffet, "date d'effet de la révision");
      verifierDateIso(revision.dateApplication, "date d'application de la révision");
      return revision.dateEffet > revision.dateApplication ? revision.dateEffet : revision.dateApplication;
    })
    .filter((date) => date >= `${premierMoisTouche}-01`)
    .sort();
  return retenues[0] ?? null;
}

/**
 * Lot 5, P1 (réponse de Jimmy du 2026-12-18 : « faire + avertir ») :
 * corriger ou annuler un préavis n'est jamais refusé pour une révision de
 * loyer (un refus serait sans issue, la révision restant en place). Les
 * mois recalculés ou recréés le sont au loyer actuel du bail ; si une
 * révision est intervenue depuis le premier d'entre eux, l'action est
 * faite et ce message demande de les vérifier. null sinon.
 */
export function avertissementRevisionApresActionPreavis(
  premierMoisTouche: string | null,
  revisions: readonly RevisionLoyerAControler[]
): string | null {
  const premiere = revisionDepuisPremierMoisTouche(premierMoisTouche, revisions);
  if (premiere === null || premierMoisTouche === null) {
    return null;
  }
  return `Le loyer de ce bail a été révisé le ${formaterDateCourteFr(premiere)}, pendant ou après la période des échéances recalculées ou recréées (à partir ${deMois(premierMoisTouche)}). Elles l'ont été au loyer actuel du bail : vérifiez-les dans Finances et corrigez à la main le montant de chaque mois antérieur à la révision.`;
}

/**
 * Q10 resserré (décision de Jimmy du 2026-11-30 matin, commit 9b) : une
 * réparation est refusée seulement si elle CRÉE au moins un mois ET qu'une
 * échéance de loyer NON archivée ayant reçu des versements est datée après
 * le mois de la NOUVELLE fin : elle deviendrait un trop-perçu pendant qu'un
 * mois est recréé impayé (souvent le paiement mal daté de ce mois). Sans
 * nouvelle fin (clôture sur bail actif) ou sans création (2b avec des mois
 * payés jusqu'à la date du bail) : jamais refusée par Q10.
 */
export function refuserSiEcheancePayeeApresNouvelleFin(
  nouvelleFin: string | null,
  nombreCreations: number,
  echeances: readonly EcheanceExistanteRattrapage[],
  // Lot 5, P1 : même contrôle pour la correction du préavis, avec son
  // propre libellé.
  action: "reparation" | "correction" = "reparation"
): void {
  if (nouvelleFin === null || nombreCreations === 0) {
    return;
  }
  verifierDateIso(nouvelleFin, "nouvelle date de fin");
  const moisNouvelleFin = moisDe(nouvelleFin);
  const enCause = echeances
    .filter(
      (echeance) =>
        !echeance.archivee && montantEnCentimes(echeance.montantRecu) > 0 && moisDe(echeance.dateEcheance) > moisNouvelleFin
    )
    .sort((a, b) => (a.dateEcheance < b.dateEcheance ? -1 : a.dateEcheance > b.dateEcheance ? 1 : 0));
  const premiere = enCause[0];
  if (!premiere) {
    return;
  }
  const autres = enCause.length - 1;
  const phraseAutres = autres === 0 ? "" : autres === 1 ? " 1 autre échéance dans ce cas." : ` ${autres} autres échéances dans ce cas.`;
  const mots =
    action === "reparation"
      ? { refus: "Réparation refusée", sujet: "la réparation", ensuite: "réparez le préavis" }
      : { refus: "Correction refusée", sujet: "la correction", ensuite: "corrigez le préavis" };
  throw new RefusRealignement(
    `${mots.refus} : l'échéance de loyer du ${formaterDateCourteFr(premiere.dateEcheance)} (${formaterMontantChiffres(montantEnCentimes(premiere.montant))} €, versements reçus : ${formaterMontantChiffres(montantEnCentimes(premiere.montantRecu))} €) est datée après la nouvelle date de fin (${formaterDateCourteFr(nouvelleFin)}) et a reçu des versements, alors que ${mots.sujet} va créer des échéances impayées.${phraseAutres} Rien n'a été modifié. Vérifiez-la et corrigez-la d'abord (Finances : corrigez sa date si elle est erronée, ou archivez le versement saisi sur le mauvais mois puis saisissez-le de nouveau sur le bon), puis ${mots.ensuite}.`
  );
}

// « de février 2027 », « d'avril 2027 » (élision devant avril, août, octobre).
function deMois(mois: string): string {
  const libelle = libelleMois(mois);
  return /^[aeiouéèêh]/i.test(libelle) ? `d'${libelle}` : `de ${libelle}`;
}

function libelleMois(mois: string): string {
  return `${libelleMoisDepuisDate(`${mois}-01`)} ${mois.slice(0, 4)}`;
}

// Remonter le montant d'une échéance dont un trop-perçu a déjà été
// remboursé fausserait son statut et le reste dû (le reçu ne compte que les
// versements, pas les remboursements). La règle (reçu net ou non) n'est pas
// tranchée : refus en attendant la décision de Jimmy (revue
// financial-logic-reviewer du commit 3a). Message en deux branches (commit
// 5b des petites suites, décision de Jimmy du 2026-11-23) : archiver n'est
// le remède que d'un remboursement saisi par erreur — archiver un
// remboursement réellement versé ferait réapparaître l'échéance comme payée
// alors que le locataire doit la différence. La section Remboursements de
// la fiche du bail liste ses remboursements actifs, avec « Archiver », quel
// que soit le statut du bail (préavis compris).
function refuserSiDejaRemboursee(echeance: EcheanceARealigner): void {
  if (echeance.remboursements.some((remboursement) => remboursement.archivedAt === null)) {
    throw new RefusRealignement(
      `Un trop-perçu de l'échéance du ${formaterDateCourteFr(echeance.dateEcheance)} a déjà été remboursé. Si ce remboursement a été saisi par erreur, archivez-le (fiche du bail, section Remboursements). S'il a réellement été versé au locataire, la date de fin ne peut pas être reculée.`
    );
  }
}

function decompositionPleine(loyerMensuel: string, provisionsCharges: string | null): DecompositionEcheanceEntree {
  return {
    montant: calculerMontantEcheanceLoyer(loyerMensuel, provisionsCharges),
    loyerHorsCharges: centimesVersMontant(montantEnCentimes(loyerMensuel)),
    charges: centimesVersMontant(provisionsCharges ? montantEnCentimes(provisionsCharges) : 0)
  };
}

// Montant attendu d'un mois qui n'est plus le mois de fin : plein, sauf le
// mois de date_debut, proratisé depuis l'entrée (même règle qu'activer()).
function decompositionAttendueMoisPlein(bail: BailRealignement, mois: string): DecompositionEcheanceEntree {
  if (mois === moisDe(bail.dateDebut)) {
    return calculerDecompositionEcheanceEntree(bail.loyerMensuel, bail.provisionsCharges, bail.dateDebut);
  }
  return decompositionPleine(bail.loyerMensuel, bail.provisionsCharges);
}

function memeDecomposition(echeance: EcheanceARealigner, cible: DecompositionEcheanceEntree): boolean {
  return (
    montantEnCentimes(echeance.montant) === montantEnCentimes(cible.montant) &&
    echeance.loyerHorsCharges !== null &&
    echeance.charges !== null &&
    montantEnCentimes(echeance.loyerHorsCharges) === montantEnCentimes(cible.loyerHorsCharges) &&
    montantEnCentimes(echeance.charges) === montantEnCentimes(cible.charges)
  );
}

function moisDe(date: string): string {
  return date.slice(0, 7);
}

function moisSuivant(mois: string): string {
  return ajouterMois(`${mois}-01`, 1).slice(0, 7);
}

function verifierDuree(dureeMois: number): void {
  if (!Number.isInteger(dureeMois) || dureeMois < 1 || dureeMois > 6) {
    throw new Error(`Durée de préavis invalide : ${dureeMois} (attendu un entier de 1 à 6 mois).`);
  }
}

function verifierDateIso(date: string, libelle: string): void {
  if (!estDateIsoValide(date)) {
    throw new Error(`${libelle} invalide : "${date}" (attendu AAAA-MM-JJ).`);
  }
}
