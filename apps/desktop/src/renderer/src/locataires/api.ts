import type {
  ChoixReparationPreavis,
  FinEngagementColocation,
  FormeIncoherencePreavis,
  ModeRemiseBail,
  ObligationEnAttente,
  PreremplissageRestitution,
  RegularisationSortie,
  SituationRestitution,
  TypeHabitat
} from "core";
import { authenticatedFetch, authenticatedFetchBlob } from "../lib/authenticated-fetch";

export type LocataireStatut = "actif" | "ancien" | "archive";
export type LocataireStatutModifiable = "actif" | "ancien";
// Statut d'études (chantier garants, 2026-11-08) : sert aux règles de la
// caution personne physique (loi n° 89-462, art. 22-1). « non_renseigne »
// compte comme « aucun ».
export type LocataireStatutEtudes =
  | "non_renseigne"
  | "aucun"
  | "etudiant_boursier"
  | "etudiant_non_boursier"
  | "apprenti";

export interface Locataire {
  id: string;
  nom: string;
  prenom: string;
  email: string | null;
  telephone: string | null;
  adresse: string | null;
  codePostal: string | null;
  ville: string | null;
  dateNaissance: string | null;
  // Imprimé dans l'acte de cautionnement (chantier garants, commit 6).
  lieuNaissance: string | null;
  statut: LocataireStatut;
  statutEtudes: LocataireStatutEtudes;
}

export interface CreateLocataireInput {
  nom: string;
  prenom: string;
  email?: string;
  telephone?: string;
  adresse?: string;
  codePostal?: string;
  ville?: string;
  dateNaissance?: string;
  lieuNaissance?: string;
  statutEtudes?: LocataireStatutEtudes;
}

// `| null` sur les champs optionnels : un champ vidé dans le formulaire de
// modification doit être envoyé comme `null` explicite pour effacer
// réellement la valeur en base (voir EditLocataireForm, valeurOuNull) —
// omettre la clé laisserait l'ancienne valeur inchangée. Même convention
// que UpdateGarantInput (commit f3513de). nom/prenom restent non vidables.
export interface UpdateLocataireInput {
  nom?: string;
  prenom?: string;
  email?: string | null;
  telephone?: string | null;
  adresse?: string | null;
  codePostal?: string | null;
  ville?: string | null;
  dateNaissance?: string | null;
  lieuNaissance?: string | null;
  statut?: LocataireStatutModifiable;
  statutEtudes?: LocataireStatutEtudes;
}

export type BailTypeBail = "vide" | "meuble";
export type BailStatut = "brouillon" | "actif" | "preavis" | "resilie" | "archive";

export interface Bail {
  id: string;
  appartementId: string;
  typeBail: BailTypeBail;
  statut: BailStatut;
  loyerMensuel: string | null;
  // Loyer hors charges à la signature, avant toute révision ou correction
  // (point 39 du 2026-12-19) : base du plafond légal du dépôt.
  loyerSignature: string | null;
  depotGarantie: string | null;
  provisionsCharges: string | null;
  jourEcheance: number | null;
  dateDebut: string;
  dateFin: string | null;
  // Référence pour le régime de clause résolutoire et la mention "Fait
  // à..., le" du document généré — repli sur dateDebut si absente
  // (docs/data-dictionary.md).
  dateSignature: string | null;
  // Posée une seule fois par resilier(), jamais modifiée ensuite (voir
  // packages/db/src/schema/baux.ts). NULL pour les baux résiliés avant
  // l'introduction de cette colonne (docs/data-dictionary.md) — dans ce
  // cas legacy uniquement, se replier sur updatedAt pour départager
  // plusieurs baux résiliés sur le même appartement.
  dateResiliation: string | null;
  // Trimestre IRL de référence de la clause d'indexation (1-4), propre à
  // chaque contrat — jamais déduit automatiquement (Module Tâches, Étape 5,
  // docs/data-dictionary.md, section baux).
  trimestreReferenceRevision: number | null;
  // Assurance loyers impayés souscrite par le bailleur (chantier garants,
  // 2026-11-08) : interdit une caution personne physique en plus, sauf
  // locataire garanti étudiant ou apprenti (loi n° 89-462, art. 22-1).
  assuranceLoyersImpayes: boolean;
  updatedAt: string;
}

