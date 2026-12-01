import { describe, expect, it } from "vitest";
import {
  dateDeReglement,
  dateLimiteRestitution,
  dateLimiteSolde,
  LIBELLE_DATE_APPROBATION_A_SAISIR,
  majorationIndicative,
  MESSAGE_TYPE_HABITAT_NON_RENSEIGNE,
  plafondProvisionCentimes,
  provisionPossible,
  RefusRestitutionDepot,
  signalementAdresse,
  situationRestitutionDepot,
  verifierProvision,
  type EntreeSituationRestitution
} from "./restitution-depot";

// Petites suites, commit 11 : restitution du dépôt de garantie (loi
// n° 89-462, art. 22, texte intégral dans tmp/textes-legaux-art22-23.md ;
// applicable au meublé par l'art. 25-3). Décisions de Jimmy du 2026-11-30 :
// 11.5 (+ N mois = même quantième, sinon dernier jour du mois), 11.6, 11.7,
// 11.8, 11.11 à 11.15. Majoration seulement indicative, jamais écrite.

describe("date limite de restitution (art. 22, al. 3 et 4 ; décisions 11.5 et 11.6)", () => {
  it("un mois si l'état des lieux de sortie est déclaré conforme, deux mois sinon", () => {
    expect(dateLimiteRestitution("2026-03-15", "conforme")).toBe("2026-04-15");
    expect(dateLimiteRestitution("2026-03-15", "non_conforme")).toBe("2026-05-15");
    expect(dateLimiteRestitution("2026-03-15", "non_renseigne")).toBe("2026-05-15");
  });

  it("31/01 → dernier jour de février (28 ; 29 une année bissextile), jamais début mars", () => {
    expect(dateLimiteRestitution("2026-01-31", "conforme")).toBe("2026-02-28");
    expect(dateLimiteRestitution("2028-01-31", "conforme")).toBe("2028-02-29");
    expect(dateLimiteRestitution("2027-12-31", "non_renseigne")).toBe("2028-02-29");
    expect(dateLimiteRestitution("2025-12-31", "non_conforme")).toBe("2026-02-28");
    expect(dateLimiteRestitution("2026-11-30", "non_conforme")).toBe("2027-01-30");
    expect(dateLimiteRestitution("2026-12-31", "conforme")).toBe("2027-01-31");
  });

  it("date invalide refusée", () => {
    expect(() => dateLimiteRestitution("2026-02-30", "conforme")).toThrow("Date de remise des clés invalide : 2026-02-30.");
  });
});

describe("date limite du solde en immeuble collectif (art. 22, al. 5 : « dans le mois qui suit l'approbation définitive »)", () => {
  it("approbation + 1 mois, même convention", () => {
    expect(dateLimiteSolde("2027-03-31")).toBe("2027-04-30");
    expect(dateLimiteSolde("2028-01-31")).toBe("2028-02-29");
    expect(dateLimiteSolde("2027-06-12")).toBe("2027-07-12");
  });
});

