import { describe, expect, it } from "vitest";
import {
  dateEffetRevision,
  etatAlertesRevisionLoyer,
  MESSAGE_DPE_INCONNU,
  messageAlerteLimiteRevision,
  messageAlerteRevisionPrescrite,
  messageRefusDemandeAvantDebutBail,
  messageRefusRevisionPlusRecente,
  messageRefusRevisionTardive
} from "./regles-revision-loyer";

// Décisions de Jimmy du 2026-12-11 10 h 47 (tmp/decisions-textes-legaux.md),
// loi n° 89-462 (tmp/textes-legaux-art22-23.md) :
// - art. 17-1 I, al. 4 : « Si le bailleur manifeste sa volonté de réviser le
//   loyer dans le délai d'un an, cette révision de loyer prend effet à
//   compter de sa demande. »
// - art. 17-1 I, al. 3 : « A défaut de manifester sa volonté d'appliquer la
//   révision du loyer dans un délai d'un an suivant sa date de prise
//   d'effet, le bailleur est réputé avoir renoncé au bénéfice de cette
//   clause pour l'année écoulée. »
// - art. 7-1, al. 2 : « l'action en révision du loyer par le bailleur est
//   prescrite un an après la date convenue ».

describe("dateEffetRevision (décision 2 : pas d'effet rétroactif)", () => {
  it("demande après la date convenue : effet à la demande", () => {
    expect(dateEffetRevision("2026-11-06", "2026-12-11")).toBe("2026-12-11");
  });

  it("demande avant ou le jour de la date convenue : effet à la date convenue", () => {
    expect(dateEffetRevision("2026-11-06", "2026-10-01")).toBe("2026-11-06");
    expect(dateEffetRevision("2026-11-06", "2026-11-06")).toBe("2026-11-06");
  });
});

// Décision 3 modifiée par la décision 19 du 2026-12-17 : dernier jour
// accepté = veille de la date convenue + 1 an.
describe("messageRefusRevisionTardive (décisions 3 et 19)", () => {
  const refusDu = (demande: string, dernierJour: string) =>
    `Révision impossible : la demande au locataire du ${demande} est postérieure au ${dernierJour}, dernier jour du délai d'un an suivant la date de révision du 06/11/2025. Faute d'avoir manifesté sa volonté d'appliquer la révision dans ce délai, le bailleur est réputé y avoir renoncé pour l'année écoulée (loi n° 89-462, art. 17-1, I, et art. 7-1, al. 2).`;

  it("la veille de la date convenue + 1 an : acceptée", () => {
    expect(messageRefusRevisionTardive("2025-11-06", "2026-11-05")).toBeNull();
  });

  it("le jour de la date convenue + 1 an : refusée, la veille donnée comme dernier jour", () => {
    expect(messageRefusRevisionTardive("2025-11-06", "2026-11-06")).toBe(refusDu("06/11/2026", "05/11/2026"));
  });

  it("le lendemain : refusée", () => {
    expect(messageRefusRevisionTardive("2025-11-06", "2026-11-07")).toBe(refusDu("07/11/2026", "05/11/2026"));
  });

  it("convenue le 29/02 (année bissextile) : dernier jour le 27/02 suivant, le 28/02 refusé", () => {
    expect(messageRefusRevisionTardive("2028-02-29", "2029-02-27")).toBeNull();
    expect(messageRefusRevisionTardive("2028-02-29", "2029-02-28")).not.toBeNull();
    expect(messageRefusRevisionTardive("2028-02-29", "2029-03-01")).not.toBeNull();
  });

  it("convenue le 01/03 d'une année précédant une bissextile : le 29/02 est le dernier jour", () => {
    expect(messageRefusRevisionTardive("2027-03-01", "2028-02-29")).toBeNull();
    expect(messageRefusRevisionTardive("2027-03-01", "2028-03-01")).not.toBeNull();
  });

  it("convenue le 31 : dernier jour le 30, le 31 refusé", () => {
    expect(messageRefusRevisionTardive("2025-01-31", "2026-01-30")).toBeNull();
    expect(messageRefusRevisionTardive("2025-01-31", "2026-01-31")).not.toBeNull();
    expect(messageRefusRevisionTardive("2025-12-31", "2026-12-30")).toBeNull();
    expect(messageRefusRevisionTardive("2025-12-31", "2026-12-31")).not.toBeNull();
  });
});

