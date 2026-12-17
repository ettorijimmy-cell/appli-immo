import { describe, expect, it } from "vitest";
import {
  PHRASE_ARCHIVAGE_IRREVERSIBLE,
  PHRASE_ARCHIVAGE_REVERSIBLE,
  texteArchivageAppartement,
  texteArchivageBailBrouillon,
  texteArchivageBien,
  texteArchivageCandidat,
  texteArchivageContact,
  texteArchivageDocument,
  texteArchivageEquipement,
  texteArchivageEvenement,
  texteArchivageLocataire,
  texteArchivagePaiement,
  texteArchivageProprietaire,
  texteArchivageSci,
  texteArchivageSinistre,
  texteDesarchivageAppartement,
  texteDesarchivageBien,
  texteDesarchivageCandidat,
  texteDesarchivageContact,
  texteDesarchivageEquipement,
  texteDesarchivageEvenement,
  texteDesarchivageLocataire,
  texteDesarchivageProprietaire,
  texteDesarchivageSci,
  texteDesarchivageSinistre
} from "./textes-confirmation";

// Commit 10 des petites suites (désarchivage, décisions de Jimmy du
// 2026-11-29 ; propriétaire ajouté avec C6) : 10 fiches se désarchivent ; leurs confirmations d'archivage
// ne disent plus « ne peut pas être annulé ». Bail, paiement, versement,
// remboursement, document, état des lieux et préavis : toujours
// irréversibles.

describe("confirmations d'archivage : réversibles pour les 10 fiches désarchivables", () => {
  it("la phrase dit comment annuler", () => {
    expect(PHRASE_ARCHIVAGE_REVERSIBLE).toBe("L'archivage pourra être annulé depuis la fiche archivée (« Désarchiver »).");
  });

  it.each([
    ["SCI", texteArchivageSci({ nom: "SCI Turgot" })],
    ["propriétaire", texteArchivageProprietaire({ prenom: null, nom: "Bernard Martin" })],
    ["bien", texteArchivageBien({ nom: "Immeuble", adresse: "1 rue", proprietaireType: "sci" })],
    ["appartement", texteArchivageAppartement({ numero: "3B" })],
    ["équipement", texteArchivageEquipement({ type: "chaudiere" })],
    ["candidat", texteArchivageCandidat({ prenom: "Léa", nom: "Roux" })],
    ["sinistre", texteArchivageSinistre({ type: "degat_eaux", statut: "declare" })],
    ["événement", texteArchivageEvenement({ titre: "Visite" })],
    ["locataire", texteArchivageLocataire({ prenom: "Ilan", nom: "Devos" })],
    ["contact", texteArchivageContact({ nom: "Plomberie Martin" })]
  ])("%s", (_nom, texte) => {
    expect(texte.explication.endsWith(` ${PHRASE_ARCHIVAGE_REVERSIBLE}`)).toBe(true);
    expect(texte.explication).not.toContain(PHRASE_ARCHIVAGE_IRREVERSIBLE);
  });

  it("bail brouillon, paiement, document : toujours irréversibles", () => {
    expect(texteArchivageBailBrouillon({ dateDebut: "2026-01-01" }, "3B").explication.endsWith(PHRASE_ARCHIVAGE_IRREVERSIBLE)).toBe(true);
    expect(
      texteArchivagePaiement({ type: "loyer", montant: "550.00", dateEcheance: "2026-10-05" }, 0).explication.endsWith(
        PHRASE_ARCHIVAGE_IRREVERSIBLE
      )
    ).toBe(true);
    expect(texteArchivageDocument({ nomFichier: "attestation.pdf", categorie: "assurance" }).explication).toContain(PHRASE_ARCHIVAGE_IRREVERSIBLE);
  });
});

