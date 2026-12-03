import { describe, expect, it } from "vitest";
import { libelleChoixReparationPreavis, texteEncadreReparationPreavis, texteReparationPreavis } from "./textes-preavis";

// Réparation des préavis incohérents, fiche du bail (commit 9 des petites
// suites, décisions de Jimmy du 2026-11-29). Chaque confirmation décrit ce
// que fait PreavisService.reparer.

const RECALAGE_FIN =
  "Les échéances de loyer déjà créées sont recalées : celle du mois de fin est ramenée au prorata si elle n'est pas entièrement payée (sinon, la somme reçue en trop est signalée) ; celles des mois suivants sont archivées si elles n'ont reçu aucun versement, gardées sinon avec la somme reçue signalée comme trop-perçu.";
const RECALAGE_RECUL =
  "Les mois redevenus dus sont remis à leur montant plein, même déjà payés (ils repassent alors en paiement partiel), et les mois manquants jusqu'au mois en cours sont créés, ainsi que les mois à venir redevenus dus (pour un recul, jusqu'au nouveau mois de fin, celui-ci au prorata) dont l'échéance avait été archivée depuis la déclaration du préavis et qui n'en ont plus aucune active (une échéance archivée n'est jamais restaurée : une nouvelle est créée). L'action est refusée si un trop-perçu de ces mois a déjà été remboursé.";
// Réparation 1a (préavis manquant, sans ligne active), décision D2 (i) du
// 2026-12-03 : aucun préavis en cours, aucun mois à venir recréé.
const RECALAGE_RECUL_PREAVIS_MANQUANT =
  "Les mois redevenus dus sont remis à leur montant plein, même déjà payés (ils repassent alors en paiement partiel), et les mois manquants jusqu'au mois en cours sont créés ; aucun mois à venir n'est recréé, même si son échéance a été archivée (aucun préavis n'est en cours). L'action est refusée si un trop-perçu de ces mois a déjà été remboursé.";
// Décision de Jimmy du 2026-11-29 soir (Q2).
const MOIS_SAUTES =
  "La date de fin du bail étant vide, aucun loyer n'a été généré depuis la dernière échéance non archivée : les mois manquants (12 au plus) sont créés jusqu'au mois de fin ou jusqu'au mois en cours ; un mois dont l'échéance est archivée est sauté.";
const AUCUNE_CREEE = "Aucune échéance de loyer ne sera créée.";
const JOURNAL = "La réparation est tracée dans le journal.";
const FEVRIER_MARS = [
  { dateEcheance: "2027-02-05", montant: "550.00" },
  { dateEcheance: "2027-03-05", montant: "550.00" }
];
const LISTE_FEVRIER_MARS =
  "Échéances de loyer qui seront créées : février 2027 (550,00 €), mars 2027 (550,00 €). Elles seront créées impayées : rapprochez les paiements déjà reçus pour ces mois.";

describe("encadré de la fiche du bail, par forme", () => {
  it("forme 1 : enregistrer le préavis manquant, date du bail proposée", () => {
    expect(
      texteEncadreReparationPreavis({
        motif: "preavis_incoherent",
        forme: "sans_preavis_actif",
        statut: "preavis",
        dateFinBail: "2027-04-15",
        dateFinPreavis: null
      })
    ).toBe(
      "Préavis incohérent : le bail est en préavis mais aucun préavis n'est enregistré. Réparez-le en enregistrant le préavis manquant (date de fin proposée : celle du bail, le 15/04/2027)."
    );
    expect(
      texteEncadreReparationPreavis({
        motif: "preavis_incoherent",
        forme: "sans_preavis_actif",
        statut: "preavis",
        dateFinBail: null,
        dateFinPreavis: null
      })
    ).toBe("Préavis incohérent : le bail est en préavis mais aucun préavis n'est enregistré. Réparez-le en enregistrant le préavis manquant.");
  });

  it("forme 2 : deux dates, ou date du bail vide", () => {
    expect(
      texteEncadreReparationPreavis({
        motif: "preavis_incoherent",
        forme: "date_fin_divergente",
        statut: "preavis",
        dateFinBail: "2027-05-31",
        dateFinPreavis: "2027-04-15"
      })
    ).toBe(
      "Préavis incohérent : la date de fin du bail (31/05/2027) ne correspond pas à celle du préavis (15/04/2027). Réparez-le en retenant la bonne date."
    );
    expect(
      texteEncadreReparationPreavis({
        motif: "preavis_incoherent",
        forme: "date_fin_divergente",
        statut: "preavis",
        dateFinBail: null,
        dateFinPreavis: "2027-04-15"
      })
    ).toBe(
      "Préavis incohérent : la date de fin du bail n'est pas renseignée, celle du préavis est le 15/04/2027. Réparez-le en retenant la date du préavis."
    );
  });

  it("forme 3 : clore le préavis resté ouvert", () => {
    expect(
      texteEncadreReparationPreavis({
        motif: "preavis_incoherent",
        forme: "preavis_actif_hors_preavis",
        statut: "resilie",
        dateFinBail: "2027-04-15",
        dateFinPreavis: "2027-04-15"
      })
    ).toBe(
      "Préavis incohérent : un préavis (fin le 15/04/2027) est resté ouvert alors que le bail est au statut « Résilié ». Réparez-le en le clôturant ; le bail ne change pas."
    );
  });

  it("libellés des deux choix de la forme 2", () => {
    const dates = { dateFinBail: "2027-05-31", dateFinPreavis: "2027-04-15" };
    expect(libelleChoixReparationPreavis("date_du_preavis", dates)).toBe(
      "La date du préavis est la bonne (15/04/2027) : la date de fin du bail sera alignée dessus"
    );
    expect(libelleChoixReparationPreavis("date_du_bail", dates)).toBe(
      "La date du bail est la bonne (31/05/2027) : le préavis sera corrigé à cette date"
    );
  });
});

