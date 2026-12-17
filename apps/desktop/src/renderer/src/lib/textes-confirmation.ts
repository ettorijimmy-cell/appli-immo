import { centimesVersMontant, formaterDateCourteFr, montantEnCentimes, nomCompletProprietaire } from "core";
import { MESSAGE_CONFIRMATION_ARCHIVAGE_PHOTO, messageRepliArchivage } from "../documents/archivage-document";
import type { EvenementCalendrier } from "../calendrier/api";
import type { Candidat } from "../candidats/api";
import type { Contact } from "../contacts/api";
import type { RegleCategorisation } from "../depenses/api";
import type { DocumentMetier } from "../documents/api";
import type { Paiement, PaiementType, Remboursement, Versement } from "../finances/api";
import type { Bail, Garant, Locataire } from "../locataires/api";
import { libelleBien, type Appartement, type Bien, type Equipement, type EquipementType } from "../patrimoine/api";
import type { Proprietaire } from "../proprietaires/api";
import type { Sci } from "../scis/api";
import { SINISTRE_STATUT_LABELS, SINISTRE_TYPE_LABELS, type Sinistre } from "../sinistres/api";

// Textes des confirmations d'archivage et de retrait (chantier archivage,
// décisions du 2026-11-12, tmp/decisions-archivage.md points 5 à 7) :
// une phrase claire de ce qui va se passer, puis si c'est réversible.
// Passés tels quels à ConfirmationActionModal.
export interface TexteConfirmation {
  titre: string;
  objet?: string;
  explication: string;
  libelleConfirmer: string;
  libelleEnCours: string;
  messageRepli: string;
}

// Formulation commune (décision 6) : fiches qui ne se désarchivent pas
// (bail, paiement, versement, remboursement, document, garant, règle…).
export const PHRASE_ARCHIVAGE_IRREVERSIBLE = "L'archivage ne peut pas être annulé depuis l'application.";

// Les 10 fiches désarchivables (commit 10 des petites suites, décisions de
// Jimmy du 2026-11-29 ; propriétaire ajouté avec C6) : SCI, propriétaire,
// bien, appartement, équipement, candidat, sinistre, événement, locataire,
// contact.
export const PHRASE_ARCHIVAGE_REVERSIBLE = "L'archivage pourra être annulé depuis la fiche archivée (« Désarchiver »).";

export function texteArchivageLocataire(locataire: Pick<Locataire, "prenom" | "nom">): TexteConfirmation {
  return {
    titre: "Archiver ce locataire ?",
    explication: `${locataire.prenom} ${locataire.nom} n'apparaîtra plus dans la liste des locataires. Ses baux, paiements et documents sont conservés. ${PHRASE_ARCHIVAGE_REVERSIBLE}`,
    libelleConfirmer: "Archiver le locataire",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver ce locataire."
  };
}

export function texteArchivageAppartement(appartement: Pick<Appartement, "numero">): TexteConfirmation {
  return {
    titre: `Archiver l'appartement n° ${appartement.numero} ?`,
    explication: `L'appartement ne sera plus compté dans le tableau de bord, la fiscalité ni la répartition des charges. Son historique est conservé. ${PHRASE_ARCHIVAGE_REVERSIBLE}`,
    libelleConfirmer: "Archiver l'appartement",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver cet appartement."
  };
}

const LIBELLES_EQUIPEMENT: Record<EquipementType, string> = {
  chaudiere: "La chaudière",
  ballon_eau_chaude: "Le ballon d'eau chaude",
  autre: "L'équipement"
};

export function texteArchivageEquipement(equipement: Pick<Equipement, "type">): TexteConfirmation {
  return {
    titre: "Archiver l'équipement ?",
    explication: `${LIBELLES_EQUIPEMENT[equipement.type]} n'apparaîtra plus dans la liste des équipements. Son historique est conservé. ${PHRASE_ARCHIVAGE_REVERSIBLE}`,
    libelleConfirmer: "Archiver l'équipement",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver cet équipement."
  };
}