describe("confirmations de désarchivage", () => {
  const communs = { libelleEnCours: "Désarchivage…" };

  it("SCI", () => {
    expect(texteDesarchivageSci({ nom: "SCI Turgot" })).toEqual({
      ...communs,
      titre: "Désarchiver la SCI ?",
      explication:
        "SCI Turgot réapparaîtra dans le patrimoine et dans l'écran Fiscalité, au statut « active ». Ses biens archivés restent archivés : désarchivez-les un par un.",
      libelleConfirmer: "Désarchiver la SCI",
      messageRepli: "Impossible de désarchiver cette SCI."
    });
  });

  it("bien", () => {
    expect(texteDesarchivageBien({ nom: null, adresse: "12 rue Turgot", proprietaireType: "sci" })).toEqual({
      ...communs,
      titre: "Désarchiver le bien ?",
      explication:
        "12 rue Turgot réapparaîtra dans la liste, au statut « actif ». Dans l'écran Fiscalité, il reçoit de nouveau une part des dépenses communes de la SCI, y compris pour les années passées, recalculées à chaque affichage : une déclaration déjà faite peut ne plus correspondre à l'écran. Si sa SCI est archivée, désarchivez-la d'abord. Ses appartements archivés restent archivés : désarchivez-les un par un.",
      libelleConfirmer: "Désarchiver le bien",
      messageRepli: "Impossible de désarchiver ce bien."
    });
    expect(texteDesarchivageBien({ nom: "Maison", adresse: "1 rue", proprietaireType: "personne_physique" }).explication).toBe(
      "Maison réapparaîtra dans la liste, au statut « actif ». Il sera de nouveau proposé dans l'écran Fiscalité (déclaration 2044). Si son propriétaire est archivé, désarchivez-le d'abord. Ses appartements archivés restent archivés : désarchivez-les un par un."
    );
  });

  it("propriétaire en nom propre", () => {
    expect(texteDesarchivageProprietaire({ prenom: "Bernard", nom: "Martin" })).toEqual({
      ...communs,
      titre: "Désarchiver le propriétaire ?",
      explication:
        "Bernard Martin réapparaîtra dans le patrimoine et sera de nouveau proposé à la création d'un bien. Ses biens archivés restent archivés : désarchivez-les un par un.",
      libelleConfirmer: "Désarchiver le propriétaire",
      messageRepli: "Impossible de désarchiver ce propriétaire."
    });
  });

  it("appartement", () => {
    expect(texteDesarchivageAppartement({ numero: "3B" })).toEqual({
      ...communs,
      titre: "Désarchiver l'appartement n° 3B ?",
      explication:
        "L'appartement réapparaîtra dans la liste, au statut « vacant » (modifiable ensuite), et comptera de nouveau dans le tableau de bord, dans l'écran Fiscalité (y compris pour les années passées, recalculées à chaque affichage : une déclaration déjà faite peut ne plus correspondre à l'écran) et dans les répartitions de charges à venir. Si son bien est archivé, désarchivez-le d'abord. Impossible s'il a un bail actif ou en préavis : résiliez d'abord ce bail. Ses équipements, candidats, sinistres et événements archivés restent archivés.",
      libelleConfirmer: "Désarchiver l'appartement",
      messageRepli: "Impossible de désarchiver cet appartement."
    });
  });

  it("équipement", () => {
    expect(texteDesarchivageEquipement({ type: "ballon_eau_chaude" })).toEqual({
      ...communs,
      titre: "Désarchiver l'équipement ?",
      explication:
        "Le ballon d'eau chaude réapparaîtra dans la liste des équipements, et son alerte d'entretien pourra revenir au prochain passage des alertes. Si l'appartement est archivé, désarchivez-le d'abord.",
      libelleConfirmer: "Désarchiver l'équipement",
      messageRepli: "Impossible de désarchiver cet équipement."
    });
  });

  it("candidat", () => {
    expect(texteDesarchivageCandidat({ prenom: "Léa", nom: "Roux" })).toEqual({
      ...communs,
      titre: "Désarchiver ce candidat ?",
      explication:
        "Léa Roux réapparaîtra dans la liste des candidats, avec son statut inchangé, et sera de nouveau proposé comme destinataire dans la messagerie. Si l'appartement visé est archivé, désarchivez-le d'abord.",
      libelleConfirmer: "Désarchiver le candidat",
      messageRepli: "Impossible de désarchiver ce candidat."
    });
    expect(texteDesarchivageCandidat({ prenom: null, nom: "Roux" }).explication).toMatch(/^Roux réapparaîtra/);
  });

  it("sinistre", () => {
    expect(texteDesarchivageSinistre({ type: "degat_eaux", statut: "clos" })).toEqual({
      ...communs,
      titre: "Désarchiver ce sinistre ?",
      explication:
        "Le sinistre (dégât des eaux, statut clos) réapparaîtra dans la liste, avec son statut inchangé, et son alerte de suivi pourra revenir au prochain passage des alertes. Si son bien ou son appartement est archivé, désarchivez-le d'abord.",
      libelleConfirmer: "Désarchiver le sinistre",
      messageRepli: "Impossible de désarchiver ce sinistre."
    });
  });

  it("événement", () => {
    expect(texteDesarchivageEvenement({ titre: "Visite chaudière" })).toEqual({
      ...communs,
      titre: "Désarchiver l'événement ?",
      explication:
        "« Visite chaudière » réapparaîtra dans le calendrier et dans le calendrier abonné. Si son bien ou son appartement est archivé, désarchivez-le d'abord.",
      libelleConfirmer: "Désarchiver l'événement",
      messageRepli: "Impossible de désarchiver cet événement."
    });
  });

  it("locataire", () => {
    expect(texteDesarchivageLocataire({ prenom: "Ilan", nom: "Devos" })).toEqual({
      ...communs,
      titre: "Désarchiver ce locataire ?",
      explication:
        "Ilan Devos réapparaîtra dans la liste des locataires, au statut « actif » s'il est encore rattaché à un bail actif ou en préavis, sinon « ancien » s'il a déjà été rattaché à un bail, sinon « actif ».",
      libelleConfirmer: "Désarchiver le locataire",
      messageRepli: "Impossible de désarchiver ce locataire."
    });
  });

  it("contact", () => {
    expect(texteDesarchivageContact({ nom: "Plomberie Martin" })).toEqual({
      ...communs,
      titre: "Désarchiver ce contact ?",
      explication:
        "Plomberie Martin réapparaîtra dans le carnet de contacts et sera de nouveau proposé comme destinataire dans la messagerie.",
      libelleConfirmer: "Désarchiver le contact",
      messageRepli: "Impossible de désarchiver ce contact."
    });
  });
});
