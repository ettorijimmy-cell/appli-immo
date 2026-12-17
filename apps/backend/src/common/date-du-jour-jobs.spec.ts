import { afterEach, describe, expect, it, vi } from "vitest";
import { AlertesController } from "../alertes/alertes.controller";
import { AlertesJobService } from "../alertes/alertes-job.service";
import { TachesController } from "../taches/taches.controller";
import { TachesJobService } from "../taches/taches-job.service";

// Défaut T9 (audit du 2026-12-14) : la date du jour des jobs et de leurs
// déclenchements manuels est celle de Paris, jamais la date UTC. Horloge
// fixée à 23 h 30 UTC : déjà le lendemain à Paris, en hiver (UTC+1) comme
// en été (UTC+2).
const CAS = [
  { saison: "hiver", instant: "2026-01-15T23:30:00Z", attendu: "2026-01-16" },
  { saison: "été", instant: "2026-07-15T23:30:00Z", attendu: "2026-07-16" }
] as const;

afterEach(() => {
  vi.useRealTimers();
});

function figerHorloge(instant: string): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(instant));
}

describe.each(CAS)("date du jour des jobs à 23 h 30 UTC ($saison)", ({ instant, attendu }) => {
  it("job quotidien des alertes et des échéances", async () => {
    figerHorloge(instant);
    const job = Object.create(AlertesJobService.prototype) as AlertesJobService;
    const genererEcheances = vi.fn().mockResolvedValue(undefined);
    const genererAlertes = vi.fn().mockResolvedValue(undefined);
    Object.assign(job, {
      genererEcheancesRecurrentes: genererEcheances,
      genererAlertes,
      logger: { log: vi.fn() }
    });
    await job.executerJobQuotidien();
    expect(genererEcheances).toHaveBeenCalledWith(attendu);
    expect(genererAlertes).toHaveBeenCalledWith(attendu);
  });

  it("déclenchement manuel des alertes", async () => {
    figerHorloge(instant);
    const jobService = {
      genererEcheancesRecurrentes: vi.fn().mockResolvedValue(undefined),
      genererAlertes: vi.fn().mockResolvedValue(undefined)
    };
    const controleur = new AlertesController(
      { findAll: vi.fn().mockResolvedValue([]) } as never,
      jobService as never
    );
    await controleur.executerJob();
    expect(jobService.genererEcheancesRecurrentes).toHaveBeenCalledWith(attendu);
    expect(jobService.genererAlertes).toHaveBeenCalledWith(attendu);
  });

  it("job quotidien des tâches", async () => {
    figerHorloge(instant);
    const job = Object.create(TachesJobService.prototype) as TachesJobService;
    const revision = vi.fn().mockResolvedValue({ creees: 1, enAttente: 2 });
    const regularisation = vi.fn().mockResolvedValue(0);
    const log = vi.fn();
    Object.assign(job, {
      genererTachesDepuisAlertes: vi.fn().mockResolvedValue(0),
      genererTachesRevisionLoyerAvecAttente: revision,
      genererTachesQuittanceMensuelle: vi.fn().mockResolvedValue(0),
      genererTachesRegularisationCharges: regularisation,
      logger: { log }
    });
    await job.executerJobQuotidien();
    expect(revision).toHaveBeenCalledWith(attendu);
    expect(regularisation).toHaveBeenCalledWith(attendu);
    // Défaut R4 : nombre de baux en attente des indices dans le message final.
    expect(log).toHaveBeenCalledWith(
      "Job tâches exécuté : 0 tâche(s) depuis alertes, 1 révision(s) de loyer, 2 révision(s) en attente des indices IRL, 0 quittance(s) mensuelle(s), 0 régularisation(s) de charges."
    );
  });

  it("déclenchement manuel des tâches", async () => {
    figerHorloge(instant);
    const jobService = {
      genererTachesDepuisAlertes: vi.fn().mockResolvedValue(0),
      genererTachesRevisionLoyer: vi.fn().mockResolvedValue(0),
      genererTachesQuittanceMensuelle: vi.fn().mockResolvedValue(0),
      genererTachesRegularisationCharges: vi.fn().mockResolvedValue(0)
    };
    const controleur = new TachesController({ findAll: vi.fn().mockResolvedValue([]) } as never, jobService as never);
    await controleur.executerJob();
    expect(jobService.genererTachesRevisionLoyer).toHaveBeenCalledWith(attendu);
    expect(jobService.genererTachesRegularisationCharges).toHaveBeenCalledWith(attendu);
  });
});
