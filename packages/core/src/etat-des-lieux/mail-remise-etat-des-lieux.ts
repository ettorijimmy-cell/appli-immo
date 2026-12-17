import { estDateIsoValide, formaterDateCourteFr } from "../dates/calendrier";

export type PhaseMailRemise ="entree" | "sortie";

export interface DonneesMailRemise {
  phase: PhaseMailRemise;
  adresseLogement: string;
  codePostalLogement: string;
  villeLogement: string;
  // Date de signature de la phase, au format AAAA-MM-JJ.
  dateSignature: string;
  lieuSignature: string;
  nomBailleur: string;
  // Sortie après une entrée établie sur papier : le scan de l'entrée est
  // joint au même mail (décision 7).
  scanEntreePapierJoint?: boolean;
}

export interface MailRemise {
  objet: string;
  corps: string;
}

const LIBELLE_PHASE: Record<PhaseMailRemise, string> = { entree: "d'entrée", sortie: "de sortie" };

// JJ/MM/AAAA, comme tous les e-mails et documents (décision 36 du 2026-12-17).
function formaterDateSignature(dateIso: string): string {
  if (!estDateIsoValide(dateIso)) {
    throw new Error(`Date de signature invalide : ${dateIso}`);
  }
  return formaterDateCourteFr(dateIso);
}

// Sobre et factuel, sans aucune affirmation juridique : le mail indique ce
// qui est joint, le document fait foi. Texte identique pour chaque
// destinataire, chacun recevant son propre mail.
export function construireMailRemiseEtatDesLieux(donnees: DonneesMailRemise): MailRemise {
  const adresse = `${donnees.adresseLogement}, ${donnees.codePostalLogement} ${donnees.villeLogement}`;
  const phase = LIBELLE_PHASE[donnees.phase];
  return {
    objet: `État des lieux ${phase} — ${adresse}`,
    corps: [
      "Bonjour,",
      "",
      `Vous trouverez ci-joint l'état des lieux ${phase} du logement situé ${adresse}, signé le ${formaterDateSignature(donnees.dateSignature)} à ${donnees.lieuSignature}.`,
      ...(donnees.scanEntreePapierJoint
        ? ["", "Vous trouverez également ci-joint la copie numérisée de l'état des lieux d'entrée, établi et signé sur papier."]
        : []),
      "",
      "Cordialement,",
      donnees.nomBailleur
    ].join("\n")
  };
}
