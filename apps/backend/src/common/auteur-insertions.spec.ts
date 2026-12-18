import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Décision 1 (lot 1c) : toute création d'une ligne métier renseigne
// updated_by — l'utilisateur à l'écran (RequestContextService, null hors
// requête), null explicite pour ce qu'écrit un job. Ce test lit le code du
// backend : chaque `.insert(table)` hors tests doit écrire `updatedBy`
// dans la même instruction. Un oubli dans une nouvelle insertion le fait
// échouer, avec le fichier et la ligne.
//
// Limite : contrôle textuel. Il ne vérifie pas la VALEUR (utilisateur ou
// null), seulement qu'elle a été choisie ; ni une insertion faite hors de
// apps/backend/src (scripts de seed, packages/db).

// Tables sans colonne updated_by (docs/data-dictionary.md) : le journal
// d'audit porte son propre utilisateur_id ; indices_irl est une donnée
// publique de l'INSEE, écrite par le job.
const TABLES_SANS_AUTEUR = new Set(["journalAudit", "indicesIrl"]);

const RACINE = join(__dirname, "..");

function fichiersSources(dossier: string): string[] {
  return readdirSync(dossier).flatMap((nom) => {
    const chemin = join(dossier, nom);
    if (statSync(chemin).isDirectory()) {
      return fichiersSources(chemin);
    }
    return /\.ts$/.test(nom) && !/\.(spec|test)\.ts$/.test(nom) ? [chemin] : [];
  });
}

interface Insertion {
  emplacement: string;
  table: string;
  instruction: string;
}

// Instruction : du `.insert(` jusqu'à la première ligne terminée par « ; »
// (au plus 80 lignes).
function insertions(): Insertion[] {
  const resultat: Insertion[] = [];
  for (const fichier of fichiersSources(RACINE)) {
    const lignes = readFileSync(fichier, "utf8").split(/\r?\n/);
    lignes.forEach((ligne, index) => {
      const debut = ligne.indexOf(".insert(");
      if (debut === -1) {
        return;
      }
      const morceaux = [ligne.slice(debut)];
      for (let suivante = index + 1; suivante < lignes.length && suivante <= index + 80; suivante++) {
        if (/;\s*$/.test(morceaux[morceaux.length - 1]!)) {
          break;
        }
        morceaux.push(lignes[suivante]!);
      }
      const instruction = morceaux.join("\n");
      const table = /\.insert\(\s*(\w+)/.exec(instruction)?.[1] ?? "?";
      resultat.push({ emplacement: `${relative(RACINE, fichier)}:${index + 1}`, table, instruction });
    });
  }
  return resultat;
}

describe("auteur de chaque saisie (décision 1)", () => {
  const toutes = insertions();

  it("trouve les insertions du backend (le contrôle ne tourne pas à vide)", () => {
    expect(toutes.length).toBeGreaterThan(60);
  });

  it("chaque insertion d'une table métier écrit updatedBy (utilisateur, ou null pour un job)", () => {
    const oublis = toutes
      .filter((i) => !TABLES_SANS_AUTEUR.has(i.table) && !/\bupdatedBy\b/.test(i.instruction))
      .map((i) => `${i.emplacement} (${i.table})`);
    expect(oublis).toEqual([]);
  });
});
