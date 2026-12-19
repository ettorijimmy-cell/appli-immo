import {
  ajouterJours,
  formaterDateCourteFr,
  formaterMontantChiffres,
  libelleMoisDepuisDate,
  libelleStatutBail,
  montantEnCentimes,
  type ChoixReparationPreavis,
  type PreavisARegulariser
} from "core";
import type {
  AuteurPreavis,
  BailTypeBail,
  ModeRemisePreavis,
  MotifPreavisReduit,
  RealignementPreavis
} from "../locataires/api";
import type { TexteConfirmation } from "./textes-confirmation";

// Textes du préavis (résiliation, conception 2 « vrai préavis », commit 4
// desktop). Chaque phrase décrit ce que fait réellement le backend :
// - PreavisService (apps/backend/src/baux/preavis.service.ts) : déclarer
//   (bail actif → « preavis », baux.date_fin = date confirmée), corriger
//   (ligne archivée « corrige » + nouvelle ligne), annuler (jusqu'à la date
//   de fin incluse ; bail « actif », date de fin d'origine rétablie) ;
// - planRealignementEcheances (packages/core/src/baux/preavis.ts) : mois de
//   fin ramené au prorata s'il n'est pas entièrement payé, mois suivants
//   archivés sans versement actif ou gardés avec trop-perçu ; en cas de
//   recul ou d'annulation, mois redevenus dus remis pleins même payés,
//   mois manquants créés jusqu'au mois en cours, et mois à venir redevenus
//   dus dont l'échéance a été archivée depuis la déclaration du préavis en
//   cours recréés (défaut B, option b, 2026-12-03),
//   archivés jamais restaurés, refus si un trop-perçu de ces mois a déjà
//   été remboursé ;
// - le job (echeanceRecurrenteAGenerer) : pour un bail en préavis, mois de
//   fin au prorata, rien après.

export const LIBELLES_AUTEUR_PREAVIS: Record<AuteurPreavis, string> = {
  locataire: "Congé du locataire",
  bailleur: "Congé du bailleur"
};

export const LIBELLES_MODE_REMISE_PREAVIS: Record<ModeRemisePreavis, string> = {
  lrar: "Lettre recommandée avec avis de réception",
  commissaire_justice: "Acte de commissaire de justice",
  main_propre: "Remise en main propre (récépissé ou émargement)"
};

// Motifs du préavis réduit à un mois (loi n° 89-462, art. 15 I, 1° à 5°).
export const LIBELLES_MOTIF_PREAVIS_REDUIT: Record<MotifPreavisReduit, string> = {
  zone_tendue: "Logement situé en zone tendue",
  premier_emploi: "Obtention d'un premier emploi",
  mutation: "Mutation professionnelle",
  perte_emploi: "Perte d'emploi",
  nouvel_emploi_apres_perte: "Nouvel emploi consécutif à une perte d'emploi",
  sante: "État de santé justifiant un changement de domicile",
  violences: "Violences (ordonnance de protection ou condamnation)",
  rsa_aah: "Bénéficiaire du RSA ou de l'AAH",
  logement_social: "Attribution d'un logement social"
};

export function libelleDureePreavis(dureeMois: number): string {
  return dureeMois === 1 ? "1 mois" : `${dureeMois} mois`;
}

// La date proposée n'est jamais présentée comme certaine (décision 1 :
// dernier jour exact du préavis non tranché, question ADIL).
export function texteDateFinProposee(dateProposee: string): string {
  return `Date de fin proposée : ${formaterDateCourteFr(dateProposee)} (réception + durée), à confirmer — selon l'interprétation, le préavis peut s'achever la veille, le ${formaterDateCourteFr(ajouterJours(dateProposee, -1))}.`;
}

// Rappel sous le formulaire (loi n° 89-462, art. 15 pour le vide, art. 25-8
// pour le meublé, synthèse de Jimmy du 2026-11-15).
export function texteRappelLoyerPreavis(auteur: AuteurPreavis, typeBail: BailTypeBail): string {
  const article = typeBail === "meuble" ? "art. 25-8" : "art. 15";
  return auteur === "locataire"
    ? `Congé du locataire : le loyer et les charges restent dus jusqu'à la fin du préavis, même s'il part avant, sauf si le logement est reloué plus tôt avec votre accord (loi du 6 juillet 1989, ${article}).`
    : `Congé du bailleur : le loyer et les charges ne sont dus que pour le temps où le locataire occupe réellement le logement ; résiliez le bail à son départ réel (loi du 6 juillet 1989, ${article}).`;
}

