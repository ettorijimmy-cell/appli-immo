import { ajouterMois, formaterDateCourteFr } from "../dates/calendrier";
import { formaterDateHeureRemise } from "../etat-des-lieux/remise-etat-des-lieux";
import { montantEnCentimes } from "../paiements/montant";
import { formaterMontantChiffres } from "../texte/formater-montant";
import { derniereDateAnniversairePassee } from "./anniversaire-revision";

// « Corriger le loyer » et « Révision faite hors Briky » (lot B4, décisions
// de Jimmy du 2026-12-11 16 h 04, tmp/decisions-textes-legaux.md).
//
// - Une correction répare une erreur de saisie : elle vaut depuis la
//   dernière indexation (décision 1). La sortie et le préavis ne lisent que
//   les lignes revision_loyer de nature « indexation ».
// - Aucune échéance n'est modifiée automatiquement (décision 2) : la
//   correction renvoie la liste des échéances à revoir, calculée ici.

export interface EcheanceLoyerEmise {
  id: string;
  type: string;
  dateEcheance: string;
  archivee: boolean;
  /** Loyer hors charges figé sur l'échéance ; null = non détaillé (ancienne échéance ou montant modifié à la main). */
  loyerHorsChargesCentimes: number | null;
}

export interface EcheanceACorriger {
  id: string;
  dateEcheance: string;
  loyerHorsChargesCentimes: number | null;
}

/**
 * Décision 2 : échéances de loyer non archivées, datées depuis la dernière
 * indexation (incluse), ou à défaut depuis le début du bail, dont le loyer
 * diffère du loyer corrigé. Une échéance sans loyer détaillé est gardée :
 * rien ne prouve qu'elle est juste. Triées par date.
 */
export function echeancesACorrigerApresCorrection(params: {
  echeances: readonly EcheanceLoyerEmise[];
  dateDebutBail: string;
  dateDerniereIndexation: string | null;
  loyerCorrigeCentimes: number;
}): EcheanceACorriger[] {
  const depuis = params.dateDerniereIndexation ?? params.dateDebutBail;
  return params.echeances
    .filter(
      (e) =>
        e.type === "loyer" &&
        !e.archivee &&
        e.dateEcheance >= depuis &&
        e.loyerHorsChargesCentimes !== params.loyerCorrigeCentimes
    )
    .map((e) => ({ id: e.id, dateEcheance: e.dateEcheance, loyerHorsChargesCentimes: e.loyerHorsChargesCentimes }))
    .sort((a, b) => (a.dateEcheance < b.dateEcheance ? -1 : a.dateEcheance > b.dateEcheance ? 1 : 0));
}

/** Message affiché après une correction (décision 2), ou null s'il n'y a rien à revoir. */
export function messageEcheancesACorriger(
  liste: readonly EcheanceACorriger[],
  loyerCorrigeCentimes: number,
  // Décision 3 de 16 h 40 : même liste après une révision hors Briky.
  origine: "corrige" | "revise" = "corrige"
): string | null {
  if (liste.length === 0) {
    return null;
  }
  const details = liste
    .map(
      (e) =>
        `échéance du ${formaterDateCourteFr(e.dateEcheance)} (${
          e.loyerHorsChargesCentimes === null
            ? "loyer non détaillé"
            : `loyer ${formaterMontantChiffres(e.loyerHorsChargesCentimes)} €`
        })`
    )
    .join(", ");
  const libelle = origine === "corrige" ? "loyer corrigé" : "loyer révisé";
  return `Pensez à corriger les échéances déjà émises dont le loyer diffère du ${libelle} (${formaterMontantChiffres(loyerCorrigeCentimes)} €) : ${details}. Aucune échéance n'a été modifiée ; les prochaines seront générées au ${libelle}.`;
}

/**
 * Décision 2 de 16 h 40 : une seule indexation par période [date
 * convenue, limite[, pour la révision hors Briky comme pour l'application
 * d'une tâche. `dateEffetExistante` null : tâche faite sans ligne
 * d'historique.
 */
export function messageRefusPeriodeDejaTraitee(dateConvenue: string, dateEffetExistante: string | null): string {
  const constat =
    dateEffetExistante === null
      ? "est déjà traitée (tâche de révision faite)"
      : `est déjà enregistrée (effet au ${formaterDateCourteFr(dateEffetExistante)})`;
  return `Révision impossible : la révision prévue le ${formaterDateCourteFr(dateConvenue)} ${constat}. Une seule révision par année de révision du bail.`;
}

/**
 * Décision 2 de 16 h 40 : la période de `dateConvenue` est-elle déjà
 * traitée ? Par une indexation non archivée (issue d'une tâche : période =
 * date convenue de la tâche ; sans tâche : période qui contient sa date
 * d'effet), ou par une tâche de révision `en_cours` / `fait` sans ligne
 * d'historique (`dateEffet` null). L'appelant exclut la tâche en cours
 * d'application.
 */
