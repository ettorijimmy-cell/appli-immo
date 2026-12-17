import { describe, expect, it } from "vitest";
import {
  avertissementCourrierRevisionCorrige,
  dateConvenueRattachee,
  echeancesACorrigerApresCorrection,
  MESSAGE_DEPOT_VIDE_HORS_BROUILLON,
  MESSAGE_LOYER_VIDE_HORS_BROUILLON,
  MESSAGE_MODELE_COURRIER_ABSENT_CORRECTION,
  MESSAGE_TRIMESTRE_REFERENCE_ABSENT,
  messageCourrierDejaEnvoyeVerifierBoite,
  messageCourrierRevisionDejaEnvoye,
  messageCourrierRevisionMisAJour,
  messageEcheancesACorriger,
  messageTacheRevisionAnnulee,
  motifAnnulationRevisionHorsBriky,
  messageRefusDateEffetHorsBriky,
  messageRefusHorsBrikyAvantPremierAnniversaire,
  messageRefusLoyerAuDelaDuMaximum,
  messageRefusPeriodeDejaTraitee,
  motifRenseigne,
  traitementDeLaPeriode,
  type EcheanceLoyerEmise
} from "./corrections-loyer";

// Lot B4 (décisions de Jimmy du 2026-12-11 16 h 04).

function echeance(partiel: Partial<EcheanceLoyerEmise> & { id: string; dateEcheance: string }): EcheanceLoyerEmise {
  return { type: "loyer", archivee: false, loyerHorsChargesCentimes: 50000, ...partiel };
}

describe("echeancesACorrigerApresCorrection (décision 2)", () => {
  const base = {
    dateDebutBail: "2024-03-01",
    dateDerniereIndexation: "2025-03-01" as string | null,
    loyerCorrigeCentimes: 61200
  };

  it("liste les échéances de loyer depuis la dernière indexation dont le loyer diffère", () => {
    const resultat = echeancesACorrigerApresCorrection({
      ...base,
      echeances: [
        echeance({ id: "avant", dateEcheance: "2025-02-01", loyerHorsChargesCentimes: 50000 }),
        echeance({ id: "jour-indexation", dateEcheance: "2025-03-01", loyerHorsChargesCentimes: 51000 }),
        echeance({ id: "deja-bon", dateEcheance: "2025-04-01", loyerHorsChargesCentimes: 61200 }),
        echeance({ id: "a-corriger", dateEcheance: "2025-05-01", loyerHorsChargesCentimes: 51000 })
      ]
    });
    expect(resultat.map((e) => e.id)).toEqual(["jour-indexation", "a-corriger"]);
  });

  it("sans indexation, part du début du bail", () => {
    const resultat = echeancesACorrigerApresCorrection({
      ...base,
      dateDerniereIndexation: null,
      echeances: [
        echeance({ id: "premiere", dateEcheance: "2024-03-01", loyerHorsChargesCentimes: 50000 }),
        echeance({ id: "avant-debut", dateEcheance: "2024-02-01", loyerHorsChargesCentimes: 50000 })
      ]
    });
    expect(resultat.map((e) => e.id)).toEqual(["premiere"]);
  });

  it("ignore les échéances archivées et celles qui ne sont pas de loyer", () => {
    const resultat = echeancesACorrigerApresCorrection({
      ...base,
      echeances: [
        echeance({ id: "archivee", dateEcheance: "2025-05-01", archivee: true }),
        echeance({ id: "depot", dateEcheance: "2025-05-01", type: "depot_garantie" }),
        echeance({ id: "charges", dateEcheance: "2025-05-01", type: "charges" })
      ]
    });
    expect(resultat).toEqual([]);
  });

  it("garde une échéance sans loyer détaillé (montant modifié à la main) : impossible de vérifier", () => {
    const resultat = echeancesACorrigerApresCorrection({
      ...base,
      echeances: [echeance({ id: "sans-detail", dateEcheance: "2025-06-01", loyerHorsChargesCentimes: null })]
    });
    expect(resultat).toEqual([{ id: "sans-detail", dateEcheance: "2025-06-01", loyerHorsChargesCentimes: null }]);
  });

  it("trie par date d'échéance", () => {
    const resultat = echeancesACorrigerApresCorrection({
      ...base,
      echeances: [
        echeance({ id: "juin", dateEcheance: "2025-06-01" }),
        echeance({ id: "avril", dateEcheance: "2025-04-01" })
      ]
    });
    expect(resultat.map((e) => e.id)).toEqual(["avril", "juin"]);
  });
});

