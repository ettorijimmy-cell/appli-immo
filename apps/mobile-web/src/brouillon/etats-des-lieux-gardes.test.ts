import { describe, expect, it } from "vitest";
import type { EtatDesLieuxComplet } from "../api/etats-des-lieux";
import type { Appartement, Bail } from "../api/patrimoine";
import { cleBrouillon, nouveauBrouillon, type BrouillonEtatDesLieux, type PhotoEnAttente } from "./brouillon";
import { garderContexte, type DonneesContexte } from "./contexte-local";
import { etatsDesLieuxGardes } from "./etats-des-lieux-gardes";
import { StockageMemoire } from "./stockage-memoire";

// Écran de liste sans réseau (défaut 1 de l'essai du 2026-12-13) : les
// états des lieux gardés sur le téléphone pour le compte connecté (copie
// lue avec réseau et/ou saisie en attente d'envoi).

function donnees(bailId: string, edlId: string, statut = "non_commence", bienLibelle?: string | null): DonneesContexte {
  return {
    bail: { id: bailId, appartementId: `appt-${bailId}`, typeBail: "vide" } as unknown as Bail,
    appartement: { id: `appt-${bailId}`, numero: "12" } as unknown as Appartement,
    etatDesLieux: { id: edlId, bailId, statut } as unknown as EtatDesLieuxComplet,
    catalogue: [],
    ...(bienLibelle !== undefined ? { bienLibelle } : {})
  };
}

function brouillonAvecEnvois(utilisateurId: string, edlId: string, bailId: string, etapes: number): BrouillonEtatDesLieux {
  const fiche = nouveauBrouillon({ utilisateurId, etatDesLieuxId: edlId, bailId }, 0, "2026-12-13T10:00:00.000Z");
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
        misEnFileLe: "2026-12-13T10:00:00.000Z",
        base: null
      }
    ])
  );
  return { ...fiche, envois };
}

function photo(utilisateurId: string, edlId: string, n: number): PhotoEnAttente {
  return {
    identifiantClient: `photo-${edlId}-${n}`,
    cle: cleBrouillon(utilisateurId, edlId),
    etatDesLieuxId: edlId,
    pieceType: "sejour",
    pieceNumero: null,
    titre: "Séjour",
    nomFichier: "p.jpg",
    fichier: new Blob(["x"]),
    priseLe: "2026-12-13T10:00:00.000Z"
  };
}

describe("états des lieux gardés sur le téléphone", () => {
  it("copie lue avec réseau : adresse, logement, phase et date de lecture, sans attente", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u1", donnees("bail1", "edl1", "non_commence", "Résidence Test"));
    expect(await etatsDesLieuxGardes(stockage, stockage, "u1")).toEqual([
      {
        bailId: "bail1",
        etatDesLieuxId: "edl1",
        bienLibelle: "Résidence Test",
        appartementNumero: "12",
        phase: "entree",
        luLe: expect.any(String),
        attente: { etapes: 0, photos: 0 },
        ouvrable: true
      }
    ]);
  });

  it("entrée terminée : phase de sortie ; copie d'avant l'adresse : adresse inconnue", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u1", donnees("bail1", "edl1", "entree_terminee"));
    const [garde] = await etatsDesLieuxGardes(stockage, stockage, "u1");
    expect(garde?.phase).toBe("sortie");
    expect(garde?.bienLibelle).toBeNull();
  });

  it("étapes et photos en attente comptées pour chaque état des lieux", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u1", donnees("bail1", "edl1", "non_commence", "A"));
    await garderContexte(stockage, "u1", donnees("bail2", "edl2", "non_commence", "B"));
    await stockage.ecrire(brouillonAvecEnvois("u1", "edl1", "bail1", 3));
    await stockage.ajouterPhoto(photo("u1", "edl1", 1));
    await stockage.ajouterPhoto(photo("u1", "edl2", 1));
    await stockage.ajouterPhoto(photo("u1", "edl2", 2));
    const gardes = await etatsDesLieuxGardes(stockage, stockage, "u1");
    const parBail = Object.fromEntries(gardes.map((g) => [g.bailId, g.attente]));
    expect(parBail).toEqual({ bail1: { etapes: 3, photos: 1 }, bail2: { etapes: 0, photos: 2 } });
  });

  it("jamais ceux d'un autre compte (copies, brouillons ni photos)", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u2", donnees("bail1", "edl1"));
    await stockage.ecrire(brouillonAvecEnvois("u2", "edl1", "bail1", 2));
    await stockage.ajouterPhoto(photo("u2", "edl1", 1));
    expect(await etatsDesLieuxGardes(stockage, stockage, "u1")).toEqual([]);
  });

  it("saisie en attente sans copie d'ouverture : listée, mais pas ouvrable sans réseau", async () => {
    const stockage = new StockageMemoire();
    await stockage.ecrire(brouillonAvecEnvois("u1", "edl9", "bail9", 1));
    expect(await etatsDesLieuxGardes(stockage, stockage, "u1")).toEqual([
      {
        bailId: "bail9",
        etatDesLieuxId: "edl9",
        bienLibelle: null,
        appartementNumero: null,
        phase: null,
        luLe: null,
        attente: { etapes: 1, photos: 0 },
        ouvrable: false
      }
    ]);
  });

  it("brouillon sans rien en attente et sans copie : pas listé", async () => {
    const stockage = new StockageMemoire();
    await stockage.ecrire(brouillonAvecEnvois("u1", "edl9", "bail9", 0));
    expect(await etatsDesLieuxGardes(stockage, stockage, "u1")).toEqual([]);
  });

  it("copies abîmées ou d'un autre format : ignorées", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u1", donnees("bail1", "edl1"));
    const [cle] = [...stockage.contextes.keys()];
    stockage.contextes.set(cle!, { ...(stockage.contextes.get(cle!) as object), format: 999 });
    stockage.contextes.set("u1:abime", "abîmé");
    expect(await etatsDesLieuxGardes(stockage, stockage, "u1")).toEqual([]);
  });

  it("les plus récemment lus d'abord, les saisies sans copie à la fin", async () => {
    const stockage = new StockageMemoire();
    await stockage.ecrire(brouillonAvecEnvois("u1", "edl9", "bail9", 1));
    await garderContexte(stockage, "u1", donnees("bail1", "edl1"));
    await new Promise((r) => setTimeout(r, 5));
    await garderContexte(stockage, "u1", donnees("bail2", "edl2"));
    expect((await etatsDesLieuxGardes(stockage, stockage, "u1")).map((g) => g.bailId)).toEqual(["bail2", "bail1", "bail9"]);
  });
});
