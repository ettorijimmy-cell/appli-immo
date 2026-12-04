import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { dossierUserDataDeTest, type EntreeDossierTest } from "./dossier-test";

// Chemins construits avec node:path : mêmes tests sous Windows (poste) et
// Linux (CI).
const TEMP_SYSTEME = resolve("/systeme/temp");
const USERDATA_PAR_DEFAUT = resolve("/utilisateur/appdata/Briky");
const DOSSIER_VALIDE = join(TEMP_SYSTEME, "briky-e2e-a1b2c3");

function entree(modifs: Partial<EntreeDossierTest> = {}): EntreeDossierTest {
  return {
    valeur: DOSSIER_VALIDE,
    isPackaged: false,
    dossierTemporaireSysteme: TEMP_SYSTEME,
    userDataParDefaut: USERDATA_PAR_DEFAUT,
    contenuDossier: [],
    ...modifs
  };
}

describe("dossierUserDataDeTest", () => {
  it("variable absente : null, rien ne change", () => {
    expect(dossierUserDataDeTest(entree({ valeur: undefined }))).toBeNull();
  });

  it("variable absente dans un build packagé : null aussi (aucun effet sur l'installeur)", () => {
    expect(dossierUserDataDeTest(entree({ valeur: undefined, isPackaged: true }))).toBeNull();
  });

  it("dossier valide : rendu tel quel", () => {
    expect(dossierUserDataDeTest(entree())).toBe(DOSSIER_VALIDE);
  });

  it("refus 1 : build packagé", () => {
    expect(() => dossierUserDataDeTest(entree({ isPackaged: true }))).toThrow(/application packagée/);
  });

  it("refus 2 : chemin non absolu (et chaîne vide)", () => {
    expect(() => dossierUserDataDeTest(entree({ valeur: "briky-e2e-a1b2c3" }))).toThrow(/chemin absolu/);
    expect(() => dossierUserDataDeTest(entree({ valeur: "" }))).toThrow(/chemin absolu/);
  });

  it("refus 3 : pas directement sous le dossier temporaire du système", () => {
    const tropProfond = join(TEMP_SYSTEME, "sous-dossier", "briky-e2e-a1b2c3");
    const ailleurs = join(resolve("/ailleurs"), "briky-e2e-a1b2c3");
    const remontee = `${TEMP_SYSTEME}${"/"}x${"/"}..${"/"}briky-e2e-a1b2c3`;
    expect(() => dossierUserDataDeTest(entree({ valeur: tropProfond }))).toThrow(/directement sous/);
    expect(() => dossierUserDataDeTest(entree({ valeur: ailleurs }))).toThrow(/directement sous/);
    expect(() => dossierUserDataDeTest(entree({ valeur: remontee }))).toThrow(/« \.\. »/);
    expect(() => dossierUserDataDeTest(entree({ valeur: TEMP_SYSTEME }))).toThrow(/directement sous/);
  });

  it("refus 4 : préfixe briky-e2e- absent", () => {
    expect(() => dossierUserDataDeTest(entree({ valeur: join(TEMP_SYSTEME, "Briky") }))).toThrow(/briky-e2e-/);
    expect(() => dossierUserDataDeTest(entree({ valeur: join(TEMP_SYSTEME, "e2e-briky-1") }))).toThrow(/briky-e2e-/);
  });

  it("refus 5 : userData par défaut, son parent ou son enfant", () => {
    // Le dossier valide EST le userData par défaut.
    expect(() => dossierUserDataDeTest(entree({ userDataParDefaut: DOSSIER_VALIDE }))).toThrow(/userData par défaut/);
    // Le userData par défaut est DANS le dossier de test.
    expect(() =>
      dossierUserDataDeTest(entree({ userDataParDefaut: join(DOSSIER_VALIDE, "Briky") }))
    ).toThrow(/userData par défaut/);
    // Le dossier de test est DANS le userData par défaut.
    expect(() => dossierUserDataDeTest(entree({ userDataParDefaut: TEMP_SYSTEME }))).toThrow(/userData par défaut/);
  });

  it("refus 6 : dossier absent ou non vide", () => {
    expect(() => dossierUserDataDeTest(entree({ contenuDossier: null }))).toThrow(/absent/);
    expect(() => dossierUserDataDeTest(entree({ contenuDossier: ["powersync.db"] }))).toThrow(/pas vide/);
  });
});