export function traitementDeLaPeriode(params: {
  dateDebutBail: string;
  dateConvenue: string;
  indexations: readonly { dateEffet: string; dateConvenueTache: string | null }[];
  tachesTraitees: readonly string[];
}): { dateEffet: string | null } | null {
  const indexation = params.indexations.find(
    (i) => (i.dateConvenueTache ?? dateConvenueRattachee(params.dateDebutBail, i.dateEffet)) === params.dateConvenue
  );
  if (indexation) {
    return { dateEffet: indexation.dateEffet };
  }
  return params.tachesTraitees.includes(params.dateConvenue) ? { dateEffet: null } : null;
}

/** Décision 4 de 16 h 40 : aucune révision avant le premier anniversaire. */
export function messageRefusHorsBrikyAvantPremierAnniversaire(dateEffet: string, dateDebutBail: string): string {
  return `Révision impossible : la date d'effet du ${formaterDateCourteFr(dateEffet)} précède le premier anniversaire du bail (${formaterDateCourteFr(ajouterMois(dateDebutBail, 12))}) ; aucune révision n'est prévue avant cette date.`;
}

/** Décision 4 de 16 h 40 : bail sans trimestre IRL de référence. */
export const MESSAGE_TRIMESTRE_REFERENCE_ABSENT =
  "Révision impossible : le trimestre IRL de référence du bail n'est pas renseigné. Renseignez-le depuis « Modifier » (fiche du bail).";

/**
 * Décision 1 de 16 h 40 : à l'application d'une tâche, le maximum est
 * recalculé sur le loyer ACTUEL du bail (art. 17-1 I, al. 2 : « La
 * variation qui en résulte ne peut excéder, à la hausse, la variation d'un
 * indice de référence des loyers »). Montants en texte décimal (« 867.20 »).
 */
export function messageRefusLoyerAuDelaDuMaximum(nouveauLoyer: string, maximum: string, loyerActuel: string): string {
  const euros = (montant: string) => `${formaterMontantChiffres(montantEnCentimes(montant))} €`;
  return `Révision impossible : le nouveau loyer (${euros(nouveauLoyer)}) dépasse le maximum de la révision, ${euros(maximum)}, calculé sur le loyer actuel du bail (${euros(loyerActuel)}) et les indices IRL de la tâche. La variation ne peut excéder, à la hausse, celle de l'indice de référence des loyers (loi n° 89-462, art. 17-1, I).`;
}

/**
 * Décisions de Jimmy du 2026-12-11 17 h 40 : après « Corriger le loyer »,
 * le courrier de la tâche de révision en attente (en_cours) est régénéré
 * au loyer corrigé ; si la tâche est faite (courrier envoyé), la
 * correction est acceptée avec un avertissement.
 */
export function messageCourrierRevisionMisAJour(loyerCorrige: string): string {
  return `Le courrier de révision en attente a été mis à jour : ${formaterMontantChiffres(montantEnCentimes(loyerCorrige))} €.`;
}

/**
 * Décision 5 de Jimmy du 2026-12-14 (défaut R1 de l'audit) : après
 * « Corriger le loyer », le courrier de révision en attente est régénéré
 * au loyer corrigé. Avertissement NON bloquant si ce courrier annonce un
 * loyer égal au loyer d'avant la révision, plus bas, ou au-delà du
 * maximum de la révision (indices IRL de la révision). `maximum` null :
 * indices inconnus, pas de comparaison. null si rien à signaler.
 */
export function avertissementCourrierRevisionCorrige(
  loyerAvantRevision: string,
  loyerCorrige: string,
  maximum: string | null
): string | null {
  const euros = (montant: string) => `${formaterMontantChiffres(montantEnCentimes(montant))} €`;
  const avant = montantEnCentimes(loyerAvantRevision);
  const corrige = montantEnCentimes(loyerCorrige);
  const verifier = "Vérifiez le courrier avant de l'envoyer.";
  if (corrige === avant) {
    return `Attention : le courrier de révision annonce maintenant un loyer inchangé (${euros(loyerCorrige)}, comme avant la révision). ${verifier}`;
  }
  if (corrige < avant) {
    return `Attention : le courrier de révision annonce maintenant une baisse du loyer (de ${euros(loyerAvantRevision)} à ${euros(loyerCorrige)}). ${verifier}`;
  }
  if (maximum !== null && corrige > montantEnCentimes(maximum)) {
    return `Attention : le loyer annoncé par le courrier de révision (${euros(loyerCorrige)}) dépasse le maximum de la révision (${euros(maximum)}, calculé sur ${euros(loyerAvantRevision)} et les indices IRL de la révision ; loi n° 89-462, art. 17-1, I). ${verifier}`;
  }
  return null;
}