export function texteArchivageSinistre(sinistre: Pick<Sinistre, "type" | "statut">): TexteConfirmation {
  const type = SINISTRE_TYPE_LABELS[sinistre.type].toLowerCase();
  const statut = SINISTRE_STATUT_LABELS[sinistre.statut].toLowerCase();
  return {
    titre: "Archiver ce sinistre ?",
    explication: `Le sinistre (${type}, statut ${statut}) sortira de la liste et son alerte de suivi sera close. Ses documents sont conservés. ${PHRASE_ARCHIVAGE_REVERSIBLE}`,
    libelleConfirmer: "Archiver le sinistre",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver ce sinistre."
  };
}

export function texteArchivageDocument(
  document: Pick<DocumentMetier, "nomFichier" | "categorie">
): TexteConfirmation {
  const photo = document.categorie === "photo";
  return {
    titre: photo ? "Archiver la photo ?" : "Archiver le document ?",
    objet: document.nomFichier,
    // Le message photo porte déjà la formulation commune (décision 13) :
    // jamais ajoutée une seconde fois ici.
    explication: photo
      ? MESSAGE_CONFIRMATION_ARCHIVAGE_PHOTO
      : `Le document sera archivé, pas supprimé. Il reste consultable dans les archives. ${PHRASE_ARCHIVAGE_IRREVERSIBLE}`,
    libelleConfirmer: photo ? "Archiver la photo" : "Archiver le document",
    libelleEnCours: "Archivage…",
    messageRepli: messageRepliArchivage(document)
  };
}

// Phrase d'engagement d'une caution personne physique (décision 5,
// précisée le 2026-11-13). Colocataire garanti ayant donné congé (art.
// 8-1, VI) : la date la plus proche entre la fin d'engagement et la fin
// « au plus tard » de la colocation, formulée « au plus tard ». Sans date
// connue (lecture en échec, durée indéterminée) : phrase sans date.
function phraseEngagementCaution(engagement: EngagementPourRetrait | null): string {
  const debut = "Le retrait dans Briky ne met pas fin à l'engagement de la caution";
  const dateFin = engagement?.dateFinEngagement ?? null;
  const auPlusTardColocation = engagement?.colocation?.auPlusTard ?? null;
  if (auPlusTardColocation !== null) {
    // Dates ISO AAAA-MM-JJ : l'ordre alphabétique est l'ordre chronologique.
    const plusProche = dateFin !== null && dateFin < auPlusTardColocation ? dateFin : auPlusTardColocation;
    return `${debut}, qui court au plus tard jusqu'au ${formaterDateCourteFr(plusProche)}.`;
  }
  return dateFin !== null ? `${debut}, qui court jusqu'au ${formaterDateCourteFr(dateFin)}.` : `${debut}.`;
}

// Ce que le retrait lit de GET /garants/:id/engagement (EngagementCaution).
export interface EngagementPourRetrait {
  dateFinEngagement: string | null;
  colocation: { auPlusTard: string } | null;
}

// Retrait autorisé (correction d'une erreur de saisie), mais il ne met pas
// fin à l'engagement de la caution (décision 5). `engagement` : la réponse
// de GET /garants/:id/engagement déjà lue avec la fiche, null si la lecture
// a échoué. Garantie Visale et ancien type « autre » : pas d'engagement de
// caution, pas de phrase.
export function texteRetraitGarant(
  garant: Pick<Garant, "nom" | "prenom" | "typeGarantie">,
  engagement: EngagementPourRetrait | null
): TexteConfirmation {
  const nom = garant.prenom ? `${garant.prenom} ${garant.nom}` : garant.nom;
  const phrases = [`${nom} n'apparaîtra plus sur ce bail ni dans le document de bail généré.`];
  if (garant.typeGarantie === "personne_physique") {
    phrases.push("Les déclarations de remise et l'acte de cautionnement sont conservés.");
    phrases.push(phraseEngagementCaution(engagement));
  } else {
    phrases.push("Ses documents sont conservés.");
  }
  phrases.push(PHRASE_ARCHIVAGE_IRREVERSIBLE);
  return {
    titre: `Retirer ${nom} du bail ?`,
    explication: phrases.join(" "),
    libelleConfirmer: "Retirer le garant",
    libelleEnCours: "Retrait…",
    messageRepli: "Impossible de retirer ce garant."
  };
}

