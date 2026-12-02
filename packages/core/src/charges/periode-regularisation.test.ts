import { describe, expect, it } from "vitest";
import {
  debutPeriodeRegularisationApres,
  dateFinBornanteRegularisation,
  periodeRegularisationAnnuelle,
  refusContinuiteRegularisation,
  refusPeriodeRegularisationManuelle
} from "./periode-regularisation";

// Commit 7 des petites suites : jour frontière de la régularisation des
// charges. Bornes incluses des deux côtés (calculerBilanPourBail filtre en
// gte/lte) ; une période commence toujours le LENDEMAIN de la fin de la
// précédente, jamais le même jour.

// Décision du 2026-12-02 (choix a) : la date de fin ne borne la
// régularisation que pour un bail en préavis, résilié ou archivé. Sur un bail
// actif, c'est la fin du contrat, reconduit tacitement : elle est ignorée
// (comme le job des échéances, décision 8 du 2026-11-15).
describe("dateFinBornanteRegularisation", () => {
  it("préavis, résilié, archivé : la date de fin borne", () => {
    expect(dateFinBornanteRegularisation("preavis", "2026-06-30")).toBe("2026-06-30");
    expect(dateFinBornanteRegularisation("resilie", "2026-06-30")).toBe("2026-06-30");
    expect(dateFinBornanteRegularisation("archive", "2026-06-30")).toBe("2026-06-30");
  });

  it("actif ou brouillon : ignorée", () => {
    expect(dateFinBornanteRegularisation("actif", "2026-06-30")).toBeNull();
    expect(dateFinBornanteRegularisation("brouillon", "2026-06-30")).toBeNull();
  });

  it("pas de date de fin : rien à borner", () => {
    expect(dateFinBornanteRegularisation("resilie", null)).toBeNull();
    expect(dateFinBornanteRegularisation("actif", null)).toBeNull();
  });
});

describe("debutPeriodeRegularisationApres", () => {
  it("aucun bilan : début du bail", () => {
    expect(debutPeriodeRegularisationApres(null, "2026-03-15")).toBe("2026-03-15");
  });

  it("un bilan existe : le lendemain de sa fin, jamais le même jour", () => {
    expect(debutPeriodeRegularisationApres("2026-01-01", "2025-01-01")).toBe("2026-01-02");
    expect(debutPeriodeRegularisationApres("2026-12-31", "2025-01-01")).toBe("2027-01-01");
    expect(debutPeriodeRegularisationApres("2028-02-28", "2025-01-01")).toBe("2028-02-29");
  });
});

