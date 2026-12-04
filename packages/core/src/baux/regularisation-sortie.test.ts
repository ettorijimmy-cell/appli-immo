import { describe, expect, it } from "vitest";
import {
  bailAEuDesProvisions,
  regularisationSortieAFaire,
  regularisationSortieEnAttente,
  signalementSoldeAvantApprobation,
  type EntreeRegularisationSortie
} from "./regularisation-sortie";

// Petites suites, commit 8 : régularisation des charges de sortie
// (décisions de Jimmy du 2026-12-01). Loi n° 89-462, art. 23 : « Les
// charges locatives peuvent donner lieu au versement de provisions et
// doivent, en ce cas, faire l'objet d'une régularisation annuelle » ;
// art. 22, al. 5 (immeuble collectif : arrêté des comptes provisoire, puis
// « régularisation définitive et la restitution du solde […] dans le mois
// qui suit l'approbation définitive des comptes de l'immeuble »).

describe("bail ayant eu des provisions pour charges (plan B.5)", () => {
  const loyer = (charges: string | null, archivedAt: string | null = null) => ({ type: "loyer" as const, montant: "550.00", charges, archivedAt });

  it("provisions du bail positives, ou une échéance non archivée avec une part de charges positive", () => {
    expect(bailAEuDesProvisions("50.00", [])).toBe(true);
    expect(bailAEuDesProvisions(null, [loyer("50.00")])).toBe(true);
    // Provisions remises à 0 après avoir été versées : les échéances le gardent.
    expect(bailAEuDesProvisions("0.00", [loyer("0.00"), loyer("40.00")])).toBe(true);
  });

  it("aucune provision : bail sans provisions, échéances archivées ou à part de charges nulle ignorées", () => {
    expect(bailAEuDesProvisions(null, [])).toBe(false);
    expect(bailAEuDesProvisions("0.00", [loyer("0.00"), loyer(null), loyer("50.00", "2026-01-02")])).toBe(false);
    expect(bailAEuDesProvisions(null, [{ type: "depot_garantie", montant: "500.00", charges: "500.00", archivedAt: null }])).toBe(false);
  });

  it("échéance « charges » saisie à part (paiement manuel) : comptée, comme dans le calcul du bilan (relecture du commit 8, I-1)", () => {
    expect(bailAEuDesProvisions(null, [{ type: "charges", montant: "40.00", charges: null, archivedAt: null }])).toBe(true);
    expect(bailAEuDesProvisions(null, [{ type: "charges", montant: "40.00", charges: null, archivedAt: "2026-01-02" }])).toBe(false);
  });
});

