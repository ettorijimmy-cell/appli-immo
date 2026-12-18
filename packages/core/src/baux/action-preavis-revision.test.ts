import { describe, expect, it } from "vitest";
import {
  avertissementRevisionApresActionPreavis,
  refuserSiEcheancePayeeApresNouvelleFin,
  revisionDepuisPremierMoisTouche
} from "./preavis";

// Lot 5, P1 (réponse de Jimmy du 2026-12-18 : « faire + avertir ») :
// corriger ou annuler un préavis n'est jamais refusé pour une révision de
// loyer ; même règle de date que la réparation (Q8 et Q9).
describe("révision intervenue pendant les mois touchés par une action de préavis", () => {
  const revision = (dateEffet: string, dateApplication = dateEffet) => ({ dateEffet, dateApplication });

  it("date retenue : la plus tardive de date_effet et de la date d'application, au 1er du premier mois touché ou après", () => {
    expect(revisionDepuisPremierMoisTouche("2027-02", [revision("2027-02-01")])).toBe("2027-02-01");
    expect(revisionDepuisPremierMoisTouche("2027-02", [revision("2027-01-10", "2027-03-12")])).toBe("2027-03-12");
    expect(revisionDepuisPremierMoisTouche("2027-02", [revision("2027-09-01"), revision("2027-01-10", "2027-04-02")])).toBe(
      "2027-04-02"
    );
    expect(revisionDepuisPremierMoisTouche("2027-02", [revision("2027-01-31")])).toBeNull();
    expect(revisionDepuisPremierMoisTouche(null, [revision("2027-03-01")])).toBeNull();
    expect(revisionDepuisPremierMoisTouche("2027-02", [])).toBeNull();
  });

  it("avertissement : date de la révision et premier mois touché cités, jamais un refus", () => {
    expect(avertissementRevisionApresActionPreavis("2027-04", [revision("2027-05-01")])).toBe(
      "Le loyer de ce bail a été révisé le 01/05/2027, pendant ou après la période des échéances recalculées ou recréées (à partir d'avril 2027). Elles l'ont été au loyer actuel du bail : vérifiez-les dans Finances et corrigez à la main le montant de chaque mois antérieur à la révision."
    );
    expect(avertissementRevisionApresActionPreavis("2027-02", [revision("2027-01-31")])).toBeNull();
    expect(avertissementRevisionApresActionPreavis(null, [revision("2027-03-01")])).toBeNull();
  });

  it("Q10 pour la correction du préavis : même règle, libellé de la correction", () => {
    const paye = { dateEcheance: "2027-07-05", archivee: false, montant: "550.00", montantRecu: "550.00" };
    expect(() => refuserSiEcheancePayeeApresNouvelleFin("2027-06-30", 1, [paye], "correction")).toThrow(
      "Correction refusée : l'échéance de loyer du 05/07/2027 (550,00 €, versements reçus : 550,00 €) est datée après la nouvelle date de fin (30/06/2027) et a reçu des versements, alors que la correction va créer des échéances impayées. Rien n'a été modifié. Vérifiez-la et corrigez-la d'abord (Finances : corrigez sa date si elle est erronée, ou archivez le versement saisi sur le mauvais mois puis saisissez-le de nouveau sur le bon), puis corrigez le préavis."
    );
    expect(() => refuserSiEcheancePayeeApresNouvelleFin("2027-06-30", 1, [paye])).toThrow(/^Réparation refusée/);
    expect(() => refuserSiEcheancePayeeApresNouvelleFin("2027-06-30", 0, [paye], "correction")).not.toThrow();
  });
});
