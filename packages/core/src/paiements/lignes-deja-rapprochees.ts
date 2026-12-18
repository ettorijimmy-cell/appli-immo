import { montantEnCentimes } from "./montant";
import {
  differenceEnJours,
  TOLERANCE_JOURS_RAPPROCHEMENT,
  type LigneReleveCsvAvecId,
  type PropositionRapprochement
} from "./proposer-rapprochements";

/** Versement actif déjà rapproché depuis un relevé (reference_rapprochement renseignée). */
export interface VersementRapprocheExistant {
  /** reference_rapprochement : libellé de la ligne du relevé, tel qu'enregistré. */
  referenceRapprochement: string;
  dateVersement: string;
  montant: string;
  /** Date (Paris, AAAA-MM-JJ) à laquelle le rapprochement a été confirmé. */
  rapprocheLe: string;
}

/**
 * Avertissement 4.3 (décision de Jimmy du 2026-12-03, 16 h 42) : au
 * réimport d'un relevé, une ligne déjà rapprochée — un versement ACTIF de
 * même libellé de référence, même date et même montant au centime existe
 * déjà — est signalée « déjà rapprochée le … ». Jamais un refus : la ligne
 * reste proposée et confirmable (deux virements identiques le même jour
 * restent possibles). Libellé comparé après suppression des espaces de
 * début et de fin, casse comprise (la référence est enregistrée telle que
 * la ligne l'affichait). Plusieurs rapprochements : la date la plus
 * ancienne. Rend, par identifiant de ligne, la date du rapprochement.
 */
export function datesRapprochementAnterieur(
  lignes: readonly LigneReleveCsvAvecId[],
  versements: readonly VersementRapprocheExistant[]
): Map<string, string> {
  const resultat = new Map<string, string>();
  for (const ligne of lignes) {
    const libelle = ligne.libelle.trim();
    const centimes = montantEnCentimes(ligne.montant);
    for (const versement of versements) {
      if (
        versement.referenceRapprochement.trim() !== libelle ||
        versement.dateVersement !== ligne.date ||
        montantEnCentimes(versement.montant) !== centimes
      ) {
        continue;
      }
      const precedente = resultat.get(ligne.id);
      if (precedente === undefined || versement.rapprocheLe < precedente) {
        resultat.set(ligne.id, versement.rapprocheLe);
      }
    }
  }
  return resultat;
}

/** Versement actif d'une échéance candidate au rapprochement. */
export interface VersementActifCandidat {
  paiementId: string;
  dateVersement: string;
  montant: string;
  /** reference_rapprochement (libellé de la ligne d'origine), null si saisi à la main. */
  referenceRapprochement?: string | null;
}

/**
 * Décision 14 du 2026-12-14 (défaut T4, loyer payé en deux parts égales) :
 * le versement vient-il d'une AUTRE ligne de ce même relevé ? Même
 * correspondance que datesRapprochementAnterieur (référence égale au
 * libellé après suppression des espaces de début et de fin, même date, même
 * montant au centime), sur une ligne différente de celle examinée. Un tel
 * versement est expliqué par cette autre ligne : il n'est plus signalé.
 */
function vientDUneAutreLigneDuReleve(
  versement: { dateVersement: string; montant: string; referenceRapprochement?: string | null },
  ligne: LigneReleveCsvAvecId,
  lignes: readonly LigneReleveCsvAvecId[]
): boolean {
  if (versement.referenceRapprochement === undefined || versement.referenceRapprochement === null) {
    return false;
  }
  const reference = versement.referenceRapprochement.trim();
  const centimes = montantEnCentimes(versement.montant);
  return lignes.some(
    (autre) =>
      autre.id !== ligne.id &&
      autre.libelle.trim() === reference &&
      autre.date === versement.dateVersement &&
      montantEnCentimes(autre.montant) === centimes
  );
}

/**
 * Second message de 4.3 (décisions de Jimmy du 2026-12-04, 08 h 40 et
 * 09 h 15) : pour chaque couple (ligne du relevé, échéance candidate), un
 * versement ACTIF de cette échéance a-t-il déjà le même montant au
 * centime, daté à TOLERANCE_JOURS_RAPPROCHEMENT jours près de la ligne (la
 * fenêtre du rapprochement, avant ou après) ? Sans condition de libellé :
 * couvre le versement saisi à la main (sans référence, souvent daté de
 * l'échéance plutôt que du virement), que datesRapprochementAnterieur ne
 * voit pas. Jamais un refus : simple signalement. Rend les clés
 * « ligneId|paiementId ». Un versement venu d'une autre ligne du même
 * relevé n'est pas signalé (décision 14, vientDUneAutreLigneDuReleve).
 */
