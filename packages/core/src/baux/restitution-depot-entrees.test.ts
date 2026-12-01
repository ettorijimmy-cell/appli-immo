import { describe, expect, it } from "vitest";
import { RefusRestitutionDepot, situationRestitutionDepot, type EntreeSituationRestitution } from "./restitution-depot";
import {
  loyerHorsChargesEnVigueurAuCentimes,
  obligationsEnAttente,
  preremplissageRestitution,
  reglementsDepuisRemboursements,
  verifierSaisieSortie,
  type RemboursementPourRestitution,
  type SaisieSortie
} from "./restitution-depot-entrees";

// Petites suites, commit 11, étape 3 : entrées de la restitution tirées des
// données. « Réglé » = remboursé + retenues justifiées hors provision
// (décision de Jimmy du 2026-11-30 soir) ; provision saisie en restitution
// provisoire (motif provision_immeuble_collectif + justificatif), puis
// solde en second remboursement de montant_origine = provision.

const remboursement = (surcharges: Partial<RemboursementPourRestitution>): RemboursementPourRestitution => ({
  type: "depot_garantie",
  dateRemboursement: "2026-03-20",
  montantOrigine: "1000.00",
  montantRembourse: "1000.00",
  motifRetenue: null,
  archivedAt: null,
  ...surcharges
});

describe("règlements tirés des remboursements", () => {
  it("restitution complète : le montant remboursé", () => {
    expect(reglementsDepuisRemboursements([remboursement({})])).toEqual([{ date: "2026-03-20", montantCentimes: 100000 }]);
  });

  it("retenue justifiée (hors provision) : comptée comme réglée (remboursé + retenue = montant d'origine)", () => {
    expect(
      reglementsDepuisRemboursements([
        remboursement({ montantRembourse: "850.00", motifRetenue: "degradation_locative" }),
        remboursement({ montantOrigine: "200.00", montantRembourse: "0.00", motifRetenue: "charges_impayees", dateRemboursement: "2027-05-02" })
      ])
    ).toEqual([
      { date: "2026-03-20", montantCentimes: 100000 },
      { date: "2027-05-02", montantCentimes: 20000 }
    ]);
  });

  it("provision de l'immeuble collectif : seul le montant remboursé est réglé, la provision reste due (solde)", () => {
    expect(
      reglementsDepuisRemboursements([
        remboursement({ montantRembourse: "800.00", motifRetenue: "provision_immeuble_collectif" }),
        remboursement({ montantOrigine: "200.00", montantRembourse: "200.00", dateRemboursement: "2027-04-20" })
      ])
    ).toEqual([
      { date: "2026-03-20", montantCentimes: 80000 },
      { date: "2027-04-20", montantCentimes: 20000 }
    ]);
  });

  it("ignore les remboursements archivés et les trop-perçus", () => {
    expect(
      reglementsDepuisRemboursements([
        remboursement({ archivedAt: new Date("2026-03-21T10:00:00Z") }),
        remboursement({ type: "trop_percu", montantOrigine: "50.00", montantRembourse: "50.00" })
      ])
    ).toEqual([]);
  });
});