const PHRASE_RECALAGE_FIN =
  "Les échéances de loyer déjà créées sont recalées : celle du mois de fin est ramenée au prorata si elle n'est pas entièrement payée (sinon, la somme reçue en trop est signalée) ; celles des mois suivants sont archivées si elles n'ont reçu aucun versement, gardées sinon avec la somme reçue signalée comme trop-perçu.";
const PHRASE_RECALAGE_RECUL =
  "Les mois redevenus dus sont remis à leur montant plein, même déjà payés (ils repassent alors en paiement partiel), et les mois manquants jusqu'au mois en cours sont créés, ainsi que les mois à venir redevenus dus (pour un recul, jusqu'au nouveau mois de fin, celui-ci au prorata) dont l'échéance avait été archivée depuis la déclaration du préavis et qui n'en ont plus aucune active (une échéance archivée n'est jamais restaurée : une nouvelle est créée). L'action est refusée si un trop-perçu de ces mois a déjà été remboursé.";

export function texteDeclarationPreavis({
  numeroAppartement,
  auteur,
  dateFin
}: {
  numeroAppartement: string;
  auteur: AuteurPreavis;
  dateFin: string;
}): TexteConfirmation {
  return {
    titre: "Enregistrer le préavis ?",
    objet: `Logement n° ${numeroAppartement} — ${LIBELLES_AUTEUR_PREAVIS[auteur].toLowerCase()}`,
    explication: [
      `Le bail passera en préavis, avec une fin au ${formaterDateCourteFr(dateFin)}.`,
      "Les loyers seront générés jusqu'au mois de fin, ce dernier au prorata des jours occupés, puis plus rien.",
      PHRASE_RECALAGE_FIN,
      "Le préavis pourra être corrigé, ou annulé jusqu'à sa date de fin."
    ].join(" "),
    libelleConfirmer: "Enregistrer le préavis",
    libelleEnCours: "Enregistrement…",
    messageRepli: "Impossible d'enregistrer le préavis."
  };
}

export function texteCorrectionPreavis({
  numeroAppartement,
  ancienneFin,
  nouvelleFin
}: {
  numeroAppartement: string;
  ancienneFin: string;
  nouvelleFin: string;
}): TexteConfirmation {
  const phrases: string[] = [];
  if (nouvelleFin === ancienneFin) {
    phrases.push(
      `La date de fin reste le ${formaterDateCourteFr(nouvelleFin)} : seules les autres informations du préavis changent, aucune échéance n'est modifiée.`
    );
  } else if (nouvelleFin < ancienneFin) {
    phrases.push(
      `La fin du préavis sera avancée du ${formaterDateCourteFr(ancienneFin)} au ${formaterDateCourteFr(nouvelleFin)}.`,
      PHRASE_RECALAGE_FIN
    );
  } else {
    phrases.push(
      `La fin du préavis sera reculée du ${formaterDateCourteFr(ancienneFin)} au ${formaterDateCourteFr(nouvelleFin)}.`,
      PHRASE_RECALAGE_RECUL
    );
  }
  phrases.push("L'ancienne version du préavis reste dans l'historique.");
  return {
    titre: "Corriger le préavis ?",
    objet: `Logement n° ${numeroAppartement}`,
    explication: phrases.join(" "),
    libelleConfirmer: "Corriger le préavis",
    libelleEnCours: "Correction…",
    messageRepli: "Impossible de corriger le préavis."
  };
}