// Résiliation du bail (commit 3 du chantier archivage, revu au chantier
// financier de la résiliation, 2026-11-14). Chaque phrase décrit ce que fait
// réellement BauxService.resilier() (apps/backend/src/baux/baux.service.ts),
// sans rien promettre de plus :
// - date de fin obligatoire (ResilierBailDto), jamais future ; statut
//   « resilie », définitif (activer() n'accepte qu'un brouillon,
//   UpdateBailDto n'a pas de statut) ;
// - mois de fin : échéance ajustée au prorata (montant et décomposition)
//   si elle est impayée ou partielle, créée si elle manque, laissée telle
//   quelle si elle est payée (recalculerEcheanceMoisFin,
//   calculerEcheanceMoisFinACreer, packages/core) ;
// - mois suivants : échéance archivée si elle n'a aucun versement actif,
//   gardée sinon, avec tout le reçu signalé comme trop-perçu
//   (deciderEcheanceApresFin) ; les mois précédents ne sont pas touchés ;
// - trop-perçu : renvoyé dans la réponse et affiché dans « Remboursements
//   en attente » (TableauDeBordService.getRemboursementsEnAttente), jamais
//   remboursé automatiquement ;
// - plus aucune échéance générée ensuite (le job ne traite que les baux
//   actifs ou en préavis) ;
// - l'appartement repasse vacant seulement s'il était loué.
export function texteResiliationBail({
  numeroAppartement,
  dateDebut,
  dateFin,
  preavis = null
}: {
  numeroAppartement: string;
  dateDebut: string;
  // Date de fin saisie à côté du bouton « Résilier le bail » (obligatoire :
  // le bouton reste désactivé tant qu'elle est vide).
  dateFin: string;
  // Préavis en cours (vrai préavis, décision 10) : la résiliation est
  // refusée après sa date de fin (BauxService.resilier()).
  preavis?: { auteur: "locataire" | "bailleur"; dateFin: string } | null;
}): TexteConfirmation {
  const phrases = [
    ...(preavis ? [phrasePreavisResiliation(preavis)] : []),
    `Le bail passera en statut résilié, avec une fin d'occupation au ${formaterDateCourteFr(dateFin)}.`,
    "Le loyer du mois de fin sera ramené au prorata des jours occupés : l'échéance est ajustée si elle n'est pas entièrement payée, ou créée si elle n'existe pas ; une échéance déjà payée n'est pas modifiée.",
    "Les échéances de loyer des mois suivants seront archivées si elles n'ont reçu aucun versement ; celles qui ont déjà reçu un versement sont gardées et la somme reçue est signalée comme trop-perçu.",
    "Un trop-perçu est signalé dans « Remboursements en attente », jamais remboursé automatiquement.",
    "Les échéances des mois précédents restent dues et plus aucune échéance de loyer ne sera générée.",
    "L'appartement repassera vacant s'il était loué.",
    "Cette action est définitive : un bail résilié ne peut pas être réactivé."
  ];
  return {
    titre: "Résilier le bail ?",
    objet: `Logement n° ${numeroAppartement}, bail du ${formaterDateCourteFr(dateDebut)}`,
    explication: phrases.join(" "),
    libelleConfirmer: "Résilier le bail",
    libelleEnCours: "Résiliation…",
    messageRepli: "Impossible de résilier le bail."
  };
}

// Bail en préavis : congé du locataire → résilier à la fin du préavis, une
// date antérieure ne se justifiant que par une relocation (le loyer reste
// dû jusqu'à la fin du préavis, art. 15 / 25-8) ; congé du bailleur →
// résilier au départ réel, au plus tard à la fin du préavis.
function phrasePreavisResiliation(preavis: { auteur: "locataire" | "bailleur"; dateFin: string }): string {
  const fin = formaterDateCourteFr(preavis.dateFin);
  return preavis.auteur === "locataire"
    ? `Bail en préavis (congé du locataire) : résiliez à la date de fin du préavis, le ${fin} ; une date antérieure ne se justifie que par une relocation du logement, le loyer restant dû jusqu'à la fin du préavis.`
    : `Bail en préavis (congé du bailleur) : résiliez à la date de départ réel du locataire, au plus tard le ${fin}.`;
}

