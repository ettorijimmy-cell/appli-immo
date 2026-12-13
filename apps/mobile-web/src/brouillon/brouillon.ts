// Brouillon local d'un état des lieux, gardé dans le téléphone (chantier
// hors connexion, décidé le 2026-12-12, docs/backlog.md « Brouillon local
// sur le téléphone »).
//
// Ce n'est PAS de la logique métier : le brouillon garde l'état des écrans
// de saisie tel que l'utilisateur l'a laissé, et les envois d'étape pas
// encore acceptés par le serveur. Les mêmes requêtes partent ensuite vers
// le serveur, qui reste seul juge (mêmes contrôles qu'aujourd'hui). D'où
// sa place dans apps/mobile-web et non dans packages/core.
//
// Une saisie n'existe dans le brouillon que tant que le serveur ne l'a pas
// acceptée et que ses données n'ont pas été relues ; un brouillon sans
// saisie ni envoi en attente est effacé (décision 10 : effacé dès que tout
// est envoyé et confirmé).

// À augmenter à tout changement de forme de l'état d'un écran ou de la
// fiche : un brouillon d'un autre format est ignoré (jamais restitué de
// travers), sans être effacé.
// 2 (2026-12-12) : lignes de clés et d'équipements divers avec id toujours
// présent et indicateur surServeur (option A).
// 3 (2026-12-12) : file d'envoi (envois, refus, révisions des saisies,
// saisies acceptées gardées jusqu'au rechargement).
// 4 (2026-12-12) : base de version des saisies et des envois, conflits.
export const FORMAT_BROUILLON = 4;

export type ModeSaisie = "entree" | "sortie";

export interface SaisieEtape {
  // Phase pour laquelle la saisie a été faite : une saisie d'entrée n'est
  // jamais restituée dans un parcours de sortie.
  mode: ModeSaisie;
  etat: unknown;
  enregistreeLe: string;
  // Croît à chaque changement : un envoi accepté ne marque la saisie
  // acceptée que si elle n'a pas changé depuis sa mise en file.
  revision: number;
  // Acceptée par le serveur. Gardée (et restituée) jusqu'au prochain
  // rechargement réussi des données du serveur : sans cela, revenir sur
  // l'étape hors réseau montrerait l'ancien état du serveur, renvoyé
  // ensuite par-dessus la saisie acceptée.
  acceptee: boolean;
  // Heure du dernier envoi accepté de cette étape (gardée si la saisie
  // est reprise ensuite). Des données dont la lecture a commencé AVANT
  // n'ont pas cet envoi : elles ne servent ni à oublier la saisie, ni à
  // fixer sa base, ni à juger un conflit (réponse de lecture appliquée en
  // retard, constaté sous WebKit le 2026-12-13). Absente : aucun envoi
  // accepté connu (ou brouillon antérieur à ce champ).
  accepteeLe?: string;
  // Empreinte des données du serveur dont la saisie est partie
  // (empreinte-etape.ts, décision 13). null : à relever au prochain
  // rapprochement (saisie reprise après un envoi accepté, données pas
  // encore relues).
  base: string | null;
}

// Étape modifiée ailleurs (desktop) depuis la saisie du téléphone : rien
// ne part ni ne s'écrase tant que l'utilisateur n'a pas choisi.
export interface Conflit {
  cleEtape: string;
  titre: string;
  empreinteServeur: string;
  // Saisie d'une phase dépassée (l'entrée a été signée ailleurs avant
  // qu'elle parte) : elle ne peut plus être envoyée, seulement abandonnée.
  phaseDepassee?: ModeSaisie;
}

// Envoi d'une étape gardé pour plus tard (réseau absent ou serveur
// injoignable) : la requête exacte qui serait partie.
export interface EnvoiEnAttente {
  cleEtape: string;
  titre: string;
  // Position de l'étape dans le parcours : les envois partent dans cet
  // ordre.
  ordre: number;
  chemin: string;
  corps: unknown;
  revisionSaisie: number | null;
  misEnFileLe: string;
  // Empreinte des données du serveur dont l'envoi est parti (celle de la
  // saisie s'il y en a une).
  base: string | null;
}

// Refus du serveur au moment de l'envoi différé (validation, champ figé
// par une signature, brouillon abandonné…) : la file s'arrête, la saisie
// reste dans le téléphone.
export interface RefusEnvoi {
  cleEtape: string;
  titre: string;
  message: string;
}

