import { describe, expect, it } from "vitest";
import { bailPreselectionnable, bauxSelectionnablesCharges, MESSAGE_SORTIES_ARCHIVEES_ILLISIBLES } from "./baux-selectionnables";

// Écran Charges (petites suites, commit 8) : baux actifs, en préavis ou
// résiliés, plus les baux ARCHIVÉS qui ont une sortie du locataire active
// (un bail résilié s'archive avant sa régularisation de sortie) ; bail
// présélectionné par ?bailId= s'il fait partie de la liste.

const bail = (id: string, statut: "brouillon" | "actif" | "preavis" | "resilie" | "archive") => ({ id, statut });

describe("baux proposés dans l'écran Charges", () => {
  it("actifs, en préavis, résiliés ; archivés seulement avec une sortie active ; jamais les brouillons", () => {
    const baux = [bail("a", "actif"), bail("p", "preavis"), bail("r", "resilie"), bail("x", "archive"), bail("y", "archive"), bail("b", "brouillon")];
    expect(bauxSelectionnablesCharges(baux, new Set(["y"])).map((b) => b.id)).toEqual(["a", "p", "r", "y"]);
    expect(bauxSelectionnablesCharges(baux, new Set()).map((b) => b.id)).toEqual(["a", "p", "r"]);
  });

  it("présélection par ?bailId= : seulement un bail de la liste", () => {
    const proposes = [bail("a", "actif"), bail("y", "archive")];
    expect(bailPreselectionnable("y", proposes)).toBe("y");
    expect(bailPreselectionnable("inconnu", proposes)).toBe("");
    expect(bailPreselectionnable(null, proposes)).toBe("");
  });

  it("lecture d'une sortie impossible : message, jamais silencieux", () => {
    expect(MESSAGE_SORTIES_ARCHIVEES_ILLISIBLES).toBe(
      "Impossible de vérifier la sortie du locataire de certains baux archivés : ils ne sont pas proposés. Rechargez la page."
    );
  });
});
