import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

// Décision 35 du 2026-12-17 : le modèle de quittance manquait dans l'image
// de production, sans qu'aucun test ne le voie. Tout modèle Word lu par un
// service doit être versionné dans assets/ à côté de lui ET copié dans
// dist/ au build (nest-cli.json), seul dossier embarqué dans l'image.
const SRC = path.join(__dirname, "..");
const DIST = path.join(SRC, "..", "dist");

const MODULES_AVEC_MODELE = readdirSync(SRC).filter((dossier) => {
  const service = path.join(SRC, dossier, `${dossier}.service.ts`);
  return existsSync(service) && readFileSync(service, "utf8").includes("_TEMPLATE_PATH");
});

function modeleParDefaut(dossier: string): string {
  const source = readFileSync(path.join(SRC, dossier, `${dossier}.service.ts`), "utf8");
  return /path\.join\(__dirname, "assets", "([^"]+\.docx)"\)/.exec(source)?.[1] ?? "(chemin par défaut hors de assets/)";
}

describe("modèles Word embarqués dans l'image", () => {
  it("les quatre générateurs de documents Word sont bien vus par ce test", () => {
    expect([...MODULES_AVEC_MODELE].sort()).toEqual([
      "acte-cautionnement-docx",
      "bail-document-docx",
      "etat-des-lieux-document-docx",
      "quittance-document-docx"
    ]);
  });

  it.each(MODULES_AVEC_MODELE)("%s : modèle versionné dans assets/ et copié par le build", (dossier) => {
    const modele = modeleParDefaut(dossier);
    expect(existsSync(path.join(SRC, dossier, "assets", modele)), modele).toBe(true);
    const nestCli = JSON.parse(readFileSync(path.join(SRC, "..", "nest-cli.json"), "utf8")) as {
      compilerOptions: { assets: { include: string }[] };
    };
    expect(nestCli.compilerOptions.assets.map((a) => a.include)).toContain(`${dossier}/assets/**/*`);
  });

  // Seulement après un build (`pnpm --filter backend build`) : en CI, les
  // tests tournent avant, le contrôle ci-dessus suffit alors.
  it.skipIf(!existsSync(path.join(DIST, "main.js"))).each(MODULES_AVEC_MODELE)(
    "%s : modèle présent dans dist/, identique à la source",
    (dossier) => {
      const modele = modeleParDefaut(dossier);
      const copie = path.join(DIST, dossier, "assets", modele);
      expect(existsSync(copie), `${copie} absent : relancer pnpm --filter backend build`).toBe(true);
      expect(statSync(copie).size).toBe(statSync(path.join(SRC, dossier, "assets", modele)).size);
    }
  );
});
