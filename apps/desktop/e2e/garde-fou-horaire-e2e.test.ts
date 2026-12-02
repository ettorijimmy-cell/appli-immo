import { describe, expect, it } from "vitest";
import { refusHoraireE2e } from "./garde-fou-horaire-e2e.mjs";

// Heure locale du processus (en CI : UTC, comme le backend de test).
function a(heures: number, minutes: number, secondes = 0): Date {
  return new Date(2026, 11, 2, heures, minutes, secondes);
}

describe("refusHoraireE2e (job @Cron de 1 h du backend)", () => {
  it.each([
    [0, 55, 0],
    [0, 59, 59],
    [1, 0, 0],
    [1, 9, 59]
  ])("refuse à %i:%i:%i", (h, m, s) => {
    const message = refusHoraireE2e(a(h, m, s));
    expect(message).toContain("00:55");
    expect(message).toContain("01:10");
    expect(message).toContain("@Cron");
    expect(message).toContain("Aucune commande lancée");
  });

  it.each([
    [0, 54, 59],
    [1, 10, 0],
    [13, 0, 0],
    [23, 59, 59],
    [0, 0, 0]
  ])("accepte à %i:%i:%i", (h, m, s) => {
    expect(refusHoraireE2e(a(h, m, s))).toBeNull();
  });
});