// Résumé affiché après une résiliation réussie, d'après la réponse de
// BauxService.resilier() (echeancesArchivees, echeancesConservees,
// resteARembourserTotal : trop-perçu moins les remboursements déjà saisis,
// comme « Remboursements en attente »). null : rien à signaler au-delà du
// changement de statut.
export function texteResultatResiliation({
  echeancesArchivees,
  echeancesConservees,
  resteARembourser
}: {
  echeancesArchivees: number;
  echeancesConservees: number;
  resteARembourser: string;
}): string | null {
  const phrases: string[] = [];
  if (echeancesArchivees > 0) {
    phrases.push(
      echeancesArchivees === 1
        ? "1 échéance de loyer d'un mois après la date de fin, sans versement, a été archivée."
        : `${echeancesArchivees} échéances de loyer de mois après la date de fin, sans versement, ont été archivées.`
    );
  }
  if (echeancesConservees > 0) {
    phrases.push(
      echeancesConservees === 1
        ? "1 échéance d'un mois après la date de fin avait déjà reçu un versement : elle est gardée."
        : `${echeancesConservees} échéances de mois après la date de fin avaient déjà reçu un versement : elles sont gardées.`
    );
  }
  if (montantEnCentimes(resteARembourser) > 0) {
    phrases.push(
      `Trop-perçu à rembourser au locataire : ${resteARembourser.replace(".", ",")} €, visible dans « Remboursements en attente » tant qu'aucun remboursement ne le couvre.`
    );
  }
  return phrases.length > 0 ? phrases.join(" ") : null;
}

// Commit 4+5 du chantier archivage : autres archivages. Chaque phrase
// renvoie à un comportement vérifié dans le code (tmp/reponse.md du
// 2026-11-13) ; aucune cascade n'existe pour la SCI ni pour le bien.

// SCI : masquée de la liste Patrimoine (ScisListView) et de l'écran
// Fiscalité, qui ne retient que les SCI « active » (FiscaliteView). Ni ses
// biens, ni ses appartements, ni ses baux ne sont archivés (ScisService
// .archive() n'écrit que la SCI).
export function texteArchivageSci(sci: Pick<Sci, "nom">): TexteConfirmation {
  return {
    titre: "Archiver la SCI ?",
    explication: `${sci.nom} sera masquée du patrimoine (visible avec « Afficher les archivés ») et n'apparaîtra plus dans l'écran Fiscalité. Elle ne peut être archivée qu'une fois tous ses biens archivés, sans bail actif ou en préavis. ${PHRASE_ARCHIVAGE_REVERSIBLE}`,
    libelleConfirmer: "Archiver la SCI",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver cette SCI."
  };
}

// Propriétaire en nom propre (C6, décision 26) : refusé tant qu'un bien non
// archivé lui est rattaché (409 affiché dans la modale).
export function texteArchivageProprietaire(proprietaire: Pick<Proprietaire, "prenom" | "nom">): TexteConfirmation {
  return {
    titre: "Archiver le propriétaire ?",
    explication: `${nomCompletProprietaire(proprietaire)} sera masqué du patrimoine (visible avec « Afficher les archivés ») et ne sera plus proposé à la création d'un bien. Il ne peut être archivé qu'une fois tous ses biens archivés. ${PHRASE_ARCHIVAGE_REVERSIBLE}`,
    libelleConfirmer: "Archiver le propriétaire",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver ce propriétaire."
  };
}

// Bien : masqué des listes, seulement sans appartement non archivé ni bail
// actif ou en préavis (décision 5, sinon 409 affiché dans la modale).
// Aucune cascade (BienService.archive() n'écrit
// que le bien).
// - Bien d'une SCI : dans l'annexe 1, ses propres loyers et dépenses
//   restent comptés ; il ne reçoit plus de part des dépenses communes de
//   la SCI (FiscaliteService, biensActifsPourProrata).
// - Bien en nom propre : il n'est plus proposé dans l'écran Fiscalité
//   (FiscaliteView ne retient que les biens en nom propre « actif »).
export function texteArchivageBien(bien: Pick<Bien, "nom" | "adresse" | "proprietaireType">): TexteConfirmation {
  const fiscalite =
    bien.proprietaireType === "personne_physique"
      ? "Il ne sera plus proposé dans l'écran Fiscalité (déclaration 2044)."
      : "Dans la déclaration fiscale de la SCI, ses propres loyers et dépenses restent comptés, mais il ne reçoit plus de part des dépenses communes de la SCI.";
  return {
    titre: "Archiver le bien ?",
    explication: `${libelleBien(bien)} sera masqué de la liste (visible avec « Afficher les archivés »). ${fiscalite} Il ne peut être archivé qu'une fois tous ses appartements archivés, sans bail actif ou en préavis. ${PHRASE_ARCHIVAGE_REVERSIBLE}`,
    libelleConfirmer: "Archiver le bien",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver ce bien."
  };
}