export function texteAnnulationPreavis({
  numeroAppartement,
  dateFinPreavis,
  dateFinBailAvant,
  dateAccord
}: {
  numeroAppartement: string;
  dateFinPreavis: string;
  dateFinBailAvant: string | null;
  // Point 32 (décision 2 du 2026-12-19).
  dateAccord: string;
}): TexteConfirmation {
  return {
    titre: "Annuler le préavis ?",
    objet: `Logement n° ${numeroAppartement}, préavis jusqu'au ${formaterDateCourteFr(dateFinPreavis)}`,
    explication: [
      dateFinBailAvant
        ? `Le bail redeviendra actif, avec sa date de fin d'origine (${formaterDateCourteFr(dateFinBailAvant)}).`
        : "Le bail redeviendra actif, sans date de fin.",
      "Les loyers seront de nouveau générés chaque mois en entier.",
      PHRASE_RECALAGE_RECUL,
      `Accord de l'autre partie obtenu le ${formaterDateCourteFr(dateAccord)}.`,
      "Le préavis annulé reste dans l'historique, avec cet accord."
    ].join(" "),
    libelleConfirmer: "Annuler le préavis",
    libelleEnCours: "Annulation…",
    messageRepli: "Impossible d'annuler le préavis."
  };
}

// Résumé après une action, d'après la réponse de l'API : totaux de CETTE
// action seulement. null : aucune échéance touchée.
export function texteResultatPreavis(realignement: RealignementPreavis): string | null {
  const compte = (n: number, singulier: string, pluriel: string) => (n === 1 ? `1 ${singulier}` : `${n} ${pluriel}`);
  const elements: string[] = [];
  if (realignement.echeancesRecalculees.length > 0) {
    elements.push(compte(realignement.echeancesRecalculees.length, "échéance recalculée", "échéances recalculées"));
  }
  if (realignement.echeancesArchivees.length > 0) {
    elements.push(compte(realignement.echeancesArchivees.length, "échéance archivée", "échéances archivées"));
  }
  if (realignement.echeancesConservees.length > 0) {
    elements.push(compte(realignement.echeancesConservees.length, "échéance gardée (déjà payée)", "échéances gardées (déjà payées)"));
  }
  if (realignement.echeancesCreees.length > 0) {
    elements.push(compte(realignement.echeancesCreees.length, "échéance créée", "échéances créées"));
  }
  const phrases: string[] = [];
  if (elements.length > 0) {
    phrases.push(`Pour cette action : ${elements.join(", ")}.`);
  }
  if (montantEnCentimes(realignement.tropPercuTotal) > 0) {
    phrases.push(
      `Trop-perçu signalé pour cette action : ${euros(realignement.tropPercuTotal)} ; reste à rembourser : ${euros(realignement.resteARembourserTotal)}, visible dans « Remboursements en attente ».`
    );
  }
  return phrases.length > 0 ? phrases.join(" ") : null;
}

// Préavis écoulé sans résiliation : même phrase sur la fiche du bail
// (avertissement non bloquant) et sur la carte « Préavis à régulariser »
// du tableau de bord (commit 6 des petites suites).
export function textePreavisEcoule(dateFin: string): string {
  return `Préavis écoulé depuis le ${formaterDateCourteFr(dateFin)} : pensez à résilier le bail (au plus tard à cette date).`;
}

// Avertissement non bloquant : préavis écoulé sans résiliation.
export function avertissementPreavisEcoule(dateFin: string, aujourdHui: string): string | null {
  return aujourdHui > dateFin ? textePreavisEcoule(dateFin) : null;
}

// --- Carte « Préavis à régulariser » du tableau de bord (commit 6 des
// petites suites, compléments du 2026-11-28). Le classement vient du
// backend (classerPreavisARegulariser, packages/core). Les formes
// incohérentes n'apparaissent par aucun chemin normal ; les deux premières
// bloquent correction, annulation et résiliation
// (PreavisService.preavisActifObligatoire, BauxService.resilier). Toutes
// se réparent depuis la fiche du bail (« Réparer le préavis », commit 9).

export const TITRE_PREAVIS_A_REGULARISER = "Préavis à régulariser";
export const MESSAGE_ERREUR_PREAVIS_A_REGULARISER = "Impossible de charger les préavis à régulariser.";
const ACTIONS_REFUSEES =
  "La correction, l'annulation et la résiliation du bail sont refusées tant qu'il n'est pas réparé : ouvrez la fiche du bail.";

