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
    const bail = { dateDebut: "2026-03-15", dateFin: null, statut: "actif" as const };
    const resultat = calculerPeriodeParDefaut(null, bail, "2026-10-02");

    expect(resultat.periodeDebut).toBe("2026-03-15");
    // Fin au plus tard la veille (décision du 2026-11-28).
    expect(resultat.periodeFin).toBe("2026-10-01");
  });

  // Commit 7 des petites suites (jour frontière) : le lendemain de la fin
  // du dernier bilan, jamais le même jour (bornes incluses des deux côtés :
  // ce jour était compté dans les deux bilans).
  it("reprend au lendemain de la fin du dernier bilan persisté plutôt qu'au début du bail, si un bilan existe déjà", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: null, statut: "actif" as const };
    const bilan = { periodeFin: "2026-01-01" };

    expect(calculerPeriodeParDefaut(bilan, bail, "2026-10-02").periodeDebut).toBe("2026-01-02");
  });

  it("fin du dernier bilan un 31 décembre : reprise au 1er janvier suivant", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: null, statut: "actif" as const };
    expect(calculerPeriodeParDefaut({ periodeFin: "2025-12-31" }, bail, "2026-10-02").periodeDebut).toBe("2026-01-01");
  });

  it("plafonne periodeFin à la date de fin réelle du bail s'il est résilié, même si aujourd'hui est postérieur", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: "2026-06-15", statut: "resilie" as const };

    expect(calculerPeriodeParDefaut(null, bail, "2026-10-02").periodeFin).toBe("2026-06-15");
  });

  it("retombe sur hier si le bail n'a pas de date de fin (toujours actif)", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: null, statut: "actif" as const };

    expect(calculerPeriodeParDefaut(null, bail, "2026-10-02").periodeFin).toBe("2026-10-01");
  });

  it("date de fin du bail égale à aujourd'hui : hier", () => {
    const bail = { dateDebut: "2025-01-01", dateFin: "2026-10-02", statut: "preavis" as const };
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
    const bail = { dateDebut: "2025-01-01", dateFin: "2027-01-31", statut: "preavis" as const };
    expect(calculerPeriodeParDefaut(null, bail, "2026-11-28").periodeFin).toBe("2026-11-27");
  });
});