describe("provision de 20 % (art. 22, al. 5 ; décisions 11.7, 11.8, 11.9)", () => {
  it("plafond : 20 % du dépôt RÉELLEMENT REÇU, arrondi au centime inférieur (jamais au-delà de 20 %)", () => {
    expect(plafondProvisionCentimes(125000)).toBe(25000);
    expect(plafondProvisionCentimes(65555)).toBe(13111);
    expect(plafondProvisionCentimes(65557)).toBe(13111);
    expect(plafondProvisionCentimes(0)).toBe(0);
  });

  it("immeuble collectif = bien.type_habitat « collectif » ; vide → pas de provision, message à afficher", () => {
    expect(provisionPossible("collectif")).toEqual({ possible: true, message: null });
    expect(provisionPossible(null)).toEqual({ possible: false, message: MESSAGE_TYPE_HABITAT_NON_RENSEIGNE });
    expect(MESSAGE_TYPE_HABITAT_NON_RENSEIGNE).toBe(
      "Type d'habitat non renseigné sur le bien : renseignez-le pour savoir si une provision de 20 % est possible."
    );
    expect(provisionPossible("individuel")).toEqual({
      possible: false,
      message:
        "Le logement n'est pas dans un immeuble collectif (type d'habitat « individuel ») : aucune provision ne peut être conservée sur le dépôt (loi n° 89-462, art. 22)."
    });
  });

  it("contrôle de la provision saisie : plafond, type d'habitat, solde immédiat, montant négatif", () => {
    const base = { typeHabitat: "collectif" as const, depotRecuCentimes: 65557, soldeImmediatConvenu: false };
    expect(() => verifierProvision({ ...base, provisionCentimes: 13111 })).not.toThrow();
    expect(() => verifierProvision({ ...base, provisionCentimes: 0 })).not.toThrow();
    expect(() => verifierProvision({ ...base, provisionCentimes: 13112 })).toThrow(RefusRestitutionDepot);
    expect(() => verifierProvision({ ...base, provisionCentimes: 13112 })).toThrow(
      "La provision conservée (131,12 €) dépasse 20 % du dépôt réellement reçu : 131,11 € au plus (loi n° 89-462, art. 22)."
    );
    expect(() => verifierProvision({ ...base, typeHabitat: null, provisionCentimes: 100 })).toThrow(MESSAGE_TYPE_HABITAT_NON_RENSEIGNE);
    expect(() => verifierProvision({ ...base, typeHabitat: "individuel", provisionCentimes: 100 })).toThrow(
      "Le logement n'est pas dans un immeuble collectif"
    );
    expect(() => verifierProvision({ ...base, typeHabitat: null, provisionCentimes: 0 })).not.toThrow();
    expect(() => verifierProvision({ ...base, soldeImmediatConvenu: true, provisionCentimes: 100 })).toThrow(
      "Un solde immédiat a été convenu avec le locataire : aucune provision ne peut être conservée."
    );
    expect(() => verifierProvision({ ...base, provisionCentimes: -1 })).toThrow("La provision conservée ne peut pas être négative.");
  });
});

describe("date de règlement d'une somme due", () => {
  it("premier jour où le cumul des règlements atteint la somme due, quel que soit l'ordre fourni", () => {
    const reglements = [
      { date: "2026-04-05", montantCentimes: 40000 },
      { date: "2026-03-10", montantCentimes: 60000 }
    ];
    expect(dateDeReglement(100000, reglements)).toBe("2026-04-05");
    expect(dateDeReglement(60000, reglements)).toBe("2026-03-10");
    expect(dateDeReglement(100001, reglements)).toBeNull();
    expect(dateDeReglement(0, [])).toBeNull();
  });
});

