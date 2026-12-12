import { describe, expect, it } from "vitest";
import type { EtatDesLieuxComplet } from "../api/etats-des-lieux";
import { empreinteEtape } from "./empreinte-etape";

function donnees(partiel: Partial<EtatDesLieuxComplet>): EtatDesLieuxComplet {
  return {
    id: "edl",
    bailId: "bail",
    statut: "non_commence",
    entree: null,
    sejour: null,
    cuisine: null,
    chambres: [],
    sallesDeBain: [],
    wc: [],
    autres: [],
    compteurs: null,
    cles: [],
    equipementsDivers: [],
    inventaire: [],
    ...partiel
  } as EtatDesLieuxComplet;
}

describe("empreinteEtape", () => {
  it("ne dépend que des données de l'étape", () => {
    const a = donnees({ sejour: { id: "s", etatDesLieuxId: "edl", murEtatEntree: "TB", version: 1 } });
    const b = donnees({ ...a, cuisine: { id: "c", etatDesLieuxId: "edl", version: 4 } });
    expect(empreinteEtape(a, { type: "piece-sejour", titre: "Séjour" })).toBe(
      empreinteEtape(b, { type: "piece-sejour", titre: "Séjour" })
    );
  });

  it("change dès que la ligne change sur le serveur (valeur ou version)", () => {
    const avant = donnees({ sejour: { id: "s", etatDesLieuxId: "edl", murEtatEntree: "TB", version: 1 } });
    const apres = donnees({ sejour: { id: "s", etatDesLieuxId: "edl", murEtatEntree: "M", version: 2 } });
    expect(empreinteEtape(avant, { type: "piece-sejour", titre: "Séjour" })).not.toBe(
      empreinteEtape(apres, { type: "piece-sejour", titre: "Séjour" })
    );
  });

  it("pièce numérotée : seule sa propre ligne compte", () => {
    const base = donnees({
      chambres: [
        { id: "c1", etatDesLieuxId: "edl", numero: 1, version: 1 },
        { id: "c2", etatDesLieuxId: "edl", numero: 2, version: 1 }
      ]
    });
    const autreChambreModifiee = donnees({
      chambres: [
        { id: "c1", etatDesLieuxId: "edl", numero: 1, version: 1 },
        { id: "c2", etatDesLieuxId: "edl", numero: 2, version: 9 }
      ]
    });
    const etape = { type: "piece-chambre" as const, titre: "Chambre 1", numero: 1 };
    expect(empreinteEtape(base, etape)).toBe(empreinteEtape(autreChambreModifiee, etape));
  });

  it("listes (clés) : indépendante de l'ordre et de l'ordre des champs", () => {
    const l1 = { id: "a", typeCle: "cave", nombreEntree: 1 };
    const l2 = { id: "b", typeCle: "immeuble", nombreEntree: 2 };
    const x = donnees({ cles: [l1, l2] as EtatDesLieuxComplet["cles"] });
    const y = donnees({ cles: [{ nombreEntree: 2, typeCle: "immeuble", id: "b" }, l1] as EtatDesLieuxComplet["cles"] });
    expect(empreinteEtape(x, { type: "cles", titre: "Clés" })).toBe(empreinteEtape(y, { type: "cles", titre: "Clés" }));
  });

  it("une ligne ajoutée ailleurs change l'empreinte des clés", () => {
    const x = donnees({ cles: [{ id: "a", typeCle: "cave" }] as EtatDesLieuxComplet["cles"] });
    const y = donnees({
      cles: [
        { id: "a", typeCle: "cave" },
        { id: "b", typeCle: "parking" }
      ] as EtatDesLieuxComplet["cles"]
    });
    expect(empreinteEtape(x, { type: "cles", titre: "Clés" })).not.toBe(empreinteEtape(y, { type: "cles", titre: "Clés" }));
  });

  it("aucune donnée côté serveur : empreinte stable", () => {
    expect(empreinteEtape(donnees({}), { type: "compteurs", titre: "Compteurs" })).toBe(
      empreinteEtape(donnees({}), { type: "compteurs", titre: "Compteurs" })
    );
  });
});
