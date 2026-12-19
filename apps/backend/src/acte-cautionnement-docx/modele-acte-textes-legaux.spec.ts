import { readFileSync } from "fs";
import path from "path";
import PizZip from "pizzip";
import { describe, expect, it } from "vitest";

// Changements issus des textes légaux (décision 2 de Jimmy du 2026-12-19),
// vérifiés sur le texte brut du modèle réel de l'acte de cautionnement
// (modifié par scripts/modifier-modeles-word.mjs).

const MODELE = path.join(__dirname, "assets", "modele-acte-cautionnement.docx");

function paragraphes(): string[] {
  const xml = new PizZip(readFileSync(MODELE)).file("word/document.xml")!.asText();
  return xml
    .split("</w:p>")
    .map((p) => [...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(""))
    .filter((t) => t.trim() !== "");
}

describe("acte de cautionnement — textes légaux du 2026-12-19", () => {
  it("point 6 : plus de « Lu et approuvé, bon pour caution solidaire » ; simple ligne « Signature : » pour la caution", () => {
    const texte = paragraphes();
    expect(texte.join("\n")).not.toContain("Lu et approuvé");
    expect(texte.slice(-3)).toEqual(["LA CAUTION", "Nom :", "Signature :"]);
  });
});