describe("confirmation de la réparation", () => {
  it("titre, objet et boutons communs", () => {
    const texte = texteReparationPreavis({
      numeroAppartement: "A1",
      choix: "clore_preavis",
      dateFinPreavis: "2027-04-15",
      motifFin: "annule",
      bailActif: false,
      echeancesACreer: []
    });
    expect(texte).toMatchObject({
      titre: "Réparer le préavis ?",
      objet: "Logement n° A1",
      libelleConfirmer: "Réparer le préavis",
      libelleEnCours: "Réparation…",
      messageRepli: "Impossible de réparer le préavis."
    });
  });

  it("forme 1 : préavis enregistré, date du bail alignée, échéances selon le sens", () => {
    const recul = texteReparationPreavis({
      numeroAppartement: "A1",
      choix: "enregistrer_preavis_manquant",
      dateFinBail: "2027-04-15",
      auteur: "locataire",
      dateFin: "2027-04-30",
      echeancesACreer: []
    });
    expect(recul.explication).toBe(
      [
        "Le préavis manquant (congé du locataire) sera enregistré, avec une fin au 30/04/2027.",
        "La date de fin du bail passera du 15/04/2027 au 30/04/2027.",
        RECALAGE_RECUL_PREAVIS_MANQUANT,
        AUCUNE_CREEE,
        JOURNAL
      ].join(" ")
    );
    const meme = texteReparationPreavis({
      numeroAppartement: "A1",
      choix: "enregistrer_preavis_manquant",
      dateFinBail: "2027-04-15",
      auteur: "bailleur",
      dateFin: "2027-04-15",
      echeancesACreer: []
    });
    expect(meme.explication).toBe(
      [
        "Le préavis manquant (congé du bailleur) sera enregistré, avec une fin au 15/04/2027.",
        "La date de fin du bail reste le 15/04/2027.",
        "Les échéances de loyer sont vérifiées par rapport à cette date (normalement, aucune ne change).",
        AUCUNE_CREEE,
        JOURNAL
      ].join(" ")
    );
    const vide = texteReparationPreavis({
      numeroAppartement: "A1",
      choix: "enregistrer_preavis_manquant",
      dateFinBail: null,
      auteur: "locataire",
      dateFin: "2027-04-15",
      echeancesACreer: FEVRIER_MARS
    });
    expect(vide.explication).toBe(
      [
        "Le préavis manquant (congé du locataire) sera enregistré, avec une fin au 15/04/2027.",
        "La date de fin du bail, non renseignée, deviendra le 15/04/2027.",
        MOIS_SAUTES,
        RECALAGE_FIN,
        LISTE_FEVRIER_MARS,
        JOURNAL
      ].join(" ")
    );
  });

  it("forme 2, date du préavis : date du bail alignée (avancée), préavis inchangé", () => {
    expect(
      texteReparationPreavis({
        numeroAppartement: "A1",
        choix: "date_du_preavis",
        dateFinBail: "2027-05-31",
        dateFinPreavis: "2027-04-15",
        echeancesACreer: []
      }).explication
    ).toBe(
      [
        "Le préavis enregistré ne change pas.",
        "La date de fin du bail passera du 31/05/2027 au 15/04/2027.",
        RECALAGE_FIN,
        AUCUNE_CREEE,
        JOURNAL
      ].join(" ")
    );
  });

  it("forme 2, date du bail : préavis corrigé à cette date, bail inchangé", () => {
    expect(
      texteReparationPreavis({
        numeroAppartement: "A1",
        choix: "date_du_bail",
        dateFinBail: "2027-04-30",
        dateFinPreavis: "2027-04-15",
        echeancesACreer: [{ dateEcheance: "2027-05-05", montant: "1250.50" }]
      }).explication
    ).toBe(
      [
        "Le préavis sera corrigé : sa date de fin passera du 15/04/2027 au 30/04/2027, celle du bail ; l'ancienne version reste dans l'historique.",
        "La date de fin du bail ne change pas.",
        RECALAGE_RECUL,
        "Échéances de loyer qui seront créées : mai 2027 (1 250,50 €). Elles seront créées impayées : rapprochez les paiements déjà reçus pour ces mois.",
        JOURNAL
      ].join(" ")
    );
  });

  it("forme 2, date du préavis, date du bail vide : mois sautés listés avec l'avertissement", () => {
    expect(
      texteReparationPreavis({
        numeroAppartement: "A1",
        choix: "date_du_preavis",
        dateFinBail: null,
        dateFinPreavis: "2027-04-15",
        echeancesACreer: FEVRIER_MARS
      }).explication
    ).toBe(
      [
        "Le préavis enregistré ne change pas.",
        "La date de fin du bail, non renseignée, deviendra le 15/04/2027.",
        MOIS_SAUTES,
        RECALAGE_FIN,
        LISTE_FEVRIER_MARS,
        JOURNAL
      ].join(" ")
    );
  });

  // Décision de Jimmy du 2026-11-29 soir (Q1).
  it("forme 3, bail actif : préavis annulé, échéances recalées comme une annulation, mois créés listés", () => {
    expect(
      texteReparationPreavis({
        numeroAppartement: "A1",
        choix: "clore_preavis",
        dateFinPreavis: "2027-04-15",
        motifFin: "annule",
        bailActif: true,
        echeancesACreer: [
          { dateEcheance: "2027-05-05", montant: "550.00" },
          { dateEcheance: "2027-06-05", montant: "550.00" }
        ]
      }).explication
    ).toBe(
      [
        "Le préavis resté ouvert (fin le 15/04/2027) sera clos (« annulé ») et restera dans l'historique.",
        "Le bail ne change pas ; ses échéances de loyer sont recalées comme pour une annulation du préavis : les mois redevenus dus sont remis à leur montant plein, même déjà payés (ils repassent alors en paiement partiel), et les mois manquants jusqu'au mois en cours sont créés, y compris ceux dont l'échéance avait été archivée, de même que les mois à venir dont l'échéance avait été archivée depuis la déclaration du préavis et qui n'en ont plus aucune active. L'action est refusée si un trop-perçu de ces mois a déjà été remboursé.",
        "Échéances de loyer qui seront créées : mai 2027 (550,00 €), juin 2027 (550,00 €). Elles seront créées impayées : rapprochez les paiements déjà reçus pour ces mois.",
        JOURNAL
      ].join(" ")
    );
    expect(
      texteReparationPreavis({
        numeroAppartement: "A1",
        choix: "clore_preavis",
        dateFinPreavis: "2027-04-15",
        motifFin: "annule",
        bailActif: true,
        echeancesACreer: []
      }).explication
    ).toContain(`déjà été remboursé. ${AUCUNE_CREEE} ${JOURNAL}`);
  });

  it("date du bail vide sans mois à créer : pas de phrase sur les mois sautés", () => {
    expect(
      texteReparationPreavis({
        numeroAppartement: "A1",
        choix: "date_du_preavis",
        dateFinBail: null,
        dateFinPreavis: "2027-04-15",
        echeancesACreer: []
      }).explication
    ).toBe(
      [
        "Le préavis enregistré ne change pas.",
        "La date de fin du bail, non renseignée, deviendra le 15/04/2027.",
        RECALAGE_FIN,
        AUCUNE_CREEE,
        JOURNAL
      ].join(" ")
    );
  });

  it("forme 3 : préavis clos avec son motif, bail et échéances inchangés (bail résilié, archivé, brouillon)", () => {
    expect(
      texteReparationPreavis({
        numeroAppartement: "A1",
        choix: "clore_preavis",
        dateFinPreavis: "2027-04-15",
        motifFin: "resilie",
        bailActif: false,
        echeancesACreer: []
      }).explication
    ).toBe(
      [
        "Le préavis resté ouvert (fin le 15/04/2027) sera clos (« clos par la résiliation ») et restera dans l'historique.",
        "Le bail et ses échéances de loyer ne changent pas.",
        JOURNAL
      ].join(" ")
    );
    expect(
      texteReparationPreavis({
        numeroAppartement: "A1",
        choix: "clore_preavis",
        dateFinPreavis: "2027-04-15",
        motifFin: "annule",
        bailActif: false,
        echeancesACreer: []
      }).explication
    ).toContain("sera clos (« annulé »)");
  });
});
