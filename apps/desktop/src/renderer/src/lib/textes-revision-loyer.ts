import {
  ajouterJours,
  dateEffetRevision,
  estDateIsoValide,
  formaterDateCourteFr,
  JOURS_ALERTE_AVANT_LIMITE_REVISION,
  MESSAGE_DEMANDE_REVISION_FUTURE,
  MESSAGE_DPE_INCONNU,
  MESSAGE_REVISION_INTERDITE_DPE,
  messageRefusDemandeAvantDebutBail,
  messageRefusRevisionTardive,
  revisionInterditeParDpe,
  type ClasseDpe
} from "core";

// Carte Tâches d'une révision de loyer (lot B3, décisions de Jimmy du
// 2026-12-11 10 h 47). Les règles et les messages viennent de packages/core,
// les mêmes que les refus du serveur (TachesService.appliquerRevision) :
// l'écran prévient avant l'envoi, le serveur reste la garantie.

export interface ContexteRevision {
  dateConvenue: string;
  dateLimite: string;
  dateDebutBail: string;
  classeDpe: string | null;
  // Décision 1 de Jimmy du 2026-12-11 16 h 40 : loyer lu sur le bail (une
  // correction faite après la tâche y est visible) et proposition
  // recalculée par le serveur sur ce loyer, avec les indices de la tâche.
  loyerActuel: string | null;
  loyerPropose: string | null;
}

export interface EtatCarteRevision {
  texteDateEffet: string | null;
  // Refus : le bouton « Appliquer la révision » est désactivé.
  blocage: string | null;
  // Sans blocage.
  avertissements: string[];
}

export function etatCarteRevision(params: {
  contexte: ContexteRevision;
  dateDemande: string;
  aujourdHui: string;
}): EtatCarteRevision {
  const { contexte, dateDemande, aujourdHui } = params;
  const avertissements: string[] = [];
  const classeDpe = (contexte.classeDpe ?? null) as ClasseDpe | null;
  if (classeDpe === null) {
    avertissements.push(MESSAGE_DPE_INCONNU);
  }
  if (
    aujourdHui >= ajouterJours(contexte.dateLimite, -JOURS_ALERTE_AVANT_LIMITE_REVISION) &&
    aujourdHui <= contexte.dateLimite
  ) {
    avertissements.push(
      `La demande au locataire doit être faite au plus tard le ${formaterDateCourteFr(contexte.dateLimite)} (loi n° 89-462, art. 7-1, al. 2).`
    );
  }

  if (!estDateIsoValide(dateDemande)) {
    return { texteDateEffet: null, blocage: "Indiquez la date de la demande au locataire.", avertissements };
  }

  const dateEffet = dateEffetRevision(contexte.dateConvenue, dateDemande);
  const texteDateEffet =
    dateEffet === contexte.dateConvenue
      ? `La révision prendra effet le ${formaterDateCourteFr(dateEffet)} (date de révision prévue au bail).`
      : `La révision prendra effet le ${formaterDateCourteFr(dateEffet)} (date de la demande, loi n° 89-462, art. 17-1, I).`;

  // Même ordre que le serveur (TachesService.appliquerRevision) : demande
  // future, demande avant le début du bail, DPE F ou G, puis limite d'un an.
  const blocage =
    dateDemande > aujourdHui
      ? MESSAGE_DEMANDE_REVISION_FUTURE
      : (messageRefusDemandeAvantDebutBail(contexte.dateDebutBail, dateDemande) ??
        (revisionInterditeParDpe(classeDpe)
          ? MESSAGE_REVISION_INTERDITE_DPE
          : messageRefusRevisionTardive(contexte.dateDebutBail, contexte.dateConvenue, dateDemande)));
  return { texteDateEffet, blocage, avertissements };
}
