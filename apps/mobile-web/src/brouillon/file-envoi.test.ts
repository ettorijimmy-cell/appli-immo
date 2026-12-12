import { describe, expect, it } from "vitest";
import { ApiError } from "../lib/authenticated-fetch";
import { BrouillonLocal } from "./brouillon-local";
import type { BrouillonEtatDesLieux, PhotoEnAttente } from "./brouillon";
import { classerEchec, viderFile } from "./file-envoi";
import { StockageMemoire } from "./stockage-memoire";

const IDENTITE = { utilisateurId: "u1", etatDesLieuxId: "edl1", bailId: "bail1" };
// Données relues sur le serveur, sans empreinte d'étape : seul l'oubli des
// saisies acceptées s'applique.
const DONNEES_RELUES = new Map<string, { empreinte: string; titre: string }>();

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
    brouillon.rapprocher(DONNEES_RELUES);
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
    brouillon.rapprocher(DONNEES_RELUES);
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
    brouillon.rapprocher(DONNEES_RELUES);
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
    expect(await BrouillonLocal.compterEnvoisEnAttente(stockage)).toEqual({ etapes: 2, photos: 0 });
  });
});

describe("photos en attente (décisions 11 et 12)", () => {
  function nouvellePhoto(identifiantClient: string, titre = "Séjour") {
    return {
      identifiantClient,
      pieceType: "sejour",
      pieceNumero: null,
      titre,
      nomFichier: `${identifiantClient}.jpg`,
      fichier: new Blob(["octets d'origine"], { type: "image/jpeg" })
    };
  }

  it("une photo gardée compte dans l'attente, survit à une fermeture, en taille d'origine", async () => {
    const { brouillon, stockage } = await brouillonAvecFile("piece-entree-");
    await brouillon.garderPhoto(nouvellePhoto("p1"));
    expect(brouillon.nombreEnAttente).toBe(2);
    expect(brouillon.attente).toEqual({ etapes: 1, photos: 1 });

    const relu = await BrouillonLocal.ouvrir(stockage, IDENTITE);
    const [photo] = relu.photosEnAttente();
    expect(photo?.identifiantClient).toBe("p1");
    expect(photo?.etatDesLieuxId).toBe("edl1");
    expect(await photo?.fichier.text()).toBe("octets d'origine");
  });

  it("les photos d'un autre compte ou d'un autre état des lieux ne sont jamais reprises", async () => {
    const { brouillon, stockage } = await brouillonAvecFile();
    await brouillon.garderPhoto(nouvellePhoto("p1"));
    const autreCompte = await BrouillonLocal.ouvrir(stockage, { ...IDENTITE, utilisateurId: "u2" });
    const autreEdl = await BrouillonLocal.ouvrir(stockage, { ...IDENTITE, etatDesLieuxId: "edl2" });
    expect(autreCompte.photosEnAttente()).toEqual([]);
    expect(autreEdl.photosEnAttente()).toEqual([]);
  });

  it("une écriture impossible (espace plein) est signalée à l'appelant, rien n'est compté", async () => {
    const { brouillon, stockage } = await brouillonAvecFile();
    stockage.echecPhoto = true;
    await expect(brouillon.garderPhoto(nouvellePhoto("p1"))).rejects.toThrow();
    expect(brouillon.nombreEnAttente).toBe(0);
  });

  it("vidage : les étapes partent d'abord, puis chaque photo une fois, retirée du téléphone une fois acceptée", async () => {
    const { brouillon, stockage } = await brouillonAvecFile("piece-entree-");
    await brouillon.garderPhoto(nouvellePhoto("p1"));
    await brouillon.garderPhoto(nouvellePhoto("p2"));
    const ordre: string[] = [];
    const issue = await viderFile(
      brouillon,
      async (chemin) => void ordre.push(chemin),
      async (photo: PhotoEnAttente) => void ordre.push(photo.identifiantClient)
    );
    expect(issue).toBe("vide");
    expect(ordre).toEqual(["/edl/piece-entree-", "p1", "p2"]);
    expect(brouillon.nombreEnAttente).toBe(0);
    expect(stockage.photos.size).toBe(0);
  });

  it("vidage : panne réseau sur une photo, elle reste sur le téléphone", async () => {
    const { brouillon, stockage } = await brouillonAvecFile();
    await brouillon.garderPhoto(nouvellePhoto("p1"));
    const issue = await viderFile(
      brouillon,
      async () => undefined,
      async () => {
        throw new TypeError("Failed to fetch");
      }
    );
    expect(issue).toBe("reseau");
    expect(stockage.photos.has("p1")).toBe(true);
    expect(brouillon.attente).toEqual({ etapes: 0, photos: 1 });
  });

  it("vidage : refus d'une photo, file arrêtée, refus nommé, photo gardée", async () => {
    const { brouillon, stockage } = await brouillonAvecFile();
    await brouillon.garderPhoto(nouvellePhoto("p1", "Cuisine"));
    const issue = await viderFile(
      brouillon,
      async () => undefined,
      async () => {
        throw new ApiError(409, "État des lieux signé");
      }
    );
    expect(issue).toBe("refus");
    expect(brouillon.refus).toEqual({ cleEtape: "photo:p1", titre: "Photo (Cuisine)", message: "État des lieux signé" });
    expect(stockage.photos.has("p1")).toBe(true);
  });

  it("photo acceptée en direct : retirée du téléphone", async () => {
    const { brouillon, stockage } = await brouillonAvecFile();
    const photo = await brouillon.garderPhoto(nouvellePhoto("p1"));
    await brouillon.photoAcceptee(photo);
    expect(stockage.photos.size).toBe(0);
    expect(brouillon.nombreEnAttente).toBe(0);
  });

  it("compte les photos en attente de tous les comptes, à part des étapes", async () => {
    const { brouillon, stockage } = await brouillonAvecFile("piece-entree-");
    await brouillon.garderPhoto(nouvellePhoto("p1"));
    const autre = await BrouillonLocal.ouvrir(stockage, { ...IDENTITE, utilisateurId: "u2" });
    await autre.garderPhoto(nouvellePhoto("p2"));
    expect(await BrouillonLocal.compterEnvoisEnAttente(stockage)).toEqual({ etapes: 1, photos: 2 });
  });
});