// Décision du 2026-12-02 (21 h 20) : le serveur refuse une fin de période
// postérieure à la date de fin du bail. La fin proposée ne la dépasse
// jamais, quelle que soit sa position par rapport à hier.
describe("calculerPeriodeParDefaut : jamais au-delà de la date de fin du bail", () => {
  const AUJOURDHUI = "2026-11-28";
  for (const dateFin of ["2026-06-30", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2027-06-30"]) {
    it(`date de fin du bail ${dateFin} : fin proposée ≤ date de fin et ≤ hier`, () => {
      for (const statut of ["preavis", "resilie", "archive"] as const) {
        const { periodeFin } = calculerPeriodeParDefaut({ periodeFin: "2026-03-31" }, { dateDebut: "2026-01-01", dateFin, statut }, AUJOURDHUI);
        expect(periodeFin <= dateFin, `${statut} ${periodeFin}`).toBe(true);
        expect(periodeFin <= "2026-11-27", `${statut} ${periodeFin}`).toBe(true);
        expect(periodeFin, statut).toBe(dateFin < "2026-11-27" ? dateFin : "2026-11-27");
      }
    });
  }
});

// Choix (a) du 2026-12-02 : sur un bail ACTIF, la date de fin (celle du
// contrat, reconduit tacitement) ne borne pas la régularisation, comme côté
// serveur (dateFinBornanteRegularisation, packages/core).
describe("calculerPeriodeParDefaut et messagePeriodeDejaRegularisee : bail actif avec une date de fin passée", () => {
  const bail = { dateDebut: "2025-01-01", dateFin: "2026-06-30", statut: "actif" as const };

  it("fin proposée = hier, pas la date de fin du contrat", () => {
    expect(calculerPeriodeParDefaut({ periodeFin: "2025-12-31" }, bail, "2026-11-28")).toEqual({
      periodeDebut: "2026-01-01",
      periodeFin: "2026-11-27"
    });
  });

  it("dernier bilan jusqu'à la date de fin du contrat : la période suivante est proposée, jamais « toute la période est régularisée »", () => {
    const bilan = { periodeFin: "2026-06-30" };
    const periode = calculerPeriodeParDefaut(bilan, bail, "2026-11-28");
    expect(periode).toEqual({ periodeDebut: "2026-07-01", periodeFin: "2026-11-27" });
    expect(messagePeriodeDejaRegularisee(periode, bilan, bail)).toBeNull();
  });

  it("dernier bilan jusqu'à hier : « déjà régularisée jusqu'au … », sans parler de la date de fin du bail", () => {
    const bilan = { periodeFin: "2026-11-27" };
    expect(messagePeriodeDejaRegularisee(calculerPeriodeParDefaut(bilan, bail, "2026-11-28"), bilan, bail)).toBe(
      "La période est déjà régularisée jusqu'au 27/11/2026 : un nouveau bilan pourra commencer le 28/11/2026."
    );
  });
});

describe("messagePeriodeDejaRegularisee", () => {
  it("bail résilié dont le dernier bilan va jusqu'à la fin du bail (cas n°unique) : toute la période est régularisée", () => {
    const bail = { dateDebut: "2026-08-01", dateFin: "2026-11-10", statut: "resilie" as const };
    const bilan = { periodeFin: "2026-11-10" };
    const periode = calculerPeriodeParDefaut(bilan, bail, "2026-11-28");
    expect(periode).toEqual({ periodeDebut: "2026-11-11", periodeFin: "2026-11-10" });
    expect(messagePeriodeDejaRegularisee(periode, bilan, bail)).toBe(
      "Toute la période de ce bail est déjà régularisée (jusqu'au 10/11/2026, date de fin du bail)."
    );
  });

  it("bail en cours dont le dernier bilan finit hier : régularisé jusqu'à hier, prochain bilan à partir d'aujourd'hui", () => {
    const bail = { dateDebut: "2026-01-01", dateFin: null, statut: "actif" as const };
    const bilan = { periodeFin: "2026-11-27" };
    const periode = calculerPeriodeParDefaut(bilan, bail, "2026-11-28");
    expect(messagePeriodeDejaRegularisee(periode, bilan, bail)).toBe(
      "La période est déjà régularisée jusqu'au 27/11/2026 : un nouveau bilan pourra commencer le 28/11/2026."
    );
  });

  it("ancien bilan qui dépasse la date de fin du bail : les deux dates, jamais la fin du bilan donnée pour celle du bail", () => {
    const bail = { dateDebut: "2026-08-01", dateFin: "2026-11-10", statut: "resilie" as const };
    const bilan = { periodeFin: "2026-12-31" };
    const periode = calculerPeriodeParDefaut(bilan, bail, "2026-11-28");
    expect(messagePeriodeDejaRegularisee(periode, bilan, bail)).toBe(
      "Toute la période de ce bail est déjà régularisée (bilan calculé jusqu'au 31/12/2026, date de fin du bail : 10/11/2026)."
    );
  });

  it("période possible (début ≤ fin) ou pas de bail : aucun message", () => {
    const bail = { dateDebut: "2026-01-01", dateFin: null, statut: "actif" as const };
    expect(messagePeriodeDejaRegularisee(calculerPeriodeParDefaut({ periodeFin: "2026-11-26" }, bail, "2026-11-28"), { periodeFin: "2026-11-26" }, bail)).toBeNull();
    expect(messagePeriodeDejaRegularisee(calculerPeriodeParDefaut(null, null, "2026-11-28"), null, null)).toBeNull();
  });
});