describe("loyer hors charges en vigueur à la remise des clés (décision 11.11)", () => {
  const revisions = [
    { dateEffet: "2026-10-01", loyerAvant: "700.00", archivedAt: null },
    { dateEffet: "2027-10-01", loyerAvant: "715.00", archivedAt: null }
  ];

  it("sans révision après la remise des clés : le loyer actuel du bail", () => {
    expect(loyerHorsChargesEnVigueurAuCentimes("2027-11-15", "730.00", revisions)).toBe(73000);
  });

  it("révision prenant effet après la remise : le loyer d'avant la première d'entre elles", () => {
    expect(loyerHorsChargesEnVigueurAuCentimes("2027-03-31", "730.00", revisions)).toBe(71500);
    expect(loyerHorsChargesEnVigueurAuCentimes("2026-09-30", "730.00", revisions)).toBe(70000);
  });

  it("révision prenant effet le jour même de la remise : déjà en vigueur", () => {
    expect(loyerHorsChargesEnVigueurAuCentimes("2027-10-01", "730.00", revisions)).toBe(73000);
  });

  it("ignore les révisions archivées", () => {
    expect(
      loyerHorsChargesEnVigueurAuCentimes("2027-03-31", "730.00", [{ dateEffet: "2027-10-01", loyerAvant: "715.00", archivedAt: "2027-10-02" }])
    ).toBe(73000);
  });

  it("loyer du bail non renseigné : refus (la majoration ne peut pas être indiquée)", () => {
    expect(() => loyerHorsChargesEnVigueurAuCentimes("2027-03-31", null, [])).toThrow(RefusRestitutionDepot);
    expect(() => loyerHorsChargesEnVigueurAuCentimes("2027-03-31", null, [])).toThrow(
      "Loyer mensuel du bail non renseigné : la majoration indicative ne peut pas être calculée."
    );
  });
});

describe("contrôle d'une saisie de sortie (400)", () => {
  const saisie: SaisieSortie = {
    dateRemiseCles: "2026-03-31",
    dateDebutBail: "2025-01-01",
    aujourdHui: "2026-04-02",
    nouvelleAdresseLocataire: "5 rue Neuve, 75011 Paris",
    adresseTransmiseLe: "2026-03-31",
    typeHabitat: "collectif",
    depotRecuCentimes: 100000,
    provisionCentimes: 20000,
    soldeImmediatConvenu: false,
    dateApprobationComptesImmeuble: null
  };

  it("saisie cohérente : acceptée", () => {
    expect(() => verifierSaisieSortie(saisie)).not.toThrow();
    expect(() => verifierSaisieSortie({ ...saisie, dateRemiseCles: "2026-04-02" })).not.toThrow();
  });

  it("remise des clés dans le futur ou avant le début du bail : refusée", () => {
    expect(() => verifierSaisieSortie({ ...saisie, dateRemiseCles: "2026-04-03" })).toThrow(
      "La date de remise des clés (03/04/2026) ne peut pas être postérieure à aujourd'hui (02/04/2026)."
    );
    expect(() => verifierSaisieSortie({ ...saisie, dateRemiseCles: "2024-12-31" })).toThrow(
      "La date de remise des clés (31/12/2024) est antérieure au début du bail (01/01/2025)."
    );
    expect(() => verifierSaisieSortie({ ...saisie, dateRemiseCles: "2026-02-30" })).toThrow("Date de remise des clés invalide : 2026-02-30.");
  });

  it("date de transmission ou d'approbation impossible : refusée (400, jamais une erreur de la base)", () => {
    expect(() => verifierSaisieSortie({ ...saisie, adresseTransmiseLe: "2026-02-30" })).toThrow(
      "Date de transmission de l'adresse invalide : 2026-02-30."
    );
    expect(() => verifierSaisieSortie({ ...saisie, dateApprobationComptesImmeuble: "2027-13-01" })).toThrow(
      "Date d'approbation des comptes invalide : 2027-13-01."
    );
    expect(() => verifierSaisieSortie({ ...saisie, dateApprobationComptesImmeuble: "2027-03-31" })).not.toThrow();
  });

  it("date de transmission de l'adresse sans adresse : refusée", () => {
    expect(() => verifierSaisieSortie({ ...saisie, nouvelleAdresseLocataire: null })).toThrow(
      "Une date de transmission de l'adresse demande la nouvelle adresse du locataire."
    );
    expect(() => verifierSaisieSortie({ ...saisie, nouvelleAdresseLocataire: "   " })).toThrow(
      "Une date de transmission de l'adresse demande la nouvelle adresse du locataire."
    );
  });

  it("provision : mêmes refus que verifierProvision (plafond sur le dépôt RÉELLEMENT reçu)", () => {
    expect(() => verifierSaisieSortie({ ...saisie, provisionCentimes: 20001 })).toThrow(
      "La provision conservée (200,01 €) dépasse 20 % du dépôt réellement reçu : 200,00 € au plus (loi n° 89-462, art. 22)."
    );
    expect(() => verifierSaisieSortie({ ...saisie, typeHabitat: "individuel" })).toThrow("Le logement n'est pas dans un immeuble collectif");
  });
});