describe("periodeRegularisationAnnuelle (déclenchement automatique le jour anniversaire)", () => {
  // Bail commencé bien avant les périodes testées.
  const DEBUT_BAIL_ANNUEL = "2020-01-01";
  it("de l'anniversaire précédent (inclus) à la veille de l'anniversaire (incluse)", () => {
    expect(periodeRegularisationAnnuelle("2027-10-01", null, DEBUT_BAIL_ANNUEL, null)).toEqual({
      periodeDebut: "2026-10-01",
      periodeFin: "2027-09-30"
    });
  });

  it("deux années consécutives : la seconde commence le lendemain de la fin de la première", () => {
    const premiere = periodeRegularisationAnnuelle("2027-10-01", null, DEBUT_BAIL_ANNUEL, null)!;
    const seconde = periodeRegularisationAnnuelle("2028-10-01", premiere.periodeFin, DEBUT_BAIL_ANNUEL, null)!;
    expect(seconde).toEqual({ periodeDebut: "2027-10-01", periodeFin: "2028-09-30" });
  });

  it("dernier bilan postérieur à l'anniversaire précédent (bilan manuel, ou ancien bilan finissant le jour anniversaire) : reprise au lendemain", () => {
    expect(periodeRegularisationAnnuelle("2028-10-01", "2027-10-01", DEBUT_BAIL_ANNUEL, null)).toEqual({
      periodeDebut: "2027-10-02",
      periodeFin: "2028-09-30"
    });
    expect(periodeRegularisationAnnuelle("2028-10-01", "2028-03-31", DEBUT_BAIL_ANNUEL, null)).toEqual({
      periodeDebut: "2028-04-01",
      periodeFin: "2028-09-30"
    });
  });

  // Règle « pas de trou » (décision du 2026-12-02) : la période reprend au
  // lendemain du dernier bilan, même s'il finit plus d'un an avant ; elle
  // dépasse alors un an. Avant, elle commençait à l'anniversaire précédent
  // et laissait un trou jamais régularisé.
  it("dernier bilan antérieur à l'anniversaire précédent : reprise au lendemain, période de plus d'un an, sans trou", () => {
    expect(periodeRegularisationAnnuelle("2028-10-01", "2026-12-31", DEBUT_BAIL_ANNUEL, null)).toEqual({
      periodeDebut: "2027-01-01",
      periodeFin: "2028-09-30"
    });
    expect(periodeRegularisationAnnuelle("2028-10-01", "2027-09-30", DEBUT_BAIL_ANNUEL, null)).toEqual({
      periodeDebut: "2027-10-01",
      periodeFin: "2028-09-30"
    });
  });

  it("dernier bilan couvrant déjà jusqu'à la veille (ou au-delà) : rien à calculer", () => {
    expect(periodeRegularisationAnnuelle("2028-10-01", "2028-09-30", DEBUT_BAIL_ANNUEL, null)).toBeNull();
    expect(periodeRegularisationAnnuelle("2028-10-01", "2028-10-01", DEBUT_BAIL_ANNUEL, null)).toBeNull();
  });

  it("anniversaire le 29 février : début replié sur le 28 février de l'année précédente, fin la veille", () => {
    expect(periodeRegularisationAnnuelle("2028-02-29", null, DEBUT_BAIL_ANNUEL, null)).toEqual({
      periodeDebut: "2027-02-28",
      periodeFin: "2028-02-28"
    });
  });

  // Relecture financial-logic-reviewer (2026-12-02) : le job compare mois et
  // jour, pas l'année. Le jour même du début du bail, l'« année précédente »
  // est entièrement antérieure au bail : rien à calculer (avant la règle
  // « pas de trou », un faux bilan à 0 ; après, un refus journalisé en erreur).
  it("jour anniversaire = jour du début du bail : rien à calculer", () => {
    expect(periodeRegularisationAnnuelle("2026-12-02", null, "2026-12-02", null)).toBeNull();
  });

  it("dernier bilan un 28 février d'année bissextile ou un 31 : reprise le lendemain exact", () => {
    expect(periodeRegularisationAnnuelle("2028-10-01", "2028-02-28", DEBUT_BAIL_ANNUEL, null)).toEqual({
      periodeDebut: "2028-02-29",
      periodeFin: "2028-09-30"
    });
    expect(periodeRegularisationAnnuelle("2028-10-01", "2027-12-31", DEBUT_BAIL_ANNUEL, null)).toEqual({
      periodeDebut: "2028-01-01",
      periodeFin: "2028-09-30"
    });
  });

  // Décision du 2026-12-02 (21 h 20) : jamais au-delà de la date de fin du
  // bail quand elle est renseignée.
  describe("date de fin du bail renseignée", () => {
    it("antérieure à la veille de l'anniversaire : période bornée à la date de fin", () => {
      expect(periodeRegularisationAnnuelle("2028-10-01", "2027-09-30", DEBUT_BAIL_ANNUEL, "2028-06-15")).toEqual({
        periodeDebut: "2027-10-01",
        periodeFin: "2028-06-15"
      });
      expect(periodeRegularisationAnnuelle("2028-10-01", null, DEBUT_BAIL_ANNUEL, "2028-06-15")).toEqual({
        periodeDebut: "2027-10-01",
        periodeFin: "2028-06-15"
      });
    });

    it("postérieure à la veille : sans effet", () => {
      expect(periodeRegularisationAnnuelle("2028-10-01", "2027-09-30", DEBUT_BAIL_ANNUEL, "2028-09-30")).toEqual({
        periodeDebut: "2027-10-01",
        periodeFin: "2028-09-30"
      });
      expect(periodeRegularisationAnnuelle("2028-10-01", "2027-09-30", DEBUT_BAIL_ANNUEL, "2029-12-31")).toEqual({
        periodeDebut: "2027-10-01",
        periodeFin: "2028-09-30"
      });
    });

    it("déjà régularisée jusqu'à la date de fin : rien à calculer", () => {
      expect(periodeRegularisationAnnuelle("2028-10-01", "2028-06-15", DEBUT_BAIL_ANNUEL, "2028-06-15")).toBeNull();
      expect(periodeRegularisationAnnuelle("2029-10-01", "2028-06-15", DEBUT_BAIL_ANNUEL, "2028-06-15")).toBeNull();
    });

    // Cas extrême (relecture du 2026-12-02) : date de fin bornante avant
    // l'anniversaire précédent, aucun bilan : rien à calculer. Le job ne
    // traite que des baux actifs et leur passe null (choix a) : ce cas ne
    // l'atteint pas, la fonction reste juste si cela change.
    it("antérieure à l'anniversaire précédent, aucun bilan : rien à calculer", () => {
      expect(periodeRegularisationAnnuelle("2028-10-01", null, DEBUT_BAIL_ANNUEL, "2027-06-30")).toBeNull();
    });

    it("bail actif : le job lui passe null (dateFinBornanteRegularisation), la période va jusqu'à la veille", () => {
      expect(
        periodeRegularisationAnnuelle("2028-10-01", "2027-09-30", DEBUT_BAIL_ANNUEL, dateFinBornanteRegularisation("actif", "2028-06-15"))
      ).toEqual({ periodeDebut: "2027-10-01", periodeFin: "2028-09-30" });
    });

    it("date de fin invalide : erreur explicite", () => {
      expect(() => periodeRegularisationAnnuelle("2028-10-01", null, DEBUT_BAIL_ANNUEL, "15/06/2028")).toThrow(
        'Date de fin du bail invalide : "15/06/2028" (attendu AAAA-MM-JJ).'
      );
    });
  });

  it("date invalide : erreur explicite", () => {
    expect(() => periodeRegularisationAnnuelle("01/10/2027", null, DEBUT_BAIL_ANNUEL, null)).toThrow(
      'Date anniversaire invalide : "01/10/2027" (attendu AAAA-MM-JJ).'
    );
  });
});

