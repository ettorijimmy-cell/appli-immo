import { authenticatedFetch } from "../lib/authenticated-fetch";

export type BienType = "immeuble" | "maison" | "appartement_isole" | "parking" | "bureau" | "local_commercial";
export type BienProprietaireType = "sci" | "personne_physique";
export type BienTypeHabitat = "collectif" | "individuel";
export type BienRegimeJuridique = "mono_propriete" | "copropriete";

export const BIEN_TYPES: BienType[] = [
  "immeuble",
  "maison",
  "appartement_isole",
  "parking",
  "bureau",
  "local_commercial"
];

export const BIEN_TYPE_LABELS: Record<BienType, string> = {
  immeuble: "Immeuble",
  maison: "Maison",
  appartement_isole: "Appartement isolé",
  parking: "Parking",
  bureau: "Bureau",
  local_commercial: "Local commercial"
};

// Migration bien (2026-08-26, docs/backlog.md) : remplace Immeuble comme
// source de vérité pour la création/gestion du patrimoine. Un immeuble a
// N appartements ; tout autre type en a exactement 1 (règle applicative,
// voir NewBienWizard). typeHabitat/regimeJuridique sont dérivés
// automatiquement pour type='maison' côté backend (toujours renseignés,
// jamais éditables pour ce type) ; requis explicitement pour tout autre
// type. syndic/nbLots/chargesCoproAnnuelles ne sont pertinents que pour
// type='immeuble'.
export interface Bien {
  id: string;
  type: BienType;
  proprietaireType: BienProprietaireType;
  sciId: string | null;
  // Fiche du propriétaire en nom propre (proprietaires/api.ts), et son nom
  // complet : renseignés seulement si proprietaireType='personne_physique'.
  proprietaireId: string | null;
  nomProprietaire: string | null;
  organisationId: string;
  adresse: string;
  codePostal: string;
  ville: string;
  // Requis uniquement pour type='immeuble' — repli d'affichage partout
  // ailleurs : bien.nom ?? bien.adresse.
  nom: string | null;
  anneeConstruction: number | null;
  dateAcquisition: string | null;
  valeurAcquisition: string | null;
  typeHabitat: BienTypeHabitat | null;
  regimeJuridique: BienRegimeJuridique | null;
  statut: "actif" | "archive";
  syndic: string | null;
  nbLots: number | null;
  chargesCoproAnnuelles: string | null;
}

// Repli d'affichage établi dès la migration bien : un libellé n'a de sens
// obligatoire que pour un immeuble (bien.nom peut être absent sinon).
export function libelleBien(bien: Pick<Bien, "nom" | "adresse">): string {
  return bien.nom ?? bien.adresse;
}

export interface CreateBienInput {
  type: BienType;
  proprietaireType: BienProprietaireType;
  sciId?: string;
  proprietaireId?: string;
  adresse: string;
  codePostal: string;
  ville: string;
  nom?: string;
  anneeConstruction?: number;
  // Requis si type !== 'maison' (dérivés automatiquement sinon, voir Bien
  // ci-dessus) — validé côté backend, pas dupliqué ici.
  typeHabitat?: BienTypeHabitat;
  regimeJuridique?: BienRegimeJuridique;
  syndic?: string;
  nbLots?: number;
  chargesCoproAnnuelles?: string;
}

export interface UpdateBienInput {
  adresse?: string;
  codePostal?: string;
  ville?: string;
  nom?: string;
  anneeConstruction?: number;
  typeHabitat?: BienTypeHabitat;
  regimeJuridique?: BienRegimeJuridique;
  syndic?: string;
  nbLots?: number;
  chargesCoproAnnuelles?: string;
}

export type AppartementType = "T1" | "T2" | "T3" | "T4" | "T5" | "T6";
export type AppartementStatut = "vacant" | "loue" | "travaux" | "archive";
export type AppartementModeProduction = "individuel" | "collectif";
export type AppartementTypeEnergie = "electrique" | "gaz" | "les_deux";
export type AppartementClasseDpe = "A" | "B" | "C" | "D" | "E" | "F" | "G";