const LIBELLES_TYPE_PAIEMENT: Record<PaiementType, string> = {
  loyer: "loyer",
  charges: "charges",
  depot_garantie: "dépôt de garantie"
};

// Paiement : PaiementsService.archive() archive aussi, dans la même
// transaction, tous ses versements actifs. Pour un loyer, ces versements
// sortent des revenus locatifs (TableauDeBordService.getRevenusLocatifs,
// repris par la fiscalité). `nbVersementsActifs` : null tant qu'il n'est
// pas connu (lecture en cours ou en échec) — phrase sans nombre.
export function texteArchivagePaiement(
  paiement: Pick<Paiement, "montant" | "dateEcheance" | "type">,
  nbVersementsActifs: number | null
): TexteConfirmation {
  const designation = `Le paiement de ${paiement.montant} € (${LIBELLES_TYPE_PAIEMENT[paiement.type]}, échéance du ${formaterDateCourteFr(paiement.dateEcheance)})`;
  const phrases: string[] = [];
  if (nbVersementsActifs === null) {
    phrases.push(`${designation} et ses versements éventuels seront archivés.`);
  } else if (nbVersementsActifs === 0) {
    phrases.push(`${designation} sera archivé ; aucun versement n'y est enregistré.`);
  } else {
    phrases.push(
      nbVersementsActifs === 1
        ? `${designation} et son versement seront archivés.`
        : `${designation} et ses ${nbVersementsActifs} versements seront archivés.`
    );
  }
  if (paiement.type === "loyer" && nbVersementsActifs !== 0) {
    phrases.push("Les sommes versées ne compteront plus dans les revenus locatifs (tableau de bord, fiscalité).");
  }
  phrases.push(
    nbVersementsActifs === 0
      ? "Il reste visible avec « Afficher les archivés »."
      : "Ils restent visibles avec « Afficher les archivés ».",
    PHRASE_ARCHIVAGE_IRREVERSIBLE
  );
  return {
    titre: "Archiver ce paiement ?",
    explication: phrases.join(" "),
    libelleConfirmer: "Archiver le paiement",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver ce paiement."
  };
}

// Versement : VersementsService.annuler() l'archive puis recalcule le
// statut du paiement depuis ses versements restants. Pour un loyer, il
// sort aussi des revenus locatifs.
export function texteAnnulationVersement(
  versement: Pick<Versement, "montant" | "dateVersement">,
  typePaiement: PaiementType
): TexteConfirmation {
  const revenus = typePaiement === "loyer" ? " ni dans les revenus locatifs" : "";
  return {
    titre: "Annuler ce versement ?",
    explication: `Le versement de ${versement.montant} € du ${formaterDateCourteFr(versement.dateVersement)} ne comptera plus dans les sommes reçues${revenus}, et le statut du paiement sera recalculé. Il reste affiché, grisé, sous le paiement. Cette annulation ne peut pas être défaite depuis l'application.`,
    libelleConfirmer: "Annuler le versement",
    libelleEnCours: "Annulation…",
    messageRepli: "Impossible d'annuler ce versement."
  };
}

// Bail en brouillon (commit 5 des petites suites, décision 6) :
// BauxService.archive() n'écrit que le bail (statut « archive ») — aucune
// cascade sur ses rattachements locataires, garants, documents ni son état
// des lieux. Il reste listé dans l'historique des baux (HistoriqueBauxTab,
// avec les archivés). Un bail ne se désarchive jamais (décision 7).
export function texteArchivageBailBrouillon(bail: Pick<Bail, "dateDebut">, numeroAppartement: string): TexteConfirmation {
  return {
    titre: "Archiver ce bail en brouillon ?",
    explication: `Le bail en brouillon de l'appartement ${numeroAppartement} (début prévu le ${formaterDateCourteFr(bail.dateDebut)}) ne sera plus le bail en cours de l'appartement, qui pourra recevoir un nouveau bail ; il reste visible dans « Historique des baux » avec « Afficher les archivés ». Les locataires et garants rattachés, ses documents et son état des lieux ne sont pas archivés. ${PHRASE_ARCHIVAGE_IRREVERSIBLE}`,
    libelleConfirmer: "Archiver le brouillon",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver ce bail."
  };
}

