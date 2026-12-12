import type { EtatDesLieuxComplet } from "../api/etats-des-lieux";
import type { Etape } from "../etat-des-lieux/stepper-config";

// Décision 13 (2026-12-12) : conflits détectés sur le téléphone seulement,
// par comparaison de version. L'empreinte d'une étape résume les données
// du serveur pour cette étape (lignes complètes, colonne version comprise) :
// tout changement côté serveur la modifie. Une saisie du téléphone garde
// l'empreinte des données dont elle est partie ; si celle du serveur a
// changé depuis, quelqu'un d'autre (le desktop) a modifié l'étape.

function donneesEtape(donnees: EtatDesLieuxComplet, etape: Etape): unknown {
  const parNumero = <T extends { numero?: number }>(lignes: T[]): T | null =>
    lignes.find((l) => l.numero === etape.numero) ?? null;
  switch (etape.type) {
    case "piece-entree":
      return donnees.entree;
    case "piece-sejour":
      return donnees.sejour;
    case "piece-cuisine":
      return donnees.cuisine;
    case "piece-chambre":
      return parNumero(donnees.chambres);
    case "piece-salle-de-bain":
      return parNumero(donnees.sallesDeBain);
    case "piece-wc":
      return parNumero(donnees.wc);
    case "piece-autre":
      return parNumero(donnees.autres);
    case "compteurs":
      return donnees.compteurs;
    case "cles":
      return donnees.cles;
    case "equipements-divers":
      return donnees.equipementsDivers;
    case "inventaire":
      return donnees.inventaire;
    case "recap":
    case "signature":
      return null;
  }
}

function cleDeTri(valeur: unknown): string {
  if (valeur !== null && typeof valeur === "object") {
    const objet = valeur as Record<string, unknown>;
    return String(objet["id"] ?? objet["elementId"] ?? "");
  }
  return String(valeur);
}

// Forme canonique : clés d'objet triées, listes triées par id (l'ordre
// renvoyé par le serveur n'a pas de sens ici).
function canonique(valeur: unknown): unknown {
  if (Array.isArray(valeur)) {
    return valeur.map(canonique).sort((a, b) => cleDeTri(a).localeCompare(cleDeTri(b)));
  }
  if (valeur !== null && typeof valeur === "object") {
    return Object.fromEntries(
      Object.entries(valeur as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonique(v)])
    );
  }
  return valeur;
}

export function empreinteEtape(donnees: EtatDesLieuxComplet, etape: Etape): string {
  return JSON.stringify(canonique(donneesEtape(donnees, etape)) ?? null);
}