export function textePreavisARegulariser(classement: PreavisARegulariser): string {
  if (classement.motif === "preavis_echu") {
    return textePreavisEcoule(classement.dateFin);
  }
  const date = (valeur: string | null): string => (valeur === null ? "non renseignée" : formaterDateCourteFr(valeur));
  switch (classement.forme) {
    case "sans_preavis_actif":
      return `Préavis incohérent : le bail est en préavis mais aucun préavis n'est enregistré. ${ACTIONS_REFUSEES}`;
    case "date_fin_divergente":
      return `Préavis incohérent : la date de fin du bail (${date(classement.dateFinBail)}) ne correspond pas à celle du préavis (${date(classement.dateFinPreavis)}). ${ACTIONS_REFUSEES}`;
    case "preavis_actif_hors_preavis":
      return `Préavis incohérent : un préavis (fin le ${date(classement.dateFinPreavis)}) est resté ouvert alors que le bail est au statut « ${libelleStatutBail(classement.statut)} ». Réparez-le depuis la fiche du bail.`;
  }
}

// Lien « Ouvrir » de la carte : l'onglet Bail de l'appartement, sur le bail
// concerné — un bail résilié plus ancien ou archivé n'est pas le bail
// affiché par défaut (préavis resté ouvert, forme 3).
export function lienBailPreavisARegulariser(ligne: { appartementId: string; bailId: string }): string {
  return `/patrimoine?appartementId=${ligne.appartementId}&onglet=bail&bailId=${ligne.bailId}`;
}

// --- Réparation d'un préavis incohérent, fiche du bail (commit 9 des
// petites suites, décisions de Jimmy du 2026-11-29). Chaque phrase décrit
// ce que fait PreavisService.reparer (apps/backend/src/baux/preavis.service.ts) :
// - enregistrer le préavis manquant (forme 1) : nouvelle ligne de préavis,
//   baux.date_fin = date confirmée, échéances réalignées depuis l'ancienne
//   baux.date_fin ;
// - date du préavis (forme 2) : baux.date_fin alignée, préavis inchangé,
//   échéances réalignées depuis l'ancienne baux.date_fin ;
// - date du bail (forme 2) : préavis corrigé à la date du bail (ancienne
//   ligne « corrige »), bail inchangé, échéances réalignées depuis la fin
//   de l'ancien préavis ;
// - clore (forme 3) : ligne close, bail inchangé ; sur un bail actif,
//   échéances recalées comme une annulation (décision Q1 du 2026-11-29
//   soir), inchangées sinon.
// Si baux.date_fin était vide, les mois sautés par le job sont créés
// (echeancesSauteesACreer, packages/core, décision Q2 : 12 au plus).
// Les échéances qui seront créées sont listées d'après l'aperçu du serveur
// (POST /baux/:id/preavis/reparer/apercu), qui refuse la réparation si la
// liste a changé depuis l'affichage.

type PreavisIncoherent = Extract<PreavisARegulariser, { motif: "preavis_incoherent" }>;

export function texteEncadreReparationPreavis(classement: PreavisIncoherent): string {
  switch (classement.forme) {
    case "sans_preavis_actif":
      return classement.dateFinBail === null
        ? "Préavis incohérent : le bail est en préavis mais aucun préavis n'est enregistré. Réparez-le en enregistrant le préavis manquant."
        : `Préavis incohérent : le bail est en préavis mais aucun préavis n'est enregistré. Réparez-le en enregistrant le préavis manquant (date de fin proposée : celle du bail, le ${formaterDateCourteFr(classement.dateFinBail)}).`;
    case "date_fin_divergente":
      return classement.dateFinBail === null
        ? `Préavis incohérent : la date de fin du bail n'est pas renseignée, celle du préavis est le ${formaterDateCourteFr(classement.dateFinPreavis!)}. Réparez-le en retenant la date du préavis.`
        : `Préavis incohérent : la date de fin du bail (${formaterDateCourteFr(classement.dateFinBail)}) ne correspond pas à celle du préavis (${formaterDateCourteFr(classement.dateFinPreavis!)}). Réparez-le en retenant la bonne date.`;
    case "preavis_actif_hors_preavis":
      return `Préavis incohérent : un préavis (fin le ${formaterDateCourteFr(classement.dateFinPreavis!)}) est resté ouvert alors que le bail est au statut « ${libelleStatutBail(classement.statut)} ». Réparez-le en le clôturant ; le bail ne change pas.`;
  }
}

export function libelleChoixReparationPreavis(
  choix: "date_du_preavis" | "date_du_bail",
  dates: { dateFinBail: string | null; dateFinPreavis: string | null }
): string {
  return choix === "date_du_preavis"
    ? `La date du préavis est la bonne (${formaterDateCourteFr(dates.dateFinPreavis!)}) : la date de fin du bail sera alignée dessus`
    : `La date du bail est la bonne (${formaterDateCourteFr(dates.dateFinBail!)}) : le préavis sera corrigé à cette date`;
}

