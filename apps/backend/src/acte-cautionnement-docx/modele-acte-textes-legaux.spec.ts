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

  it("décision 10 : mention de l'article 8 au plus près de l'art. 2297, montant en lettres puis en chiffres, sans parenthèses", () => {
    const texte = paragraphes();
    expect(texte).toContain("La Caution recopie elle-même, en entier, dans le cadre ci-dessous, le modèle de mention ci-dessous.");
    expect(texte).toContain(
      "« En me portant caution solidaire de {locataireNom}, je m'engage, en qualité de caution, à payer au Bailleur ce que lui doit le Locataire au titre du contrat de location désigné dans le présent acte, en cas de défaillance de celui-ci, dans la limite d'un montant en principal et accessoires de {plafondLettres}, soit {plafondChiffres} €."
    );
    expect(texte).toContain(
      "Je reconnais ne pouvoir exiger du Bailleur qu'il poursuive d'abord le Locataire ou qu'il divise ses poursuites entre les cautions. »"
    );
    expect(texte.join("\n")).not.toContain("ci-dessus");
  });
});
