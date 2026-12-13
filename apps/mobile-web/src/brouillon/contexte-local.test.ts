import { describe, expect, it } from "vitest";
import type { EtatDesLieuxComplet } from "../api/etats-des-lieux";
import type { Appartement, Bail } from "../api/patrimoine";
import { contexteGarde, garderContexte, type DonneesContexte } from "./contexte-local";
import { StockageMemoire } from "./stockage-memoire";

// Copie locale des données d'ouverture d'un état des lieux (chantier B,
// commit 5) : ouvert une fois avec du réseau, il s'ouvre ensuite sans
// réseau (décision 9 : jamais créé sans réseau).

const BAIL = { id: "bail1", appartementId: "appt1", typeBail: "vide" } as unknown as Bail;
const APPARTEMENT = { id: "appt1", numero: "12" } as unknown as Appartement;

function donnees(statut = "non_commence"): DonneesContexte {
  return {
    bail: BAIL,
    appartement: APPARTEMENT,
    etatDesLieux: { id: "edl1", bailId: "bail1", statut } as unknown as EtatDesLieuxComplet,
    catalogue: []
  };
}

describe("copie locale des données d'ouverture", () => {
  it("gardée pour le compte et le bail, relue à l'identique", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u1", donnees());
    expect(await contexteGarde(stockage, "u1", "bail1")).toEqual({ ...donnees(), luLe: expect.any(String) });
  });

  it("du bail et du logement, seuls les champs utiles au parcours sont gardés", async () => {
    const stockage = new StockageMemoire();
    const bailComplet = { ...BAIL, loyerHc: 750, depotGarantie: 750 } as unknown as Bail;
    await garderContexte(stockage, "u1", { ...donnees(), bail: bailComplet });
    const [garde] = [...stockage.contextes.values()] as { bail: Record<string, unknown> }[];
    expect(garde?.bail).not.toHaveProperty("loyerHc");
    expect(garde?.bail).not.toHaveProperty("depotGarantie");
    expect(garde?.bail["typeBail"]).toBe("vide");
  });

  it("jamais relue pour un autre compte ni un autre bail", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u1", donnees());
    expect(await contexteGarde(stockage, "u2", "bail1")).toBeNull();
    expect(await contexteGarde(stockage, "u1", "bail2")).toBeNull();
  });

  it("une nouvelle lecture remplace la copie", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u1", donnees("non_commence"));
    await garderContexte(stockage, "u1", donnees("entree_terminee"));
    expect((await contexteGarde(stockage, "u1", "bail1"))?.etatDesLieux?.statut).toBe("entree_terminee");
  });

  it("état des lieux complet ou absent : plus rien à saisir, la copie est effacée", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u1", donnees());
    await garderContexte(stockage, "u1", donnees("complet"));
    expect(await contexteGarde(stockage, "u1", "bail1")).toBeNull();
    await garderContexte(stockage, "u1", donnees());
    await garderContexte(stockage, "u1", { ...donnees(), etatDesLieux: null });
    expect(await contexteGarde(stockage, "u1", "bail1")).toBeNull();
  });

  it("l'adresse du logement est gardée avec la copie (liste sans réseau)", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u1", { ...donnees(), bienLibelle: "Résidence Test" });
    const [garde] = [...stockage.contextes.values()] as Record<string, unknown>[];
    expect(garde?.["bienLibelle"]).toBe("Résidence Test");
  });

  it("copie d'un autre format ou abîmée : ignorée", async () => {
    const stockage = new StockageMemoire();
    await garderContexte(stockage, "u1", donnees());
    const [cle] = [...stockage.contextes.keys()];
    stockage.contextes.set(cle!, { ...(stockage.contextes.get(cle!) as object), format: 999 });
    expect(await contexteGarde(stockage, "u1", "bail1")).toBeNull();
    stockage.contextes.set(cle!, "abîmé");
    expect(await contexteGarde(stockage, "u1", "bail1")).toBeNull();
  });
});