describe("messageEcheancesACorriger", () => {
  it("null quand il n'y a rien à corriger", () => {
    expect(messageEcheancesACorriger([], 61200)).toBeNull();
  });

  it("après une révision hors Briky : « loyer révisé » (décision 3 de 16 h 40)", () => {
    expect(
      messageEcheancesACorriger([{ id: "a", dateEcheance: "2026-07-05", loyerHorsChargesCentimes: 80000 }], 81240, "revise")
    ).toBe(
      "Pensez à corriger les échéances déjà émises dont le loyer diffère du loyer révisé (812,40 €) : échéance du 05/07/2026 (loyer 800,00 €). Aucune échéance n'a été modifiée ; les prochaines seront générées au loyer révisé."
    );
  });

  it("texte exact avec la liste", () => {
    expect(
      messageEcheancesACorriger(
        [
          { id: "a", dateEcheance: "2025-03-01", loyerHorsChargesCentimes: 51000 },
          { id: "b", dateEcheance: "2025-06-01", loyerHorsChargesCentimes: null }
        ],
        161200
      )
    ).toBe(
      "Pensez à corriger les échéances déjà émises dont le loyer diffère du loyer corrigé (1 612,00 €) : échéance du 01/03/2025 (loyer 510,00 €), échéance du 01/06/2025 (loyer non détaillé). Aucune échéance n'a été modifiée ; les prochaines seront générées au loyer corrigé."
    );
  });
});

describe("dateConvenueRattachee (période date convenue → limite)", () => {
  it("rattache une date d'effet à l'anniversaire qui la précède (inclus)", () => {
    expect(dateConvenueRattachee("2020-06-15", "2025-06-15")).toBe("2025-06-15");
    expect(dateConvenueRattachee("2020-06-15", "2026-06-14")).toBe("2025-06-15");
  });

  it("le jour de la limite appartient à la période suivante", () => {
    expect(dateConvenueRattachee("2020-06-15", "2026-06-15")).toBe("2026-06-15");
  });

  it("avant le premier anniversaire : aucune période", () => {
    expect(dateConvenueRattachee("2020-06-15", "2021-06-14")).toBeNull();
  });
});

describe("courrier envoyé puis transaction échouée (décision 20)", () => {
  it("date et heure de Paris de l'envoi, invitation à vérifier la boîte d'envoi", () => {
    expect(messageCourrierDejaEnvoyeVerifierBoite("2026-12-17T09:45:00.000Z")).toBe(
      "Courrier déjà envoyé le 17 décembre 2026 à 10:45 : vérifiez votre boîte d'envoi avant de le marquer fait."
    );
  });
});

describe("tâche annulée par une révision hors Briky (décision 6, R3)", () => {
  it("motif gardé dans la tâche et message de la réponse", () => {
    expect(motifAnnulationRevisionHorsBriky("2025-09-01", "2026-12-17")).toBe(
      "Révision enregistrée hors Briky le 17/12/2026 (effet au 01/09/2025) : tâche annulée automatiquement."
    );
    expect(messageTacheRevisionAnnulee("2025-06-15")).toBe(
      "La tâche de révision du 15/06/2025 a été annulée : cette révision est maintenant enregistrée."
    );
  });
});