export function messageCourrierRevisionDejaEnvoye(loyerDuCourrier: string): string {
  return `Un courrier de révision a déjà été envoyé avec ${formaterMontantChiffres(montantEnCentimes(loyerDuCourrier))} € : pensez à informer le locataire du bon montant.`;
}

export const MESSAGE_MODELE_COURRIER_ABSENT_CORRECTION =
  "Correction impossible : le courrier de révision en attente doit être mis à jour, mais le modèle de courrier « revision_loyer » est introuvable (lancer seed:modele-revision-loyer). Rien n'a été enregistré.";

/** Décision 5 de 16 h 40 : `null` hors brouillon → 400 lisible. */
export const MESSAGE_LOYER_VIDE_HORS_BROUILLON = "Le loyer mensuel d'un bail hors brouillon ne peut pas être vidé.";
export const MESSAGE_DEPOT_VIDE_HORS_BROUILLON = "Le dépôt de garantie d'un bail hors brouillon ne peut pas être vidé.";

/**
 * Rattache une révision faite hors Briky à la période de la date convenue
 * qui la précède : de la date convenue D au dernier jour accepté
 * (`dateLimiteRevision`, veille de l'anniversaire suivant du bail) inclus.
 * Décisions 19 et 22 du 2026-12-17 (remplacent la décision 7) : le jour de
 * l'anniversaire suivant appartient à la période suivante seulement. Null
 * avant le premier anniversaire (aucune révision convenue).
 */
export function dateConvenueRattachee(dateDebutBail: string, dateEffet: string): string | null {
  return derniereDateAnniversairePassee(dateDebutBail, dateEffet);
}

/**
 * Décision 6 de Jimmy du 2026-12-14 (défaut R3) : une révision enregistrée
 * hors Briky annule la tâche de révision « à faire » de la même date
 * convenue, avec ce motif (gardé dans la tâche).
 */
export function motifAnnulationRevisionHorsBriky(dateEffet: string, enregistreeLe: string): string {
  return `Révision enregistrée hors Briky le ${formaterDateCourteFr(enregistreeLe)} (effet au ${formaterDateCourteFr(dateEffet)}) : tâche annulée automatiquement.`;
}

/**
 * Décision 20 de Jimmy du 2026-12-17 : l'e-mail d'une tâche est parti mais
 * la transaction a échoué ensuite ; `metadata.envoyeLe` (instant ISO) a été
 * écrit hors de la transaction. Tout nouvel envoi de la tâche est refusé
 * (409) avec ce message. Heure de Paris.
 */
export function messageCourrierDejaEnvoyeVerifierBoite(envoyeLe: string): string {
  return `Courrier déjà envoyé le ${formaterDateHeureRemise(envoyeLe)} : vérifiez votre boîte d'envoi avant de le marquer fait.`;
}

/** Message de la réponse quand une tâche « à faire » a été annulée (R3). */
export function messageTacheRevisionAnnulee(dateConvenue: string): string {
  return `La tâche de révision du ${formaterDateCourteFr(dateConvenue)} a été annulée : cette révision est maintenant enregistrée.`;
}

/** Décision 4 : date d'effet d'une révision hors Briky, du début du bail à aujourd'hui inclus. */
export function messageRefusDateEffetHorsBriky(
  dateDebutBail: string,
  dateEffet: string,
  aujourdhui: string
): string | null {
  if (dateEffet < dateDebutBail) {
    return `La date d'effet de la révision ne peut pas être antérieure à la date de début du bail (${formaterDateCourteFr(dateDebutBail)}).`;
  }
  if (dateEffet > aujourdhui) {
    return "La date d'effet de la révision ne peut pas être postérieure à aujourd'hui.";
  }
  return null;
}

export function motifRenseigne(motif: string | null | undefined): boolean {
  return typeof motif === "string" && motif.trim().length > 0;
}

export const MESSAGE_MOTIF_OBLIGATOIRE = "Indiquez le motif (obligatoire).";

export const MESSAGE_LOYER_CORRIGE_IDENTIQUE = "Le loyer corrigé est identique au loyer actuel.";

/** Donnée ancienne sans loyer : le premier loyer se saisit depuis « Modifier » (rien à tracer). */
export const MESSAGE_LOYER_NON_RENSEIGNE =
  "Ce bail n'a pas encore de loyer : saisissez-le depuis « Modifier ».";

export const MESSAGE_LOYER_BAIL_BROUILLON =
  "Ce bail est en brouillon : modifiez le loyer depuis « Modifier ».";

/**
 * Décision 4 du lot B : hors brouillon, le loyer ne change que par une
 * révision ou « Corriger le loyer ».
 */
export function messageVerrouLoyer(statut: string): string {
  return `Le loyer ne se modifie plus ici : utilisez « Corriger le loyer » (erreur de saisie, motif obligatoire) ou une révision (statut actuel du bail : ${statut}).`;
}