// Photo prise sur le téléphone et pas encore acceptée par le serveur
// (décision 11 : taille d'origine, même hors connexion). Rangée à part du
// brouillon (magasin « photos »), un enregistrement par photo, complet à
// lui seul : une photo écrite est en attente, sans autre écriture à
// réussir. identifiantClient (UUID v7) part avec l'envoi : le serveur rend
// le document déjà créé si l'envoi est rejoué (décision 12).
export interface PhotoEnAttente {
  identifiantClient: string;
  // Clé du brouillon (compte et état des lieux).
  cle: string;
  etatDesLieuxId: string;
  pieceType: string;
  pieceNumero: number | null;
  // Nom de l'étape (« Séjour », « Chambre 2 »…), pour le bandeau.
  titre: string;
  nomFichier: string;
  fichier: Blob;
  priseLe: string;
}

export type NouvellePhoto = Pick<PhotoEnAttente, "identifiantClient" | "pieceType" | "pieceNumero" | "titre" | "nomFichier" | "fichier">;

export function photoUtilisable(valeur: unknown, cle: string): valeur is PhotoEnAttente {
  return (
    estObjet(valeur) &&
    valeur["cle"] === cle &&
    typeof valeur["identifiantClient"] === "string" &&
    typeof valeur["pieceType"] === "string" &&
    typeof valeur["nomFichier"] === "string" &&
    valeur["fichier"] instanceof Blob
  );
}

// Ce qui attend d'être envoyé : étapes de saisie et photos, comptées à part
// pour l'affichage.
export interface Attente {
  etapes: number;
  photos: number;
}

export interface BrouillonEtatDesLieux {
  cle: string;
  format: number;
  utilisateurId: string;
  etatDesLieuxId: string;
  bailId: string;
  indexEtape: number;
  saisies: Record<string, SaisieEtape>;
  envois: Record<string, EnvoiEnAttente>;
  refus: RefusEnvoi | null;
  conflits: Record<string, Conflit>;
  prochaineRevision: number;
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

function estObjet(valeur: unknown): valeur is Record<string, unknown> {
  return valeur !== null && typeof valeur === "object";
}

export function brouillonDuFormat(valeur: unknown): valeur is BrouillonEtatDesLieux {
  return (
    estObjet(valeur) &&
    valeur["format"] === FORMAT_BROUILLON &&
    typeof valeur["utilisateurId"] === "string" &&
    typeof valeur["etatDesLieuxId"] === "string" &&
    typeof valeur["indexEtape"] === "number" &&
    Number.isInteger(valeur["indexEtape"]) &&
    estObjet(valeur["saisies"]) &&
    estObjet(valeur["envois"]) &&
    estObjet(valeur["conflits"]) &&
    typeof valeur["prochaineRevision"] === "number"
  );
}

export function brouillonUtilisable(valeur: unknown, identite: IdentiteBrouillon): valeur is BrouillonEtatDesLieux {
  return (
    brouillonDuFormat(valeur) &&
    valeur.utilisateurId === identite.utilisateurId &&
    valeur.etatDesLieuxId === identite.etatDesLieuxId
  );
}

export function nouveauBrouillon(identite: IdentiteBrouillon, indexEtape: number, maintenant: string): BrouillonEtatDesLieux {
  return {
    cle: cleBrouillon(identite.utilisateurId, identite.etatDesLieuxId),
    format: FORMAT_BROUILLON,
    utilisateurId: identite.utilisateurId,
    etatDesLieuxId: identite.etatDesLieuxId,
    bailId: identite.bailId,
    indexEtape,
    saisies: {},
    envois: {},
    refus: null,
    conflits: {},
    prochaineRevision: 1,
    misAJourLe: maintenant
  };
}

// null : plus rien à garder, le brouillon doit être effacé.
// Un refus en cours (une photo refusée, sans aucune saisie) ou un conflit
// en attente de choix se gardent aussi.
export function seulementSiUtile(brouillon: BrouillonEtatDesLieux): BrouillonEtatDesLieux | null {
  return Object.keys(brouillon.saisies).length === 0 &&
    Object.keys(brouillon.envois).length === 0 &&
    brouillon.refus === null &&
    Object.keys(brouillon.conflits).length === 0
    ? null
    : brouillon;
}

export function sansCle<T>(enregistrements: Record<string, T>, cle: string): Record<string, T> {
  return Object.fromEntries(Object.entries(enregistrements).filter(([c]) => c !== cle));
}

export function envoisDansLOrdre(brouillon: BrouillonEtatDesLieux | null): EnvoiEnAttente[] {
  if (!brouillon) {
    return [];
  }
  return Object.values(brouillon.envois).sort(
    (a, b) => a.ordre - b.ordre || a.misEnFileLe.localeCompare(b.misEnFileLe)
  );
}

export function indexDeReprise(brouillon: BrouillonEtatDesLieux | null, nombreEtapes: number): number {
  if (!brouillon || nombreEtapes <= 0) {
    return 0;
  }
  return Math.min(Math.max(0, brouillon.indexEtape), nombreEtapes - 1);
}
