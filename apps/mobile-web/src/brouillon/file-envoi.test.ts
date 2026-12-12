import { describe, expect, it } from "vitest";
import { ApiError } from "../lib/authenticated-fetch";
import { BrouillonLocal, type StockageBrouillons } from "./brouillon-local";
import type { BrouillonEtatDesLieux } from "./brouillon";
import { classerEchec, viderFile } from "./file-envoi";

class StockageMemoire implements StockageBrouillons {
  readonly contenu = new Map<string, unknown>();
  async lire(cle: string): Promise<unknown> {
    return structuredClone(this.contenu.get(cle) ?? null);
  }
  async lireTous(): Promise<unknown[]> {
    return [...this.contenu.values()].map((v) => structuredClone(v));
  }
  async ecrire(brouillon: BrouillonEtatDesLieux): Promise<void> {
    this.contenu.set(brouillon.cle, structuredClone(brouillon));
  }
  async effacer(cle: string): Promise<void> {
    this.contenu.delete(cle);
  }
}

const IDENTITE = { utilisateurId: "u1", etatDesLieuxId: "edl1", bailId: "bail1" };

async function brouillonAvecFile(...cles: string[]): Promise<{ brouillon: BrouillonLocal; stockage: StockageMemoire }> {
  const stockage = new StockageMemoire();
  const brouillon = await BrouillonLocal.ouvrir(stockage, IDENTITE);
  cles.forEach((cle, ordre) => {
    brouillon.enregistrerSaisie(cle, "entree", { cle });
    brouillon.mettreEnFile({ cleEtape: cle, titre: cle, ordre, chemin: `/edl/${cle}`, corps: { cle } });
  });
  await brouillon.attendreEcritures();
  return { brouillon, stockage };
}

describe("classerEchec", () => {
  it("panne réseau (fetch rejeté, délai dépassé) : rejouable", () => {
    expect(classerEchec(new TypeError("Failed to fetch"))).toBe("reseau");
    expect(classerEchec(new DOMException("aborted", "AbortError"))).toBe("reseau");
  });

  it("erreur serveur 5xx, 408 et 429 : rejouable", () => {
    expect(classerEchec(new ApiError(500))).toBe("reseau");
    expect(classerEchec(new ApiError(503))).toBe("reseau");
    expect(classerEchec(new ApiError(408))).toBe("reseau");
    expect(classerEchec(new ApiError(429))).toBe("reseau");
  });

  it("401 : reconnexion nécessaire", () => {
    expect(classerEchec(new ApiError(401))).toBe("connexion");
  });

  it("autre 4xx (validation, champ figé, brouillon abandonné) : refus, jamais rejoué tel quel", () => {
    expect(classerEchec(new ApiError(400, "invalide"))).toBe("refus");
    expect(classerEchec(new ApiError(404))).toBe("refus");
    expect(classerEchec(new ApiError(409, "signé"))).toBe("refus");
  });
});