describe("messageRefusDemandeAvantDebutBail (décision 2 de 11 h 42)", () => {
  it("demande antérieure à la date de début du bail : refusée, message exact", () => {
    expect(messageRefusDemandeAvantDebutBail("2024-11-06", "2024-11-05")).toBe(
      "La date de la demande au locataire ne peut pas être antérieure à la date de début du bail (06/11/2024)."
    );
  });

  it("demande le jour du début du bail ou après : acceptée", () => {
    expect(messageRefusDemandeAvantDebutBail("2024-11-06", "2024-11-06")).toBeNull();
    expect(messageRefusDemandeAvantDebutBail("2024-11-06", "2026-12-11")).toBeNull();
  });
});

describe("messages fixes", () => {
  it("révision plus récente (décision 5)", () => {
    expect(messageRefusRevisionPlusRecente("2026-11-06")).toBe(
      "Révision impossible : une révision plus récente, avec effet au 06/11/2026, est déjà appliquée sur ce bail."
    );
  });

  it("DPE inconnu (décision 6) : avertissement sans blocage", () => {
    expect(MESSAGE_DPE_INCONNU).toBe(
      "Classe énergie (DPE) du logement non renseignée : renseignez le DPE avant de réviser. Aucune révision n'est possible pour un logement classé F ou G (loi n° 89-462, art. 17-1, III)."
    );
  });

  it("alertes (décision 4)", () => {
    // Décision 19 : la date donnée est le dernier jour accepté (la veille).
    expect(messageAlerteLimiteRevision("2026-11-06", "2027-11-05")).toBe(
      "Révision du loyer prévue le 06/11/2026 non appliquée : la demande au locataire doit être faite au plus tard le 05/11/2027 (loi n° 89-462, art. 7-1, al. 2, et art. 17-1, I)."
    );
    expect(messageAlerteRevisionPrescrite("2025-11-06", "2026-11-05")).toBe(
      "Révision prescrite : la révision du loyer prévue le 06/11/2025 n'a pas été demandée au plus tard le 05/11/2026, dernier jour du délai d'un an (loi n° 89-462, art. 7-1, al. 2)."
    );
  });
});

