import { describe, expect, it } from "vitest";
import type { EtatDesLieuxComplet } from "../api/etats-des-lieux";
import type { Appartement, Bail } from "../api/patrimoine";
import { cleBrouillon, nouveauBrouillon, type BrouillonEtatDesLieux, type PhotoEnAttente } from "./brouillon";
import { garderContexte } from "./contexte-local";
import { attenteDuCompte, deconnecter, duCompte } from "./deconnexion";
import { StockageMemoire } from "./stockage-memoire";

// Bouton « Se déconnecter » de l'appli mobile (décision 58).

function brouillon(utilisateurId: string, edlId: string, etapes = 0): BrouillonEtatDesLieux {
  const fiche = nouveauBrouillon({ utilisateurId, etatDesLieuxId: edlId, bailId: `bail-${edlId}` }, 0, "2026-12-18T10:00:00.000Z");
  const envois = Object.fromEntries(
    Array.from({ length: etapes }, (_, i) => [
      `etape-${i}`,
      {
        cleEtape: `etape-${i}`,
        titre: `Étape ${i}`,
        ordre: i,
        chemin: `piece-${i}`,
        corps: {},
        revisionSaisie: null,
        misEnFileLe: "2026-12-18T10:00:00.000Z",
        base: null
      }
    ])
  );
  return { ...fiche, envois };
}

function photo(utilisateurId: string, edlId: string): PhotoEnAttente {
  return {
    identifiantClient: `photo-${utilisateurId}-${edlId}`,
    cle: cleBrouillon(utilisateurId, edlId),
    etatDesLieuxId: edlId,
    pieceType: "sejour",
    pieceNumero: null,
    titre: "Séjour",
    nomFichier: "p.jpg",
    fichier: new Blob(["x"]),
    priseLe: "2026-12-18T10:00:00.000Z"
  };
}

async function copie(stockage: StockageMemoire, utilisateurId: string, bailId: string): Promise<void> {
  await garderContexte(stockage, utilisateurId, {
    bail: { id: bailId } as unknown as Bail,
    appartement: { id: "appt", numero: "12" } as unknown as Appartement,
    etatDesLieux: { id: `edl-${bailId}`, bailId, statut: "non_commence" } as unknown as EtatDesLieuxComplet,
    catalogue: []
  });
}

// Deux comptes sur le même téléphone : u1 se déconnecte, u2 garde tout.
async function telephone(): Promise<StockageMemoire> {
  const stockage = new StockageMemoire();
  await stockage.ecrire(brouillon("u1", "edl1"));
  await copie(stockage, "u1", "bail1");
  await stockage.ecrire(brouillon("u2", "edl2", 1));
  await stockage.ajouterPhoto(photo("u2", "edl2"));
  await copie(stockage, "u2", "bail2");
  return stockage;
}

describe("déconnexion de l'appli mobile", () => {
  it("rien en attente : efface les brouillons et copies du compte, oublie le jeton, ne touche pas un autre compte", async () => {
    const stockage = await telephone();
    let jetonOublie = false;

    const resultat = await deconnecter(stockage, "u1", () => {
      jetonOublie = true;
    });

    expect(resultat).toEqual({ statut: "faite" });
    expect(jetonOublie).toBe(true);
    expect([...stockage.contenu.keys()]).toEqual(["u2:edl2"]);
    expect([...stockage.contextes.keys()]).toEqual(["u2:bail2"]);
    expect([...stockage.photos.keys()]).toEqual(["photo-u2-edl2"]);
  });

  it("une étape en attente : refus, rien n'est effacé, jeton gardé", async () => {
    const stockage = await telephone();
    await stockage.ecrire(brouillon("u1", "edl1", 2));
    let jetonOublie = false;

    const resultat = await deconnecter(stockage, "u1", () => {
      jetonOublie = true;
    });

    expect(resultat).toEqual({ statut: "refusee", attente: { etapes: 2, photos: 0 } });
    expect(jetonOublie).toBe(false);
    expect(stockage.contenu.size).toBe(2);
    expect(stockage.contextes.size).toBe(2);
  });

  it("une photo en attente (sans étape) : refus, rien n'est effacé", async () => {
    const stockage = await telephone();
    await stockage.ajouterPhoto(photo("u1", "edl1"));

    const resultat = await deconnecter(stockage, "u1", () => undefined);

    expect(resultat).toEqual({ statut: "refusee", attente: { etapes: 0, photos: 1 } });
    expect(stockage.photos.size).toBe(2);
    expect(stockage.contenu.has("u1:edl1")).toBe(true);
  });

  it("les saisies en attente d'un autre compte n'empêchent pas la déconnexion", async () => {
    const stockage = await telephone();
    expect(attenteDuCompte([...stockage.contenu.values()], [...stockage.photos.values()], "u1")).toEqual({
      etapes: 0,
      photos: 0
    });
    expect((await deconnecter(stockage, "u1", () => undefined)).statut).toBe("faite");
  });

  it("stockage illisible : échec, jeton gardé", async () => {
    const stockage = await telephone();
    stockage.effacerCompteSiRienEnAttente = () => Promise.reject(new Error("IndexedDB indisponible"));
    let jetonOublie = false;

    const resultat = await deconnecter(stockage, "u1", () => {
      jetonOublie = true;
    });

    expect(resultat).toEqual({ statut: "echec" });
    expect(jetonOublie).toBe(false);
  });

  it("jeton illisible : refus si quoi que ce soit attend sur le téléphone, sinon jeton oublié sans rien effacer", async () => {
    const avecAttente = await telephone();
    expect(await deconnecter(avecAttente, null, () => undefined)).toEqual({
      statut: "refusee",
      attente: { etapes: 1, photos: 1 }
    });

    const sansAttente = new StockageMemoire();
    await sansAttente.ecrire(brouillon("u1", "edl1"));
    expect(await deconnecter(sansAttente, null, () => undefined)).toEqual({ statut: "faite" });
    expect(sansAttente.contenu.size).toBe(1);
  });

  it("rattachement au compte par le début de la clé, jamais par un compte dont l'identifiant commence pareil", () => {
    expect(duCompte({ cle: "u1:edl1" }, "u1")).toBe(true);
    expect(duCompte({ cle: "u10:edl1" }, "u1")).toBe(false);
    expect(duCompte({ cle: 3 }, "u1")).toBe(false);
    expect(duCompte(null, "u1")).toBe(false);
  });
});
