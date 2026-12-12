import { readFileSync } from "fs";
import path from "path";
import PizZip from "pizzip";
import { describe, expect, it } from "vitest";

// Mention d'information RGPD (décisions de Jimmy du 2026-12-12,
// tmp/decisions-rgpd.md) : vérifiée sur le texte brut des DEUX fichiers
// .docx (modèle réel ET fixture de test, à mettre à jour ensemble, voir
// bail-document-docx.integration.spec.ts) — article à part, titre au style
// des autres articles, entre « ELECTION DE DOMICILE » et « PIECES
// ANNEXEES AU CONTRAT, CLES », hors de toute section vide/meublé.

const MODELE_REEL = path.join(__dirname, "assets", "modele-bail.docx");
const MODELE_FIXTURE = path.join(__dirname, "__fixtures__", "modele-bail-test.docx");

// Texte validé par Jimmy, à partir de « traite vos données… » (le début
// dépend du bailleur, décision 3) — jamais reformulé. Apostrophes
// typographiques (’), comme le reste du bail (décision 7 du 2026-12-12).
const TEXTE_RGPD_APRES_BAILLEUR =
  ", traite vos données personnelles pour étudier votre candidature, conclure et exécuter le bail, encaisser les loyers, établir les états des lieux et respecter ses obligations légales, comptables et fiscales. Ces traitements reposent sur l’exécution du contrat ou de mesures précontractuelles, sur des obligations légales et, pour la conservation des échanges, sur l’intérêt légitime du bailleur. Seul le bailleur y a accès ; elles sont hébergées par ses prestataires techniques et ne sont ni vendues ni cédées. Les justificatifs d’un candidat non retenu sont détruits dans les 3 mois. Les données du locataire sont conservées pendant le bail, puis 3 ans après la clôture de ses comptes, et plus longtemps lorsque la loi l’impose ou en cas de litige. Vous pouvez accéder à vos données, les faire rectifier ou effacer, en limiter l’usage ou vous y opposer, en écrivant à gestion.gemora@gmail.com. Vous pouvez aussi saisir la CNIL (www.cnil.fr).";

function paragraphesDuModele(cheminDocx: string): string[] {
  const zip = new PizZip(readFileSync(cheminDocx));
  const xml = zip.file("word/document.xml")!.asText();
  return xml
    .split("</w:p>")
    .map((p) => [...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(""))
    .filter((t) => t.trim() !== "");
}

describe.each([
  ["modèle réel (assets/modele-bail.docx)", MODELE_REEL],
  ["fixture de test (__fixtures__/modele-bail-test.docx)", MODELE_FIXTURE]
])("mention d'information RGPD — %s", (_label, chemin) => {
  const paragraphes = paragraphesDuModele(chemin);
  const indexTitre = paragraphes.findIndex((p) => p.trim() === "PROTECTION DES DONNEES PERSONNELLES");

  it("titre à part, entre « ELECTION DE DOMICILE » (et son texte) et « PIECES ANNEXEES AU CONTRAT, CLES »", () => {
    expect(paragraphes.filter((p) => p.includes("PROTECTION DES DONNEES PERSONNELLES"))).toHaveLength(1);
    expect(paragraphes[indexTitre - 2]?.trim()).toBe("ELECTION DE DOMICILE");
    expect(paragraphes[indexTitre - 1]).toContain("les parties font élection de domicile");
    expect(paragraphes[indexTitre + 2]?.trim()).toBe("PIECES ANNEXEES AU CONTRAT, CLES");
  });

  it("texte exact, début SCI / nom propre selon representantSci (décision 3)", () => {
    expect(paragraphes[indexTitre + 1]).toBe(
      "{#representantSci}La {libellé bailleur RGPD}, {adresse bailleur RGPD}, représentée par son gérant{/representantSci}" +
        "{^representantSci}{libellé bailleur RGPD}, {adresse bailleur RGPD}{/representantSci}" +
        TEXTE_RGPD_APRES_BAILLEUR
    );
  });

  it("titre au même style que les autres articles (même paragraphe que « ELECTION DE DOMICILE », dans un cadre)", () => {
    const xml = new PizZip(readFileSync(chemin)).file("word/document.xml")!.asText();
    const styleTitre = (libelle: string) => {
      const fin = xml.indexOf(libelle);
      const debut = xml.lastIndexOf("<w:p ", fin);
      return xml
        .slice(debut, fin)
        .replace(/ w14:paraId="[^"]*"| w14:textId="[^"]*"/g, "")
        .replace(/ xml:space="preserve"/g, "");
    };
    expect(styleTitre("PROTECTION DES DONNEES PERSONNELLES")).toBe(styleTitre("PIECES ANNEXEES AU CONTRAT, CLES"));
  });

  it("hors de toute section vide/meublé : aucun {#meuble} ni {^meuble} ouvert autour", () => {
    const avant = paragraphes.slice(0, indexTitre).join("");
    const ouverts = (avant.match(/\{[#^]meuble\}/g) ?? []).length;
    const fermes = (avant.match(/\{\/meuble\}/g) ?? []).length;
    expect(ouverts).toBe(fermes);
  });
});