const PHRASE_MOIS_SAUTES =
  "La date de fin du bail étant vide, aucun loyer n'a été généré depuis la dernière échéance non archivée : les mois manquants (12 au plus) sont créés jusqu'au mois de fin ou jusqu'au mois en cours ; un mois dont l'échéance est archivée est sauté.";
// Clôture sur un bail actif (Q1) : contrairement au rattrapage, le recul
// recrée une échéance pour un mois dont l'échéance a été archivée.
const PHRASE_RECALAGE_CLOTURE_ACTIF =
  "Le bail ne change pas ; ses échéances de loyer sont recalées comme pour une annulation du préavis : les mois redevenus dus sont remis à leur montant plein, même déjà payés (ils repassent alors en paiement partiel), et les mois manquants jusqu'au mois en cours sont créés, y compris ceux dont l'échéance avait été archivée, de même que les mois à venir dont l'échéance avait été archivée depuis la déclaration du préavis et qui n'en ont plus aucune active. L'action est refusée si un trop-perçu de ces mois a déjà été remboursé.";

export interface EcheanceACreerAffichee {
  dateEcheance: string;
  montant: string;
}

// Liste exacte de l'aperçu, avec l'avertissement (décision Q2).
function phraseEcheancesCreees(echeances: readonly EcheanceACreerAffichee[]): string {
  if (echeances.length === 0) {
    return "Aucune échéance de loyer ne sera créée.";
  }
  const liste = echeances
    .map(
      (e) =>
        `${libelleMoisDepuisDate(e.dateEcheance)} ${e.dateEcheance.slice(0, 4)} (${formaterMontantChiffres(montantEnCentimes(e.montant))} €)`
    )
    .join(", ");
  return `Échéances de loyer qui seront créées : ${liste}. Elles seront créées impayées : rapprochez les paiements déjà reçus pour ces mois.`;
}
const PHRASE_JOURNAL_REPARATION = "La réparation est tracée dans le journal.";

// Réparation 1a (préavis manquant, sans ligne active), décision D2 (i) du
// 2026-12-03 : aucun préavis en cours, aucun mois à venir recréé
// (datesArchiveesDuPreavisEnCours renvoie une liste vide).
const PHRASE_RECALAGE_RECUL_PREAVIS_MANQUANT =
  "Les mois redevenus dus sont remis à leur montant plein, même déjà payés (ils repassent alors en paiement partiel), et les mois manquants jusqu'au mois en cours sont créés ; aucun mois à venir n'est recréé, même si son échéance a été archivée (aucun préavis n'est en cours). L'action est refusée si un trop-perçu de ces mois a déjà été remboursé.";

// Échéances : même logique que le réalignement (planRealignementEcheances).
function phrasesEcheancesReparation(
  ancienneFin: string | null,
  nouvelleFin: string,
  echeancesACreer: readonly EcheanceACreerAffichee[],
  preavisEnCours = true
): string[] {
  if (ancienneFin === null) {
    // Mois sautés : seulement s'il y en a (sinon « Aucune échéance… »).
    return echeancesACreer.length > 0 ? [PHRASE_MOIS_SAUTES, PHRASE_RECALAGE_FIN] : [PHRASE_RECALAGE_FIN];
  }
  if (ancienneFin === nouvelleFin) {
    // Le réalignement repasse quand même sur le mois de fin et les mois
    // suivants (données incohérentes) : jamais « aucune modification ».
    return ["Les échéances de loyer sont vérifiées par rapport à cette date (normalement, aucune ne change)."];
  }
  if (nouvelleFin < ancienneFin) {
    return [PHRASE_RECALAGE_FIN];
  }
  return [preavisEnCours ? PHRASE_RECALAGE_RECUL : PHRASE_RECALAGE_RECUL_PREAVIS_MANQUANT];
}