describe("régularisation des charges de sortie à faire (plan B.3 et B.5, décisions Q4, Q5, Q7)", () => {
  const base: EntreeRegularisationSortie = {
    sortieActive: true,
    statutBail: "resilie",
    dateDebutBail: "2025-01-01",
    dateFinBail: "2026-01-31",
    aEuDesProvisions: true,
    finDernierBilan: null,
    dateLimiteRestitution: "2026-03-31",
    typeHabitat: "individuel",
    provisionConserveeCentimes: null,
    soldeImmediatConvenu: false,
    dateApprobationComptesImmeuble: null,
    soldeRegleLe: null
  };

  it("sans sortie active (Q7) ou sans date de fin : aucun signalement", () => {
    expect(regularisationSortieAFaire({ ...base, sortieActive: false })).toBeNull();
    expect(regularisationSortieAFaire({ ...base, dateFinBail: null })).toBeNull();
  });

  // Choix (a) du 2026-12-02 : la date de fin d'un bail ACTIF (fin du contrat,
  // reconduit tacitement) ne borne pas la régularisation. Une sortie restée
  // active sur un bail redevenu actif (préavis annulé) ne signale donc
  // aucune régularisation de sortie ; en préavis, résilié ou archivé, si.
  it("bail actif (préavis annulé, sortie restée active) : aucun signalement ; préavis, résilié, archivé : signalement", () => {
    expect(regularisationSortieAFaire({ ...base, statutBail: "actif" })).toBeNull();
    for (const statutBail of ["preavis", "resilie", "archive"] as const) {
      expect(regularisationSortieAFaire({ ...base, statutBail })?.etat, statutBail).toBe("a_faire");
    }
  });

  it("bail sans provisions : rien à régulariser (art. 23 : « en ce cas »)", () => {
    expect(regularisationSortieAFaire({ ...base, aEuDesProvisions: false })).toEqual({ etat: "sans_provisions" });
    expect(regularisationSortieEnAttente({ etat: "sans_provisions" })).toBe(false);
  });

  it("aucun bilan : période du début du bail à la date de fin, date limite de restitution du dépôt", () => {
    const resultat = regularisationSortieAFaire(base);
    expect(resultat).toEqual({
      etat: "a_faire",
      nature: "unique",
      periodeDebut: "2025-01-01",
      periodeFin: "2026-01-31",
      dateLimiteRestitution: "2026-03-31"
    });
    expect(regularisationSortieEnAttente(resultat)).toBe(true);
  });

  it("dernier bilan antérieur à la date de fin : période dès son lendemain ; bilan jusqu'à la date de fin (ou au-delà) : faite (Q4)", () => {
    expect(regularisationSortieAFaire({ ...base, finDernierBilan: "2025-12-31" })).toMatchObject({
      etat: "a_faire",
      periodeDebut: "2026-01-01",
      periodeFin: "2026-01-31"
    });
    expect(regularisationSortieAFaire({ ...base, finDernierBilan: "2026-01-30" })).toMatchObject({ periodeDebut: "2026-01-31" });
    expect(regularisationSortieAFaire({ ...base, finDernierBilan: "2026-01-31" })).toEqual({ etat: "faite" });
    expect(regularisationSortieAFaire({ ...base, finDernierBilan: "2026-02-15" })).toEqual({ etat: "faite" });
    expect(regularisationSortieEnAttente({ etat: "faite" })).toBe(false);
  });

  describe("immeuble collectif avec provision conservée (Q5, piste a)", () => {
    const collectif = { ...base, typeHabitat: "collectif" as const, provisionConserveeCentimes: 20000 };

    it("sans bilan jusqu'à la date de fin : régularisation PROVISOIRE", () => {
      expect(regularisationSortieAFaire(collectif)).toMatchObject({ etat: "a_faire", nature: "provisoire" });
    });

    it("bilan provisoire fait : régularisation DÉFINITIVE, date d'approbation à saisir puis date limite du solde", () => {
      const provisoireFaite = { ...collectif, finDernierBilan: "2026-01-31" };
      const sansDate = regularisationSortieAFaire(provisoireFaite);
      expect(sansDate).toEqual({
        etat: "definitive_a_faire",
        dateLimite: null,
        libelleDateManquante: "Date d'approbation des comptes à saisir"
      });
      expect(regularisationSortieEnAttente(sansDate)).toBe(true);
      expect(regularisationSortieAFaire({ ...provisoireFaite, dateApprobationComptesImmeuble: "2027-03-31" })).toEqual({
        etat: "definitive_a_faire",
        dateLimite: "2027-04-30",
        libelleDateManquante: null
      });
    });

    it("solde du dépôt réglé (régularisation définitive saisie comme solde) : faite", () => {
      expect(
        regularisationSortieAFaire({
          ...collectif,
          finDernierBilan: "2026-01-31",
          dateApprobationComptesImmeuble: "2027-03-31",
          soldeRegleLe: "2027-04-20"
        })
      ).toEqual({ etat: "faite" });
    });

    it("solde immédiat convenu, ou aucune provision conservée : une seule régularisation", () => {
      expect(regularisationSortieAFaire({ ...collectif, provisionConserveeCentimes: null, soldeImmediatConvenu: true })).toMatchObject({
        nature: "unique"
      });
      expect(regularisationSortieAFaire({ ...collectif, provisionConserveeCentimes: 0 })).toMatchObject({ nature: "unique" });
      expect(regularisationSortieAFaire({ ...collectif, provisionConserveeCentimes: null, finDernierBilan: "2026-01-31" })).toEqual({
        etat: "faite"
      });
    });
  });
});

