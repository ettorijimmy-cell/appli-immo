import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { construireServiceWorker, fichiersAGarder } from "../service-worker/construire";

// Service worker (chantier hors connexion, décision 14) : le cache ne
// contient que l'appli, jamais une réponse de l'API ; la page est demandée
// au réseau d'abord. Le vrai comportement dans un navigateur est vérifié
// sur le build (test-harness/appli-construite/).

const MODELE = readFileSync(join(__dirname, "..", "service-worker", "sw-modele.js"), "utf8");
const PORTEE = "https://exemple.fr/mobile/";

type Strategie = (requete: { url: string; method: string; mode: string }, portee: string) => string;

// Évalue le service worker construit avec un faux « self » : seule la
// fonction de choix est appelée, les écouteurs sont seulement relevés.
function charger(fichiers: string[]): { strategie: Strategie; evenements: string[] } {
  const evenements: string[] = [];
  const faux: Record<string, unknown> = {
    addEventListener: (nom: string) => evenements.push(nom)
  };
  new Function("self", construireServiceWorker(MODELE, fichiers))(faux);
  return { strategie: faux["__strategieAppliMobile"] as Strategie, evenements };
}

const FICHIERS = ["assets/index-abc.js", "assets/index-def.css", "manifest.webmanifest", "icone.svg"];

describe("service worker : quoi garder, quoi laisser au réseau", () => {
  const { strategie, evenements } = charger([...FICHIERS, "index.html", "sw.js"]);
  const get = (url: string, mode = "cors"): string => strategie({ url, method: "GET", mode }, PORTEE);

  it("écoute install, activate, fetch", () => {
    expect(evenements.sort()).toEqual(["activate", "fetch", "install"]);
  });

  it("navigation dans l'appli : la page (réseau d'abord)", () => {
    expect(get("https://exemple.fr/mobile/", "navigate")).toBe("page");
    expect(get("https://exemple.fr/mobile/etat-des-lieux/bail-1", "navigate")).toBe("page");
  });

  it("fichiers du build : depuis le cache", () => {
    expect(get("https://exemple.fr/mobile/assets/index-abc.js")).toBe("fichier");
    expect(get("https://exemple.fr/mobile/manifest.webmanifest")).toBe("fichier");
  });

  it("l'API n'est jamais servie ni gardée par le service worker", () => {
    expect(get("https://exemple.fr/etats-des-lieux?bailId=1")).toBe("reseau");
    expect(get("https://exemple.fr/baux/bail-1")).toBe("reseau");
    expect(get("https://exemple.fr/documents")).toBe("reseau");
    expect(get("https://api.ailleurs.fr/etats-des-lieux")).toBe("reseau");
    expect(strategie({ url: "https://exemple.fr/mobile/assets/index-abc.js", method: "POST", mode: "cors" }, PORTEE)).toBe(
      "reseau"
    );
  });

  it("même hébergée à la racine, l'API (hors liste des fichiers) reste au réseau", () => {
    expect(strategie({ url: "https://exemple.fr/etats-des-lieux", method: "GET", mode: "cors" }, "https://exemple.fr/")).toBe(
      "reseau"
    );
  });

  it("un fichier hors liste ou avec paramètres : réseau", () => {
    expect(get("https://exemple.fr/mobile/assets/ancien-123.js")).toBe("reseau");
    expect(get("https://exemple.fr/mobile/assets/index-abc.js?v=2")).toBe("reseau");
    expect(get("https://exemple.fr/mobile/sw.js")).toBe("reseau");
  });
});

describe("construction au build", () => {
  it("ni le service worker ni la page dans la liste, ni les source maps ; triée, sans doublon", () => {
    expect(fichiersAGarder(["sw.js", "index.html", "b.js", "a.js", "a.js", "a.js.map", "assets\\c.css"])).toEqual([
      "a.js",
      "assets/c.css",
      "b.js"
    ]);
  });

  it("la version change avec les fichiers de l'appli", () => {
    const version = (sw: string): string | undefined => /const VERSION = "([0-9a-f]+)"/.exec(sw)?.[1];
    const v1 = version(construireServiceWorker(MODELE, ["assets/a-1.js"]));
    const v2 = version(construireServiceWorker(MODELE, ["assets/a-2.js"]));
    expect(v1).toMatch(/^[0-9a-f]{16}$/);
    expect(v1).not.toBe(v2);
  });

  it("modèle sans marque : échec du build plutôt qu'un service worker vide", () => {
    expect(() => construireServiceWorker("const FICHIERS = [];", [])).toThrow(/introuvable/);
  });
});