// type/nombrePiecesPrincipales/modeChauffage/modeEauChaude/typeEnergie :
// mentions du contrat-type résidentiel (décret n° 2015-587), null pour un
// bien non résidentiel (parking/bureau/local_commercial — packages/core,
// estTypeResidentiel) : sans objet pour ces types, jamais soumis pour eux
// (NewBienWizard, BienDetailView, AppartementDetailView) et rejetés par
// AppartementsService s'ils sont fournis (audit du 2026-08-27).
export interface Appartement {
  id: string;
  bienId: string;
  numero: string;
  type: AppartementType | null;
  surface: string | null;
  // Module Régularisation des charges, Sous-commit B — clé de répartition
  // des charges communes d'immeuble, surface en repli automatique si
  // absent (décision actée avec Jimmy). Pure saisie à ce stade, aucun
  // calcul de répartition.
  tantieme: string | null;
  loyerReference: string | null;
  equipementCuisine: string | null;
  dependancesAnnexes: string | null;
  nombrePiecesPrincipales: number | null;
  modeChauffage: AppartementModeProduction | null;
  modeEauChaude: AppartementModeProduction | null;
  typeEnergie: AppartementTypeEnergie | null;
  // Composition réelle du logement (module État des lieux) — source de
  // vérité pour le nombre d'étapes du parcours mobile et le plafond
  // d'instances ajoutables ici (voir etats-des-lieux/EtatDesLieuxSection.tsx).
  nombreChambres: number | null;
  nombreSallesDeBain: number | null;
  nombreWc: number | null;
  autrePiece1: string | null;
  autrePiece2: string | null;
  // Mentions de performance énergétique (contrat-type, décret n°
  // 2015-587, annexes 1/2) — saisie manuelle, jamais déduite de la table
  // diagnostics (inutilisée, voir docs/data-dictionary.md).
  classeDpe: AppartementClasseDpe | null;
  depensesEnergieMin: string | null;
  depensesEnergieMax: string | null;
  anneeReferencePrixEnergie: number | null;
  statut: AppartementStatut;
  // Toujours posé en même temps que statut='archive' (AppartementsService
  // .archive()), jamais l'un sans l'autre — exposé séparément pour les
  // écrans qui, comme la répartition des charges communes (Module
  // Régularisation des charges, Sous-commit D), doivent vérifier
  // l'éligibilité d'un lot sans dépendre uniquement de `statut`.
  archivedAt: string | null;
}

export interface CreateAppartementInput {
  bienId: string;
  numero: string;
  // Optionnels au niveau de la forme : obligatoires si le bien parent est
  // résidentiel, rejetés sinon — vérifié côté backend (AppartementsService),
  // pas dupliqué ici.
  type?: AppartementType;
  surface?: string;
  tantieme?: string;
  loyerReference?: string;
  nombrePiecesPrincipales?: number;
  modeChauffage?: AppartementModeProduction;
  modeEauChaude?: AppartementModeProduction;
  typeEnergie?: AppartementTypeEnergie;
  classeDpe?: AppartementClasseDpe;
  depensesEnergieMin?: string;
  depensesEnergieMax?: string;
  anneeReferencePrixEnergie?: number;
  // Point 6c (docs/backlog.md) : equipementCuisine/dependancesAnnexes sont
  // exigés par validerCompletudeGenerationBail pour tout appartement,
  // manquaient jusqu'ici entièrement à la création. Les 5 autres
  // (composition réelle, module État des lieux) partagent la même
  // asymétrie création/modification sans être exigés par la génération du
  // bail.
  equipementCuisine?: string;
  dependancesAnnexes?: string;
  nombreChambres?: number;
  nombreSallesDeBain?: number;
  nombreWc?: number;
  autrePiece1?: string;
  autrePiece2?: string;
}

export type AppartementStatutModifiable = "vacant" | "loue" | "travaux";

// `| null` sur la plupart des champs optionnels (point 6c, docs/backlog.md) :
// un champ vidé dans EditAppartementForm doit être envoyé comme `null`
// explicite pour effacer réellement la valeur en base (voir valeurOuNull,
// lib/valeur-ou-null.ts) — omettre la clé laisserait l'ancienne valeur
// inchangée. Exceptions, jamais nullables :
// - numero : un appartement a toujours un numéro.
// - type/nombrePiecesPrincipales/modeChauffage/modeEauChaude : obligatoires
//   pour un bien résidentiel (AppartementsService les rejette explicitement
//   en update si fournis à `null` dans ce cas) — formulaire : jamais
//   envoyés comme `null`, clé omise si vidés (même risque qu'avant ce
//   commit, mais écarté côté backend).
// - statut : un appartement a toujours un statut concret.
export interface UpdateAppartementInput {
  numero?: string;
  type?: AppartementType | null;
  surface?: string | null;
  tantieme?: string | null;
  loyerReference?: string | null;
  equipementCuisine?: string | null;
  dependancesAnnexes?: string | null;
  nombrePiecesPrincipales?: number | null;
  modeChauffage?: AppartementModeProduction | null;
  modeEauChaude?: AppartementModeProduction | null;
  typeEnergie?: AppartementTypeEnergie | null;
  nombreChambres?: number | null;
  nombreSallesDeBain?: number | null;
  nombreWc?: number | null;
  autrePiece1?: string | null;
  autrePiece2?: string | null;
  classeDpe?: AppartementClasseDpe | null;
  depensesEnergieMin?: string | null;
  depensesEnergieMax?: string | null;
  anneeReferencePrixEnergie?: number | null;
  statut?: AppartementStatutModifiable;
}