export interface CreateBailInput {
  appartementId: string;
  typeBail: BailTypeBail;
  dateDebut: string;
  dateFin?: string;
  dateSignature?: string;
  loyerMensuel?: string;
  depotGarantie?: string;
  provisionsCharges?: string;
  jourEcheance?: number;
  assuranceLoyersImpayes?: boolean;
}

export interface UpdateBailInput {
  typeBail?: BailTypeBail;
  dateDebut?: string;
  dateFin?: string;
  dateSignature?: string;
  loyerMensuel?: string;
  depotGarantie?: string;
  provisionsCharges?: string;
  jourEcheance?: number;
  trimestreReferenceRevision?: number;
  assuranceLoyersImpayes?: boolean;
}

// « autre » : ancien type, refusé à la saisie depuis le chantier garants
// (2026-11-08) ; les lignes existantes restent lisibles.
export type GarantTypeGarantie = "personne_physique" | "garantie_visale" | "autre";
export type GarantTypeSaisissable = Exclude<GarantTypeGarantie, "autre">;

export interface Garant {
  id: string;
  bailId: string;
  // Garantie Visale : nom imposé par le backend (« Action Logement
  // Services (Visale) »), prénom null.
  nom: string;
  prenom: string | null;
  email: string | null;
  telephone: string | null;
  typeGarantie: GarantTypeGarantie;
  adresse: string | null;
  codePostal: string | null;
  ville: string | null;
  dateNaissance: string | null;
  lieuNaissance: string | null;
  nationalite: string | null;
  // Locataire du bail dont ce garant se porte caution (null = non précisé).
  locataireId: string | null;
  // Garantie Visale uniquement (null pour une caution).
  numeroContratVisale: string | null;
  archivedAt: string | null;
}

// Garantie Visale : nom et prénom omis (imposés par le backend).
export interface CreateGarantInput {
  bailId: string;
  nom?: string;
  prenom?: string;
  email?: string;
  telephone?: string;
  typeGarantie: GarantTypeSaisissable;
  numeroContratVisale?: string;
  adresse?: string;
  codePostal?: string;
  ville?: string;
  dateNaissance?: string;
  lieuNaissance?: string;
  nationalite?: string;
  locataireId?: string;
}

// `| null` sur les champs optionnels : contrairement à CreateGarantInput, un
// champ vidé dans le formulaire de modification doit être envoyé comme
// `null` explicite pour effacer réellement la valeur en base (voir
// EditGarantForm) — omettre la clé, comme le fait UpdateLocataireInput,
// laisserait l'ancienne valeur inchangée.
export interface UpdateGarantInput {
  nom?: string;
  prenom?: string;
  email?: string | null;
  telephone?: string | null;
  // Omis pour une ligne « autre » dont on ne change pas le type (le
  // backend refuse « autre » en écriture).
  typeGarantie?: GarantTypeSaisissable;
  numeroContratVisale?: string | null;
  adresse?: string | null;
  codePostal?: string | null;
  ville?: string | null;
  dateNaissance?: string | null;
  lieuNaissance?: string | null;
  nationalite?: string | null;
  // null efface le lien « Caution de » (non précisé).
  locataireId?: string | null;
}

export type BailLocataireRole = "titulaire" | "colocataire";

export interface BailLocataire {
  id: string;
  bailId: string;
  locataireId: string;
  role: BailLocataireRole;
  // Date d'effet du congé donné par ce locataire (chantier garants, commit
  // 6) : fin d'engagement de sa caution en colocation (art. 8-1, VI).
  dateEffetConge: string | null;
  archivedAt: string | null;
}

export interface CreateBailLocataireInput {
  bailId: string;
  locataireId: string;
  role: BailLocataireRole;
}

