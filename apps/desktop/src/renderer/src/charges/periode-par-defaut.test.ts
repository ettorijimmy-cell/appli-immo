import { describe, expect, it } from "vitest";
import { calculerPeriodeParDefaut, messagePeriodeDejaRegularisee } from "./periode-par-defaut";

// Scénario explicitement demandé par Jimmy après avoir repéré un off-by-one
// suspecté : bail commencé il y a plusieurs mois, calcul déclenché
// aujourd'hui, jamais un cas limite d'un jour qui masquerait un décalage
// réel. Confirme que la formule elle-même n'a pas l'off-by-one rapporté —
// le vrai bug était une fuite de l'historique du bail précédent pendant le
// chargement du nouveau (voir ChargesView.tsx).
describe("calculerPeriodeParDefaut", () => {
  it("reprend le début du bail quand aucun bilan n'existe encore (bail commencé plusieurs mois avant un calcul déclenché aujourd'hui)", () => {
    const bail = { dateDebut: "2026-03-15", dateFin: null };
    const resultat = calculerPeriodeParDefaut(null, bail, "2026-10-02");

    expect(resultat.periodeDebut).toBe("2026-03-15");
    // Fin au plus tard la veille (décision du 2026-11-28).
    expect(resultat.periodeFin).toBe("2026-10-01");
  });

  // Commit 7 des petites suites (jour frontière) : le lendemain de la fin
  // du dernier bilan, jamais le même jour (bornes incluses des deux côtés :
  // ce jour était compté dans les deux bilans).
  it("reprend au lendemain de la fin du dernier bilan persisté plutôt qu'au début du bail, si un bilan existe déjà", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: null };
    const bilan = { periodeFin: "2026-01-01" };

    expect(calculerPeriodeParDefaut(bilan, bail, "2026-10-02").periodeDebut).toBe("2026-01-02");
  });

  it("fin du dernier bilan un 31 décembre : reprise au 1er janvier suivant", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: null };
    expect(calculerPeriodeParDefaut({ periodeFin: "2025-12-31" }, bail, "2026-10-02").periodeDebut).toBe("2026-01-01");
  });

  it("plafonne periodeFin à la date de fin réelle du bail s'il est résilié, même si aujourd'hui est postérieur", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: "2026-06-15" };

    expect(calculerPeriodeParDefaut(null, bail, "2026-10-02").periodeFin).toBe("2026-06-15");
  });

  it("retombe sur hier si le bail n'a pas de date de fin (toujours actif)", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: null };

    expect(calculerPeriodeParDefaut(null, bail, "2026-10-02").periodeFin).toBe("2026-10-01");
  });

  it("date de fin du bail égale à aujourd'hui : hier", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: "2026-10-02" };
    expect(calculerPeriodeParDefaut(null, bail, "2026-10-02").periodeFin).toBe("2026-10-01");
  });

  it("retourne periodeDebut vide si aucun bail n'est encore résolu (sélection en cours de chargement)", () => {
    expect(calculerPeriodeParDefaut(null, null, "2026-10-02").periodeDebut).toBe("");
  });
});

// Compléments du 2026-11-28 (commit 7) : le serveur refuse une fin de
// période postérieure à aujourd'hui (Paris) ; la fin proposée ne la dépasse
// donc jamais (bail en préavis : date de fin future).
describe("calculerPeriodeParDefaut : fin au plus tard hier", () => {
  it("bail en préavis, date de fin future : fin proposée = hier", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: "2027-01-31" };
    expect(calculerPeriodeParDefaut(null, bail, "2026-11-28").periodeFin).toBe("2026-11-27");
  });
});

describe("messagePeriodeDejaRegularisee", () => {
  it("bail résilié dont le dernier bilan va jusqu'à la fin du bail (cas n°unique) : toute la période est régularisée", () => {
    const bail = { dateDebut: "2026-08-01", dateFin: "2026-11-10" };
    const bilan = { periodeFin: "2026-11-10" };
    const periode = calculerPeriodeParDefaut(bilan, bail, "2026-11-28");
    expect(periode).toEqual({ periodeDebut: "2026-11-11", periodeFin: "2026-11-10" });
    expect(messagePeriodeDejaRegularisee(periode, bilan, bail)).toBe(
      "Toute la période de ce bail est déjà régularisée (jusqu'au 10/11/2026, date de fin du bail)."
    );
  });

  it("bail en cours dont le dernier bilan finit hier : régularisé jusqu'à hier, prochain bilan à partir d'aujourd'hui", () => {
    const bail = { dateDebut: "2026-01-01", dateFin: null };
    const bilan = { periodeFin: "2026-11-27" };
    const periode = calculerPeriodeParDefaut(bilan, bail, "2026-11-28");
    expect(messagePeriodeDejaRegularisee(periode, bilan, bail)).toBe(
      "La période est déjà régularisée jusqu'au 27/11/2026 : un nouveau bilan pourra commencer le 28/11/2026."
    );
  });

  it("ancien bilan qui dépasse la date de fin du bail : les deux dates, jamais la fin du bilan donnée pour celle du bail", () => {
    const bail = { dateDebut: "2026-08-01", dateFin: "2026-11-10" };
    const bilan = { periodeFin: "2026-12-31" };
    const periode = calculerPeriodeParDefaut(bilan, bail, "2026-11-28");
    expect(messagePeriodeDejaRegularisee(periode, bilan, bail)).toBe(
      "Toute la période de ce bail est déjà régularisée (bilan calculé jusqu'au 31/12/2026, date de fin du bail : 10/11/2026)."
    );
  });

  it("période possible (début ≤ fin) ou pas de bail : aucun message", () => {
    const bail = { dateDebut: "2026-01-01", dateFin: null };
    expect(messagePeriodeDejaRegularisee(calculerPeriodeParDefaut({ periodeFin: "2026-11-26" }, bail, "2026-11-28"), { periodeFin: "2026-11-26" }, bail)).toBeNull();
    expect(messagePeriodeDejaRegularisee(calculerPeriodeParDefaut(null, null, "2026-11-28"), null, null)).toBeNull();
  });
});
