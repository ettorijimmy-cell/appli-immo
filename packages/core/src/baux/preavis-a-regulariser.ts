import { estDateIsoValide } from "../dates/calendrier";
import type { StatutBail } from "./cloture-financiere-resiliation";

// Carte « Préavis à régulariser » du tableau de bord (commit 6 des petites
// suites, décision 1 du 2026-11-22 et compléments du 2026-11-28) : calculée
// à chaque affichage, aucune alerte ni tâche écrite. Un bail en sort dès
// que sa situation est régularisée (résiliation, ou données redevenues
// cohérentes).
//
// Deux motifs, l'incohérence d'abord :
// - « preavis_incoherent », trois formes :
//   - sans_preavis_actif : bail au statut « preavis » sans ligne active dans
//     bail_preavis ;
//   - date_fin_divergente : bail « preavis » dont baux.date_fin est vide ou
//     différente de bail_preavis.date_fin ;
//   - preavis_actif_hors_preavis : ligne active dans bail_preavis pour un
//     bail qui n'est pas « preavis ».
//   Les formes 1 et 2 bloquent correction, annulation et résiliation
//   (PreavisService.preavisActifObligatoire, BauxService.resilier) ; aucun
//   chemin normal ne les produit (la déclaration écrit les deux ensemble).
// - « preavis_echu » : bail « preavis » cohérent dont la date de fin est
//   passée, c'est-à-dire aujourd'hui STRICTEMENT après date_fin (le jour de
//   fin est encore un jour du préavis) — même convention que
//   l'avertissement de la fiche du bail (avertissementPreavisEcoule,
//   desktop). La durée du préavis elle-même (art. 15 / 25-8, loi 89-462)
//   est calculée à la déclaration, pas ici.

export type FormeIncoherencePreavis = "sans_preavis_actif" | "date_fin_divergente" | "preavis_actif_hors_preavis";

export type PreavisARegulariser =
  | { motif: "preavis_echu"; dateFin: string }
  | {
      motif: "preavis_incoherent";
      forme: FormeIncoherencePreavis;
      statut: StatutBail;
      dateFinBail: string | null;
      dateFinPreavis: string | null;
    };

export interface BailPourPreavisARegulariser {
  statut: StatutBail;
  dateFin: string | null;
}

export interface PreavisActifPourRegularisation {
  dateFin: string;
}

export function classerPreavisARegulariser(
  bail: BailPourPreavisARegulariser,
  preavisActif: PreavisActifPourRegularisation | null,
  aujourdHui: string
): PreavisARegulariser | null {
  if (!estDateIsoValide(aujourdHui)) {
    throw new Error(`Date du jour invalide : "${aujourdHui}" (attendu AAAA-MM-JJ).`);
  }
  const incoherence = (forme: FormeIncoherencePreavis): PreavisARegulariser => ({
    motif: "preavis_incoherent",
    forme,
    statut: bail.statut,
    dateFinBail: bail.dateFin,
    dateFinPreavis: preavisActif?.dateFin ?? null
  });

  if (bail.statut !== "preavis") {
    return preavisActif ? incoherence("preavis_actif_hors_preavis") : null;
  }
  if (!preavisActif) {
    return incoherence("sans_preavis_actif");
  }
  if (bail.dateFin === null || bail.dateFin !== preavisActif.dateFin) {
    return incoherence("date_fin_divergente");
  }
  return aujourdHui > bail.dateFin ? { motif: "preavis_echu", dateFin: bail.dateFin } : null;
}
