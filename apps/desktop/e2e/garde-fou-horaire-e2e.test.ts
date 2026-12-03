import { describe, expect, it } from "vitest";
import { refusHoraireE2e } from "./garde-fou-horaire-e2e.mjs";

// Heure locale du processus (en CI : UTC, comme le backend de test).
function a(heures: number, minutes: number, secondes = 0): Date {
  return new Date(2026, 11, 2, heures, minutes, secondes);
}

// Trois fenêtres (décisions de Jimmy du 2026-12-02 et du 2026-12-03) : une
// par job @Cron quotidien du backend de test qui écrit dans les données
// des tests (1 h : échéances ; 3 h : IRL ; 4 h : tâches et bilans).
describe("refusHoraireE2e (jobs @Cron de 1 h, 3 h et 4 h du backend)", () => {
  it.each([
    [0, 55, 0, "00:55", "01:10", "@Cron de 1 h"],
    [0, 59, 59, "00:55", "01:10", "@Cron de 1 h"],
    [1, 0, 0, "00:55", "01:10", "@Cron de 1 h"],
    [1, 9, 59, "00:55", "01:10", "@Cron de 1 h"],
    [2, 55, 0, "02:55", "03:10", "@Cron de 3 h"],
    [3, 9, 59, "02:55", "03:10", "@Cron de 3 h"],
    [3, 55, 0, "03:55", "04:10", "@Cron de 4 h"],
    [4, 9, 59, "03:55", "04:10", "@Cron de 4 h"]
  ])("refuse à %i:%i:%i (fenêtre %s–%s, %s)", (h, m, s, debut, fin, job) => {
    const message = refusHoraireE2e(a(h, m, s));
    expect(message).toContain(`entre ${debut} et ${fin}`);
    expect(message).toContain(job);
    expect(message).toContain(`Relancez après ${fin}.`);
    expect(message).toContain("Aucune commande lancée");
  });

  it.each([
    [0, 54, 59],
    [1, 10, 0],
    [2, 54, 59],
    [3, 10, 0],
    [3, 54, 59],
    [4, 10, 0],
    [13, 0, 0],
    [23, 59, 59],
    [0, 0, 0]
  ])("accepte à %i:%i:%i", (h, m, s) => {
    expect(refusHoraireE2e(a(h, m, s))).toBeNull();
  });
});
