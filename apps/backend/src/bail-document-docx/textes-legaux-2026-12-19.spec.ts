import { readFileSync } from "fs";
import path from "path";
import PizZip from "pizzip";
import { describe, expect, it } from "vitest";

// Changements issus des textes légaux (décision 2 de Jimmy du 2026-12-19,
// tmp/decisions-reponses-ia.md), vérifiés sur le texte brut des DEUX
// fichiers .docx du bail (modèle réel ET fixture de test, modifiés
// ensemble par scripts/modifier-modeles-word.mjs).

const MODELE_REEL = path.join(__dirname, "assets", "modele-bail.docx");
const MODELE_FIXTURE = path.join(__dirname, "__fixtures__", "modele-bail-test.docx");

function texteDuModele(cheminDocx: string): string {
  const zip = new PizZip(readFileSync(cheminDocx));
  const xml = zip.file("word/document.xml")!.asText();
  return [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
}

describe.each([
  ["modèle réel (assets/modele-bail.docx)", MODELE_REEL],
  ["fixture de test (__fixtures__/modele-bail-test.docx)", MODELE_FIXTURE]
])("bail — textes légaux du 2026-12-19 — %s", (_label, chemin) => {
  const texte = texteDuModele(chemin);

  it("point 25 : provisions sur charges avec régularisation annuelle, jamais « forfait » (art. 23, art. 25-10 1°)", () => {
    expect(texte).not.toContain("forfait");
    expect(texte).toContain(
      "Le paiement de ces charges donnera lieu au paiement de provisions mensuelles justifiées par les résultats constatés par l’année précédente ou par l’état prévisionnel des dépenses pour l’année en cours. Ces provisions font l’objet d’une régularisation annuelle."
    );
  });

  it("point 9 : sans caution, « Garantie Visale – n° … » si Visale, sinon « Néant »", () => {
    expect(texte).toContain(
      "{^aGarant}{#garantieVisale}Garantie Visale – n° {numéro contrat Visale}{/garantieVisale}{^garantieVisale}Néant{/garantieVisale}{/aGarant}"
    );
    expect(texte.split("Néant").length - 1).toBe(1);
  });

  it("point 10 : nationalité de la caution plus imprimée (ni libellé ni balise)", () => {
    expect(texte).not.toContain("Nationalité");
    expect(texte).not.toContain("nationalité caution");
    expect(texte).toContain("à : {ville de naissance caution }");
  });
});