describe("obligations en attente et préremplissage du remboursement", () => {
  const base: EntreeSituationRestitution = {
    dateRemiseCles: "2026-01-31",
    etatDesLieuxSortie: "non_renseigne",
    typeHabitat: "collectif",
    depotRecuCentimes: 100000,
    provisionConserveeCentimes: null,
    soldeImmediatConvenu: false,
    dateApprobationComptesImmeuble: null,
    loyerHorsChargesCentimes: 70000,
    nouvelleAdresseLocataire: "5 rue Neuve, 75011 Paris",
    adresseTransmiseLe: "2026-01-31",
    reglements: [],
    aujourdHui: "2026-03-10"
  };
  const preremplir = (entree: EntreeSituationRestitution) =>
    preremplissageRestitution({
      situation: situationRestitutionDepot(entree),
      depotRecuCentimes: entree.depotRecuCentimes,
      provisionConserveeCentimes: entree.provisionConserveeCentimes,
      reglements: entree.reglements
    });

  it("sans provision, rien réglé : tout le dépôt reçu à restituer", () => {
    const situation = situationRestitutionDepot(base);
    expect(obligationsEnAttente(situation)).toEqual([{ nature: "principal", ...situation.principal }]);
    expect(preremplir(base)).toEqual({ nature: "principal", montantOrigineCentimes: 100000, montantRembourseCentimes: 100000, motifRetenue: null });
  });

  it("avec provision, rien réglé : restitution provisoire (reçu, reçu − provision, motif provision)", () => {
    const entree = { ...base, provisionConserveeCentimes: 20000 };
    expect(obligationsEnAttente(situationRestitutionDepot(entree)).map((o) => o.nature)).toEqual(["principal", "solde"]);
    expect(preremplir(entree)).toEqual({
      nature: "principal",
      montantOrigineCentimes: 100000,
      montantRembourseCentimes: 80000,
      motifRetenue: "provision_immeuble_collectif"
    });
  });

  it("principal réglé, solde en attente : solde de montant d'origine = provision", () => {
    const entree = { ...base, provisionConserveeCentimes: 20000, reglements: [{ date: "2026-03-01", montantCentimes: 80000 }] };
    const enAttente = obligationsEnAttente(situationRestitutionDepot(entree));
    expect(enAttente.map((o) => o.nature)).toEqual(["solde"]);
    expect(enAttente[0]!.libelleDateManquante).toBe("Date d'approbation des comptes à saisir");
    expect(preremplir(entree)).toEqual({ nature: "solde", montantOrigineCentimes: 20000, montantRembourseCentimes: 20000, motifRetenue: null });
  });

  it("principal réglé en partie : le reste du principal, sans motif", () => {
    const entree = { ...base, provisionConserveeCentimes: 20000, reglements: [{ date: "2026-03-01", montantCentimes: 50000 }] };
    expect(preremplir(entree)).toEqual({ nature: "principal", montantOrigineCentimes: 30000, montantRembourseCentimes: 30000, motifRetenue: null });
  });

  it("tout réglé, ou rien reçu : rien en attente, pas de préremplissage", () => {
    const regle = { ...base, reglements: [{ date: "2026-03-01", montantCentimes: 100000 }] };
    expect(obligationsEnAttente(situationRestitutionDepot(regle))).toEqual([]);
    expect(preremplir(regle)).toBeNull();
    const rienRecu = { ...base, depotRecuCentimes: 0 };
    expect(obligationsEnAttente(situationRestitutionDepot(rienRecu))).toEqual([]);
    expect(preremplir(rienRecu)).toBeNull();
  });
});
