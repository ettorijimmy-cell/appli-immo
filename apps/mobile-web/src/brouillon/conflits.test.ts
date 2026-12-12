import { describe, expect, it } from "vitest";
import { ApiError } from "../lib/authenticated-fetch";
import { BrouillonLocal } from "./brouillon-local";
import { viderFile } from "./file-envoi";
import { StockageMemoire } from "./stockage-memoire";

// Décision 13 (2026-12-12) : conflits détectés sur le téléphone, par
// comparaison de version (empreinte des données du serveur), écran de
// choix, jamais d'écrasement silencieux.

const IDENTITE = { utilisateurId: "u1", etatDesLieuxId: "edl1", bailId: "bail1" };

function serveur(empreintes: Record<string, string>): Map<string, { empreinte: string; titre: string }> {
  return new Map(Object.entries(empreintes).map(([cle, empreinte]) => [cle, { empreinte, titre: `Titre ${cle}` }]));
}

async function ouvrir(stockage = new StockageMemoire()): Promise<{ brouillon: BrouillonLocal; stockage: StockageMemoire }> {
  return { brouillon: await BrouillonLocal.ouvrir(stockage, IDENTITE), stockage };
}

describe("conflits entre le téléphone et le serveur", () => {
  describe("vérification avant un envoi direct (dernières données connues, sans réseau)", () => {
    it("saisie partie de l'écran affiché, serveur relu entre-temps et modifié : conflit, rien ne doit partir", async () => {
      const { brouillon } = await ouvrir();
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
      expect(brouillon.verifierAvantEnvoi("piece-sejour-", "Séjour", "v1", "v2")).toBe(true);
      expect(brouillon.conflits).toEqual([{ cleEtape: "piece-sejour-", titre: "Séjour", empreinteServeur: "v2" }]);
    });

    it("sans saisie, c'est la base de l'écran affiché qui compte", async () => {
      const { brouillon } = await ouvrir();
      expect(brouillon.verifierAvantEnvoi("piece-sejour-", "Séjour", "v1", "v2")).toBe(true);
      expect(brouillon.verifierAvantEnvoi("piece-cuisine-", "Cuisine", "v1", "v1")).toBe(false);
      expect(brouillon.conflits.map((c) => c.cleEtape)).toEqual(["piece-sejour-"]);
    });

    it("serveur inchangé : pas de conflit", async () => {
      const { brouillon } = await ouvrir();
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
      expect(brouillon.verifierAvantEnvoi("piece-sejour-", "Séjour", "v1", "v1")).toBe(false);
      expect(brouillon.conflits).toEqual([]);
    });

    it("saisie déjà acceptée (le serveur a notre version) : jamais de faux conflit", async () => {
      const { brouillon } = await ouvrir();
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
      brouillon.confirmerEtape("piece-sejour-");
      expect(brouillon.verifierAvantEnvoi("piece-sejour-", "Séjour", "v1", "v2")).toBe(false);
      expect(brouillon.conflits).toEqual([]);
    });

    it("après « Garder ma saisie », la base est la version du serveur : l'envoi passe", async () => {
      const { brouillon } = await ouvrir();
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
      brouillon.verifierAvantEnvoi("piece-sejour-", "Séjour", "v1", "v2");
      brouillon.garderMaSaisie("piece-sejour-");
      expect(brouillon.verifierAvantEnvoi("piece-sejour-", "Séjour", "v1", "v2")).toBe(false);
    });
  });

  describe("saisie d'une phase dépassée (entrée signée ailleurs entre-temps)", () => {
    it("saisie de l'entrée jamais envoyée, on est passé à la sortie : signalée, jamais effacée en silence", async () => {
      const { brouillon } = await ouvrir();
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
      brouillon.rapprocher(serveur({ "piece-sejour-": "v1" }), "sortie");
      expect(brouillon.conflits).toEqual([
        { cleEtape: "piece-sejour-", titre: "Titre piece-sejour-", empreinteServeur: "v1", phaseDepassee: "entree" }
      ]);
      expect(brouillon.saisie("piece-sejour-", "entree")).toEqual({ v: 1 });
    });

    it("l'abandon, choisi par l'utilisateur, retire la saisie et efface le brouillon", async () => {
      const { brouillon, stockage } = await ouvrir();
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
      brouillon.rapprocher(serveur({ "piece-sejour-": "v1" }), "sortie");
      brouillon.reprendreVersionServeur("piece-sejour-");
      expect(brouillon.conflits).toEqual([]);
      await brouillon.attendreEcritures();
      expect(stockage.contenu.size).toBe(0);
    });

    it("saisie de la phase en cours : rien à signaler", async () => {
      const { brouillon } = await ouvrir();
      brouillon.enregistrerSaisie("piece-sejour-", "sortie", { v: 1 }, "v1");
      brouillon.rapprocher(serveur({ "piece-sejour-": "v1" }), "sortie");
      expect(brouillon.conflits).toEqual([]);
    });

    it("saisie de l'entrée encore en file : c'est le serveur qui tranche à l'envoi (refus, abandon possible)", async () => {
      const { brouillon } = await ouvrir();
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
      brouillon.mettreEnFile({ cleEtape: "piece-sejour-", titre: "Séjour", ordre: 1, chemin: "/s", corps: {} });
      brouillon.rapprocher(serveur({ "piece-sejour-": "v1" }), "sortie");
      expect(brouillon.conflits).toEqual([]);
    });

    it("sans phase donnée (données non relues), rien n'est signalé", async () => {
      const { brouillon } = await ouvrir();
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
      brouillon.rapprocher(serveur({ "piece-sejour-": "v1" }));
      expect(brouillon.conflits).toEqual([]);
    });
  });

  it("serveur inchangé depuis la saisie : aucun conflit", async () => {
    const { brouillon } = await ouvrir();
    brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
    brouillon.rapprocher(serveur({ "piece-sejour-": "v1" }));
    expect(brouillon.conflits).toEqual([]);
  });

  it("étape modifiée ailleurs depuis la saisie : conflit nommé, survit à une fermeture", async () => {
    const { brouillon, stockage } = await ouvrir();
    brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
    brouillon.rapprocher(serveur({ "piece-sejour-": "v2" }));
    expect(brouillon.conflits).toEqual([{ cleEtape: "piece-sejour-", titre: "Titre piece-sejour-", empreinteServeur: "v2" }]);
    await brouillon.attendreEcritures();
    const relu = await BrouillonLocal.ouvrir(stockage, IDENTITE);
    expect(relu.conflits.map((c) => c.cleEtape)).toEqual(["piece-sejour-"]);
  });

  it("la base d'une saisie est celle de sa création : la retoucher ne la change pas", async () => {
    const { brouillon } = await ouvrir();
    brouillon.enregistrerSaisie("cles-", "entree", [1], "v1");
    brouillon.enregistrerSaisie("cles-", "entree", [1, 2], "v2");
    brouillon.rapprocher(serveur({ "cles-": "v2" }));
    expect(brouillon.conflits.map((c) => c.cleEtape)).toEqual(["cles-"]);
  });

  it("une étape mise en file sans saisie garde la base donnée à la mise en file", async () => {
    const { brouillon } = await ouvrir();
    brouillon.mettreEnFile({ cleEtape: "compteurs-", titre: "Compteurs", ordre: 3, chemin: "/c", corps: {}, base: "v1" });
    brouillon.rapprocher(serveur({ "compteurs-": "v5" }));
    expect(brouillon.conflits.map((c) => c.cleEtape)).toEqual(["compteurs-"]);
  });

  it("une saisie acceptée puis retouchée hors réseau prend la base du prochain rapprochement (pas de faux conflit)", async () => {
    const { brouillon } = await ouvrir();
    brouillon.enregistrerSaisie("piece-entree-", "entree", { v: 1 }, "v1");
    brouillon.confirmerEtape("piece-entree-");
    // Le serveur a désormais notre version (v2), le téléphone ne le sait pas encore.
    brouillon.enregistrerSaisie("piece-entree-", "entree", { v: 2 }, "v1");
    brouillon.rapprocher(serveur({ "piece-entree-": "v2" }));
    expect(brouillon.conflits).toEqual([]);
    brouillon.rapprocher(serveur({ "piece-entree-": "v3" }));
    expect(brouillon.conflits.map((c) => c.cleEtape)).toEqual(["piece-entree-"]);
  });

  it("une étape acceptée remise en file sans retouche : pas de faux conflit avec sa propre version", async () => {
    const { brouillon } = await ouvrir();
    brouillon.enregistrerSaisie("piece-entree-", "entree", { v: 1 }, "v0");
    brouillon.confirmerEtape("piece-entree-");
    // Le serveur a notre version (v1) ; l'étape repart en file telle quelle.
    brouillon.mettreEnFile({ cleEtape: "piece-entree-", titre: "Entrée", ordre: 0, chemin: "/e", corps: {}, base: "v0" });
    brouillon.rapprocher(serveur({ "piece-entree-": "v1" }));
    expect(brouillon.conflits).toEqual([]);
  });

  it("le rapprochement oublie les saisies acceptées (données relues)", async () => {
    const { brouillon, stockage } = await ouvrir();
    brouillon.enregistrerSaisie("piece-entree-", "entree", { v: 1 }, "v1");
    brouillon.confirmerEtape("piece-entree-");
    brouillon.rapprocher(serveur({ "piece-entree-": "v2" }));
    await brouillon.attendreEcritures();
    expect(brouillon.conflits).toEqual([]);
    expect(stockage.contenu.size).toBe(0);
  });

  it("une étape qui n'existe plus dans le parcours n'est jamais signalée", async () => {
    const { brouillon } = await ouvrir();
    brouillon.enregistrerSaisie("piece-chambre-3", "entree", {}, "v1");
    brouillon.rapprocher(serveur({}));
    expect(brouillon.conflits).toEqual([]);
  });

  it("« Garder ma saisie » : le conflit est levé, la saisie et l'envoi restent, sur la nouvelle base", async () => {
    const { brouillon } = await ouvrir();
    brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
    brouillon.mettreEnFile({ cleEtape: "piece-sejour-", titre: "Séjour", ordre: 1, chemin: "/s", corps: { v: 1 }, base: "v1" });
    brouillon.rapprocher(serveur({ "piece-sejour-": "v2" }));
    brouillon.garderMaSaisie("piece-sejour-");
    expect(brouillon.conflits).toEqual([]);
    expect(brouillon.saisie("piece-sejour-", "entree")).toEqual({ v: 1 });
    expect(brouillon.nombreEnAttente).toBe(1);
    brouillon.rapprocher(serveur({ "piece-sejour-": "v2" }));
    expect(brouillon.conflits).toEqual([]);
  });

  it("« Reprendre la version enregistrée » : saisie et envoi du téléphone abandonnés", async () => {
    const { brouillon } = await ouvrir();
    brouillon.enregistrerSaisie("piece-sejour-", "entree", { v: 1 }, "v1");
    brouillon.mettreEnFile({ cleEtape: "piece-sejour-", titre: "Séjour", ordre: 1, chemin: "/s", corps: { v: 1 }, base: "v1" });
    brouillon.rapprocher(serveur({ "piece-sejour-": "v2" }));
    brouillon.reprendreVersionServeur("piece-sejour-");
    expect(brouillon.conflits).toEqual([]);
    expect(brouillon.saisie("piece-sejour-", "entree")).toBeUndefined();
    expect(brouillon.nombreEnAttente).toBe(0);
  });

  it("vidage : rien ne part tant qu'un conflit attend un choix", async () => {
    const { brouillon } = await ouvrir();
    brouillon.mettreEnFile({ cleEtape: "piece-entree-", titre: "Entrée", ordre: 0, chemin: "/e", corps: {}, base: "v1" });
    brouillon.rapprocher(serveur({ "piece-entree-": "v2" }));
    const envoyes: string[] = [];
    expect(await viderFile(brouillon, async (chemin) => void envoyes.push(chemin))).toBe("conflit");
    expect(envoyes).toEqual([]);
  });

  it("abandon d'une étape refusée : son envoi et sa saisie quittent le téléphone, la file repart", async () => {
    const { brouillon } = await ouvrir();
    brouillon.enregistrerSaisie("piece-entree-", "entree", { v: 1 }, "v1");
    brouillon.mettreEnFile({ cleEtape: "piece-entree-", titre: "Entrée", ordre: 0, chemin: "/e", corps: {}, base: "v1" });
    brouillon.mettreEnFile({ cleEtape: "piece-sejour-", titre: "Séjour", ordre: 1, chemin: "/s", corps: {}, base: "v1" });
    await viderFile(brouillon, async (chemin) => {
      if (chemin === "/e") {
        throw new ApiError(409, "Entrée signée");
      }
    });
    expect(brouillon.refus?.cleEtape).toBe("piece-entree-");
    await brouillon.abandonnerElementRefuse();
    expect(brouillon.refus).toBeNull();
    expect(brouillon.saisie("piece-entree-", "entree")).toBeUndefined();
    const envoyes: string[] = [];
    expect(await viderFile(brouillon, async (chemin) => void envoyes.push(chemin))).toBe("vide");
    expect(envoyes).toEqual(["/s"]);
  });

  it("abandon d'une photo refusée : elle quitte le téléphone", async () => {
    const { brouillon, stockage } = await ouvrir();
    await brouillon.garderPhoto({
      identifiantClient: "p1",
      pieceType: "sejour",
      pieceNumero: null,
      titre: "Séjour",
      nomFichier: "p1.jpg",
      fichier: new Blob(["x"])
    });
    await viderFile(
      brouillon,
      async () => undefined,
      async () => {
        throw new ApiError(409, "Signé");
      }
    );
    await brouillon.abandonnerElementRefuse();
    expect(stockage.photos.size).toBe(0);
    expect(brouillon.refus).toBeNull();
    expect(brouillon.nombreEnAttente).toBe(0);
  });
});
