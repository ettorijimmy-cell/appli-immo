// Modifie le TEXTE des modèles Word (.docx) du backend, point par point
// (changements issus des textes légaux, décision 2 de Jimmy du
// 2026-12-19, tmp/decisions-reponses-ia.md).
//
// Règle : un modèle Word ne se modifie que par ce script, relu, qui change
// seulement le texte visé. Chaque remplacement porte sur un extrait exact
// du XML de word/document.xml, qui doit y figurer UNE seule fois (sinon :
// arrêt, rien n'est écrit) ; le reste du fichier est réécrit tel quel. Le
// script affiche le texte du paragraphe avant et après.
//
// Aucune dépendance ajoutée : PizZip, déjà utilisé par le backend pour
// lire et générer ces modèles.
//
// Usage (racine du dépôt) : node scripts/modifier-modeles-word.mjs <point>
//   point : bail-meuble-provisions | acte-signature | bail-visale | bail-nationalite
//           | acte-mention
// Un point déjà appliqué est signalé et ignoré (le texte « après » est
// déjà présent) : relancer ne change rien.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const racine = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(resolve(racine, "apps/backend/package.json"));
const PizZip = require("pizzip");

const BAIL = [
  "apps/backend/src/bail-document-docx/assets/modele-bail.docx",
  "apps/backend/src/bail-document-docx/__fixtures__/modele-bail-test.docx"
];
const ACTE = ["apps/backend/src/acte-cautionnement-docx/assets/modele-acte-cautionnement.docx"];

const POINTS = {
  // Point 25 : provisions sur charges seulement, régularisation annuelle
  // (loi n° 89-462, art. 23 et art. 25-10 1°). Phrase commune au vide et
  // au meublé (un seul modèle).
  "bail-meuble-provisions": {
    fichiers: BAIL,
    remplacements: [
      {
        avant:
          "<w:t>Le paiement de ces charges donnera lieu au paiement de provisions ou forfait mensuelles justifiées par les résultats constatés par l’année précédente ou par l’état prévisionnel des dépenses pour l’année en cours.</w:t>",
        apres:
          "<w:t>Le paiement de ces charges donnera lieu au paiement de provisions mensuelles justifiées par les résultats constatés par l’année précédente ou par l’état prévisionnel des dépenses pour l’année en cours. Ces provisions font l’objet d’une régularisation annuelle.</w:t>"
      }
    ]
  },
  // Point 6 : mention « Lu et approuvé, bon pour caution solidaire » retirée
  // (non exigée par l'art. 2297 du Code civil) ; simple ligne de signature,
  // comme le bailleur et le locataire.
  "acte-signature": {
    fichiers: ACTE,
    remplacements: [
      {
        avant: "<w:t>Signature précédée de la mention « Lu et approuvé, bon pour caution solidaire ».</w:t>",
        apres: "<w:t>Signature :</w:t>"
      }
    ]
  },
  // Décision 10 (2026-12-19) : mention de l'article 8 de l'acte reprise au
  // plus près des mots de l'art. 2297 du Code civil, montant en toutes
  // lettres puis en chiffres, sans parenthèses ; coquille de la consigne
  // (« ci-dessus » → « ci-dessous »).
  "acte-mention": {
    fichiers: ACTE,
    remplacements: [
      {
        avant:
          "<w:t xml:space=\"preserve\">La Caution recopie elle-même, en entier, dans le cadre ci-dessous, le modèle de mention ci-dessus.</w:t>",
        apres:
          "<w:t xml:space=\"preserve\">La Caution recopie elle-même, en entier, dans le cadre ci-dessous, le modèle de mention ci-dessous.</w:t>"
      },
      {
        avant:
          "<w:t xml:space=\"preserve\">« En me portant caution solidaire de {locataireNom}, je m'engage à payer au Bailleur, en cas de défaillance du Locataire, les sommes dues au titre du contrat de location désigné dans le présent acte, dans la limite du montant maximal de {plafondChiffres} € ({plafondLettres}), comprenant le principal et les accessoires.</w:t>",
        apres:
          "<w:t xml:space=\"preserve\">« En me portant caution solidaire de {locataireNom}, je m'engage, en qualité de caution, à payer au Bailleur ce que lui doit le Locataire au titre du contrat de location désigné dans le présent acte, en cas de défaillance de celui-ci, dans la limite d'un montant en principal et accessoires de {plafondLettres}, soit {plafondChiffres} €.</w:t>"
      },
      {
        avant:
          "<w:t xml:space=\"preserve\">Je reconnais que, compte tenu de la nature solidaire de mon engagement, je ne peux pas exiger du Bailleur qu'il poursuive d'abord le Locataire ni qu'il divise ses poursuites entre les différentes cautions éventuelles. »</w:t>",
        apres:
          "<w:t xml:space=\"preserve\">Je reconnais ne pouvoir exiger du Bailleur qu'il poursuive d'abord le Locataire ou qu'il divise ses poursuites entre les cautions. »</w:t>"
      }
    ]
  },
  // Point 9 : garantie Visale imprimée dans la rubrique des garants au lieu
  // de « Néant » (balises garantieVisale / numéro contrat Visale posées par
  // bail-document-docx.service.ts).
  "bail-visale": {
    fichiers: BAIL,
    remplacements: [
      {
        avant: "{^aGarant}Néant{/aGarant}",
        apres:
          "{^aGarant}{#garantieVisale}Garantie Visale – n° {numéro contrat Visale}{/garantieVisale}{^garantieVisale}Néant{/garantieVisale}{/aGarant}"
      }
    ]
  },
  // Point 10 : la nationalité de la caution n'est plus demandée ni
  // imprimée (art. 22-1 : la caution ne peut être refusée au motif de sa
  // nationalité).
  "bail-nationalite": {
    fichiers: BAIL,
    remplacements: [
      {
        avant:
          '<w:t>{ville de naissance caution }</w:t></w:r><w:r w:rsidRPr="006974E4"><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr><w:tab/><w:t xml:space="preserve">Nationalité :  </w:t></w:r><w:r w:rsidR="005E7CA4"><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr><w:t>{nationalité caution}</w:t></w:r>',
        apres: "<w:t>{ville de naissance caution }</w:t></w:r>"
      }
    ]
  }
};

