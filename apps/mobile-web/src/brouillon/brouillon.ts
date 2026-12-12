// Brouillon local d'un état des lieux, gardé dans le téléphone (chantier
// hors connexion, décidé le 2026-12-12, docs/backlog.md « Brouillon local
// sur le téléphone »).
//
// Ce n'est PAS de la logique métier : le brouillon garde l'état des écrans
// de saisie tel que l'utilisateur l'a laissé, rien d'autre. Les mêmes
// requêtes partent ensuite vers le serveur, qui reste seul juge (mêmes
// contrôles qu'aujourd'hui). D'où sa place dans apps/mobile-web et non
// dans packages/core.
//
// Une saisie n'existe dans le brouillon que tant que le serveur ne l'a pas
// confirmée ; un brouillon sans saisie est effacé (décision 10 : effacé dès
// que tout est envoyé et confirmé).

// À augmenter à tout changement de forme de l'état d'un écran : un
// brouillon d'un autre format est ignoré (jamais restitué de travers),
// sans être effacé.
// 2 (2026-12-12) : lignes de clés et d'équipements divers avec id toujours
// présent et indicateur surServeur (option A).
export const FORMAT_BROUILLON = 2;

export type ModeSaisie = "entree" | "sortie";

export interface SaisieEtape {
  // Phase pour laquelle la saisie a été faite : une saisie d'entrée n'est
  // jamais restituée dans un parcours de sortie.
  mode: ModeSaisie;
  etat: unknown;
  enregistreeLe: string;
}

export interface BrouillonEtatDesLieux {
  cle: string;
  format: number;
  utilisateurId: string;
  etatDesLieuxId: string;
  bailId: string;
  indexEtape: number;
  saisies: Record<string, SaisieEtape>;
  misAJourLe: string;
}

export interface IdentiteBrouillon {
  utilisateurId: string;
  etatDesLieuxId: string;
  bailId: string;
}

// Rangé par compte : deux comptes sur le même téléphone ont chacun le leur.
export function cleBrouillon(utilisateurId: string, etatDesLieuxId: string): string {
  return `${utilisateurId}:${etatDesLieuxId}`;
}

export function brouillonUtilisable(valeur: unknown, identite: IdentiteBrouillon): valeur is BrouillonEtatDesLieux {
  if (!valeur || typeof valeur !== "object") {
    return false;
  }
  const b = valeur as Partial<BrouillonEtatDesLieux>;
  return (
    b.format === FORMAT_BROUILLON &&
    b.utilisateurId === identite.utilisateurId &&
    b.etatDesLieuxId === identite.etatDesLieuxId &&
    typeof b.indexEtape === "number" &&
    Number.isInteger(b.indexEtape) &&
    b.saisies !== null &&
    typeof b.saisies === "object"
  );
}

export function avecSaisie(
  brouillon: BrouillonEtatDesLieux | null,
  identite: IdentiteBrouillon,
  indexEtape: number,
  cleEtape: string,
  saisie: SaisieEtape
): BrouillonEtatDesLieux {
  const base: BrouillonEtatDesLieux = brouillon ?? {
    cle: cleBrouillon(identite.utilisateurId, identite.etatDesLieuxId),
    format: FORMAT_BROUILLON,
    utilisateurId: identite.utilisateurId,
    etatDesLieuxId: identite.etatDesLieuxId,
    bailId: identite.bailId,
    indexEtape,
    saisies: {},
    misAJourLe: saisie.enregistreeLe
  };
  return {
    ...base,
    indexEtape,
    saisies: { ...base.saisies, [cleEtape]: saisie },
    misAJourLe: saisie.enregistreeLe
  };
}

// null : plus rien à garder, le brouillon doit être effacé.
export function sansSaisie(brouillon: BrouillonEtatDesLieux, cleEtape: string): BrouillonEtatDesLieux | null {
  const saisies = Object.fromEntries(Object.entries(brouillon.saisies).filter(([cle]) => cle !== cleEtape));
  return Object.keys(saisies).length === 0 ? null : { ...brouillon, saisies };
}

export function indexDeReprise(brouillon: BrouillonEtatDesLieux | null, nombreEtapes: number): number {
  if (!brouillon || nombreEtapes <= 0) {
    return 0;
  }
  return Math.min(Math.max(0, brouillon.indexEtape), nombreEtapes - 1);
}
