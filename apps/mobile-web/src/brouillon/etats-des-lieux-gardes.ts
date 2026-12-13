import { brouillonDuFormat, cleBrouillon, type Attente, type ModeSaisie } from "./brouillon";
import type { StockageBrouillons } from "./brouillon-local";
import { contexteDuCompte, type StockageContextes } from "./contexte-local";

// États des lieux gardés sur ce téléphone pour un compte (défaut 1 de
// l'essai réel du 2026-12-13) : sans réseau, l'écran de liste les propose
// et les rouvre depuis la copie locale ; avec du réseau, il signale ce qui
// attend d'être envoyé.
//
// Sources : la copie lue avec réseau (magasin « contextes », une par bail)
// et le brouillon (magasin « brouillons », une fiche par état des lieux,
// photos à part). Jamais ceux d'un autre compte (décision 10).

export interface EtatDesLieuxGarde {
  bailId: string;
  etatDesLieuxId: string;
  // null : copie gardée avant l'ajout de l'adresse, ou pas de copie.
  bienLibelle: string | null;
  appartementNumero: string | null;
  // Phase à saisir selon la copie ; null sans copie.
  phase: ModeSaisie | null;
  // Date de lecture de la copie ; null sans copie.
  luLe: string | null;
  attente: Attente;
  // Faux sans copie : saisie en attente d'un état des lieux qui ne
  // s'ouvre qu'avec du réseau (copie effacée ou jamais écrite).
  ouvrable: boolean;
}

function phaseDuStatut(statut: unknown): ModeSaisie | null {
  if (statut === "non_commence") {
    return "entree";
  }
  if (statut === "entree_terminee") {
    return "sortie";
  }
  return null;
}

export async function etatsDesLieuxGardes(
  contextes: Pick<StockageContextes, "lireTousContextes">,
  brouillons: Pick<StockageBrouillons, "lireTous" | "compterPhotosDe">,
  utilisateurId: string
): Promise<EtatDesLieuxGarde[]> {
  const [toutesCopies, tousBrouillons] = await Promise.all([contextes.lireTousContextes(), brouillons.lireTous()]);
  const fiches = tousBrouillons.filter(brouillonDuFormat).filter((b) => b.utilisateurId === utilisateurId);
  const etapesEnAttente = new Map(fiches.map((b) => [b.etatDesLieuxId, Object.keys(b.envois).length]));
  const attenteDe = async (etatDesLieuxId: string): Promise<Attente> => ({
    etapes: etapesEnAttente.get(etatDesLieuxId) ?? 0,
    photos: await brouillons.compterPhotosDe(cleBrouillon(utilisateurId, etatDesLieuxId))
  });

  const avecCopie: EtatDesLieuxGarde[] = await Promise.all(
    toutesCopies
      .filter((copie) => contexteDuCompte(copie, utilisateurId))
      .map(async (copie) => {
        // contexteDuCompte garantit un état des lieux présent.
        const etatDesLieux = copie.etatDesLieux!;
        return {
          bailId: copie.bailId,
          etatDesLieuxId: etatDesLieux.id,
          bienLibelle: typeof copie.bienLibelle === "string" ? copie.bienLibelle : null,
          appartementNumero: copie.appartement.numero,
          phase: phaseDuStatut(etatDesLieux.statut),
          luLe: copie.luLe,
          attente: await attenteDe(etatDesLieux.id),
          ouvrable: true
        };
      })
  );
  const dejaListes = new Set(avecCopie.map((g) => g.etatDesLieuxId));
  const sansCopie = (
    await Promise.all(
      fiches
        .filter((b) => !dejaListes.has(b.etatDesLieuxId))
        .map(async (b) => ({
          bailId: b.bailId,
          etatDesLieuxId: b.etatDesLieuxId,
          bienLibelle: null,
          appartementNumero: null,
          phase: null,
          luLe: null,
          attente: await attenteDe(b.etatDesLieuxId),
          ouvrable: false
        }))
    )
  ).filter((g) => g.attente.etapes + g.attente.photos > 0);

  return [...avecCopie.sort((a, b) => (b.luLe ?? "").localeCompare(a.luLe ?? "")), ...sansCopie];
}
