import { estDateIsoValide, formaterDateCourteFr } from "../dates/calendrier";
import { montantEnCentimes } from "../paiements/montant";
import {
  RefusRestitutionDepot,
  verifierProvision,
  type ObligationRestitution,
  type Reglement,
  type SituationRestitution,
  type TypeHabitat
} from "./restitution-depot";

// Entrées de la restitution du dépôt de garantie tirées des données
// (petites suites, commit 11, étape 3) : règlements depuis les
// remboursements, loyer hors charges en vigueur à la remise des clés,
// contrôle d'une saisie de sortie, obligations en attente et
// préremplissage du remboursement. Calculs purs ; le backend lit les
// lignes, packages/core décide.

export const MOTIF_PROVISION_IMMEUBLE_COLLECTIF = "provision_immeuble_collectif";

export interface RemboursementPourRestitution {
  type: "trop_percu" | "depot_garantie";
  dateRemboursement: string;
  montantOrigine: string;
  montantRembourse: string;
  motifRetenue: string | null;
  archivedAt: Date | string | null;
}

/**
 * « Réglé » au locataire (décision de Jimmy du 2026-11-30 soir) : ce qui est
 * remboursé, plus la retenue dûment justifiée (« déduction faite… des
 * sommes restant dues au bailleur », al. 3) — sauf la provision de
 * l'immeuble collectif, qui reste due et fait l'objet du solde. Seuls les
 * remboursements de dépôt de garantie non archivés comptent.
 */
export function reglementsDepuisRemboursements(lignes: readonly RemboursementPourRestitution[]): Reglement[] {
  return lignes
    .filter((ligne) => ligne.type === "depot_garantie" && ligne.archivedAt === null)
    .map((ligne) => {
      const rembourse = montantEnCentimes(ligne.montantRembourse);
      const retenue = montantEnCentimes(ligne.montantOrigine) - rembourse;
      const retenueReglee = ligne.motifRetenue === MOTIF_PROVISION_IMMEUBLE_COLLECTIF ? 0 : Math.max(retenue, 0);
      return { date: ligne.dateRemboursement, montantCentimes: rembourse + retenueReglee };
    });
}

export interface RevisionPourLoyerEnVigueur {
  dateEffet: string;
  loyerAvant: string;
  archivedAt: Date | string | null;
}

/**
 * Loyer mensuel hors charges en vigueur à une date (décision 11.11 : celui
 * de la remise des clés). baux.loyer_mensuel porte le loyer actuel ; une
 * révision (revision_loyer, non archivée) dont la date d'effet est
 * POSTÉRIEURE à la date demandée n'était pas encore en vigueur : le loyer
 * d'alors est le « loyer avant » de la première d'entre elles. Une
 * modification manuelle du loyer n'est pas historisée : non détectée.
 */
export function loyerHorsChargesEnVigueurAuCentimes(
  date: string,
  loyerActuel: string | null,
  revisions: readonly RevisionPourLoyerEnVigueur[]
): number {
  if (loyerActuel === null) {
    throw new RefusRestitutionDepot("Loyer mensuel du bail non renseigné : la majoration indicative ne peut pas être calculée.");
  }
  const posterieures = revisions
    .filter((revision) => revision.archivedAt === null && revision.dateEffet > date)
    .sort((a, b) => a.dateEffet.localeCompare(b.dateEffet));
  const premiere = posterieures[0];
  return montantEnCentimes(premiere ? premiere.loyerAvant : loyerActuel);
}

export interface SaisieSortie {
  dateRemiseCles: string;
  dateDebutBail: string;
  aujourdHui: string;
  nouvelleAdresseLocataire: string | null;
  adresseTransmiseLe: string | null;
  typeHabitat: TypeHabitat | null;
  depotRecuCentimes: number;
  provisionCentimes: number;
  soldeImmediatConvenu: boolean;
  dateApprobationComptesImmeuble: string | null;
}

/**
 * Contrôle d'une saisie de sortie (création ou modification) : refus
 * RefusRestitutionDepot (400 côté backend), après les contrôles d'état
 * (409). La provision est contrôlée sur le dépôt RÉELLEMENT reçu
 * (décision 11.8), lu par l'appelant sous le verrou du bail.
 */