describe("majoration indicative (art. 22, al. 7 ; décisions 11.12, 11.13, 11.15)", () => {
  const loyer700 = 70000;

  it("restitution au plus tard le jour de la date limite : aucune majoration", () => {
    expect(
      majorationIndicative({ dateLimite: "2026-03-31", dateReglement: "2026-03-31", aujourdHui: "2026-06-01", loyerHorsChargesCentimes: loyer700 })
    ).toEqual({ periodes: 0, debutsDesPeriodes: [], montantCentimes: 0, enCours: false });
  });

  it("période 1 dès le lendemain de la date limite, chaque période suivante un mois plus tard : 10 % du loyer hors charges par période commencée", () => {
    const calcul = (dateReglement: string) =>
      majorationIndicative({ dateLimite: "2026-03-31", dateReglement, aujourdHui: "2026-12-01", loyerHorsChargesCentimes: loyer700 });
    expect(calcul("2026-04-01")).toEqual({ periodes: 1, debutsDesPeriodes: ["2026-04-01"], montantCentimes: 7000, enCours: false });
    expect(calcul("2026-04-30")).toMatchObject({ periodes: 1, montantCentimes: 7000 });
    expect(calcul("2026-05-01")).toEqual({
      periodes: 2,
      debutsDesPeriodes: ["2026-04-01", "2026-05-01"],
      montantCentimes: 14000,
      enCours: false
    });
    expect(calcul("2026-06-15")).toEqual({
      periodes: 3,
      debutsDesPeriodes: ["2026-04-01", "2026-05-01", "2026-06-01"],
      montantCentimes: 21000,
      enCours: false
    });
  });

  it("débuts des périodes comptés depuis le lendemain de la date limite (même quantième, sinon dernier jour du mois)", () => {
    // Date limite 30/01 : périodes au 31/01, 28/02 (pas de 31 février), 31/03.
    expect(
      majorationIndicative({ dateLimite: "2026-01-30", dateReglement: "2026-03-31", aujourdHui: "2026-12-01", loyerHorsChargesCentimes: loyer700 })
    ).toEqual({ periodes: 3, debutsDesPeriodes: ["2026-01-31", "2026-02-28", "2026-03-31"], montantCentimes: 21000, enCours: false });
    // Date limite 28/02 (remise des clés le 31/12, deux mois) : 01/03, 01/04.
    expect(
      majorationIndicative({ dateLimite: "2026-02-28", dateReglement: "2026-04-01", aujourdHui: "2026-12-01", loyerHorsChargesCentimes: loyer700 })
    ).toMatchObject({ periodes: 2, debutsDesPeriodes: ["2026-03-01", "2026-04-01"] });
  });

  it("pas encore restitué : calculée jusqu'à aujourd'hui, « en cours »", () => {
    expect(
      majorationIndicative({ dateLimite: "2026-03-31", dateReglement: null, aujourdHui: "2026-05-10", loyerHorsChargesCentimes: loyer700 })
    ).toEqual({ periodes: 2, debutsDesPeriodes: ["2026-04-01", "2026-05-01"], montantCentimes: 14000, enCours: true });
    expect(
      majorationIndicative({ dateLimite: "2026-03-31", dateReglement: null, aujourdHui: "2026-03-20", loyerHorsChargesCentimes: loyer700 })
    ).toEqual({ periodes: 0, debutsDesPeriodes: [], montantCentimes: 0, enCours: false });
  });

  it("10 % d'un loyer non rond : total arrondi au centime supérieur (indicatif, jamais sous-estimé)", () => {
    const calcul = (dateReglement: string) =>
      majorationIndicative({ dateLimite: "2026-03-31", dateReglement, aujourdHui: "2026-12-01", loyerHorsChargesCentimes: 65555 });
    expect(calcul("2026-04-02").montantCentimes).toBe(6556);
    expect(calcul("2026-06-02").montantCentimes).toBe(19667);
  });
});

describe("exception « adresse non transmise » (art. 22, al. 7 ; décision 11.2) : seulement signalée", () => {
  it("adresse absente, ou transmise après la remise des clés : signalement ; transmise à la remise : rien", () => {
    expect(signalementAdresse("2026-03-31", null, null)).toBe(
      "Nouvelle adresse du locataire non transmise : la majoration n'est pas due si le retard de restitution vient de là (loi n° 89-462, art. 22). À vous d'en juger."
    );
    expect(signalementAdresse("2026-03-31", "5 rue Neuve, 75011 Paris", "2026-04-20")).toBe(
      "Nouvelle adresse du locataire transmise le 20/04/2026, après la remise des clés du 31/03/2026 : la majoration n'est pas due si le retard de restitution vient de là (loi n° 89-462, art. 22). À vous d'en juger."
    );
    expect(signalementAdresse("2026-03-31", "5 rue Neuve, 75011 Paris", "2026-03-31")).toBeNull();
    expect(signalementAdresse("2026-03-31", "5 rue Neuve, 75011 Paris", null)).toBeNull();
  });
});