// Remboursement (commit 5 des petites suites, décision 6). Archivé, il ne
// compte plus nulle part ; l'effet visible dépend du cas (revue
// financial-logic-reviewer du commit 5) :
// - sans échéance liée (paiementId nul) : aucun calcul de reste n'en
//   dépend ;
// - trop-perçu : calculerResteARembourser a un plancher à 0, et le plafond
//   de création porte sur le reçu de l'échéance, pas sur le trop-perçu —
//   le reste remonte donc AU PLUS du montant ; la ligne peut revenir dans
//   « Remboursements en attente » ;
// - dépôt de garantie : la section du bail calcule reçu − remboursés, le
//   reste remonte exactement du montant ; une retenue (montant remboursé
//   inférieur au montant d'origine) et son motif disparaissent de
//   l'affichage, y compris une retenue totale à 0 €.
// La pièce justificative reste en stockage, plus listée. Un remboursement
// ne se désarchive jamais (décision 7).
export function texteArchivageRemboursement(
  remboursement: Pick<
    Remboursement,
    "type" | "montantOrigine" | "montantRembourse" | "dateRemboursement" | "paiementId" | "pieceJustificativeNomFichier"
  >
): TexteConfirmation {
  const date = formaterDateCourteFr(remboursement.dateRemboursement);
  const centimesRembourses = montantEnCentimes(remboursement.montantRembourse);
  const centimesRetenue = montantEnCentimes(remboursement.montantOrigine) - centimesRembourses;
  const phrases: string[] = [];

  if (remboursement.type === "depot_garantie" && centimesRembourses === 0) {
    phrases.push(
      `La retenue totale de ${remboursement.montantOrigine} € sur le dépôt de garantie, saisie le ${date}, et son motif n'apparaîtront plus.`
    );
  } else {
    const nature = remboursement.type === "trop_percu" ? "trop-perçu" : "dépôt de garantie";
    phrases.push(
      `Le remboursement de ${nature} de ${remboursement.montantRembourse} € du ${date} ne comptera plus comme remboursé.`
    );
    if (remboursement.paiementId === null) {
      phrases.push("Il n'est rattaché à aucune échéance : aucun reste à rembourser n'en dépend.");
    } else if (remboursement.type === "trop_percu") {
      phrases.push(
        `Le reste à rembourser au locataire remonte au plus de ${remboursement.montantRembourse} €, et le trop-perçu peut réapparaître dans « Remboursements en attente » du tableau de bord.`
      );
    } else {
      phrases.push(`Le reste à rembourser du dépôt de garantie remonte de ${remboursement.montantRembourse} €.`);
      if (centimesRetenue > 0) {
        phrases.push(`La retenue de ${centimesVersMontant(centimesRetenue)} € et son motif n'apparaîtront plus.`);
      }
    }
  }
  if (remboursement.pieceJustificativeNomFichier) {
    phrases.push("Le justificatif est conservé mais n'est plus affiché.");
  }
  phrases.push(PHRASE_ARCHIVAGE_IRREVERSIBLE);
  return {
    titre: "Archiver ce remboursement ?",
    explication: phrases.join(" "),
    libelleConfirmer: "Archiver le remboursement",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver ce remboursement."
  };
}

// Événement : masqué du calendrier (liste et mois) et retiré du flux
// d'abonnement ICS (EvenementsCalendrierService.findAllPourOrganisation).
export function texteArchivageEvenement(evenement: Pick<EvenementCalendrier, "titre">): TexteConfirmation {
  return {
    titre: "Archiver l'événement ?",
    explication: `« ${evenement.titre} » sera masqué du calendrier (visible avec « Afficher les archivés ») et retiré du calendrier abonné. ${PHRASE_ARCHIVAGE_REVERSIBLE}`,
    libelleConfirmer: "Archiver l'événement",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver cet événement."
  };
}