function texteDuParagraphe(xml, position) {
  const debut = xml.lastIndexOf("<w:p ", position);
  const fin = xml.indexOf("</w:p>", position);
  return [...xml.slice(debut, fin).matchAll(/<w:t[^>]*>([^<]*)<\/w:t>|<w:tab\/>/g)]
    .map((m) => (m[0] === "<w:tab/>" ? "\t" : m[1]))
    .join("");
}

function occurrences(texte, extrait) {
  let n = 0;
  for (let i = texte.indexOf(extrait); i >= 0; i = texte.indexOf(extrait, i + 1)) n++;
  return n;
}

const nomPoint = process.argv[2];
const point = POINTS[nomPoint];
if (!point) {
  console.error(`Point inconnu : ${nomPoint ?? "(aucun)"}. Points : ${Object.keys(POINTS).join(", ")}`);
  process.exit(1);
}

for (const relatif of point.fichiers) {
  const chemin = resolve(racine, relatif);
  const zip = new PizZip(readFileSync(chemin));
  let xml = zip.file("word/document.xml").asText();
  let change = false;
  for (const { avant, apres } of point.remplacements) {
    const nAvant = occurrences(xml, avant);
    if (nAvant === 0 && occurrences(xml, apres) === 1) {
      console.log(`${relatif} : déjà appliqué.`);
      continue;
    }
    if (nAvant !== 1) {
      console.error(`${relatif} : extrait « avant » trouvé ${nAvant} fois (attendu 1). Rien n'est écrit.`);
      process.exit(1);
    }
    const position = xml.indexOf(avant);
    console.log(`\n${relatif}\n  AVANT : ${texteDuParagraphe(xml, position)}`);
    xml = xml.replace(avant, () => apres);
    console.log(`  APRÈS : ${texteDuParagraphe(xml, position)}`);
    change = true;
  }
  if (change) {
    zip.file("word/document.xml", xml);
    writeFileSync(chemin, zip.generate({ type: "nodebuffer", compression: "DEFLATE" }));
  }
}
