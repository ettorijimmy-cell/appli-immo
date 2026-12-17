/**
 * Vérifie que les données nécessaires à la génération du document de bail
 * sont bien renseignées, AVANT de générer quoi que ce soit — jamais un
 * champ absent inséré silencieusement dans un document légal réel
 * (docs/data-dictionary.md, section "scis" / confirmé pour est_familiale).
 *
 * Couvre les champs explicitement désignés comme bloquants :
 * `scis.est_familiale` (détermine la durée légale du bail vide),
 * `scis.telephone`, `scis.adresse`/`code_postal`/`ville` (siège social),
 * `proprietaire.adresse`/`code_postal`/`ville` (bien en nom propre),
 * `immeubles.annee_construction` (aucune tranche de construction affichable
 * sans elle), `immeubles.type_habitat`/`regime_juridique`,
 * `appartements.equipement_cuisine`/`dependances_annexes`,
 * `appartements.nombre_pieces_principales`/`mode_chauffage`/
 * `mode_eau_chaude`, l'adresse de chaque locataire du bail, et l'identité
 * de chaque garant éventuellement rattaché (date/lieu de naissance,
 * nationalité).
 *
 * Un bail SANS garant reste valide — "Aucun garant" est un état légitime,
 * jamais traité comme une donnée manquante. `garants` est un tableau
 * potentiellement vide plutôt qu'optionnel : l'appelant doit toujours
 * savoir explicitement s'il y a des garants ou non, pas l'omettre par
 * oubli (docs/data-dictionary.md, section "Édition d'un bail").
 *
 * `irlIndisponible` : calculé par l'appelant (aucune ligne en base, ou
 * `irlEstPerime` vrai sur la plus récente) — jamais un texte à compléter
 * inséré dans le document, la génération bloque comme pour tout autre
 * champ manquant.
 *
 * Pour un bien non résidentiel (parking/bureau/local_commercial, voir
 * `estTypeResidentiel`), le document actuel (contrat-type résidentiel,
 * décret n° 2015-587) ne s'applique pas : la génération est bloquée par un
 * message dédié, AVANT toute autre vérification — jamais une liste vide
 * (faussement "complet") ni une exigence de champs sans objet
 * (équipement de cuisine, nombre de pièces... pour un parking) — audit du
 * 2026-08-27, docs/backlog.md.
 */

import { adresseProprietaireManquante, type AdressePostale } from "../biens/proprietaire";
import { estTypeResidentiel, type TypeBien } from "../biens/type-bien";
import {
  verifierGarantiesBail,
  type CodeViolationGarantie,
  type ContexteGarantiesBail,
  type TypeGarantie
} from "../garants/regles-garanties";

export interface DonneesCompletudeSci {
  telephone: string | null;
  estFamiliale: boolean | null;
  adresse: string | null;
  codePostal: string | null;
  ville: string | null;
}

export interface DonneesCompletudeImmeuble {
  anneeConstruction: number | null;
  typeHabitat: string | null;
  regimeJuridique: string | null;
}

export interface DonneesCompletudeAppartement {
  equipementCuisine: string | null;
  dependancesAnnexes: string | null;
  nombrePiecesPrincipales: number | null;
  modeChauffage: string | null;
  modeEauChaude: string | null;
}

export interface DonneesCompletudeLocataire {
  adresse: string | null;
  codePostal: string | null;
  ville: string | null;
}

export interface DonneesCompletudeGarant {
  dateNaissance: string | null;
  lieuNaissance: string | null;
  nationalite: string | null;
  // Chantier garants (2026-11-08) : champs exigés selon le type de garant.
  // Obligatoires depuis le défaut C7 de l'audit du 2026-12-14 : le backend
  // les fournit toujours, un oubli devient une erreur de compilation.
  typeGarantie: TypeGarantie;
  numeroContratVisale: string | null;
}

export interface DonneesCompletudeGenerationBail {
  bienType: TypeBien;
  // null pour un bien en nom propre (bien.proprietaireType =
  // 'personne_physique', atteignable depuis la migration Bien,
  // 2026-08-25) : aucun "siège social" n'existe pour ce cas, les 5
  // vérifications sci.* ci-dessous ne s'appliquent alors jamais — corrige
  // le bug bailleur de bail-document-docx.service.ts (docs/backlog.md,
  // 2026-08-31), qui échouait avant même d'atteindre cette validation.
  sci: DonneesCompletudeSci | null;
  // Adresse de la fiche propriétaire d'un bien en nom propre (C6, décision
  // 26) : les trois champs sont exigés. null pour une SCI.
  adresseProprietaire: AdressePostale | null;
  immeuble: DonneesCompletudeImmeuble;
  appartement: DonneesCompletudeAppartement;
  locataires: DonneesCompletudeLocataire[];
  garants: DonneesCompletudeGarant[];
  irlIndisponible: boolean;
  // Règles d'acceptation des garanties (verifierGarantiesBail, chantier
  // garants, 2026-11-08). Obligatoire (défaut C7) : jamais une génération
  // dont ces règles n'ont pas été vérifiées.
  garanties: ContexteGarantiesBail;
}