// Candidat et contact professionnel : masqués de leur liste et des
// destinataires proposés par la messagerie (ContactsService
// .findAllUnifie exclut les archivés).
export function texteArchivageCandidat(candidat: Pick<Candidat, "prenom" | "nom">): TexteConfirmation {
  const nom = candidat.prenom ? `${candidat.prenom} ${candidat.nom}` : candidat.nom;
  return {
    titre: "Archiver ce candidat ?",
    explication: `${nom} sera masqué de la liste des candidats (visible avec « Afficher les archivés ») et ne sera plus proposé comme destinataire dans la messagerie. ${PHRASE_ARCHIVAGE_REVERSIBLE}`,
    libelleConfirmer: "Archiver le candidat",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver ce candidat."
  };
}

export function texteArchivageContact(contact: Pick<Contact, "nom">): TexteConfirmation {
  return {
    titre: "Archiver ce contact ?",
    explication: `${contact.nom} sera masqué du carnet de contacts (visible avec « Afficher les archivés ») et ne sera plus proposé comme destinataire dans la messagerie. ${PHRASE_ARCHIVAGE_REVERSIBLE}`,
    libelleConfirmer: "Archiver le contact",
    libelleEnCours: "Archivage…",
    messageRepli: "Impossible d'archiver ce contact."
  };
}

// Règle de catégorisation : les règles archivées ne sont plus lues à
// l'import (RegleCategorisationService.findAllActives).
export function texteRetraitRegle(regle: Pick<RegleCategorisation, "motCle">): TexteConfirmation {
  return {
    titre: "Retirer la règle ?",
    explication: `Le mot-clé « ${regle.motCle} » ne présélectionnera plus de catégorie à l'import CSV. ${PHRASE_ARCHIVAGE_IRREVERSIBLE}`,
    libelleConfirmer: "Retirer la règle",
    libelleEnCours: "Retrait…",
    messageRepli: "Impossible de retirer cette règle."
  };
}

// --- Désarchivage (commit 10 des petites suites, décisions de Jimmy du
// 2026-11-29). Chaque phrase décrit ce que fait le service backend
// (desarchiver()) : archived_at vidé, statut rétabli (SCI active, bien
// actif, appartement vacant, locataire ancien ou actif, autres inchangés),
// jamais de cascade, refus (409, message du serveur affiché) si le parent
// est archivé.

function texteDesarchivage(titre: string, explication: string, libelleConfirmer: string, messageRepli: string): TexteConfirmation {
  return { titre, explication, libelleConfirmer, libelleEnCours: "Désarchivage…", messageRepli };
}

export function texteDesarchivageSci(sci: Pick<Sci, "nom">): TexteConfirmation {
  return texteDesarchivage(
    "Désarchiver la SCI ?",
    `${sci.nom} réapparaîtra dans le patrimoine et dans l'écran Fiscalité, au statut « active ». Ses biens archivés restent archivés : désarchivez-les un par un.`,
    "Désarchiver la SCI",
    "Impossible de désarchiver cette SCI."
  );
}

export function texteDesarchivageProprietaire(proprietaire: Pick<Proprietaire, "prenom" | "nom">): TexteConfirmation {
  return texteDesarchivage(
    "Désarchiver le propriétaire ?",
    `${nomCompletProprietaire(proprietaire)} réapparaîtra dans le patrimoine et sera de nouveau proposé à la création d'un bien. Ses biens archivés restent archivés : désarchivez-les un par un.`,
    "Désarchiver le propriétaire",
    "Impossible de désarchiver ce propriétaire."
  );
}

export function texteDesarchivageBien(bien: Pick<Bien, "nom" | "adresse" | "proprietaireType">): TexteConfirmation {
  const fiscalite =
    bien.proprietaireType === "personne_physique"
      ? "Il sera de nouveau proposé dans l'écran Fiscalité (déclaration 2044)."
      : "Dans l'écran Fiscalité, il reçoit de nouveau une part des dépenses communes de la SCI, y compris pour les années passées, recalculées à chaque affichage : une déclaration déjà faite peut ne plus correspondre à l'écran.";
  const parent =
    bien.proprietaireType === "personne_physique"
      ? "Si son propriétaire est archivé, désarchivez-le d'abord."
      : "Si sa SCI est archivée, désarchivez-la d'abord.";
  return texteDesarchivage(
    "Désarchiver le bien ?",
    `${libelleBien(bien)} réapparaîtra dans la liste, au statut « actif ». ${fiscalite} ${parent} Ses appartements archivés restent archivés : désarchivez-les un par un.`,
    "Désarchiver le bien",
    "Impossible de désarchiver ce bien."
  );
}

