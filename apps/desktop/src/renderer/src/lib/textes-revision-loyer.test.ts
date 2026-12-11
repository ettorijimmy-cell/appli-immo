import { describe, expect, it } from "vitest";
import { etatCarteRevision } from "./textes-revision-loyer";

// Carte Tâches d'une révision de loyer (lot B3, décisions de Jimmy du
// 2026-12-11 10 h 47). Règles et messages : packages/core
// (regles-revision-loyer, choix-indices-revision).

const contexte = {
  dateConvenue: "2026-11-06",
  dateLimite: "2027-11-06",
  dateDebutBail: "2025-11-06",
  classeDpe: "D" as string | null,
  loyerActuel: "800.00" as string | null,
  loyerPropose: "813.98" as string | null
};

describe("etatCarteRevision", () => {
  it("demande aujourd'hui, après la date convenue : effet à la demande, aucun blocage", () => {
    expect(etatCarteRevision({ contexte, dateDemande: "2026-12-11", aujourdHui: "2026-12-11" })).toEqual({
      texteDateEffet: "La révision prendra effet le 11/12/2026 (date de la demande, loi n° 89-462, art. 17-1, I).",
      blocage: null,
      avertissements: []
    });
  });

  it("demande avant la date convenue : effet à la date convenue", () => {
    expect(etatCarteRevision({ contexte, dateDemande: "2026-11-01", aujourdHui: "2026-12-11" }).texteDateEffet).toBe(
      "La révision prendra effet le 06/11/2026 (date de révision prévue au bail)."
    );
  });

  it("demande après la limite : blocage avec le message de refus du serveur", () => {
    const etat = etatCarteRevision({
      contexte: { ...contexte, dateConvenue: "2025-11-06", dateLimite: "2026-11-06" },
      dateDemande: "2026-12-11",
      aujourdHui: "2026-12-11"
    });
    expect(etat.blocage).toBe(
      "Révision impossible : la demande au locataire du 11/12/2026 est postérieure au 06/11/2026, limite d'un an après la date de révision du 06/11/2025. Faute d'avoir manifesté sa volonté d'appliquer la révision dans ce délai, le bailleur est réputé y avoir renoncé pour l'année écoulée (loi n° 89-462, art. 17-1, I, et art. 7-1, al. 2)."
    );
  });

  it("demande antérieure à la date de début du bail : blocage (décision 2 de 11 h 42) ; le jour même : accepté", () => {
    expect(etatCarteRevision({ contexte, dateDemande: "2025-11-05", aujourdHui: "2026-12-11" }).blocage).toBe(
      "La date de la demande au locataire ne peut pas être antérieure à la date de début du bail (06/11/2025)."
    );
    expect(etatCarteRevision({ contexte, dateDemande: "2025-11-06", aujourdHui: "2026-12-11" }).blocage).toBeNull();
  });

  it("demande datée dans le futur : blocage", () => {
    expect(etatCarteRevision({ contexte, dateDemande: "2026-12-12", aujourdHui: "2026-12-11" }).blocage).toBe(
      "La date de la demande au locataire ne peut pas être postérieure à aujourd'hui."
    );
  });

  it("date de la demande vide ou invalide : blocage, pas de date d'effet", () => {
    expect(etatCarteRevision({ contexte, dateDemande: "", aujourdHui: "2026-12-11" })).toEqual({
      texteDateEffet: null,
      blocage: "Indiquez la date de la demande au locataire.",
      avertissements: []
    });
  });

  it.each(["F", "G"])("classe %s : blocage citant l'art. 17-1 III", (classeDpe) => {
    expect(etatCarteRevision({ contexte: { ...contexte, classeDpe }, dateDemande: "2026-12-11", aujourdHui: "2026-12-11" }).blocage).toBe(
      "Révision impossible : le logement est classé F ou G au DPE. La révision du loyer ne peut pas être appliquée dans les logements de la classe F ou de la classe G (loi n° 89-462, art. 17-1, III)."
    );
  });

  it("classe inconnue : avertissement, sans blocage", () => {
    const etat = etatCarteRevision({ contexte: { ...contexte, classeDpe: null }, dateDemande: "2026-12-11", aujourdHui: "2026-12-11" });
    expect(etat.blocage).toBeNull();
    expect(etat.avertissements).toEqual([
      "Classe énergie (DPE) du logement non renseignée : renseignez le DPE avant de réviser. Aucune révision n'est possible pour un logement classé F ou G (loi n° 89-462, art. 17-1, III)."
    ]);
  });

  it("limite dans moins de 60 jours : rappel de la date limite", () => {
    const etat = etatCarteRevision({ contexte, dateDemande: "2027-09-07", aujourdHui: "2027-09-07" });
    expect(etat.avertissements).toEqual([
      "La demande au locataire doit être faite au plus tard le 06/11/2027 (loi n° 89-462, art. 7-1, al. 2)."
    ]);
  });
});