describe("situation complète de la restitution", () => {
  const base: EntreeSituationRestitution = {
    dateRemiseCles: "2026-01-31",
    etatDesLieuxSortie: "non_renseigne",
    typeHabitat: "individuel",
    depotRecuCentimes: 100000,
    provisionConserveeCentimes: null,
    soldeImmediatConvenu: false,
    dateApprobationComptesImmeuble: null,
    loyerHorsChargesCentimes: 70000,
    nouvelleAdresseLocataire: "5 rue Neuve, 75011 Paris",
    adresseTransmiseLe: "2026-01-31",
    reglements: [],
    aujourdHui: "2026-05-10"
  };

  it("sans provision, restitué à temps : une seule obligation, aucune majoration", () => {
    expect(situationRestitutionDepot({ ...base, reglements: [{ date: "2026-03-20", montantCentimes: 100000 }] })).toEqual({
      principal: {
        montantDuCentimes: 100000,
        dateLimite: "2026-03-31",
        libelleDateManquante: null,
        dateReglement: "2026-03-20",
        majoration: null
      },
      solde: null
    });
  });

  it("non restitué, date limite passée, adresse jamais transmise : majoration en cours et signalement", () => {
    const situation = situationRestitutionDepot({ ...base, nouvelleAdresseLocataire: null, adresseTransmiseLe: null });
    expect(situation.principal).toEqual({
      montantDuCentimes: 100000,
      dateLimite: "2026-03-31",
      libelleDateManquante: null,
      dateReglement: null,
      majoration: {
        periodes: 2,
        debutsDesPeriodes: ["2026-04-01", "2026-05-01"],
        montantCentimes: 14000,
        enCours: true,
        signalementAdresse:
          "Nouvelle adresse du locataire non transmise : la majoration n'est pas due si le retard de restitution vient de là (loi n° 89-462, art. 22). À vous d'en juger."
      }
    });
  });

  it("10 % du loyer par période commencée quel que soit le restant dû (> 0) : 1 € restant suffit", () => {
    const situation = situationRestitutionDepot({ ...base, reglements: [{ date: "2026-03-20", montantCentimes: 99900 }] });
    expect(situation.principal.majoration).toMatchObject({ periodes: 2, montantCentimes: 14000, enCours: true, signalementAdresse: null });
  });

  it("immeuble collectif avec provision, comptes pas encore approuvés : principal = reçu − provision ; solde « Date d'approbation des comptes à saisir »", () => {
    const situation = situationRestitutionDepot({
      ...base,
      typeHabitat: "collectif",
      provisionConserveeCentimes: 20000,
      reglements: [{ date: "2026-03-30", montantCentimes: 80000 }]
    });
    expect(situation).toEqual({
      principal: { montantDuCentimes: 80000, dateLimite: "2026-03-31", libelleDateManquante: null, dateReglement: "2026-03-30", majoration: null },
      solde: {
        montantDuCentimes: 20000,
        dateLimite: null,
        libelleDateManquante: LIBELLE_DATE_APPROBATION_A_SAISIR,
        dateReglement: null,
        majoration: null
      }
    });
    expect(LIBELLE_DATE_APPROBATION_A_SAISIR).toBe("Date d'approbation des comptes à saisir");
  });

  it("solde restitué en retard après l'approbation des comptes : le délai du solde ouvre aussi la majoration (décision 11.14)", () => {
    const situation = situationRestitutionDepot({
      ...base,
      typeHabitat: "collectif",
      provisionConserveeCentimes: 20000,
      dateApprobationComptesImmeuble: "2027-03-31",
      aujourdHui: "2027-06-01",
      reglements: [
        { date: "2026-03-30", montantCentimes: 80000 },
        { date: "2027-05-02", montantCentimes: 20000 }
      ]
    });
    expect(situation.solde).toEqual({
      montantDuCentimes: 20000,
      dateLimite: "2027-04-30",
      libelleDateManquante: null,
      dateReglement: "2027-05-02",
      majoration: { periodes: 1, debutsDesPeriodes: ["2027-05-01"], montantCentimes: 7000, enCours: false, signalementAdresse: null }
    });
  });

  it("solde immédiat convenu : une seule obligation pour tout le dépôt", () => {
    const situation = situationRestitutionDepot({ ...base, typeHabitat: "collectif", soldeImmediatConvenu: true });
    expect(situation.solde).toBeNull();
    expect(situation.principal.montantDuCentimes).toBe(100000);
  });

  it("type d'habitat vide : délais calculés quand même ; provision refusée", () => {
    expect(situationRestitutionDepot({ ...base, typeHabitat: null }).principal.dateLimite).toBe("2026-03-31");
    expect(() => situationRestitutionDepot({ ...base, typeHabitat: null, provisionConserveeCentimes: 100 })).toThrow(
      MESSAGE_TYPE_HABITAT_NON_RENSEIGNE
    );
  });

  it("rien reçu : aucune obligation de restitution, aucune majoration", () => {
    const situation = situationRestitutionDepot({ ...base, depotRecuCentimes: 0 });
    expect(situation.principal).toMatchObject({ montantDuCentimes: 0, majoration: null });
  });
});
