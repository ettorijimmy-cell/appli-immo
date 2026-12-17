import { describe, expect, it } from "vitest";
import { refusRembourseAuDelaDuRecuBail, type RemboursementActifBail } from "./plafond-rembourse-bail";

const r = (id: string, montantRembourse: string, dateRemboursement: string, type: RemboursementActifBail["type"] = "trop_percu") => ({
  id,
  type,
  montantRembourse,
  dateRemboursement
});

describe("refusRembourseAuDelaDuRecuBail (décision 16)", () => {
  it("accepte un total remboursé égal au total reçu", () => {
    expect(refusRembourseAuDelaDuRecuBail("Impossible", 15000, [r("a", "100.00", "2026-03-01"), r("b", "50.00", "2026-03-02")])).toBeNull();
  });

  it("accepte un bail sans remboursement, même sans rien reçu", () => {
    expect(refusRembourseAuDelaDuRecuBail("Impossible", 0, [])).toBeNull();
  });

  it("nomme le seul remboursement le plus récent quand il suffit à couvrir le dépassement", () => {
    const message = refusRembourseAuDelaDuRecuBail("Impossible d'annuler ce versement", 10000, [
      r("a", "80.00", "2026-03-01"),
      r("b", "40.00", "2026-04-10", "depot_garantie")
    ]);
    expect(message).toBe(
      "Impossible d'annuler ce versement : 120,00 € ont été remboursés sur ce bail, il n'en resterait que 100,00 € reçus. Archivez d'abord le remboursement de dépôt de garantie du 10/04/2026 (40,00 €)."
    );
  });

  it("nomme plusieurs remboursements, du plus récent au plus ancien, jusqu'à couvrir le dépassement", () => {
    const message = refusRembourseAuDelaDuRecuBail("Impossible", 5000, [
      r("a", "30.00", "2026-01-05"),
      r("b", "30.00", "2026-02-05"),
      r("c", "30.00", "2026-03-05")
    ]);
    expect(message).toBe(
      "Impossible : 90,00 € ont été remboursés sur ce bail, il n'en resterait que 50,00 € reçus. Archivez d'abord les remboursements de trop-perçu du 05/03/2026 (30,00 €) et de trop-perçu du 05/02/2026 (30,00 €)."
    );
  });

  it("départage deux remboursements du même jour par l'ordre de création (id)", () => {
    const message = refusRembourseAuDelaDuRecuBail("Impossible", 1000, [
      r("0190-a", "10.00", "2026-03-05"),
      r("0190-b", "10.00", "2026-03-05")
    ]);
    expect(message).toContain("Archivez d'abord le remboursement de trop-perçu du 05/03/2026 (10,00 €).");
  });

  it("compte une retenue totale (0 €) sans jamais la nommer inutilement", () => {
    const message = refusRembourseAuDelaDuRecuBail("Impossible", 0, [
      r("a", "20.00", "2026-01-05"),
      r("b", "0.00", "2026-02-05", "depot_garantie")
    ]);
    expect(message).toContain("Archivez d'abord le remboursement de trop-perçu du 05/01/2026 (20,00 €).");
  });
});