describe("messageRefusDateEffetHorsBriky (décision 4)", () => {
  it("accepte du début du bail à aujourd'hui inclus", () => {
    expect(messageRefusDateEffetHorsBriky("2020-06-15", "2020-06-15", "2026-12-11")).toBeNull();
    expect(messageRefusDateEffetHorsBriky("2020-06-15", "2026-12-11", "2026-12-11")).toBeNull();
  });

  it("refuse avant le début du bail", () => {
    expect(messageRefusDateEffetHorsBriky("2020-06-15", "2020-06-14", "2026-12-11")).toBe(
      "La date d'effet de la révision ne peut pas être antérieure à la date de début du bail (15/06/2020)."
    );
  });

  it("refuse dans le futur", () => {
    expect(messageRefusDateEffetHorsBriky("2020-06-15", "2026-12-12", "2026-12-11")).toBe(
      "La date d'effet de la révision ne peut pas être postérieure à aujourd'hui."
    );
  });
});

describe("décisions de 16 h 40 : messages", () => {
  it("période déjà traitée (seconde indexation), avec ou sans date d'effet connue", () => {
    expect(messageRefusPeriodeDejaTraitee("2026-06-15", "2026-09-01")).toBe(
      "Révision impossible : la révision prévue le 15/06/2026 est déjà enregistrée (effet au 01/09/2026). Une seule révision par année de révision du bail."
    );
    expect(messageRefusPeriodeDejaTraitee("2026-06-15", null)).toBe(
      "Révision impossible : la révision prévue le 15/06/2026 est déjà traitée (tâche de révision faite). Une seule révision par année de révision du bail."
    );
  });

  it("révision hors Briky avant le premier anniversaire", () => {
    expect(messageRefusHorsBrikyAvantPremierAnniversaire("2026-03-01", "2025-06-15")).toBe(
      "Révision impossible : la date d'effet du 01/03/2026 précède le premier anniversaire du bail (15/06/2026) ; aucune révision n'est prévue avant cette date."
    );
  });

  it("montant au-delà du maximum recalculé (art. 17-1, I)", () => {
    expect(messageRefusLoyerAuDelaDuMaximum("880.00", "867.20", "850.00")).toBe(
      "Révision impossible : le nouveau loyer (880,00 €) dépasse le maximum de la révision, 867,20 €, calculé sur le loyer actuel du bail (850,00 €) et les indices IRL de la tâche. La variation ne peut excéder, à la hausse, celle de l'indice de référence des loyers (loi n° 89-462, art. 17-1, I)."
    );
  });

  it("textes fixes", () => {
    expect(MESSAGE_TRIMESTRE_REFERENCE_ABSENT).toBe(
      "Révision impossible : le trimestre IRL de référence du bail n'est pas renseigné. Renseignez-le depuis « Modifier » (fiche du bail)."
    );
    expect(MESSAGE_LOYER_VIDE_HORS_BROUILLON).toBe("Le loyer mensuel d'un bail hors brouillon ne peut pas être vidé.");
    expect(MESSAGE_DEPOT_VIDE_HORS_BROUILLON).toBe("Le dépôt de garantie d'un bail hors brouillon ne peut pas être vidé.");
  });
});

describe("traitementDeLaPeriode (décision 2 de 16 h 40)", () => {
  const base = { dateDebutBail: "2020-06-15", dateConvenue: "2025-06-15" };

  it("indexation sans tâche rattachée à la période (jour de la limite exclu)", () => {
    expect(
      traitementDeLaPeriode({ ...base, indexations: [{ dateEffet: "2025-09-01", dateConvenueTache: null }], tachesTraitees: [] })
    ).toEqual({ dateEffet: "2025-09-01" });
    expect(
      traitementDeLaPeriode({ ...base, indexations: [{ dateEffet: "2026-06-15", dateConvenueTache: null }], tachesTraitees: [] })
    ).toBeNull();
  });

  it("indexation issue d'une tâche : période = date convenue de la tâche, même appliquée le jour de sa limite", () => {
    expect(
      traitementDeLaPeriode({ ...base, indexations: [{ dateEffet: "2026-06-15", dateConvenueTache: "2025-06-15" }], tachesTraitees: [] })
    ).toEqual({ dateEffet: "2026-06-15" });
    expect(
      traitementDeLaPeriode({ ...base, indexations: [{ dateEffet: "2025-06-20", dateConvenueTache: "2024-06-15" }], tachesTraitees: [] })
    ).toBeNull();
  });

  it("tâche en cours ou faite sans ligne d'historique : traitée, date inconnue", () => {
    expect(traitementDeLaPeriode({ ...base, indexations: [], tachesTraitees: ["2025-06-15"] })).toEqual({ dateEffet: null });
    expect(traitementDeLaPeriode({ ...base, indexations: [], tachesTraitees: ["2024-06-15"] })).toBeNull();
  });
});

