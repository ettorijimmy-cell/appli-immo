import { describe, expect, it, vi } from "vitest";
import { BrouillonLocal, debutDeLecture } from "./brouillon-local";
import { FORMAT_BROUILLON, cleBrouillon } from "./brouillon";
import { StockageMemoire } from "./stockage-memoire";

const IDENTITE = { utilisateurId: "u1", etatDesLieuxId: "edl1", bailId: "bail1" };
const CLE = cleBrouillon("u1", "edl1");
// Données relues sur le serveur, sans empreinte d'étape : seul l'oubli des
// saisies acceptées s'applique (les conflits ont leurs propres tests).
const DONNEES_RELUES = new Map<string, { empreinte: string; titre: string }>();

function horloge(): () => Date {
  let n = 0;
  return () => new Date(Date.UTC(2026, 11, 12, 10, 0, n++));
}

async function ouvrir(stockage: StockageMemoire): Promise<BrouillonLocal> {
  return BrouillonLocal.ouvrir(stockage, IDENTITE, horloge());
}

describe("BrouillonLocal", () => {
  it("sans brouillon : rien n'est écrit tant que rien n'est saisi, reprise à l'étape 0", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    brouillon.allerA(3);
    await brouillon.attendreEcritures();
    expect(stockage.ecritures).toBe(0);
    expect(brouillon.indexDeReprise(10)).toBe(0);
  });

  it("une saisie est écrite dans le téléphone avec l'étape en cours et le compte", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    brouillon.allerA(2);
    brouillon.enregistrerSaisie("piece-cuisine-", "entree", { valeurs: { sol: "B" } });
    await brouillon.attendreEcritures();
    expect(stockage.contenu.get(CLE)).toMatchObject({
      cle: CLE,
      format: FORMAT_BROUILLON,
      utilisateurId: "u1",
      etatDesLieuxId: "edl1",
      bailId: "bail1",
      indexEtape: 2,
      saisies: { "piece-cuisine-": { mode: "entree", etat: { valeurs: { sol: "B" } } } }
    });
  });

  it("reprise après fermeture : la saisie et l'étape reviennent", async () => {
    const stockage = new StockageMemoire();
    const premier = await ouvrir(stockage);
    premier.allerA(4);
    premier.enregistrerSaisie("compteurs-", "sortie", { electriciteReleveHpSortie: "123" });
    await premier.attendreEcritures();

    const second = await ouvrir(stockage);
    expect(second.indexDeReprise(10)).toBe(4);
    expect(second.saisie("compteurs-", "sortie")).toEqual({ electriciteReleveHpSortie: "123" });
  });

  it("l'étape de reprise reste dans le parcours si celui-ci a raccourci", async () => {
    const stockage = new StockageMemoire();
    const premier = await ouvrir(stockage);
    premier.allerA(9);
    premier.enregistrerSaisie("recap-", "entree", {});
    await premier.attendreEcritures();
    const second = await ouvrir(stockage);
    expect(second.indexDeReprise(5)).toBe(4);
  });

  it("une saisie d'un autre mode (entrée signée entre-temps) n'est pas restituée, mais reste gardée", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    brouillon.enregistrerSaisie("piece-entree-", "entree", { valeurs: {} });
    await brouillon.attendreEcritures();
    expect(brouillon.saisie("piece-entree-", "sortie")).toBeUndefined();
    expect((await ouvrir(stockage)).saisie("piece-entree-", "entree")).toEqual({ valeurs: {} });
  });

  it("confirmation par le serveur : la saisie reste restituée jusqu'au rechargement des données, puis est retirée et le brouillon vide effacé", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    brouillon.enregistrerSaisie("piece-sejour-", "entree", { valeurs: { mur: "TB" } });
    brouillon.confirmerEtape("piece-sejour-");
    await brouillon.attendreEcritures();
    // Sans données fraîches du serveur (rechargement impossible hors
    // réseau), l'écran doit encore montrer ce qui a été accepté.
    expect(brouillon.saisie("piece-sejour-", "entree")).toEqual({ valeurs: { mur: "TB" } });
    expect(stockage.contenu.has(CLE)).toBe(true);

    brouillon.rapprocher(DONNEES_RELUES);
    await brouillon.attendreEcritures();
    expect(stockage.contenu.has(CLE)).toBe(false);
    expect(brouillon.saisie("piece-sejour-", "entree")).toBeUndefined();
  });

  describe("données lues AVANT l'acceptation (réponse appliquée en retard)", () => {
    // L'horloge du brouillon commence à 10:00:00 ; une lecture commencée à
    // 09:00 a donc précédé toute acceptation, une lecture de 11:00 l'a suivie.
    const LECTURE_AVANT = new Date(Date.UTC(2026, 11, 12, 9, 0, 0));
    const LECTURE_APRES = new Date(Date.UTC(2026, 11, 12, 11, 0, 0));
    const serveur = (empreinte: string): Map<string, { empreinte: string; titre: string }> =>
      new Map([["piece-sejour-", { empreinte, titre: "Séjour" }]]);

    it("la saisie acceptée n'est pas oubliée, aucun conflit ; une lecture postérieure l'oublie", async () => {
      const stockage = new StockageMemoire();
      const brouillon = await ouvrir(stockage);
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { valeurs: { mur: "TB" } }, "v1");
      brouillon.confirmerEtape("piece-sejour-");

      brouillon.rapprocher(serveur("v1"), "entree", LECTURE_AVANT);
      expect(brouillon.saisie("piece-sejour-", "entree")).toEqual({ valeurs: { mur: "TB" } });
      expect(brouillon.conflits).toEqual([]);

      brouillon.rapprocher(serveur("v2"), "entree", LECTURE_APRES);
      await brouillon.attendreEcritures();
      expect(brouillon.saisie("piece-sejour-", "entree")).toBeUndefined();
      expect(brouillon.conflits).toEqual([]);
      expect(stockage.contenu.has(CLE)).toBe(false);
    });

    it("saisie reprise après son acceptation : sa base n'est pas prise sur ces données périmées (pas de faux conflit ensuite)", async () => {
      const stockage = new StockageMemoire();
      const brouillon = await ouvrir(stockage);
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { valeurs: { mur: "TB" } }, "v1");
      brouillon.confirmerEtape("piece-sejour-");
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { valeurs: { mur: "B" } });

      brouillon.rapprocher(serveur("v1"), "entree", LECTURE_AVANT);
      expect(brouillon.conflits).toEqual([]);
      // Le serveur a notre envoi accepté (v2) : relu ensuite, pas de conflit.
      brouillon.rapprocher(serveur("v2"), "entree", LECTURE_APRES);
      expect(brouillon.conflits).toEqual([]);
      expect(brouillon.saisie("piece-sejour-", "entree")).toEqual({ valeurs: { mur: "B" } });
    });

    it("à la milliseconde près : lecture commencée juste avant l'acceptation → périmée ; juste après → l'oublie", async () => {
      const fige = new Date(Date.UTC(2026, 11, 12, 12, 0, 0));
      const brouillon = await BrouillonLocal.ouvrir(new StockageMemoire(), IDENTITE, () => fige);
      vi.useFakeTimers({ now: fige });
      try {
        brouillon.enregistrerSaisie("piece-sejour-", "entree", { valeurs: {} }, "v1");
        const avant = debutDeLecture();
        brouillon.confirmerEtape("piece-sejour-");
        brouillon.rapprocher(serveur("v1"), "entree", avant);
        expect(brouillon.saisie("piece-sejour-", "entree")).toEqual({ valeurs: {} });

        const apres = debutDeLecture();
        brouillon.rapprocher(serveur("v2"), "entree", apres);
        expect(brouillon.saisie("piece-sejour-", "entree")).toBeUndefined();
        expect(brouillon.conflits).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("sans heure de lecture (ancien appel) : comportement inchangé, la saisie acceptée est oubliée", async () => {
      const brouillon = await ouvrir(new StockageMemoire());
      brouillon.enregistrerSaisie("piece-sejour-", "entree", { valeurs: {} }, "v1");
      brouillon.confirmerEtape("piece-sejour-");
      brouillon.rapprocher(serveur("v2"), "entree");
      expect(brouillon.saisie("piece-sejour-", "entree")).toBeUndefined();
    });
  });

  it("confirmation : une saisie modifiée pendant l'envoi est oubliée aussi au rechargement (jamais renvoyée seule, pas de doublon)", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    brouillon.enregistrerSaisie("cles-", "entree", [{ typeCle: "immeuble", nombre: "2" }]);
    brouillon.enregistrerSaisie("cles-", "entree", [{ typeCle: "immeuble", nombre: "3" }]);
    brouillon.confirmerEtape("cles-");
    brouillon.rapprocher(DONNEES_RELUES);
    await brouillon.attendreEcritures();
    expect(brouillon.saisie("cles-", "entree")).toBeUndefined();
    expect(stockage.contenu.has(CLE)).toBe(false);
  });

  it("une saisie retouchée après sa confirmation n'est plus « acceptée » : le rechargement ne l'oublie pas", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    brouillon.enregistrerSaisie("compteurs-", "entree", { a: "1" });
    brouillon.confirmerEtape("compteurs-");
    brouillon.enregistrerSaisie("compteurs-", "entree", { a: "2" });
    brouillon.rapprocher(DONNEES_RELUES);
    await brouillon.attendreEcritures();
    expect((await ouvrir(stockage)).saisie("compteurs-", "entree")).toEqual({ a: "2" });
  });

  it("confirmation d'une étape jamais saisie : rien ne change", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    brouillon.enregistrerSaisie("cles-", "entree", []);
    brouillon.confirmerEtape("compteurs-");
    await brouillon.attendreEcritures();
    expect(brouillon.saisie("cles-", "entree")).toEqual([]);
  });

  it("les autres étapes non envoyées restent après une confirmation", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    brouillon.enregistrerSaisie("cles-", "entree", [{ nombre: "2" }]);
    brouillon.enregistrerSaisie("compteurs-", "entree", { a: "1" });
    brouillon.confirmerEtape("compteurs-");
    brouillon.rapprocher(DONNEES_RELUES);
    await brouillon.attendreEcritures();
    const relu = await ouvrir(stockage);
    expect(relu.saisie("cles-", "entree")).toEqual([{ nombre: "2" }]);
    expect(relu.saisie("compteurs-", "entree")).toBeUndefined();
  });

  it("changer d'étape met à jour l'étape de reprise tant qu'une saisie reste à envoyer", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    brouillon.enregistrerSaisie("cles-", "entree", []);
    brouillon.allerA(6);
    await brouillon.attendreEcritures();
    expect((await ouvrir(stockage)).indexDeReprise(10)).toBe(6);
  });

  it("rattaché au compte : le brouillon d'un autre utilisateur n'est ni lu ni effacé", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    brouillon.allerA(3);
    brouillon.enregistrerSaisie("cles-", "entree", [{ nombre: "1" }]);
    await brouillon.attendreEcritures();

    const autre = await BrouillonLocal.ouvrir(stockage, { ...IDENTITE, utilisateurId: "u2" }, horloge());
    expect(autre.indexDeReprise(10)).toBe(0);
    expect(autre.saisie("cles-", "entree")).toBeUndefined();
    autre.enregistrerSaisie("cles-", "entree", [{ nombre: "9" }]);
    await autre.attendreEcritures();

    expect((await ouvrir(stockage)).saisie("cles-", "entree")).toEqual([{ nombre: "1" }]);
  });

  it("un enregistrement d'un autre format ou d'un autre état des lieux est ignoré", async () => {
    const stockage = new StockageMemoire();
    stockage.contenu.set(CLE, { cle: CLE, format: FORMAT_BROUILLON + 1, utilisateurId: "u1", etatDesLieuxId: "edl1", bailId: "bail1", indexEtape: 3, saisies: {}, misAJourLe: "" });
    expect((await ouvrir(stockage)).indexDeReprise(10)).toBe(0);
    stockage.contenu.set(CLE, { cle: CLE, format: FORMAT_BROUILLON, utilisateurId: "u1", etatDesLieuxId: "autre", bailId: "bail1", indexEtape: 3, saisies: {}, misAJourLe: "" });
    expect((await ouvrir(stockage)).indexDeReprise(10)).toBe(0);
    stockage.contenu.set(CLE, "pas un objet");
    expect((await ouvrir(stockage)).indexDeReprise(10)).toBe(0);
  });

  it("les écritures partent dans l'ordre : la dernière saisie gagne", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    for (let n = 0; n < 20; n++) {
      brouillon.enregistrerSaisie("compteurs-", "entree", { n });
    }
    await brouillon.attendreEcritures();
    expect((await ouvrir(stockage)).saisie("compteurs-", "entree")).toEqual({ n: 19 });
  });

  it("une écriture en échec est signalée sans bloquer les suivantes", async () => {
    const stockage = new StockageMemoire();
    const brouillon = await ouvrir(stockage);
    stockage.echecEcriture = true;
    brouillon.enregistrerSaisie("compteurs-", "entree", { n: 1 });
    await brouillon.attendreEcritures();
    expect(brouillon.ecritureEnEchec).toBe(true);
    stockage.echecEcriture = false;
    brouillon.enregistrerSaisie("compteurs-", "entree", { n: 2 });
    await brouillon.attendreEcritures();
    expect(brouillon.ecritureEnEchec).toBe(false);
    expect((await ouvrir(stockage)).saisie("compteurs-", "entree")).toEqual({ n: 2 });
  });
});