describe("viderFile", () => {
  it("envoie dans l'ordre du parcours, une fois chacune ; le brouillon est effacé au rechargement des données", async () => {
    const { brouillon, stockage } = await brouillonAvecFile("piece-entree-", "piece-sejour-", "compteurs-");
    const envoyes: string[] = [];
    const issue = await viderFile(brouillon, async (chemin) => {
      envoyes.push(chemin);
    });
    await brouillon.attendreEcritures();
    expect(issue).toBe("vide");
    expect(envoyes).toEqual(["/edl/piece-entree-", "/edl/piece-sejour-", "/edl/compteurs-"]);
    expect(brouillon.nombreEnAttente).toBe(0);
    brouillon.oublierSaisiesAcceptees();
    await brouillon.attendreEcritures();
    expect(stockage.contenu.size).toBe(0);
  });

  it("panne réseau : s'arrête, rien n'est perdu, la suite n'est pas tentée", async () => {
    const { brouillon, stockage } = await brouillonAvecFile("piece-entree-", "piece-sejour-");
    const envoyes: string[] = [];
    const issue = await viderFile(brouillon, async (chemin) => {
      envoyes.push(chemin);
      throw new TypeError("Failed to fetch");
    });
    await brouillon.attendreEcritures();
    expect(issue).toBe("reseau");
    expect(envoyes).toEqual(["/edl/piece-entree-"]);
    expect(brouillon.nombreEnAttente).toBe(2);
    expect(stockage.contenu.size).toBe(1);
  });

  it("une étape acceptée sort de la file même si la suivante échoue", async () => {
    const { brouillon } = await brouillonAvecFile("piece-entree-", "piece-sejour-");
    const issue = await viderFile(brouillon, async (chemin) => {
      if (chemin.includes("sejour")) {
        throw new ApiError(502);
      }
    });
    expect(issue).toBe("reseau");
    expect(brouillon.envoisEnAttente().map((e) => e.cleEtape)).toEqual(["piece-sejour-"]);
    // Acceptée mais données pas encore rechargées : toujours restituée.
    expect(brouillon.saisie("piece-entree-", "entree")).toEqual({ cle: "piece-entree-" });
    expect(brouillon.saisie("piece-sejour-", "entree")).toEqual({ cle: "piece-sejour-" });
    brouillon.oublierSaisiesAcceptees();
    expect(brouillon.saisie("piece-entree-", "entree")).toBeUndefined();
    expect(brouillon.saisie("piece-sejour-", "entree")).toEqual({ cle: "piece-sejour-" });
  });

  it("refus du serveur : file arrêtée sur cette étape, refus mémorisé, saisie gardée ; plus aucun envoi tant qu'il n'est pas levé", async () => {
    const { brouillon, stockage } = await brouillonAvecFile("piece-entree-", "piece-sejour-");
    const envoyes: string[] = [];
    const issue = await viderFile(brouillon, async (chemin) => {
      envoyes.push(chemin);
      throw new ApiError(409, "Entrée signée entre-temps");
    });
    await brouillon.attendreEcritures();
    expect(issue).toBe("refus");
    expect(brouillon.refus).toEqual({ cleEtape: "piece-entree-", titre: "piece-entree-", message: "Entrée signée entre-temps" });
    expect(brouillon.nombreEnAttente).toBe(2);
    expect((stockage.contenu.values().next().value as BrouillonEtatDesLieux).refus).not.toBeNull();

    expect(await viderFile(brouillon, async (chemin) => void envoyes.push(chemin))).toBe("refus");
    expect(envoyes).toEqual(["/edl/piece-entree-"]);

    brouillon.leverRefus();
    expect(await viderFile(brouillon, async (chemin) => void envoyes.push(chemin))).toBe("vide");
    expect(envoyes).toEqual(["/edl/piece-entree-", "/edl/piece-entree-", "/edl/piece-sejour-"]);
  });

  it("401 : s'arrête sans rien perdre ni rien marquer comme refusé", async () => {
    const { brouillon } = await brouillonAvecFile("piece-entree-");
    const issue = await viderFile(brouillon, async () => {
      throw new ApiError(401);
    });
    expect(issue).toBe("connexion");
    expect(brouillon.refus).toBeNull();
    expect(brouillon.nombreEnAttente).toBe(1);
  });

  it("un seul vidage à la fois : un second appel pendant le premier ne renvoie rien", async () => {
    const { brouillon } = await brouillonAvecFile("piece-entree-");
    const envoyes: string[] = [];
    let liberer: () => void = () => undefined;
    const premier = viderFile(brouillon, (chemin) => {
      envoyes.push(chemin);
      return new Promise<void>((resolve) => {
        liberer = resolve;
      });
    });
    expect(await viderFile(brouillon, async (chemin) => void envoyes.push(chemin))).toBe("occupe");
    liberer();
    expect(await premier).toBe("vide");
    expect(envoyes).toEqual(["/edl/piece-entree-"]);
  });

  it("étape remise en file pendant son envoi : la nouvelle version reste en file et la saisie est gardée", async () => {
    const { brouillon } = await brouillonAvecFile("piece-entree-");
    const envoyes: string[] = [];
    const issue = await viderFile(brouillon, async (chemin) => {
      envoyes.push(chemin);
      if (envoyes.length === 1) {
        brouillon.enregistrerSaisie("piece-entree-", "entree", { cle: "v2" });
        brouillon.mettreEnFile({ cleEtape: "piece-entree-", titre: "Entrée", ordre: 0, chemin: "/edl/v2", corps: { v: 2 } });
      }
    });
    // La nouvelle version n'est pas retirée par l'acceptation de
    // l'ancienne : la boucle la reprend et l'envoie aussi.
    expect(issue).toBe("vide");
    expect(envoyes).toEqual(["/edl/piece-entree-", "/edl/v2"]);
    expect(brouillon.nombreEnAttente).toBe(0);
  });

  it("saisie modifiée sans être remise en file : l'envoi accepté sort de la file, la saisie plus récente reste", async () => {
    const { brouillon } = await brouillonAvecFile("piece-entree-");
    await viderFile(brouillon, async () => {
      brouillon.enregistrerSaisie("piece-entree-", "entree", { cle: "plus récente" });
    });
    expect(brouillon.nombreEnAttente).toBe(0);
    brouillon.oublierSaisiesAcceptees();
    expect(brouillon.saisie("piece-entree-", "entree")).toEqual({ cle: "plus récente" });
  });
});