export type EquipementType = "chaudiere" | "ballon_eau_chaude" | "autre";

export interface Equipement {
  id: string;
  appartementId: string;
  type: EquipementType;
  dateDernierEntretien: string | null;
  // Périodicité attendue en mois. Absent = pas d'alerte entretien_equipement
  // (Module 6) pour cet équipement, voir data-dictionary.md.
  intervalleEntretienMois: number | null;
  // Pas de `statut` dédié pour les équipements (voir data-dictionary.md) :
  // archivedAt seul indique l'archivage.
  archivedAt: string | null;
}

export interface CreateEquipementInput {
  appartementId: string;
  type: EquipementType;
  dateDernierEntretien?: string;
  intervalleEntretienMois?: number;
}

export interface UpdateEquipementInput {
  type?: EquipementType;
  dateDernierEntretien?: string;
  intervalleEntretienMois?: number;
}

export function listBiens(sciId?: string): Promise<Bien[]> {
  return authenticatedFetch<Bien[]>(sciId ? `/biens?sciId=${encodeURIComponent(sciId)}` : "/biens");
}

export function getBien(id: string): Promise<Bien> {
  return authenticatedFetch<Bien>(`/biens/${id}`);
}

export function createBien(input: CreateBienInput): Promise<Bien> {
  return authenticatedFetch<Bien>("/biens", { method: "POST", body: JSON.stringify(input) });
}

export function updateBien(id: string, input: UpdateBienInput): Promise<Bien> {
  return authenticatedFetch<Bien>(`/biens/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function archiveBien(id: string): Promise<Bien> {
  return authenticatedFetch<Bien>(`/biens/${id}/archiver`, { method: "PATCH" });
}

// Désarchivage (commit 10 des petites suites) : 409 si la fiche n'est pas
// archivée ou si son parent l'est (message du serveur affiché).
export function desarchiverBien(id: string): Promise<Bien> {
  return authenticatedFetch<Bien>(`/biens/${id}/desarchiver`, { method: "POST" });
}

export function listAppartements(bienId?: string): Promise<Appartement[]> {
  return authenticatedFetch<Appartement[]>(
    bienId ? `/appartements?bienId=${encodeURIComponent(bienId)}` : "/appartements"
  );
}

export function getAppartement(id: string): Promise<Appartement> {
  return authenticatedFetch<Appartement>(`/appartements/${id}`);
}

export function createAppartement(input: CreateAppartementInput): Promise<Appartement> {
  return authenticatedFetch<Appartement>("/appartements", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function updateAppartement(id: string, input: UpdateAppartementInput): Promise<Appartement> {
  return authenticatedFetch<Appartement>(`/appartements/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}

export function archiveAppartement(id: string): Promise<Appartement> {
  return authenticatedFetch<Appartement>(`/appartements/${id}/archiver`, { method: "PATCH" });
}

// Désarchivage (commit 10 des petites suites) : 409 si la fiche n'est pas
// archivée ou si son parent l'est (message du serveur affiché).
export function desarchiverAppartement(id: string): Promise<Appartement> {
  return authenticatedFetch<Appartement>(`/appartements/${id}/desarchiver`, { method: "POST" });
}

export function listEquipements(appartementId: string): Promise<Equipement[]> {
  return authenticatedFetch<Equipement[]>(
    `/equipements?appartementId=${encodeURIComponent(appartementId)}`
  );
}

export function createEquipement(input: CreateEquipementInput): Promise<Equipement> {
  return authenticatedFetch<Equipement>("/equipements", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function updateEquipement(id: string, input: UpdateEquipementInput): Promise<Equipement> {
  return authenticatedFetch<Equipement>(`/equipements/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}

export function archiveEquipement(id: string): Promise<Equipement> {
  return authenticatedFetch<Equipement>(`/equipements/${id}/archiver`, { method: "PATCH" });
}

// Désarchivage (commit 10 des petites suites) : 409 si la fiche n'est pas
// archivée ou si son parent l'est (message du serveur affiché).
export function desarchiverEquipement(id: string): Promise<Equipement> {
  return authenticatedFetch<Equipement>(`/equipements/${id}/desarchiver`, { method: "POST" });
}
