// Choix des indices IRL d'une révision de loyer et règle du DPE (lot B du
// 2026-12-11, décisions de Jimmy de 10 h 47, tmp/decisions-textes-legaux.md).
//
// Loi n° 89-462, art. 17-1 I (tmp/textes-legaux-art22-23.md) : la variation
// « ne peut excéder, à la hausse, la variation d'un indice de référence des
// loyers publié par l'Institut national de la statistique et des études
// économiques chaque trimestre ».
//
// Décision 1 : le dernier indice du trimestre de référence PUBLIÉ à la date
// de la révision (date convenue = anniversaire), comparé au même trimestre
// de l'année précédente. La date de publication est la date au Journal
// officiel donnée par l'INSEE (`DATE_JO`, colonne indices_irl.date_publication).
//
// Art. 17-1 III : « La révision et la majoration de loyer prévues aux I et
// II du présent article ne peuvent pas être appliquées dans les logements de
// la classe F ou de la classe G, au sens de l'article L. 173-1-1 du code de
// la construction et de l'habitation. »

export interface IndiceIrlConnu {
  annee: number;
  valeur: string;
  // Date au JO ; null pour une ligne pas encore complétée par la
  // synchronisation INSEE.
  datePublication: string | null;
}

export type RaisonAttenteIndices =
  // La base n'a pas été comparée à l'INSEE après la date de la révision :
  // un indice paru avant cette date peut encore y manquer, et l'indice
  // d'une année plus ancienne serait alors choisi à tort.
  | "verification_insee_anterieure"
  // Un indice plus récent n'a pas encore de date de publication : impossible
  // de savoir s'il était paru à la date de la révision.
  | "date_publication_inconnue"
  | "aucun_indice_publie"
  | "indice_precedent_absent";

export type ResultatChoixIndices =
  | {
      statut: "ok";
      reference: { annee: number; valeur: string; datePublication: string };
      precedent: { annee: number; valeur: string };
    }
  | { statut: "attente"; raison: RaisonAttenteIndices };

/**
 * Indices d'une révision au `dateRevision`, parmi les indices connus du
 * trimestre de référence. Ne devine jamais : en cas de doute, « attente »
 * (le job repasse chaque jour).
 *
 * `dateDerniereVerificationInsee` : date (AAAA-MM-JJ, heure de Paris) de la
 * dernière synchronisation INSEE réussie. Elle doit être STRICTEMENT
 * postérieure à la date de la révision : la synchronisation de 3 h le jour
 * même peut précéder une publication du jour.
 */
export function choisirIndicesRevision(params: {
  dateRevision: string;
  indicesDuTrimestre: IndiceIrlConnu[];
  dateDerniereVerificationInsee: string | null;
}): ResultatChoixIndices {
  const { dateRevision, indicesDuTrimestre, dateDerniereVerificationInsee } = params;
  if (dateDerniereVerificationInsee === null || dateDerniereVerificationInsee <= dateRevision) {
    return { statut: "attente", raison: "verification_insee_anterieure" };
  }

  const parAnneeDecroissante = [...indicesDuTrimestre].sort((a, b) => b.annee - a.annee);
  let reference: { annee: number; valeur: string; datePublication: string } | null = null;
  for (const indice of parAnneeDecroissante) {
    if (indice.datePublication === null) {
      return { statut: "attente", raison: "date_publication_inconnue" };
    }
    if (indice.datePublication <= dateRevision) {
      reference = { annee: indice.annee, valeur: indice.valeur, datePublication: indice.datePublication };
      break;
    }
  }
  if (reference === null) {
    return { statut: "attente", raison: "aucun_indice_publie" };
  }

  const anneePrecedente = reference.annee - 1;
  const precedent = parAnneeDecroissante.find((indice) => indice.annee === anneePrecedente);
  if (!precedent) {
    return { statut: "attente", raison: "indice_precedent_absent" };
  }
  return { statut: "ok", reference, precedent: { annee: precedent.annee, valeur: precedent.valeur } };
}

const LIBELLES_RAISON_ATTENTE: Record<RaisonAttenteIndices, string> = {
  verification_insee_anterieure: "la base n'a pas encore été comparée à l'INSEE après la date de révision",
  date_publication_inconnue: "un indice récent n'a pas de date de publication au JO (DATE_JO absente)",
  aucun_indice_publie: "aucun indice du trimestre de référence n'était publié à la date de révision",
  indice_precedent_absent: "l'indice de l'année précédente manque"
};

/**
 * Défaut R4 de l'audit du 2026-12-14 : le job des tâches journalise
 * chaque bail dont la révision attend les indices (avertissement), au
 * lieu de passer en silence.
 */
export function messageRevisionEnAttenteIndices(params: {
  bailId: string;
  dateRevision: string;
  trimestre: number;
  raison: RaisonAttenteIndices;
}): string {
  return `Révision du bail ${params.bailId} (date de révision ${params.dateRevision}, trimestre ${params.trimestre}) en attente des indices IRL : ${LIBELLES_RAISON_ATTENTE[params.raison]}. Le job repassera demain.`;
}

export type ClasseDpe ="A" | "B" | "C" | "D" | "E" | "F" | "G";

/** Art. 17-1 III : aucune révision pour un logement classé F ou G. */
export function revisionInterditeParDpe(classeDpe: ClasseDpe | null): boolean {
  return classeDpe === "F" || classeDpe === "G";
}

export const MESSAGE_REVISION_INTERDITE_DPE =
  "Révision impossible : le logement est classé F ou G au DPE. La révision du loyer ne peut pas être appliquée dans les logements de la classe F ou de la classe G (loi n° 89-462, art. 17-1, III).";