function phraseDateFinBail(ancienne: string | null, nouvelle: string): string {
  if (ancienne === null) {
    return `La date de fin du bail, non renseignée, deviendra le ${formaterDateCourteFr(nouvelle)}.`;
  }
  return ancienne === nouvelle
    ? `La date de fin du bail reste le ${formaterDateCourteFr(nouvelle)}.`
    : `La date de fin du bail passera du ${formaterDateCourteFr(ancienne)} au ${formaterDateCourteFr(nouvelle)}.`;
}

export type ReparationAConfirmer = { echeancesACreer: readonly EcheanceACreerAffichee[] } & (
  | { choix: "enregistrer_preavis_manquant"; dateFinBail: string | null; auteur: AuteurPreavis; dateFin: string }
  | { choix: "date_du_preavis"; dateFinBail: string | null; dateFinPreavis: string }
  | { choix: "date_du_bail"; dateFinBail: string; dateFinPreavis: string }
  | { choix: "clore_preavis"; dateFinPreavis: string; motifFin: "annule" | "resilie"; bailActif: boolean }
);

export function texteReparationPreavis(
  reparation: ReparationAConfirmer & { numeroAppartement: string }
): TexteConfirmation & { choix: ChoixReparationPreavis } {
  let phrases: string[];
  switch (reparation.choix) {
    case "enregistrer_preavis_manquant":
      phrases = [
        `Le préavis manquant (${LIBELLES_AUTEUR_PREAVIS[reparation.auteur].toLowerCase()}) sera enregistré, avec une fin au ${formaterDateCourteFr(reparation.dateFin)}.`,
        phraseDateFinBail(reparation.dateFinBail, reparation.dateFin),
        ...phrasesEcheancesReparation(reparation.dateFinBail, reparation.dateFin, reparation.echeancesACreer, false),
        phraseEcheancesCreees(reparation.echeancesACreer)
      ];
      break;
    case "date_du_preavis":
      phrases = [
        "Le préavis enregistré ne change pas.",
        phraseDateFinBail(reparation.dateFinBail, reparation.dateFinPreavis),
        ...phrasesEcheancesReparation(reparation.dateFinBail, reparation.dateFinPreavis, reparation.echeancesACreer),
        phraseEcheancesCreees(reparation.echeancesACreer)
      ];
      break;
    case "date_du_bail":
      phrases = [
        `Le préavis sera corrigé : sa date de fin passera du ${formaterDateCourteFr(reparation.dateFinPreavis)} au ${formaterDateCourteFr(reparation.dateFinBail)}, celle du bail ; l'ancienne version reste dans l'historique.`,
        "La date de fin du bail ne change pas.",
        ...phrasesEcheancesReparation(reparation.dateFinPreavis, reparation.dateFinBail, reparation.echeancesACreer),
        phraseEcheancesCreees(reparation.echeancesACreer)
      ];
      break;
    case "clore_preavis":
      phrases = [
        `Le préavis resté ouvert (fin le ${formaterDateCourteFr(reparation.dateFinPreavis)}) sera clos (« ${reparation.motifFin === "annule" ? "annulé" : "clos par la résiliation"} ») et restera dans l'historique.`,
        ...(reparation.bailActif
          ? [PHRASE_RECALAGE_CLOTURE_ACTIF, phraseEcheancesCreees(reparation.echeancesACreer)]
          : ["Le bail et ses échéances de loyer ne changent pas."])
      ];
      break;
  }
  return {
    choix: reparation.choix,
    titre: "Réparer le préavis ?",
    objet: `Logement n° ${reparation.numeroAppartement}`,
    explication: [...phrases, PHRASE_JOURNAL_REPARATION].join(" "),
    libelleConfirmer: "Réparer le préavis",
    libelleEnCours: "Réparation…",
    messageRepli: "Impossible de réparer le préavis."
  };
}

export function libelleBailPreavisARegulariser(ligne: {
  bienNom: string | null;
  bienAdresse: string;
  appartementNumero: string;
}): string {
  return `${ligne.bienNom ?? ligne.bienAdresse} — n°${ligne.appartementNumero}`;
}

// Date maximale de la résiliation d'un bail : aujourd'hui, et pour un bail
// en préavis la fin du préavis si elle est plus tôt (décision 10).
export function dateMaxResiliation(aujourdHui: string, finPreavis: string | null): string {
  return finPreavis !== null && finPreavis < aujourdHui ? finPreavis : aujourdHui;
}

function euros(montant: string): string {
  return `${montant.replace(".", ",")} €`;
}