export function verifierSaisieSortie(saisie: SaisieSortie): void {
  if (!estDateIsoValide(saisie.dateRemiseCles)) {
    throw new RefusRestitutionDepot(`Date de remise des clés invalide : ${saisie.dateRemiseCles}.`);
  }
  if (saisie.dateRemiseCles > saisie.aujourdHui) {
    throw new RefusRestitutionDepot(
      `La date de remise des clés (${formaterDateCourteFr(saisie.dateRemiseCles)}) ne peut pas être postérieure à aujourd'hui (${formaterDateCourteFr(saisie.aujourdHui)}).`
    );
  }
  if (saisie.dateRemiseCles < saisie.dateDebutBail) {
    throw new RefusRestitutionDepot(
      `La date de remise des clés (${formaterDateCourteFr(saisie.dateRemiseCles)}) est antérieure au début du bail (${formaterDateCourteFr(saisie.dateDebutBail)}).`
    );
  }
  if (saisie.adresseTransmiseLe !== null && !estDateIsoValide(saisie.adresseTransmiseLe)) {
    throw new RefusRestitutionDepot(`Date de transmission de l'adresse invalide : ${saisie.adresseTransmiseLe}.`);
  }
  if (saisie.dateApprobationComptesImmeuble !== null && !estDateIsoValide(saisie.dateApprobationComptesImmeuble)) {
    throw new RefusRestitutionDepot(`Date d'approbation des comptes invalide : ${saisie.dateApprobationComptesImmeuble}.`);
  }
  if (saisie.adresseTransmiseLe !== null && (saisie.nouvelleAdresseLocataire ?? "").trim() === "") {
    throw new RefusRestitutionDepot("Une date de transmission de l'adresse demande la nouvelle adresse du locataire.");
  }
  verifierProvision({
    typeHabitat: saisie.typeHabitat,
    depotRecuCentimes: saisie.depotRecuCentimes,
    provisionCentimes: saisie.provisionCentimes,
    soldeImmediatConvenu: saisie.soldeImmediatConvenu
  });
}

export type NatureObligation = "principal" | "solde";

export type ObligationEnAttente = ObligationRestitution & { nature: NatureObligation };

/** Obligations encore dues (montant > 0, pas encore réglées), principal d'abord. */
export function obligationsEnAttente(situation: SituationRestitution): ObligationEnAttente[] {
  const toutes: ObligationEnAttente[] = [{ nature: "principal", ...situation.principal }];
  if (situation.solde) {
    toutes.push({ nature: "solde", ...situation.solde });
  }
  return toutes.filter((obligation) => obligation.montantDuCentimes > 0 && obligation.dateReglement === null);
}

export interface PreremplissageRestitution {
  nature: NatureObligation;
  montantOrigineCentimes: number;
  montantRembourseCentimes: number;
  motifRetenue: typeof MOTIF_PROVISION_IMMEUBLE_COLLECTIF | null;
}

/**
 * Préremplissage du remboursement (bouton « Restituer le dépôt ») :
 * - principal, rien encore réglé, avec provision : restitution provisoire
 *   (montant d'origine = reçu, remboursé = reçu − provision, motif
 *   « provision immeuble collectif » ; justificatif à joindre) ;
 * - principal (sans provision, ou déjà réglé en partie) : le reste du
 *   principal ;
 * - solde : le reste du dépôt reçu (la provision si le principal a été
 *   réglé exactement).
 * Simple proposition : Jimmy corrige avant d'enregistrer.
 */
export function preremplissageRestitution(entree: {
  situation: SituationRestitution;
  depotRecuCentimes: number;
  provisionConserveeCentimes: number | null;
  reglements: readonly Reglement[];
}): PreremplissageRestitution | null {
  const [prochaine] = obligationsEnAttente(entree.situation);
  if (!prochaine) {
    return null;
  }
  const cumul = entree.reglements.reduce((total, reglement) => total + reglement.montantCentimes, 0);
  const provision = entree.provisionConserveeCentimes ?? 0;
  if (prochaine.nature === "principal" && provision > 0 && cumul === 0) {
    return {
      nature: "principal",
      montantOrigineCentimes: entree.depotRecuCentimes,
      montantRembourseCentimes: entree.depotRecuCentimes - provision,
      motifRetenue: MOTIF_PROVISION_IMMEUBLE_COLLECTIF
    };
  }
  const du = prochaine.nature === "principal" ? prochaine.montantDuCentimes : entree.depotRecuCentimes;
  const reste = du - cumul;
  if (reste <= 0) {
    return null;
  }
  return { nature: prochaine.nature, montantOrigineCentimes: reste, montantRembourseCentimes: reste, motifRetenue: null };
}