export function listLocataires(): Promise<Locataire[]> {
  return authenticatedFetch<Locataire[]>("/locataires");
}

export function getLocataire(id: string): Promise<Locataire> {
  return authenticatedFetch<Locataire>(`/locataires/${id}`);
}

export function createLocataire(input: CreateLocataireInput): Promise<Locataire> {
  return authenticatedFetch<Locataire>("/locataires", { method: "POST", body: JSON.stringify(input) });
}

export function updateLocataire(id: string, input: UpdateLocataireInput): Promise<Locataire> {
  return authenticatedFetch<Locataire>(`/locataires/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}

export function archiveLocataire(id: string): Promise<Locataire> {
  return authenticatedFetch<Locataire>(`/locataires/${id}/archiver`, { method: "PATCH" });
}

// Désarchivage (commit 10 des petites suites) : 409 si la fiche n'est pas
// archivée ou si son parent l'est (message du serveur affiché).
export function desarchiverLocataire(id: string): Promise<Locataire> {
  return authenticatedFetch<Locataire>(`/locataires/${id}/desarchiver`, { method: "POST" });
}

export function listBaux(filters: { appartementId?: string } = {}): Promise<Bail[]> {
  const params = new URLSearchParams();
  if (filters.appartementId) params.set("appartementId", filters.appartementId);
  const query = params.toString();
  return authenticatedFetch<Bail[]>(`/baux${query ? `?${query}` : ""}`);
}

export function getBail(id: string): Promise<Bail> {
  return authenticatedFetch<Bail>(`/baux/${id}`);
}

export function createBail(input: CreateBailInput): Promise<Bail> {
  return authenticatedFetch<Bail>("/baux", { method: "POST", body: JSON.stringify(input) });
}

export function updateBail(id: string, input: UpdateBailInput): Promise<Bail> {
  return authenticatedFetch<Bail>(`/baux/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function activerBail(id: string): Promise<Bail> {
  return authenticatedFetch<Bail>(`/baux/${id}/activer`, { method: "PATCH" });
}

// Lot B4 (décisions de Jimmy du 2026-12-11 16 h 04) : hors brouillon, le
// loyer change par « Corriger le loyer » (erreur de saisie) ou « Révision
// faite hors Briky ». Aucune échéance n'est modifiée : la correction
// renvoie celles à revoir (messageEcheances, null s'il n'y en a pas).
export interface ResultatCorrectionLoyer {
  bail: Bail;
  echeancesACorriger: Array<{ id: string; dateEcheance: string; loyerHorsChargesCentimes: number | null }>;
  messageEcheances: string | null;
  // Décisions de 17 h 40 (correction seulement) : courrier de révision en
  // attente mis à jour, ou avertissement si déjà envoyé ; absent pour une
  // révision hors Briky.
  messageCourrier?: string | null;
  // Décision 5 du 2026-12-14 (défaut R1) : courrier régénéré annonçant un
  // loyer égal à celui d'avant la révision, plus bas, ou au-delà du
  // maximum IRL ; non bloquant.
  avertissementCourrier?: string | null;
  // Décision 6 du 2026-12-14 (défaut R3, révision hors Briky seulement) :
  // tâche de révision « à faire » de la même date convenue annulée.
  messageTacheAnnulee?: string | null;
}

// Lot 5, D2 (décision 13) : « Corriger les provisions ».
export interface ResultatCorrectionProvisions {
  bail: Bail;
  echeancesRecalculees: { paiementId: string; dateEcheance: string; montant: string; charges: string }[];
  echeancesARevoir: { paiementId: string; dateEcheance: string; charges: string | null; motif: string }[];
  messageEcheances: string;
}

export function corrigerProvisions(
  id: string,
  input: { dateEffet: string; nouvellesProvisions: string; motif: string }
): Promise<ResultatCorrectionProvisions> {
  return authenticatedFetch<ResultatCorrectionProvisions>(`/baux/${id}/corriger-provisions`, {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function corrigerLoyer(id: string, input: { nouveauLoyer: string; motif: string }): Promise<ResultatCorrectionLoyer> {
  return authenticatedFetch<ResultatCorrectionLoyer>(`/baux/${id}/corriger-loyer`, {
    method: "POST",
    body: JSON.stringify(input)
  });
}

// Décision 3 de 16 h 40 : même liste d'échéances à revoir, depuis la date
// d'effet de la révision.
export function enregistrerRevisionHorsBriky(
  id: string,
  input: { dateEffet: string; nouveauLoyer: string; motif: string }
): Promise<ResultatCorrectionLoyer> {
  return authenticatedFetch<ResultatCorrectionLoyer>(`/baux/${id}/revisions-hors-briky`, {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export interface TropPercu {
  paiementId: string;
  montant: string;
}

// Échéance d'un mois après la date de fin, gardée parce qu'elle avait
// déjà reçu un versement : tout le reçu est un trop-perçu.
export interface EcheanceConserveeApresFin {
  paiementId: string;
  dateEcheance: string;
  montant: string;
  tropPercu: string;
  // Trop-perçu moins les remboursements déjà saisis sur ce paiement.
  resteARembourser: string;
}

export interface ResultatResiliation extends Bail {
  // Trop-perçu du seul mois de fin.
  tropPercu: TropPercu | null;
  // Échéances d'un mois après la fin, sans versement, archivées.
  echeancesArchivees: number;
  echeancesConservees: EcheanceConserveeApresFin[];
  // Mois de fin + échéances gardées après la fin (brut).
  tropPercuTotal: string;
  // Le même, moins les remboursements déjà saisis : ce qui reste à rendre.
  resteARembourserTotal: string;
}

// Date de fin obligatoire (chantier financier de la résiliation,
// 2026-11-14). Trop-perçu signalé, jamais écrit en base ici
// (docs/data-dictionary.md, section "versements & remboursements") : il
// reste visible sur le Tableau de bord ("Remboursements en attente") tant
// qu'aucun remboursement ne le couvre — pas seulement au moment de cet appel.
export function resilierBail(id: string, dateFin: string): Promise<ResultatResiliation> {
  return authenticatedFetch<ResultatResiliation>(`/baux/${id}/resilier`, {
    method: "PATCH",
    body: JSON.stringify({ dateFin })
  });
}

// Préavis d'un bail (résiliation, conception 2 « vrai préavis », API du
// commit 3a : apps/backend/src/baux/preavis.service.ts). Lu par l'API
// seulement (table bail_preavis non synchronisée) ; le statut « preavis »
// et la date de fin du bail arrivent, eux, par le bail synchronisé.
export type AuteurPreavis = "locataire" | "bailleur";
export type ModeRemisePreavis = "lrar" | "commissaire_justice" | "main_propre";
export type MotifPreavisReduit =
  | "zone_tendue"
  | "premier_emploi"
  | "mutation"
  | "perte_emploi"
  | "nouvel_emploi_apres_perte"
  | "sante"
  | "violences"
  | "rsa_aah"
  | "logement_social";

export interface Preavis {
  id: string;
  bailId: string;
  auteur: AuteurPreavis;
  dateReception: string;
  modeRemise: ModeRemisePreavis | null;
  dureeMois: number;
  motifReduit: MotifPreavisReduit | null;
  dateFinProposee: string;
  dateFin: string;
  dateFinBailAvant: string | null;
  motifFin: "corrige" | "annule" | "resilie" | null;
  // Annulation (point 32 du 2026-12-19) : accord de l'autre partie et sa
  // date ; null pour les autres motifs et les annulations antérieures.
  accordAnnulationAutrePartie: boolean | null;
  dateAccordAnnulation: string | null;
  declareeLe: string;
  declareePar: string;
  archivedAt: string | null;
}

export interface PreavisDuBail {
  actif: Preavis | null;
  historique: Preavis[];
}

export interface DeclarationPreavisInput {
  auteur: AuteurPreavis;
  dateReception: string;
  modeRemise: ModeRemisePreavis | null;
  dureeMois: number;
  motifReduit: MotifPreavisReduit | null;
  dateFin: string;
}

// Ce que l'action a fait sur les échéances de loyer — totaux de CETTE
// action, pas du bail.
export interface RealignementPreavis {
  echeancesRecalculees: Array<{ paiementId: string; montant: string; statut: string }>;
  echeancesArchivees: string[];
  echeancesConservees: Array<{ paiementId: string; dateEcheance: string; tropPercu: string; resteARembourser: string }>;
  echeancesCreees: Array<{ paiementId: string; dateEcheance: string; montant: string }>;
  tropPercuMoisFin: { paiementId: string; tropPercu: string; resteARembourser: string } | null;
  tropPercuTotal: string;
  resteARembourserTotal: string;
}

export interface ResultatActionPreavis {
  bailId: string;
  statut: BailStatut;
  dateFin: string | null;
  preavis: Preavis | null;
  realignement: RealignementPreavis;
  /**
   * Lot 5, P1 : correction ou annulation faite alors qu'une révision de
   * loyer est intervenue pendant les mois recalculés ou recréés.
   */
  avertissement?: string | null;
}

export function consulterPreavis(bailId: string): Promise<PreavisDuBail> {
  return authenticatedFetch<PreavisDuBail>(`/baux/${bailId}/preavis`);
}

export function declarerPreavis(bailId: string, input: DeclarationPreavisInput): Promise<ResultatActionPreavis> {
  return authenticatedFetch<ResultatActionPreavis>(`/baux/${bailId}/preavis`, {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function corrigerPreavis(bailId: string, input: DeclarationPreavisInput): Promise<ResultatActionPreavis> {
  return authenticatedFetch<ResultatActionPreavis>(`/baux/${bailId}/preavis`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}

// Point 32 (décision 2 du 2026-12-19) : accord de l'autre partie obligatoire.
export interface AnnulationPreavisInput {
  accordAutrePartie: true;
  dateAccord: string;
}

export function annulerPreavis(bailId: string, input: AnnulationPreavisInput): Promise<ResultatActionPreavis> {
  return authenticatedFetch<ResultatActionPreavis>(`/baux/${bailId}/preavis/annuler`, {
    method: "PATCH",
    body: JSON.stringify(input)
  });
}

// Sortie du locataire : remise des clés et restitution du dépôt de garantie
// (petites suites, commit 11, API : apps/backend/src/baux/
// sortie-locataire.service.ts). Lue par l'API seulement (table bail_sortie
// non synchronisée). Montants du contexte et de la situation en centimes ;
// délais et majoration INDICATIVE calculés par packages/core.
export type ModeRemiseCles = "main_propre" | "lrar";
export type EtatDesLieuxSortie = "conforme" | "non_conforme" | "non_renseigne";

export interface SortieLocataire {
  id: string;
  bailId: string;
  dateRemiseCles: string;
  modeRemiseCles: ModeRemiseCles;
  nouvelleAdresseLocataire: string | null;
  adresseTransmiseLe: string | null;
  etatDesLieuxSortie: EtatDesLieuxSortie;
  provisionConservee: string | null;
  dateApprobationComptesImmeuble: string | null;
  soldeImmediatConvenu: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface ContexteSortie {
  statutBail: BailStatut;
  dateDebutBail: string;
  typeHabitat: TypeHabitat | null;
  provisionPossible: { possible: boolean; message: string | null };
  depotRecuCentimes: number;
  plafondProvisionCentimes: number;
  loyerHorsChargesCentimes: number | null;
  adresseEtatDesLieux: string | null;
  paiementDepotId: string | null;
}

export interface SortieDuBail {
  actif: SortieLocataire | null;
  historique: SortieLocataire[];
  contexte: ContexteSortie;
  situation: SituationRestitution | null;
  anomalie: string | null;
  enAttente: ObligationEnAttente[];
  preremplissage: PreremplissageRestitution | null;
  // Régularisation des charges de sortie (petites suites, commit 8).
  regularisationCharges: RegularisationSortie | null;
  // Signalement Q2 (2026-12-04), non bloquant : solde réglé avant la saisie
  // de la date d'approbation des comptes de l'immeuble ; null sinon.
  signalementApprobation: string | null;
}

export interface SaisieSortieInput {
  dateRemiseCles: string;
  modeRemiseCles: ModeRemiseCles;
  nouvelleAdresseLocataire: string | null;
  adresseTransmiseLe: string | null;
  etatDesLieuxSortie: EtatDesLieuxSortie;
  provisionConservee: string | null;
  dateApprobationComptesImmeuble: string | null;
  soldeImmediatConvenu: boolean;
}

export function consulterSortie(bailId: string): Promise<SortieDuBail> {
  return authenticatedFetch<SortieDuBail>(`/baux/${bailId}/sortie`);
}

export function enregistrerSortie(bailId: string, input: SaisieSortieInput): Promise<SortieDuBail> {
  return authenticatedFetch<SortieDuBail>(`/baux/${bailId}/sortie`, { method: "POST", body: JSON.stringify(input) });
}

export function modifierSortie(bailId: string, input: SaisieSortieInput & { version: number }): Promise<SortieDuBail> {
  return authenticatedFetch<SortieDuBail>(`/baux/${bailId}/sortie`, { method: "PATCH", body: JSON.stringify(input) });
}

export function archiverSortie(bailId: string): Promise<SortieDuBail> {
  return authenticatedFetch<SortieDuBail>(`/baux/${bailId}/sortie/archiver`, { method: "PATCH" });
}

// Réparation d'un préavis incohérent (commit 9 des petites suites) : forme
// vue à l'écran (revérifiée par le serveur sous le verrou du bail), choix,
// et la déclaration complète pour « enregistrer le préavis manquant ».
export interface ReparationPreavisInput {
  forme: FormeIncoherencePreavis;
  choix: ChoixReparationPreavis;
  // Dates affichées dans la confirmation : refus 409 si elles ont changé.
  dateFinBailVue: string | null;
  dateFinPreavisVue: string | null;
  // Échéances listées dans la confirmation (aperçu) : refus 409 si celles
  // que la réparation créerait ont changé.
  echeancesACreerVues: { dateEcheance: string; montant: string }[];
  declaration?: DeclarationPreavisInput;
}

export interface ApercuReparationPreavis {
  echeancesACreer: { dateEcheance: string; montant: string; loyerHorsCharges: string; charges: string }[];
}

// Aperçu (lecture seule) des échéances qu'une réparation créera ; 409 si
// elle sera refusée (plafond du rattrapage, trop-perçu déjà remboursé).
export function apercuReparationPreavis(
  bailId: string,
  input: { choix: ChoixReparationPreavis; dateFin?: string }
): Promise<ApercuReparationPreavis> {
  return authenticatedFetch<ApercuReparationPreavis>(`/baux/${bailId}/preavis/reparer/apercu`, {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function reparerPreavis(bailId: string, input: ReparationPreavisInput): Promise<ResultatActionPreavis> {
  return authenticatedFetch<ResultatActionPreavis>(`/baux/${bailId}/preavis/reparer`, {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function archiveBail(id: string): Promise<Bail> {
  return authenticatedFetch<Bail>(`/baux/${id}/archiver`, { method: "PATCH" });
}

// Libellés des champs de performance énergétique (mentions du contrat-type,
// décret n° 2015-587) pouvant revenir dans l'en-tête X-Champs-Energie-
// Manquants — clés alignées sur CHAMP_ENERGIE_MANQUANT côté backend
// (bail-document-docx.service.ts).
const LIBELLES_CHAMPS_ENERGIE: Record<string, string> = {
  classeDpe: "classe DPE",
  depensesEnergie: "dépenses énergétiques",
  anneeReferencePrixEnergie: "année de référence des prix énergétiques"
};

// Récupère le .docx généré côté backend et l'ouvre directement avec
// l'application par défaut du système (même méthode que
// genererDocumentEtatDesLieux, etats-des-lieux/api.ts) — plus de
// téléchargement navigateur (<a download>), voir main/documents-temp.ts et
// le canal IPC documents:ouvrirTemporaire. Le backend bloque déjà avec un
// message explicite (champsManquants) si des données obligatoires
// manquent ; l'appelant se contente de relayer ce message (ApiError).
//
// Mentions de performance énergétique (décret n° 2015-587) : jamais
// bloquantes (décision Jimmy, 2026-10-04) — le backend génère quand même
// le document avec des mentions "[À COMPLÉTER]" et signale les champs
// concernés via l'en-tête X-Champs-Energie-Manquants (voir exposedHeaders,
// main.ts). Avertissement APRÈS la génération, pas avant : le document est
// déjà intégralement produit côté backend et déjà téléchargé en entier
// (await blob.arrayBuffer() ci-dessous) au moment où cet en-tête est lu —
// la confirmation ne gage que l'ouverture locale du fichier, jamais le
// travail de génération lui-même ni le transfert réseau, qui ont déjà eu
// lieu. Une vérification réellement préalable à la génération demanderait
// un endpoint de contrôle séparé (dupliquant le calcul déjà fait côté
// service pour construire le document) — non construit ici.
export async function genererDocumentBail(id: string): Promise<void> {
  const { blob, nomFichier, headers } = await authenticatedFetchBlob(`/baux/${id}/document-docx`, {
    method: "POST"
  });
  const champsManquants = headers.get("X-Champs-Energie-Manquants");
  if (champsManquants) {
    const libelles = champsManquants
      .split(",")
      .map((cle) => LIBELLES_CHAMPS_ENERGIE[cle] ?? cle)
      .join(", ");
    const continuer = window.confirm(
      `Mentions de performance énergétique incomplètes sur cet appartement : ${libelles}.\n` +
        `Le document sera généré avec des mentions "[À COMPLÉTER]" à la place. Continuer ?`
    );
    if (!continuer) {
      return;
    }
  }
  await window.api.documents.ouvrirTemporaire(await blob.arrayBuffer(), nomFichier ?? "bail.docx");
}

// Règles d'acceptation des garanties (packages/core, verifierGarantiesBail)
// et pièces manquantes (contrat Visale), dans le même contexte que la
// génération du bail : GET /baux/:id/verification-garanties.
export interface ViolationGarantieBail {
  code: string;
  garantId: string | null;
  message: string;
}

export interface PieceManquanteGarant {
  code: "contrat_visale_manquant";
  garantId: string;
  categorie: "contrat_cautionnement_visale";
  message: string;
}

export interface VerificationGarantiesBail {
  violations: ViolationGarantieBail[];
  piecesManquantes: PieceManquanteGarant[];
}

export function getVerificationGaranties(bailId: string): Promise<VerificationGarantiesBail> {
  return authenticatedFetch<VerificationGarantiesBail>(`/baux/${bailId}/verification-garanties`);
}

// Acte de cautionnement d'une caution personne physique (chantier garants,
// commit 5) : même parcours que genererDocumentBail — .docx produit par le
// backend, ouvert dans Word, jamais archivé. Un dossier incomplet remonte
// en ApiError avec champsManquants.
export async function genererActeCautionnement(garantId: string): Promise<void> {
  const { blob, nomFichier } = await authenticatedFetchBlob(`/garants/${garantId}/acte-cautionnement-docx`, {
    method: "POST"
  });
  await window.api.documents.ouvrirTemporaire(await blob.arrayBuffer(), nomFichier ?? "acte-cautionnement.docx");
}

// Suivi d'une caution personne physique (chantier garants, commit 6) :
// remise d'un exemplaire du bail (loi n° 89-462, art. 22-1) et fin
// d'engagement. Lus en REST (garant_remise_bail).
export interface DeclarationRemiseBail {
  id: string;
  dateRemise: string;
  mode: ModeRemiseBail;
  declareeLe: string;
  declareePar: string;
  archivedAt: string | null;
}

export interface RemiseBailCaution {
  active: DeclarationRemiseBail | null;
  // Déclarations remplacées par une correction, la plus récente en premier.
  historique: DeclarationRemiseBail[];
}

export interface EngagementCaution {
  dateFinEngagement: string | null;
  motifIndisponible: string | null;
  colocation: (FinEngagementColocation & { dateEffetConge: string }) | null;
}

export function getRemiseBail(garantId: string): Promise<RemiseBailCaution> {
  return authenticatedFetch<RemiseBailCaution>(`/garants/${garantId}/remise-bail`);
}

// Déclaration, ou correction quand une déclaration est déjà active (le
// backend archive l'ancienne et en crée une nouvelle).
export function declarerRemiseBail(
  garantId: string,
  input: { dateRemise: string; mode: ModeRemiseBail }
): Promise<RemiseBailCaution> {
  return authenticatedFetch<RemiseBailCaution>(`/garants/${garantId}/remise-bail`, {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export function getEngagementCaution(garantId: string): Promise<EngagementCaution> {
  return authenticatedFetch<EngagementCaution>(`/garants/${garantId}/engagement`);
}

export interface SuiviCaution {
  remise: RemiseBailCaution;
  engagement: EngagementCaution;
}

// Suivi de chaque caution personne physique non archivée d'un bail. Un
// échec de lecture n'empêche pas le reste de la fiche : la caution
// concernée est simplement absente de la table.
export async function chargerSuivisCautions(garants: readonly Garant[]): Promise<Map<string, SuiviCaution>> {
  const cautions = garants.filter((g) => g.typeGarantie === "personne_physique" && g.archivedAt === null);
  const suivis = await Promise.all(
    cautions.map(async (garant) => {
      try {
        const [remise, engagement] = await Promise.all([getRemiseBail(garant.id), getEngagementCaution(garant.id)]);
        return [[garant.id, { remise, engagement }] as const];
      } catch {
        return [];
      }
    })
  );
  return new Map(suivis.flat());
}

export function listGarants(bailId: string): Promise<Garant[]> {
  return authenticatedFetch<Garant[]>(`/garants?bailId=${encodeURIComponent(bailId)}`);
}

export function getGarant(id: string): Promise<Garant> {
  return authenticatedFetch<Garant>(`/garants/${id}`);
}

export function createGarant(input: CreateGarantInput): Promise<Garant> {
  return authenticatedFetch<Garant>("/garants", { method: "POST", body: JSON.stringify(input) });
}

export function updateGarant(id: string, input: UpdateGarantInput): Promise<Garant> {
  return authenticatedFetch<Garant>(`/garants/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function archiveGarant(id: string): Promise<Garant> {
  return authenticatedFetch<Garant>(`/garants/${id}/archiver`, { method: "PATCH" });
}

export function listBailLocataires(
  filters: { bailId?: string; locataireId?: string } = {}
): Promise<BailLocataire[]> {
  const params = new URLSearchParams();
  if (filters.bailId) params.set("bailId", filters.bailId);
  if (filters.locataireId) params.set("locataireId", filters.locataireId);
  const query = params.toString();
  return authenticatedFetch<BailLocataire[]>(`/bail-locataires${query ? `?${query}` : ""}`);
}

export function createBailLocataire(input: CreateBailLocataireInput): Promise<BailLocataire> {
  return authenticatedFetch<BailLocataire>("/bail-locataires", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

// Date d'effet du congé : null l'efface.
export function updateDateEffetConge(lienId: string, dateEffetConge: string | null): Promise<BailLocataire> {
  return authenticatedFetch<BailLocataire>(`/bail-locataires/${lienId}`, {
    method: "PATCH",
    body: JSON.stringify({ dateEffetConge })
  });
}

// Retrait du locataire ; la date d'effet de son congé, si elle est saisie,
// est enregistrée dans la même requête.
export function archiveBailLocataire(id: string, dateEffetConge?: string): Promise<BailLocataire> {
  return authenticatedFetch<BailLocataire>(`/bail-locataires/${id}/archiver`, {
    method: "PATCH",
    body: JSON.stringify(dateEffetConge ? { dateEffetConge } : {})
  });
}