// Signalement Q2 (décision de Jimmy du 2026-12-04, 08 h 40) : en immeuble
// collectif avec une provision conservée, le solde du dépôt réglé AVANT la
// saisie de la date d'approbation des comptes de l'immeuble est accepté
// (régularisation « faite »), mais signalé, sans jamais bloquer : la
// régularisation définitive suit l'approbation des comptes (art. 22, al. 5).
describe("signalement : solde réglé avant la saisie de la date d'approbation des comptes (Q2)", () => {
  const solde = {
    sortieActive: true,
    statutBail: "resilie" as const,
    dateDebutBail: "2025-01-01",
    dateFinBail: "2026-01-31",
    aEuDesProvisions: true,
    finDernierBilan: "2026-01-31",
    dateLimiteRestitution: "2026-03-31",
    typeHabitat: "collectif" as const,
    provisionConserveeCentimes: 10000,
    soldeImmediatConvenu: false,
    dateApprobationComptesImmeuble: null,
    soldeRegleLe: "2026-04-20"
  };

  it("solde réglé, aucune date d'approbation saisie : signalé (date de règlement), régularisation faite", () => {
    expect(signalementSoldeAvantApprobation(solde)).toBe(
      "Solde du dépôt réglé le 20/04/2026 avant la saisie de la date d'approbation des comptes de l'immeuble : saisissez cette date pour vérifier la régularisation définitive."
    );
    expect(regularisationSortieAFaire(solde)).toEqual({ etat: "faite" });
  });

  it("date d'approbation saisie, solde non réglé, solde immédiat convenu, sans provision, immeuble individuel, ou sans sortie active : rien", () => {
    expect(signalementSoldeAvantApprobation({ ...solde, dateApprobationComptesImmeuble: "2026-04-10" })).toBeNull();
    expect(signalementSoldeAvantApprobation({ ...solde, soldeRegleLe: null })).toBeNull();
    expect(signalementSoldeAvantApprobation({ ...solde, soldeImmediatConvenu: true })).toBeNull();
    expect(signalementSoldeAvantApprobation({ ...solde, provisionConserveeCentimes: null })).toBeNull();
    expect(signalementSoldeAvantApprobation({ ...solde, provisionConserveeCentimes: 0 })).toBeNull();
    expect(signalementSoldeAvantApprobation({ ...solde, typeHabitat: "individuel" })).toBeNull();
    expect(signalementSoldeAvantApprobation({ ...solde, sortieActive: false })).toBeNull();
  });

  // Relecture du 2026-12-04 : le signalement n'accompagne QUE la
  // régularisation « faite » (Q2 : « accepté (faite), avec un
  // signalement »), jamais un autre état.
  it("régularisation pas « faite » : pas de signalement (bail sans provisions, bilan provisoire pas fait, bail actif)", () => {
    expect(regularisationSortieAFaire({ ...solde, aEuDesProvisions: false })).toEqual({ etat: "sans_provisions" });
    expect(signalementSoldeAvantApprobation({ ...solde, aEuDesProvisions: false })).toBeNull();
    expect(regularisationSortieAFaire({ ...solde, finDernierBilan: "2025-12-31" })).toMatchObject({ etat: "a_faire" });
    expect(signalementSoldeAvantApprobation({ ...solde, finDernierBilan: "2025-12-31" })).toBeNull();
    expect(regularisationSortieAFaire({ ...solde, statutBail: "actif" })).toBeNull();
    expect(signalementSoldeAvantApprobation({ ...solde, statutBail: "actif" })).toBeNull();
  });
});
