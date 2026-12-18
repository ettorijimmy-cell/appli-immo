import { describe, expect, it } from "vitest";
import {
  avertissementEcheancesPayeesModifiees,
  echeancesSauteesACreer,
  planRealignementEcheances,
  type BailRealignement,
  type EcheanceARealigner
} from "./preavis";

// Décision 53 : dans le réalignement du préavis, provisions en vigueur à la
// date de chaque mois recalculé ou recréé ; loyer actuel (décision 49).
describe("réalignement du préavis : provisions en vigueur à la date", () => {
  // Provisions passées de 50,00 à 60,00 € avec effet au 01/06/2027.
  const BAIL: BailRealignement = {
    loyerMensuel: "500.00",
    provisionsCharges: "60.00",
    dateDebut: "2026-10-01",
    jourEcheance: 5,
    correctionsProvisions: [{ dateEffet: "2027-06-01", provisionsAvant: "50.00", archivee: false, id: "c1" }]
  };
  const avril: EcheanceARealigner = {
    id: "avril",
    dateEcheance: "2027-04-05",
    montant: "275.00",
    loyerHorsCharges: "250.00",
    charges: "25.00",
    statut: "paye",
    versements: [{ montant: "275.00", archivedAt: null }],
    remboursements: []
  };

  it("recul du 15/04 au 30/09 : avril remis plein aux anciennes provisions (payé → partiel), mai aux anciennes, juin aux nouvelles", () => {
    const plan = planRealignementEcheances({
      bail: BAIL,
      ancienneFin: "2027-04-15",
      nouvelleFin: "2027-09-30",
      echeances: [avril],
      dateReference: "2027-06-10"
    });
    expect(plan.miseAJour).toEqual([
      { paiementId: "avril", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00", statut: "partiel" }
    ]);
    expect(plan.creations).toEqual([
      { dateEcheance: "2027-05-05", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00" },
      { dateEcheance: "2027-06-05", montant: "560.00", loyerHorsCharges: "500.00", charges: "60.00" }
    ]);
    expect(avertissementEcheancesPayeesModifiees(plan, [avril])).toBe(
      "Échéance déjà payée modifiée par cette action : 05/04/2027 (275,00 € → 550,00 €, payée → partielle). Vérifiez-les dans Finances : reste dû à réclamer, ou trop-perçu à rembourser."
    );
  });

  it("sans historique : provisions actuelles partout (comportement d'avant)", () => {
    const plan = planRealignementEcheances({
      bail: { ...BAIL, correctionsProvisions: [] },
      ancienneFin: "2027-04-15",
      nouvelleFin: null,
      echeances: [avril],
      dateReference: "2027-05-10"
    });
    expect(plan.miseAJour[0]).toMatchObject({ montant: "560.00", charges: "60.00" });
    expect(plan.creations).toEqual([{ dateEcheance: "2027-05-05", montant: "560.00", loyerHorsCharges: "500.00", charges: "60.00" }]);
  });

  it("nouveau mois de fin au prorata avec les provisions en vigueur à sa date (identique à un bail resté à 50,00 €)", () => {
    const mai: EcheanceARealigner = {
      ...avril,
      id: "mai",
      dateEcheance: "2027-05-05",
      montant: "550.00",
      loyerHorsCharges: "500.00",
      charges: "50.00",
      statut: "impaye",
      versements: []
    };
    const parametres = { ancienneFin: null, nouvelleFin: "2027-05-15", echeances: [mai], dateReference: "2027-05-10" };
    const avecHistorique = planRealignementEcheances({ bail: BAIL, ...parametres });
    const resteA50 = planRealignementEcheances({
      bail: { ...BAIL, provisionsCharges: "50.00", correctionsProvisions: [] },
      ...parametres
    });
    expect(avecHistorique.miseAJour).toHaveLength(1);
    expect(avecHistorique.miseAJour).toEqual(resteA50.miseAJour);
  });

  it("échéance existante déplacée au 12 : provisions en vigueur à SA date (effet au 10 → nouvelles), pas au jour d'échéance du bail", () => {
    const bail: BailRealignement = {
      ...BAIL,
      correctionsProvisions: [{ dateEffet: "2027-04-10", provisionsAvant: "50.00", archivee: false, id: "c1" }]
    };
    const deplacee: EcheanceARealigner = { ...avril, dateEcheance: "2027-04-12" };
    const plan = planRealignementEcheances({
      bail,
      ancienneFin: "2027-04-15",
      nouvelleFin: null,
      echeances: [deplacee],
      dateReference: "2027-04-20"
    });
    expect(plan.miseAJour).toEqual([
      { paiementId: "avril", montant: "560.00", loyerHorsCharges: "500.00", charges: "60.00", statut: "partiel" }
    ]);
  });

  it("mois d'entrée remis par une annulation : prorata d'entrée avec les provisions en vigueur à la date de début", () => {
    // Entrée le 16/04/2027 ; provisions passées à 60,00 € au 20/04 : le mois
    // d'entrée (échéance au 16/04) garde 50,00 €, au prorata.
    const bail: BailRealignement = {
      ...BAIL,
      dateDebut: "2027-04-16",
      correctionsProvisions: [{ dateEffet: "2027-04-20", provisionsAvant: "50.00", archivee: false, id: "c1" }]
    };
    const entree: EcheanceARealigner = {
      ...avril,
      dateEcheance: "2027-04-16",
      montant: "1.00",
      loyerHorsCharges: "1.00",
      charges: "0.00",
      statut: "impaye",
      versements: []
    };
    const parametres = { ancienneFin: "2027-04-17", nouvelleFin: null, echeances: [entree], dateReference: "2027-04-25" };
    const avecHistorique = planRealignementEcheances({ bail, ...parametres });
    const resteA50 = planRealignementEcheances({
      bail: { ...bail, provisionsCharges: "50.00", correctionsProvisions: [] },
      ...parametres
    });
    expect(avecHistorique.miseAJour).toHaveLength(1);
    expect(avecHistorique.miseAJour).toEqual(resteA50.miseAJour);
    expect(Number(avecHistorique.miseAJour[0]!.charges)).toBeLessThan(50);
  });

  it("rattrapage d'une réparation : mêmes provisions en vigueur à la date", () => {
    const creees = echeancesSauteesACreer({
      bail: BAIL,
      nouvelleFin: "2027-09-30",
      echeancesExistantes: [
        { dateEcheance: "2027-03-05", archivee: false, montant: "550.00", montantRecu: "0.00" }
      ],
      dateReference: "2027-06-10"
    });
    expect(creees.map((e) => [e.dateEcheance, e.charges])).toEqual([
      ["2027-04-05", "50.00"],
      ["2027-05-05", "50.00"],
      ["2027-06-05", "60.00"]
    ]);
  });

  it("avertissement : seules les échéances payées dont le statut ou le montant change", () => {
    const echeances = [
      { id: "a", dateEcheance: "2027-04-05", montant: "550.00", statut: "paye" as const },
      { id: "b", dateEcheance: "2027-05-05", montant: "550.00", statut: "partiel" as const },
      { id: "c", dateEcheance: "2027-06-05", montant: "550.00", statut: "paye" as const }
    ];
    const plan = {
      miseAJour: [
        { paiementId: "b", montant: "560.00", loyerHorsCharges: "500.00", charges: "60.00", statut: "partiel" as const },
        { paiementId: "c", montant: "540.00", loyerHorsCharges: "500.00", charges: "40.00", statut: "paye" as const },
        { paiementId: "a", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00", statut: "paye" as const }
      ]
    };
    expect(avertissementEcheancesPayeesModifiees(plan, echeances)).toBe(
      "Échéance déjà payée modifiée par cette action : 05/06/2027 (550,00 € → 540,00 €, payée → payée). Vérifiez-les dans Finances : reste dû à réclamer, ou trop-perçu à rembourser."
    );
    expect(avertissementEcheancesPayeesModifiees({ miseAJour: [] }, echeances)).toBeNull();
  });
});
