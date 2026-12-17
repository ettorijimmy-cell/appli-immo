import { describe, expect, it } from "vitest";
import { dateHeureSauvegarde, dateOuTiret, messageAlerteAffiche } from "./dates-affichees";

describe("dateOuTiret", () => {
  it("affiche JJ/MM/AAAA, ou un tiret sans date", () => {
    expect(dateOuTiret("2026-12-05")).toBe("05/12/2026");
    expect(dateOuTiret(null)).toBe("—");
  });
});

describe("dateHeureSauvegarde", () => {
  it("garde l'heure telle quelle après la date française", () => {
    expect(dateHeureSauvegarde("2026-12-17T09:26:01")).toBe("17/12/2026 09:26:01");
  });
});

describe("messageAlerteAffiche", () => {
  it("convertit la date des messages du backend", () => {
    expect(messageAlerteAffiche("Paiement loyer en retard, échéance du 2026-12-05.")).toBe(
      "Paiement loyer en retard, échéance du 05/12/2026."
    );
    expect(messageAlerteAffiche("Le bail se termine le 2027-01-31 (seuil 90 j).")).toBe(
      "Le bail se termine le 31/01/2027 (seuil 90 j)."
    );
  });

  it("ne touche jamais au nom d'un fichier", () => {
    expect(messageAlerteAffiche('Le document "assurance 2026-01-01.pdf" a expiré le 2026-12-01.')).toBe(
      'Le document "assurance 2026-01-01.pdf" a expiré le 01/12/2026.'
    );
  });

  it("laisse un message sans date inchangé", () => {
    expect(messageAlerteAffiche("Révision de loyer prescrite.")).toBe("Révision de loyer prescrite.");
  });
});