describe("courrier de révision après une correction (décisions de 17 h 40)", () => {
  it("courrier en attente régénéré : montant corrigé annoncé", () => {
    expect(messageCourrierRevisionMisAJour("816.19")).toBe(
      "Le courrier de révision en attente a été mis à jour : 816,19 €."
    );
  });

  it("courrier déjà envoyé : avertissement avec le montant du courrier", () => {
    expect(messageCourrierRevisionDejaEnvoye("186.19")).toBe(
      "Un courrier de révision a déjà été envoyé avec 186,19 € : pensez à informer le locataire du bon montant."
    );
  });

  it("modèle de courrier absent : refus lisible de la correction entière", () => {
    expect(MESSAGE_MODELE_COURRIER_ABSENT_CORRECTION).toBe(
      "Correction impossible : le courrier de révision en attente doit être mis à jour, mais le modèle de courrier « revision_loyer » est introuvable (lancer seed:modele-revision-loyer). Rien n'a été enregistré."
    );
  });
});

// Décision 5 du 2026-12-14 (défaut R1) : avertissement non bloquant.
describe("avertissementCourrierRevisionCorrige", () => {
  it("loyer égal au loyer d'avant la révision", () => {
    expect(avertissementCourrierRevisionCorrige("800.00", "800.00", "816.19")).toBe(
      "Attention : le courrier de révision annonce maintenant un loyer inchangé (800,00 €, comme avant la révision). Vérifiez le courrier avant de l'envoyer."
    );
  });

  it("loyer plus bas que celui d'avant la révision", () => {
    expect(avertissementCourrierRevisionCorrige("800.00", "790.00", "816.19")).toBe(
      "Attention : le courrier de révision annonce maintenant une baisse du loyer (de 800,00 € à 790,00 €). Vérifiez le courrier avant de l'envoyer."
    );
  });

  it("loyer au-delà du maximum IRL (un centime de trop)", () => {
    expect(avertissementCourrierRevisionCorrige("800.00", "816.20", "816.19")).toBe(
      "Attention : le loyer annoncé par le courrier de révision (816,20 €) dépasse le maximum de la révision (816,19 €, calculé sur 800,00 € et les indices IRL de la révision ; loi n° 89-462, art. 17-1, I). Vérifiez le courrier avant de l'envoyer."
    );
  });

  it("hausse jusqu'au maximum compris : rien à signaler ; maximum inconnu : pas de comparaison", () => {
    expect(avertissementCourrierRevisionCorrige("800.00", "816.19", "816.19")).toBeNull();
    expect(avertissementCourrierRevisionCorrige("800.00", "800.01", "816.19")).toBeNull();
    expect(avertissementCourrierRevisionCorrige("800.00", "900.00", null)).toBeNull();
  });
});

describe("motifRenseigne", () => {
  it("refuse vide ou blanc", () => {
    expect(motifRenseigne("")).toBe(false);
    expect(motifRenseigne("   ")).toBe(false);
    expect(motifRenseigne(null)).toBe(false);
    expect(motifRenseigne(" erreur de saisie ")).toBe(true);
  });
});