describe("BrouillonLocal — file d'envoi", () => {
  it("une même étape remise en file remplace la précédente (seule la dernière version part)", async () => {
    const { brouillon } = await brouillonAvecFile("piece-entree-");
    brouillon.mettreEnFile({ cleEtape: "piece-entree-", titre: "Entrée", ordre: 0, chemin: "/edl/x", corps: { v: 2 } });
    expect(brouillon.envoisEnAttente().map((e) => e.corps)).toEqual([{ v: 2 }]);
  });

  it("remettre en file l'étape refusée lève le refus", async () => {
    const { brouillon } = await brouillonAvecFile("piece-entree-");
    await viderFile(brouillon, async () => {
      throw new ApiError(400, "invalide");
    });
    expect(brouillon.refus).not.toBeNull();
    brouillon.mettreEnFile({ cleEtape: "piece-entree-", titre: "Entrée", ordre: 0, chemin: "/edl/x", corps: { v: 2 } });
    expect(brouillon.refus).toBeNull();
  });

  it("la file survit à une fermeture et repart dans l'ordre", async () => {
    const { stockage } = await brouillonAvecFile("compteurs-", "piece-entree-");
    const relu = await BrouillonLocal.ouvrir(stockage, IDENTITE);
    expect(relu.envoisEnAttente().map((e) => e.cleEtape)).toEqual(["compteurs-", "piece-entree-"]);
    const envoyes: string[] = [];
    await viderFile(relu, async (chemin) => void envoyes.push(chemin));
    expect(envoyes).toEqual(["/edl/compteurs-", "/edl/piece-entree-"]);
  });

  it("prévient ses abonnés à chaque changement", async () => {
    const { brouillon } = await brouillonAvecFile();
    let appels = 0;
    const desabonner = brouillon.abonner(() => appels++);
    brouillon.enregistrerSaisie("cles-", "entree", []);
    brouillon.mettreEnFile({ cleEtape: "cles-", titre: "Clés", ordre: 4, chemin: "/edl/cles", corps: {} });
    desabonner();
    brouillon.allerA(5);
    expect(appels).toBe(2);
  });

  it("brouillonsEnAttente : compte les éléments en attente de tous les comptes du téléphone", async () => {
    const { stockage } = await brouillonAvecFile("piece-entree-", "piece-sejour-");
    const autre = await BrouillonLocal.ouvrir(stockage, { ...IDENTITE, utilisateurId: "u2" });
    autre.enregistrerSaisie("cles-", "entree", []);
    await autre.attendreEcritures();
    expect(await BrouillonLocal.compterEnvoisEnAttente(stockage)).toBe(2);
  });
});
