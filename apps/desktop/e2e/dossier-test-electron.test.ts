import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { refusSuppressionDossierTest } from "./dossier-test-electron.mjs";

const TEMP_SYSTEME = resolve("/systeme/temp");

describe("refusSuppressionDossierTest (lanceur de l'essai Electron)", () => {
  it("dossier de test directement sous le temp du système : suppression permise", () => {
    expect(refusSuppressionDossierTest(join(TEMP_SYSTEME, "briky-e2e-x1"), TEMP_SYSTEME)).toBeNull();
  });

  it("chemin vide ou relatif : refus", () => {
    expect(refusSuppressionDossierTest("", TEMP_SYSTEME)).toMatch(/chemin absolu/);
    expect(refusSuppressionDossierTest("briky-e2e-x1", TEMP_SYSTEME)).toMatch(/chemin absolu/);
  });

  it("segment « .. » : refus", () => {
    expect(refusSuppressionDossierTest(`${TEMP_SYSTEME}/a/../briky-e2e-x1`, TEMP_SYSTEME)).toMatch(/« \.\. »/);
  });

  it("pas directement sous le temp du système : refus (le temp lui-même compris)", () => {
    expect(refusSuppressionDossierTest(join(TEMP_SYSTEME, "a", "briky-e2e-x1"), TEMP_SYSTEME)).toMatch(/directement sous/);
    expect(refusSuppressionDossierTest(TEMP_SYSTEME, TEMP_SYSTEME)).toMatch(/directement sous/);
    expect(refusSuppressionDossierTest(join(resolve("/appdata"), "briky-e2e-x1"), TEMP_SYSTEME)).toMatch(
      /directement sous/
    );
  });

  it("préfixe briky-e2e- absent : refus", () => {
    expect(refusSuppressionDossierTest(join(TEMP_SYSTEME, "Briky"), TEMP_SYSTEME)).toMatch(/briky-e2e-/);
  });
});