// Déclenchement manuel (compléments du 2026-11-28, commit 7) : refus d'une
// période qui chevauche un bilan existant du même bail, ou qui finit après
// aujourd'hui (Paris).
describe("refusPeriodeRegularisationManuelle", () => {
  const AUJOURDHUI = "2026-11-28";
  const DEBUT_BAIL = "2025-01-01";
  const bilans = [
    { periodeDebut: "2026-01-01", periodeFin: "2026-03-31" },
    { periodeDebut: "2026-04-01", periodeFin: "2026-06-30" }
  ];

  it("période libre, après le dernier bilan, finissant hier : acceptée", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-11-27" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)).toBeNull();
  });

  it("aucun bilan : acceptée", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-01-01", periodeFin: "2026-11-27" }, [], AUJOURDHUI, DEBUT_BAIL, null)).toBeNull();
  });

  it("fin avant le début : refus (message existant)", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-08-01", periodeFin: "2026-07-31" }, [], AUJOURDHUI, DEBUT_BAIL, null)).toBe(
      "La fin de période ne peut pas précéder le début de période."
    );
  });

  // Fin au plus tard la VEILLE (décision du 2026-11-28) : les versements et
  // dépenses du jour peuvent encore être saisis.
  it("fin aujourd'hui ou après : refus", () => {
    const message =
      "La fin de période doit être au plus tard hier (27/11/2026) : les versements et dépenses du jour peuvent encore être saisis.";
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-11-28" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)).toBe(message);
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-11-29" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)).toBe(message);
  });

  it("début le jour de fin du dernier bilan (jour frontière) : refus, avec la période du bilan et la première date possible", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-06-30", periodeFin: "2026-11-27" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)).toBe(
      "Cette période chevauche le bilan déjà calculé du 01/04/2026 au 30/06/2026. Un nouveau bilan peut commencer le 01/07/2026, lendemain du dernier bilan calculé."
    );
  });

  it("période englobant un bilan ancien : refus sur le premier bilan chevauché, première date après le dernier bilan", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2025-12-01", periodeFin: "2026-02-15" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)).toBe(
      "Cette période chevauche le bilan déjà calculé du 01/01/2026 au 31/03/2026. Un nouveau bilan peut commencer le 01/07/2026, lendemain du dernier bilan calculé."
    );
  });

  // Règle « pas de trou » (décision du 2026-12-02) : un bilan placé avant le
  // premier bilan est refusé ; le refus du trou vient après celui du
  // chevauchement.
  it("période entièrement avant le premier bilan : refus, avec la première date possible", () => {
    expect(
      refusPeriodeRegularisationManuelle({ periodeDebut: "2025-10-01", periodeFin: "2025-12-31" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)
    ).toBe(
      "Cette période précède le dernier bilan calculé (du 01/04/2026 au 30/06/2026) : un nouveau bilan doit commencer le 01/07/2026, lendemain du dernier bilan calculé."
    );
  });

  it("période qui laisse un trou après le dernier bilan : refus, avec la première date possible", () => {
    expect(
      refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-02", periodeFin: "2026-11-27" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)
    ).toBe(
      "Cette période laisse un trou après le dernier bilan calculé (du 01/04/2026 au 30/06/2026) : un nouveau bilan doit commencer le 01/07/2026, lendemain du dernier bilan calculé."
    );
  });

  it("le chevauchement est refusé avant le trou", () => {
    expect(
      refusPeriodeRegularisationManuelle({ periodeDebut: "2026-06-15", periodeFin: "2026-11-27" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)
    ).toMatch(/^Cette période chevauche le bilan déjà calculé du 01\/04\/2026 au 30\/06\/2026\./);
  });

  it("premier bilan : libre à partir du début du bail, refusé avant", () => {
    expect(
      refusPeriodeRegularisationManuelle({ periodeDebut: "2025-03-15", periodeFin: "2025-06-30" }, [], AUJOURDHUI, "2025-03-15", null)
    ).toBeNull();
    expect(
      refusPeriodeRegularisationManuelle({ periodeDebut: "2025-09-01", periodeFin: "2025-12-31" }, [], AUJOURDHUI, "2025-03-15", null)
    ).toBeNull();
    expect(
      refusPeriodeRegularisationManuelle({ periodeDebut: "2025-03-14", periodeFin: "2025-06-30" }, [], AUJOURDHUI, "2025-03-15", null)
    ).toBe("Le premier bilan ne peut pas commencer avant le début du bail (15/03/2025).");
  });

  it("date avec heure ou date impossible : erreur explicite, jamais une comparaison de chaînes faussée", () => {
    expect(() =>
      refusPeriodeRegularisationManuelle({ periodeDebut: "2026-06-30T00:00:00Z", periodeFin: "2026-11-28" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)
    ).toThrow('Date de début de période invalide : "2026-06-30T00:00:00Z" (attendu AAAA-MM-JJ).');
    expect(() =>
      refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-02-30" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)
    ).toThrow('Date de fin de période invalide : "2026-02-30" (attendu AAAA-MM-JJ).');
  });

  // Décision du 2026-12-02 (21 h 20) : fin au plus tard à la date de fin du
  // bail quand elle est renseignée (pendant du « jamais avant le début du
  // bail »). Contrôlée juste après « fin avant le début », avant « au plus
  // tard hier » : la borne du bail est la plus précise des deux.
  describe("date de fin du bail renseignée", () => {
    const MESSAGE_FIN_BAIL =
      "La fin de période ne peut pas dépasser la fin du bail (30/09/2026) : les charges du logement après cette date ne concernent plus ce bail.";

    it("fin le jour de la fin du bail : acceptée", () => {
      expect(
        refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-09-30" }, bilans, AUJOURDHUI, DEBUT_BAIL, "2026-09-30")
      ).toBeNull();
    });

    it("fin le lendemain de la fin du bail : refus", () => {
      expect(
        refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-10-01" }, bilans, AUJOURDHUI, DEBUT_BAIL, "2026-09-30")
      ).toBe(MESSAGE_FIN_BAIL);
    });

    it("fin après la fin du bail ET à partir d'aujourd'hui : le refus de la fin du bail l'emporte", () => {
      expect(
        refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-11-28" }, bilans, AUJOURDHUI, DEBUT_BAIL, "2026-09-30")
      ).toBe(MESSAGE_FIN_BAIL);
    });

    it("fin après la fin du bail ET chevauchement : le refus de la fin du bail l'emporte", () => {
      expect(
        refusPeriodeRegularisationManuelle({ periodeDebut: "2026-06-01", periodeFin: "2026-10-31" }, bilans, AUJOURDHUI, DEBUT_BAIL, "2026-09-30")
      ).toBe(MESSAGE_FIN_BAIL);
    });

    it("fin avant le début : ce refus vient en premier", () => {
      expect(
        refusPeriodeRegularisationManuelle({ periodeDebut: "2026-12-01", periodeFin: "2026-11-01" }, bilans, AUJOURDHUI, DEBUT_BAIL, "2026-09-30")
      ).toBe("La fin de période ne peut pas précéder le début de période.");
    });

    it("date de fin du bail future (préavis) : la règle « au plus tard hier » s'applique", () => {
      expect(
        refusPeriodeRegularisationManuelle({ periodeDebut: "2026-07-01", periodeFin: "2026-11-28" }, bilans, AUJOURDHUI, DEBUT_BAIL, "2027-01-31")
      ).toMatch(/^La fin de période doit être au plus tard hier/);
    });

    it("au point d'enregistrement (manuel et job) : même refus", () => {
      expect(
        refusContinuiteRegularisation({ periodeDebut: "2026-07-01", periodeFin: "2026-10-01" }, bilans, DEBUT_BAIL, "2026-09-30")
      ).toBe(MESSAGE_FIN_BAIL);
      expect(
        refusContinuiteRegularisation({ periodeDebut: "2026-07-01", periodeFin: "2026-09-30" }, bilans, DEBUT_BAIL, "2026-09-30")
      ).toBeNull();
    });
  });

  it("la fin trop tardive est refusée avant le chevauchement", () => {
    expect(refusPeriodeRegularisationManuelle({ periodeDebut: "2026-06-30", periodeFin: "2026-12-31" }, bilans, AUJOURDHUI, DEBUT_BAIL, null)).toMatch(
      /^La fin de période doit être au plus tard hier/
    );
  });
});

// Contrôle au point d'enregistrement du bilan (déclenchement manuel ET
// automatique), sous le verrou du bail : chevauchement, puis trou, puis
// début avant le début du bail. Pas de contrôle de la date du jour ici (le
// déclenchement automatique a sa propre période, finissant la veille de
// l'anniversaire).
describe("refusContinuiteRegularisation", () => {
  const DEBUT_BAIL = "2025-01-01";
  // Bilans dans le désordre : l'ordre d'arrivée ne compte pas.
  const bilans = [
    { periodeDebut: "2026-04-01", periodeFin: "2026-06-30" },
    { periodeDebut: "2026-01-01", periodeFin: "2026-03-31" }
  ];

  it("période contiguë (lendemain du dernier bilan), de toute durée : acceptée", () => {
    expect(refusContinuiteRegularisation({ periodeDebut: "2026-07-01", periodeFin: "2026-07-01" }, bilans, DEBUT_BAIL, null)).toBeNull();
    expect(refusContinuiteRegularisation({ periodeDebut: "2026-07-01", periodeFin: "2028-09-30" }, bilans, DEBUT_BAIL, null)).toBeNull();
  });

  it("trou d'un jour : refus", () => {
    expect(refusContinuiteRegularisation({ periodeDebut: "2026-07-02", periodeFin: "2026-09-30" }, bilans, DEBUT_BAIL, null)).toBe(
      "Cette période laisse un trou après le dernier bilan calculé (du 01/04/2026 au 30/06/2026) : un nouveau bilan doit commencer le 01/07/2026, lendemain du dernier bilan calculé."
    );
  });

  it("période finissant la veille du premier bilan : refus (bilan avant le premier)", () => {
    expect(refusContinuiteRegularisation({ periodeDebut: "2025-01-01", periodeFin: "2025-12-31" }, bilans, DEBUT_BAIL, null)).toBe(
      "Cette période précède le dernier bilan calculé (du 01/04/2026 au 30/06/2026) : un nouveau bilan doit commencer le 01/07/2026, lendemain du dernier bilan calculé."
    );
  });

  it("bilans existants avec un trou ancien : une période placée dans ce trou est refusée", () => {
    const avecTrou = [
      { periodeDebut: "2025-01-01", periodeFin: "2025-03-31" },
      { periodeDebut: "2025-07-01", periodeFin: "2025-09-30" }
    ];
    expect(refusContinuiteRegularisation({ periodeDebut: "2025-04-01", periodeFin: "2025-06-30" }, avecTrou, DEBUT_BAIL, null)).toBe(
      "Cette période précède le dernier bilan calculé (du 01/07/2025 au 30/09/2025) : un nouveau bilan doit commencer le 01/10/2025, lendemain du dernier bilan calculé."
    );
  });

  it("même période qu'un bilan existant : refus de chevauchement", () => {
    expect(refusContinuiteRegularisation({ periodeDebut: "2026-04-01", periodeFin: "2026-06-30" }, bilans, DEBUT_BAIL, null)).toMatch(
      /^Cette période chevauche le bilan déjà calculé du 01\/04\/2026 au 30\/06\/2026\./
    );
  });

  it("aucun bilan : début libre à partir du début du bail", () => {
    expect(refusContinuiteRegularisation({ periodeDebut: "2025-01-01", periodeFin: "2025-12-31" }, [], DEBUT_BAIL, null)).toBeNull();
    expect(refusContinuiteRegularisation({ periodeDebut: "2025-06-15", periodeFin: "2025-12-31" }, [], DEBUT_BAIL, null)).toBeNull();
    expect(refusContinuiteRegularisation({ periodeDebut: "2024-12-31", periodeFin: "2025-12-31" }, [], DEBUT_BAIL, null)).toBe(
      "Le premier bilan ne peut pas commencer avant le début du bail (01/01/2025)."
    );
  });

  it("fin avant le début, ou date invalide : erreur explicite", () => {
    expect(refusContinuiteRegularisation({ periodeDebut: "2026-08-01", periodeFin: "2026-07-31" }, [], DEBUT_BAIL, null)).toBe(
      "La fin de période ne peut pas précéder le début de période."
    );
    expect(() => refusContinuiteRegularisation({ periodeDebut: "2026-07-01T00:00:00Z", periodeFin: "2026-07-31" }, [], DEBUT_BAIL, null)).toThrow(
      'Date de début de période invalide : "2026-07-01T00:00:00Z" (attendu AAAA-MM-JJ).'
    );
    expect(() => refusContinuiteRegularisation({ periodeDebut: "2026-07-01", periodeFin: "2026-07-31" }, [], "01/01/2025", null)).toThrow(
      'Date de début du bail invalide : "01/01/2025" (attendu AAAA-MM-JJ).'
    );
  });
});