export function candidatsAvecVersementSimilaire(
  lignes: readonly LigneReleveCsvAvecId[],
  propositions: readonly PropositionRapprochement[],
  versements: readonly VersementActifCandidat[]
): Set<string> {
  const resultat = new Set<string>();
  const ligneParId = new Map(lignes.map((ligne) => [ligne.id, ligne]));
  for (const proposition of propositions) {
    const ligne = ligneParId.get(proposition.ligneCsvId);
    if (!ligne) {
      throw new Error(`Proposition de rapprochement sans ligne de relevé correspondante (${proposition.ligneCsvId}).`);
    }
    const centimes = montantEnCentimes(ligne.montant);
    for (const candidat of proposition.candidats) {
      const similaire = versements.some(
        (versement) =>
          versement.paiementId === candidat.paiementId &&
          montantEnCentimes(versement.montant) === centimes &&
          differenceEnJours(versement.dateVersement, ligne.date) <= TOLERANCE_JOURS_RAPPROCHEMENT &&
          !vientDUneAutreLigneDuReleve(versement, ligne, lignes)
      );
      if (similaire) {
        resultat.add(`${ligne.id}|${candidat.paiementId}`);
      }
    }
  }
  return resultat;
}

/** Versement actif d'une échéance active d'un bail candidat au rapprochement. */
export interface VersementActifDuBail {
  paiementId: string;
  bailId: string;
  /** Date d'échéance du paiement qui porte le versement. */
  dateEcheance: string;
  dateVersement: string;
  montant: string;
  /** reference_rapprochement, null si saisi à la main. */
  referenceRapprochement?: string | null;
}

/**
 * Défaut T5 de l'audit du 2026-12-14 : versement saisi sur une AUTRE
 * échéance du même bail (exemple : septembre saisi par erreur sur octobre ;
 * la ligne du relevé est alors proposée pour septembre, resté impayé). Pour
 * chaque couple (ligne du relevé, échéance candidate), un versement ACTIF
 * d'une autre échéance du même bail a-t-il le même montant au centime, daté
 * à TOLERANCE_JOURS_RAPPROCHEMENT jours près de la ligne ? Même fenêtre et
 * même comparaison que candidatsAvecVersementSimilaire, même exception
 * (versement venu d'une autre ligne du relevé, décision 14). Jamais un refus.
 * Rend, par clé « ligneId|paiementId », la date d'échéance de l'autre
 * échéance (la plus ancienne s'il y en a plusieurs).
 */
export function candidatsAvecVersementSurAutreEcheance(
  lignes: readonly LigneReleveCsvAvecId[],
  propositions: readonly PropositionRapprochement[],
  bailParPaiement: ReadonlyMap<string, string>,
  versements: readonly VersementActifDuBail[]
): Map<string, string> {
  const resultat = new Map<string, string>();
  const ligneParId = new Map(lignes.map((ligne) => [ligne.id, ligne]));
  for (const proposition of propositions) {
    const ligne = ligneParId.get(proposition.ligneCsvId);
    if (!ligne) {
      throw new Error(`Proposition de rapprochement sans ligne de relevé correspondante (${proposition.ligneCsvId}).`);
    }
    const centimes = montantEnCentimes(ligne.montant);
    for (const candidat of proposition.candidats) {
      const bailId = bailParPaiement.get(candidat.paiementId);
      if (bailId === undefined) {
        throw new Error(`Échéance candidate sans bail connu (${candidat.paiementId}).`);
      }
      for (const versement of versements) {
        if (
          versement.bailId !== bailId ||
          versement.paiementId === candidat.paiementId ||
          montantEnCentimes(versement.montant) !== centimes ||
          differenceEnJours(versement.dateVersement, ligne.date) > TOLERANCE_JOURS_RAPPROCHEMENT ||
          vientDUneAutreLigneDuReleve(versement, ligne, lignes)
        ) {
          continue;
        }
        const cle = `${ligne.id}|${candidat.paiementId}`;
        const precedente = resultat.get(cle);
        if (precedente === undefined || versement.dateEcheance < precedente) {
          resultat.set(cle, versement.dateEcheance);
        }
      }
    }
  }
  return resultat;
}