// Violations déjà couvertes par un message de cette fonction, jamais
// répétées : le numéro de contrat Visale (contrôle de champ ci-dessous) et
// « SCI familiale ou non » quand il manque déjà au bloc SCI.
function violationDejaSignalee(code: CodeViolationGarantie, donnees: DonneesCompletudeGenerationBail): boolean {
  if (code === "visale_numero_contrat_manquant") {
    return true;
  }
  return code === "sci_familiale_non_renseignee" && donnees.sci !== null && donnees.sci.estFamiliale === null;
}

export function validerCompletudeGenerationBail(donnees: DonneesCompletudeGenerationBail): string[] {
  if (!estTypeResidentiel(donnees.bienType)) {
    return ["Génération de bail non disponible pour ce type de bien"];
  }

  const manquants: string[] = [];

  // Bailleur en nom propre : aucun champ sci.* à vérifier (voir le
  // commentaire de DonneesCompletudeGenerationBail.sci) — la durée légale
  // ne dépend plus de estFamiliale dans ce cas (voir calculerDureeBail,
  // regime 'personne_physique', automatique).
  if (donnees.sci !== null) {
    if (donnees.sci.telephone === null) {
      manquants.push("Téléphone de la SCI");
    }
    if (donnees.sci.estFamiliale === null) {
      manquants.push("SCI familiale ou non (détermine la durée légale du bail)");
    }
    if (donnees.sci.adresse === null) {
      manquants.push("Adresse du siège social de la SCI");
    }
    if (donnees.sci.codePostal === null) {
      manquants.push("Code postal du siège social de la SCI");
    }
    if (donnees.sci.ville === null) {
      manquants.push("Ville du siège social de la SCI");
    }
  }
  if (donnees.adresseProprietaire !== null) {
    manquants.push(...adresseProprietaireManquante(donnees.adresseProprietaire));
  }
  if (donnees.immeuble.anneeConstruction === null) {
    manquants.push("Année de construction de l'immeuble");
  }
  if (donnees.immeuble.typeHabitat === null) {
    manquants.push("Type d'habitat de l'immeuble (collectif/individuel)");
  }
  if (donnees.immeuble.regimeJuridique === null) {
    manquants.push("Régime juridique de l'immeuble (mono-propriété/copropriété)");
  }
  if (donnees.appartement.equipementCuisine === null) {
    manquants.push("Équipement de la cuisine");
  }
  if (donnees.appartement.dependancesAnnexes === null) {
    manquants.push("Dépendances et annexes de l'appartement");
  }
  if (donnees.appartement.nombrePiecesPrincipales === null) {
    manquants.push("Nombre de pièces principales de l'appartement");
  }
  if (donnees.appartement.modeChauffage === null) {
    manquants.push("Mode de chauffage de l'appartement (individuel/collectif)");
  }
  if (donnees.appartement.modeEauChaude === null) {
    manquants.push("Mode de production d'eau chaude de l'appartement (individuelle/collective)");
  }
  if (donnees.irlIndisponible) {
    manquants.push("Indice de référence des loyers (IRL) — aucune valeur récente disponible");
  }

  donnees.locataires.forEach((locataire, index) => {
    const label = donnees.locataires.length > 1 ? `Locataire ${index + 1}` : "Locataire";
    if (locataire.adresse === null) {
      manquants.push(`${label} — adresse`);
    }
    if (locataire.codePostal === null) {
      manquants.push(`${label} — code postal`);
    }
    if (locataire.ville === null) {
      manquants.push(`${label} — ville`);
    }
  });

  // Un bail sans garant reste valide — la boucle ne s'exécute simplement
  // pas si `garants` est vide, aucune vérification n'est alors faite.
  donnees.garants.forEach((garant, index) => {
    const label = donnees.garants.length > 1 ? `Garant ${index + 1}` : "Garant";
    // Garantie Visale : seul le numéro de contrat est exigé, jamais
    // l'identité d'une personne (naissance, nationalité). Type « autre » :
    // refusé par verifierGarantiesBail, aucun champ à exiger ici.
    if (garant.typeGarantie === "garantie_visale") {
      if (!garant.numeroContratVisale || garant.numeroContratVisale.trim() === "") {
        manquants.push(`${label} — numéro de contrat Visale`);
      }
      return;
    }
    if (garant.typeGarantie === "autre") {
      return;
    }
    if (garant.dateNaissance === null) {
      manquants.push(`${label} — date de naissance`);
    }
    if (garant.lieuNaissance === null) {
      manquants.push(`${label} — lieu de naissance`);
    }
    if (garant.nationalite === null) {
      manquants.push(`${label} — nationalité`);
    }
  });

  for (const violation of verifierGarantiesBail(donnees.garanties)) {
    if (!violationDejaSignalee(violation.code, donnees)) {
      manquants.push(violation.message);
    }
  }

  return manquants;
}