describe("etatAlertesRevisionLoyer (décision 4)", () => {
  const base = { dateDebut: "2024-11-06", dateSaisieBail: "2024-11-06", anniversairesTraites: [] as string[] };

  // Décision 19 du 2026-12-17 : `dateLimite` = dernier jour accepté, veille
  // de la date convenue + 1 an.
  it("60 jours avant le dernier jour : alerte « limite proche » ; le 61e jour avant : rien", () => {
    // Anniversaire 06/11/2026, dernier jour 05/11/2027, alerte dès le 06/09/2027.
    expect(etatAlertesRevisionLoyer({ ...base, dateReference: "2027-09-05" }).limiteProche).toBeNull();
    expect(etatAlertesRevisionLoyer({ ...base, dateReference: "2027-09-06" }).limiteProche).toEqual({
      dateConvenue: "2026-11-06",
      dateLimite: "2027-11-05"
    });
  });

  it("la veille, le jour même et le lendemain de l'anniversaire suivant", () => {
    // Révision du 06/11/2025 faite : seule celle du 06/11/2026 est en jeu.
    const base = { dateDebut: "2024-11-06", dateSaisieBail: "2024-11-06", anniversairesTraites: ["2025-11-06"] };
    // La veille (dernier jour accepté) : encore « limite proche ».
    expect(etatAlertesRevisionLoyer({ ...base, dateReference: "2027-11-05" })).toEqual({
      limiteProche: { dateConvenue: "2026-11-06", dateLimite: "2027-11-05" },
      prescrite: null
    });
    // Le jour même : la période du 06/11/2026 n'est plus révisable ; aucune
    // alerte ce jour-là (séparation des occurrences pour le moteur).
    expect(etatAlertesRevisionLoyer({ ...base, dateReference: "2027-11-06" })).toEqual({
      limiteProche: null,
      prescrite: null
    });
    // Le lendemain : prescrite, avec la veille comme dernier jour.
    expect(etatAlertesRevisionLoyer({ ...base, dateReference: "2027-11-07" })).toEqual({
      limiteProche: null,
      prescrite: { dateConvenue: "2026-11-06", dateLimite: "2027-11-05" }
    });
  });

  it("anniversaire manqué : « prescrite » dès le lendemain de l'anniversaire suivant", () => {
    // Cas réel du bail de dev 01a1b1b9… : début 06/11/2024, anniversaire
    // 06/11/2025 jamais révisé, dernier jour 05/11/2026.
    expect(etatAlertesRevisionLoyer({ ...base, dateReference: "2026-11-06" }).prescrite).toBeNull();
    expect(etatAlertesRevisionLoyer({ ...base, dateReference: "2026-11-07" }).prescrite).toEqual({
      dateConvenue: "2025-11-06",
      dateLimite: "2026-11-05"
    });
    expect(etatAlertesRevisionLoyer({ ...base, dateReference: "2027-11-05" }).prescrite).toEqual({
      dateConvenue: "2025-11-06",
      dateLimite: "2026-11-05"
    });
  });

  it("anniversaire traité (révision appliquée ou tâche annulée) : aucune alerte pour lui", () => {
    const etat = etatAlertesRevisionLoyer({
      dateDebut: "2024-11-06",
      dateSaisieBail: "2024-11-06",
      dateReference: "2027-09-20",
      anniversairesTraites: ["2025-11-06", "2026-11-06"]
    });
    expect(etat).toEqual({ limiteProche: null, prescrite: null });
  });

  it("bail saisi dans Briky après la date convenue : pas de « prescrite » (décision 1 de 11 h 42)", () => {
    // Bail commencé le 06/11/2024, saisi le 01/12/2026 : la date convenue du
    // 06/11/2025 a pu être révisée hors de Briky, rien ne permet d'affirmer
    // qu'elle est prescrite.
    const saisiTard = { ...base, dateSaisieBail: "2026-12-01" };
    expect(etatAlertesRevisionLoyer({ ...saisiTard, dateReference: "2026-12-11" }).prescrite).toBeNull();
    // Saisi le jour même de la date convenue : elle reste signalée.
    expect(
      etatAlertesRevisionLoyer({ ...base, dateSaisieBail: "2025-11-06", dateReference: "2026-12-11" }).prescrite
    ).toEqual({ dateConvenue: "2025-11-06", dateLimite: "2026-11-05" });
    // La date convenue suivante (06/11/2026, antérieure à la saisie) n'a pas
    // de « prescrite » non plus le 07/11/2027 ; celle du 06/11/2027
    // (postérieure à la saisie) en aura une le 07/11/2028.
    expect(etatAlertesRevisionLoyer({ ...saisiTard, dateReference: "2027-11-07" }).prescrite).toBeNull();
    expect(etatAlertesRevisionLoyer({ ...saisiTard, dateReference: "2028-11-07" }).prescrite).toEqual({
      dateConvenue: "2027-11-06",
      dateLimite: "2028-11-05"
    });
  });

  it("bail saisi tard : « limite proche » reste active (décision 1 de 11 h 42)", () => {
    expect(
      etatAlertesRevisionLoyer({ ...base, dateSaisieBail: "2027-10-01", dateReference: "2027-10-01" }).limiteProche
    ).toEqual({ dateConvenue: "2026-11-06", dateLimite: "2027-11-05" });
  });

  it("début au 29/02 : convenue le 28/02/2027, dernier jour le 27/02/2028 ; « prescrite » après l'anniversaire du 29/02/2028", () => {
    // Date convenue 28/02/2027 (anniversaire d'un début au 29/02/2024 en
    // année non bissextile) ; date convenue + 1 an = 28/02/2028, dernier
    // jour accepté le 27/02/2028. L'anniversaire suivant du bail est le
    // 29/02/2028.
    const bissextile = {
      dateDebut: "2024-02-29",
      dateSaisieBail: "2024-02-29",
      anniversairesTraites: ["2025-02-28", "2026-02-28"]
    };
    expect(etatAlertesRevisionLoyer({ ...bissextile, dateReference: "2028-02-27" })).toEqual({
      limiteProche: { dateConvenue: "2027-02-28", dateLimite: "2028-02-27" },
      prescrite: null
    });
    expect(etatAlertesRevisionLoyer({ ...bissextile, dateReference: "2028-02-28" })).toEqual({
      limiteProche: null,
      prescrite: null
    });
    expect(etatAlertesRevisionLoyer({ ...bissextile, dateReference: "2028-02-29" })).toEqual({
      limiteProche: null,
      prescrite: null
    });
    expect(etatAlertesRevisionLoyer({ ...bissextile, dateReference: "2028-03-01" }).prescrite).toEqual({
      dateConvenue: "2027-02-28",
      dateLimite: "2028-02-27"
    });
  });

  it("avant le premier anniversaire : aucune alerte", () => {
    expect(etatAlertesRevisionLoyer({ ...base, dateReference: "2025-10-01" })).toEqual({ limiteProche: null, prescrite: null });
  });
});