export function texteDesarchivageAppartement(appartement: Pick<Appartement, "numero">): TexteConfirmation {
  return texteDesarchivage(
    `Désarchiver l'appartement n° ${appartement.numero} ?`,
    "L'appartement réapparaîtra dans la liste, au statut « vacant » (modifiable ensuite), et comptera de nouveau dans le tableau de bord, dans l'écran Fiscalité (y compris pour les années passées, recalculées à chaque affichage : une déclaration déjà faite peut ne plus correspondre à l'écran) et dans les répartitions de charges à venir. Si son bien est archivé, désarchivez-le d'abord. Impossible s'il a un bail actif ou en préavis : résiliez d'abord ce bail. Ses équipements, candidats, sinistres et événements archivés restent archivés.",
    "Désarchiver l'appartement",
    "Impossible de désarchiver cet appartement."
  );
}

export function texteDesarchivageEquipement(equipement: Pick<Equipement, "type">): TexteConfirmation {
  return texteDesarchivage(
    "Désarchiver l'équipement ?",
    `${LIBELLES_EQUIPEMENT[equipement.type]} réapparaîtra dans la liste des équipements, et son alerte d'entretien pourra revenir au prochain passage des alertes. Si l'appartement est archivé, désarchivez-le d'abord.`,
    "Désarchiver l'équipement",
    "Impossible de désarchiver cet équipement."
  );
}

export function texteDesarchivageCandidat(candidat: Pick<Candidat, "prenom" | "nom">): TexteConfirmation {
  const nom = candidat.prenom ? `${candidat.prenom} ${candidat.nom}` : candidat.nom;
  return texteDesarchivage(
    "Désarchiver ce candidat ?",
    `${nom} réapparaîtra dans la liste des candidats, avec son statut inchangé, et sera de nouveau proposé comme destinataire dans la messagerie. Si l'appartement visé est archivé, désarchivez-le d'abord.`,
    "Désarchiver le candidat",
    "Impossible de désarchiver ce candidat."
  );
}

export function texteDesarchivageSinistre(sinistre: Pick<Sinistre, "type" | "statut">): TexteConfirmation {
  const type = SINISTRE_TYPE_LABELS[sinistre.type].toLowerCase();
  const statut = SINISTRE_STATUT_LABELS[sinistre.statut].toLowerCase();
  return texteDesarchivage(
    "Désarchiver ce sinistre ?",
    `Le sinistre (${type}, statut ${statut}) réapparaîtra dans la liste, avec son statut inchangé, et son alerte de suivi pourra revenir au prochain passage des alertes. Si son bien ou son appartement est archivé, désarchivez-le d'abord.`,
    "Désarchiver le sinistre",
    "Impossible de désarchiver ce sinistre."
  );
}

export function texteDesarchivageEvenement(evenement: Pick<EvenementCalendrier, "titre">): TexteConfirmation {
  return texteDesarchivage(
    "Désarchiver l'événement ?",
    `« ${evenement.titre} » réapparaîtra dans le calendrier et dans le calendrier abonné. Si son bien ou son appartement est archivé, désarchivez-le d'abord.`,
    "Désarchiver l'événement",
    "Impossible de désarchiver cet événement."
  );
}

export function texteDesarchivageLocataire(locataire: Pick<Locataire, "prenom" | "nom">): TexteConfirmation {
  return texteDesarchivage(
    "Désarchiver ce locataire ?",
    `${locataire.prenom} ${locataire.nom} réapparaîtra dans la liste des locataires, au statut « actif » s'il est encore rattaché à un bail actif ou en préavis, sinon « ancien » s'il a déjà été rattaché à un bail, sinon « actif ».`,
    "Désarchiver le locataire",
    "Impossible de désarchiver ce locataire."
  );
}

export function texteDesarchivageContact(contact: Pick<Contact, "nom">): TexteConfirmation {
  return texteDesarchivage(
    "Désarchiver ce contact ?",
    `${contact.nom} réapparaîtra dans le carnet de contacts et sera de nouveau proposé comme destinataire dans la messagerie.`,
    "Désarchiver le contact",
    "Impossible de désarchiver ce contact."
  );
}
