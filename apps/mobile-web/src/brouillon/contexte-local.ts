import type { ElementInventaireMeuble, EtatDesLieuxComplet } from "../api/etats-des-lieux";
import type { Appartement, Bail } from "../api/patrimoine";

// Copie locale des données d'ouverture d'un état des lieux (chantier B,
// commit 5) : bail, logement, état des lieux, catalogue d'inventaire, tels
// que lus la dernière fois sur le serveur. Un état des lieux ouvert une
// fois avec du réseau s'ouvre ensuite sans réseau (décision 9 : jamais
// créé sans réseau). Mêmes règles que le brouillon (décision 10) : pas de
// chiffrement applicatif, rattachée au compte ; effacée dès que
// l'état des lieux est complet (plus rien à saisir).

// 1 (2026-12-12) : première version.
export const FORMAT_CONTEXTE = 1;

export interface DonneesContexte {
  bail: Bail;
  appartement: Appartement;
  etatDesLieux: EtatDesLieuxComplet | null;
  catalogue: ElementInventaireMeuble[];
  // Nom du bien (ou son adresse), pour la liste sans réseau
  // (etats-des-lieux-gardes.ts). Facultatif : absent des copies gardées
  // avant le 2026-12-13, sans changer le format (la copie reste lisible,
  // la liste affiche alors le seul numéro du logement).
  bienLibelle?: string | null;
}

export interface ContexteEtatDesLieux extends DonneesContexte {
  format: number;
  cle: string;
  utilisateurId: string;
  bailId: string;
  luLe: string;
}

export interface StockageContextes {
  lireContexte(cle: string): Promise<unknown>;
  // Toutes les copies du téléphone, tous comptes confondus (filtrées
  // ensuite par compte).
  lireTousContextes(): Promise<unknown[]>;
  ecrireContexte(contexte: ContexteEtatDesLieux): Promise<void>;
  effacerContexte(cle: string): Promise<void>;
}

export function cleContexte(utilisateurId: string, bailId: string): string {
  return `${utilisateurId}:${bailId}`;
}

export async function garderContexte(
  stockage: StockageContextes,
  utilisateurId: string,
  donnees: DonneesContexte
): Promise<void> {
  const cle = cleContexte(utilisateurId, donnees.bail.id);
  if (!donnees.etatDesLieux || donnees.etatDesLieux.statut === "complet") {
    await stockage.effacerContexte(cle);
    return;
  }
  // Seulement ce dont le parcours a besoin : la réponse du serveur peut
  // porter d'autres champs du bail ou du logement, inutiles ici.
  const { bail, appartement } = donnees;
  await stockage.ecrireContexte({
    bail: {
      id: bail.id,
      appartementId: bail.appartementId,
      typeBail: bail.typeBail,
      statut: bail.statut,
      dateDebut: bail.dateDebut,
      dateFin: bail.dateFin,
      archivedAt: bail.archivedAt
    },
    appartement: {
      id: appartement.id,
      bienId: appartement.bienId,
      numero: appartement.numero,
      nombreChambres: appartement.nombreChambres,
      nombreSallesDeBain: appartement.nombreSallesDeBain,
      nombreWc: appartement.nombreWc,
      autrePiece1: appartement.autrePiece1,
      autrePiece2: appartement.autrePiece2
    },
    etatDesLieux: donnees.etatDesLieux,
    catalogue: donnees.catalogue,
    bienLibelle: donnees.bienLibelle ?? null,
    format: FORMAT_CONTEXTE,
    cle,
    utilisateurId,
    bailId: donnees.bail.id,
    luLe: new Date().toISOString()
  });
}

function estObjet(valeur: unknown): valeur is Record<string, unknown> {
  return typeof valeur === "object" && valeur !== null;
}

// Copie utilisable pour ce compte : du format attendu et complète.
export function contexteDuCompte(valeur: unknown, utilisateurId: string): valeur is ContexteEtatDesLieux {
  return (
    estObjet(valeur) &&
    valeur["format"] === FORMAT_CONTEXTE &&
    valeur["utilisateurId"] === utilisateurId &&
    typeof valeur["bailId"] === "string" &&
    estObjet(valeur["bail"]) &&
    estObjet(valeur["appartement"]) &&
    estObjet(valeur["etatDesLieux"]) &&
    Array.isArray(valeur["catalogue"]) &&
    typeof valeur["luLe"] === "string"
  );
}

export async function contexteGarde(
  stockage: StockageContextes,
  utilisateurId: string,
  bailId: string
): Promise<(DonneesContexte & { luLe: string }) | null> {
  const valeur = await stockage.lireContexte(cleContexte(utilisateurId, bailId));
  if (!contexteDuCompte(valeur, utilisateurId) || valeur.bailId !== bailId) {
    return null;
  }
  const contexte = valeur;
  return {
    bail: contexte.bail,
    appartement: contexte.appartement,
    etatDesLieux: contexte.etatDesLieux,
    catalogue: contexte.catalogue,
    luLe: contexte.luLe
  };
}
