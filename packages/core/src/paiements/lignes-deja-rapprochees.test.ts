import { describe, expect, it } from "vitest";
import {
  candidatsAvecVersementSimilaire,
  candidatsAvecVersementSurAutreEcheance,
  datesRapprochementAnterieur
} from "./lignes-deja-rapprochees";
import { TOLERANCE_JOURS_RAPPROCHEMENT } from "./proposer-rapprochements";

// Avertissement 4.3 (décision de Jimmy du 2026-12-03, 16 h 42) : au
// réimport d'un relevé, une ligne déjà rapprochée (versement actif de même
// libellé de référence, même date, même montant) est signalée « déjà
// rapprochée le … », sans refus.
const ligne = (id: string, date: string, montant: string, libelle: string) => ({ id, date, montant, libelle });
const versement = (referenceRapprochement: string, dateVersement: string, montant: string, rapprocheLe: string) => ({
  referenceRapprochement,
  dateVersement,
  montant,
  rapprocheLe
});

describe("datesRapprochementAnterieur", () => {
  it("même libellé, même date, même montant au centime (virgule ou point) : date du rapprochement", () => {
    const resultat = datesRapprochementAnterieur(
      [ligne("ligne-0", "2026-12-01", "400,00", "VIR DUPONT"), ligne("ligne-1", "2026-12-02", "123,45", "VIR AUTRE")],
      [versement("VIR DUPONT", "2026-12-01", "400.00", "2026-12-03")]
    );
    expect(resultat).toEqual(new Map([["ligne-0", "2026-12-03"]]));
  });

  it("libellé, date ou montant différents : rien", () => {
    const lignes = [ligne("ligne-0", "2026-12-01", "400.00", "VIR DUPONT")];
    expect(datesRapprochementAnterieur(lignes, [versement("VIR DUPON", "2026-12-01", "400.00", "2026-12-03")]).size).toBe(0);
    expect(datesRapprochementAnterieur(lignes, [versement("VIR DUPONT", "2026-12-02", "400.00", "2026-12-03")]).size).toBe(0);
    expect(datesRapprochementAnterieur(lignes, [versement("VIR DUPONT", "2026-12-01", "400.01", "2026-12-03")]).size).toBe(0);
  });

  it("libellé comparé après suppression des espaces de début et de fin, casse comprise (référence enregistrée telle quelle)", () => {
    const lignes = [ligne("ligne-0", "2026-12-01", "400.00", " VIR DUPONT ")];
    expect(datesRapprochementAnterieur(lignes, [versement("VIR DUPONT", "2026-12-01", "400.00", "2026-12-03")])).toEqual(
      new Map([["ligne-0", "2026-12-03"]])
    );
    expect(datesRapprochementAnterieur(lignes, [versement("vir dupont", "2026-12-01", "400.00", "2026-12-03")]).size).toBe(0);
  });

  it("plusieurs rapprochements antérieurs : le premier (date la plus ancienne)", () => {
    const resultat = datesRapprochementAnterieur(
      [ligne("ligne-0", "2026-12-01", "400.00", "VIR DUPONT")],
      [
        versement("VIR DUPONT", "2026-12-01", "400.00", "2026-12-05"),
        versement("VIR DUPONT", "2026-12-01", "400.00", "2026-12-03")
      ]
    );
    expect(resultat.get("ligne-0")).toBe("2026-12-03");
  });

  it("aucun versement : rien", () => {
    expect(datesRapprochementAnterieur([ligne("ligne-0", "2026-12-01", "400.00", "VIR DUPONT")], []).size).toBe(0);
  });
});

// Second message de 4.3 (décisions de Jimmy du 2026-12-04, 08 h 40 et
// 09 h 15) : un versement ACTIF du même montant au centime, daté à
// TOLERANCE_JOURS_RAPPROCHEMENT jours près de la ligne (la fenêtre du
// rapprochement, 5 jours), existe déjà sur l'échéance candidate — sans
// condition de libellé, donc aussi pour un versement saisi à la main (date
// de saisie ≠ date bancaire). Jamais un refus.
describe("candidatsAvecVersementSimilaire", () => {
  const proposition = (ligneCsvId: string, ...paiementIds: string[]) => ({
    ligneCsvId,
    candidats: paiementIds.map((paiementId) => ({ paiementId, criteresCorrespondants: ["montant" as const, "date" as const] }))
  });
  const actif = (paiementId: string, dateVersement: string, montant: string) => ({ paiementId, dateVersement, montant });
  const lignes = [ligne("ligne-0", "2026-09-04", "400.00", "VIR")];
  const propositions = [proposition("ligne-0", "p1")];
  const signale = (dateVersement: string) =>
    candidatsAvecVersementSimilaire(lignes, propositions, [actif("p1", dateVersement, "400.00")]).has("ligne-0|p1");

  it("la fenêtre est celle du rapprochement (5 jours)", () => {
    expect(TOLERANCE_JOURS_RAPPROCHEMENT).toBe(5);
  });

  it("versement saisi à la main, même date, même montant (virgule ou point) sur l'échéance candidate : signalé", () => {
    const resultat = candidatsAvecVersementSimilaire(
      [ligne("ligne-0", "2026-09-04", "400,00", "VIR QUELCONQUE")],
      [proposition("ligne-0", "p1", "p2")],
      [actif("p1", "2026-09-04", "400.00")]
    );
    expect([...resultat]).toEqual(["ligne-0|p1"]);
  });

  it("bornes : 5 jours avant ou après la ligne → signalé ; 6 jours avant ou après → rien", () => {
    expect(signale("2026-08-30")).toBe(true);
    expect(signale("2026-09-09")).toBe(true);
    expect(signale("2026-08-29")).toBe(false);
    expect(signale("2026-09-10")).toBe(false);
  });

  it("cas du 01/09 saisi à la main pour une ligne bancaire du 04/09 : signalé", () => {
    expect(signale("2026-09-01")).toBe(true);
  });

  it("montant différent d'un centime, ou versement sur une autre échéance : rien", () => {
    expect(candidatsAvecVersementSimilaire(lignes, propositions, [actif("p1", "2026-09-04", "400.01")]).size).toBe(0);
    expect(candidatsAvecVersementSimilaire(lignes, propositions, [actif("p2", "2026-09-04", "400.00")]).size).toBe(0);
  });

  it("proposition dont la ligne est inconnue : erreur (jamais ignorée en silence)", () => {
    expect(() => candidatsAvecVersementSimilaire(lignes, [proposition("ligne-9", "p1")], [])).toThrow(/ligne-9/);
  });

  it("aucune proposition ou aucun versement : rien", () => {
    expect(candidatsAvecVersementSimilaire(lignes, [], [actif("p1", "2026-09-04", "400.00")]).size).toBe(0);
    expect(candidatsAvecVersementSimilaire(lignes, propositions, []).size).toBe(0);
  });
});

// Défaut T5 de l'audit du 2026-12-14 : versement saisi sur une autre échéance
// du même bail (septembre saisi par erreur sur octobre).
describe("candidatsAvecVersementSurAutreEcheance", () => {
  const proposition = (ligneCsvId: string, ...paiementIds: string[]) => ({
    ligneCsvId,
    candidats: paiementIds.map((paiementId) => ({ paiementId, criteresCorrespondants: ["montant" as const, "date" as const] }))
  });
  const du = (paiementId: string, bailId: string, dateEcheance: string, dateVersement: string, montant: string) => ({
    paiementId,
    bailId,
    dateEcheance,
    dateVersement,
    montant
  });
  // Septembre (p-sept) impayé, candidat ; octobre (p-oct) porte le versement.
  const lignes = [ligne("ligne-0", "2026-09-04", "800,00", "VIR LOYER")];
  const propositions = [proposition("ligne-0", "p-sept")];
  const bailParPaiement = new Map([
    ["p-sept", "bail-1"],
    ["p-autre-bail", "bail-2"]
  ]);

  it("même montant, à 5 jours près, sur une autre échéance du même bail : signalé avec la date de cette échéance", () => {
    const resultat = candidatsAvecVersementSurAutreEcheance(lignes, propositions, bailParPaiement, [
      du("p-oct", "bail-1", "2026-10-01", "2026-09-02", "800.00")
    ]);
    expect([...resultat]).toEqual([["ligne-0|p-sept", "2026-10-01"]]);
  });

  it("bornes de la fenêtre : 5 jours → signalé, 6 jours → rien", () => {
    const signale = (dateVersement: string) =>
      candidatsAvecVersementSurAutreEcheance(lignes, propositions, bailParPaiement, [
        du("p-oct", "bail-1", "2026-10-01", dateVersement, "800.00")
      ]).size;
    expect(signale("2026-08-30")).toBe(1);
    expect(signale("2026-09-09")).toBe(1);
    expect(signale("2026-08-29")).toBe(0);
    expect(signale("2026-09-10")).toBe(0);
  });

  it("versement sur l'échéance candidate elle-même (second message existant), sur un autre bail, ou d'un autre montant : rien", () => {
    const resultat = candidatsAvecVersementSurAutreEcheance(lignes, propositions, bailParPaiement, [
      du("p-sept", "bail-1", "2026-09-01", "2026-09-04", "800.00"),
      du("p-x", "bail-2", "2026-10-01", "2026-09-04", "800.00"),
      du("p-oct", "bail-1", "2026-10-01", "2026-09-04", "800.01")
    ]);
    expect(resultat.size).toBe(0);
  });

  it("plusieurs autres échéances : la plus ancienne", () => {
    const resultat = candidatsAvecVersementSurAutreEcheance(lignes, propositions, bailParPaiement, [
      du("p-nov", "bail-1", "2026-11-01", "2026-09-04", "800.00"),
      du("p-oct", "bail-1", "2026-10-01", "2026-09-04", "800.00")
    ]);
    expect(resultat.get("ligne-0|p-sept")).toBe("2026-10-01");
  });

  it("candidat dont le bail est inconnu : erreur explicite", () => {
    expect(() => candidatsAvecVersementSurAutreEcheance(lignes, [proposition("ligne-0", "p-inconnu")], bailParPaiement, [])).toThrow(
      "Échéance candidate sans bail connu (p-inconnu)."
    );
  });
});

// Décision 14 du 2026-12-14 (défaut T4) : loyer payé en deux parts égales.
// Un versement dont la référence de rapprochement est une AUTRE ligne du
// même relevé (même libellé, même date, même montant) n'est plus signalé.
describe("versement venu d'une autre ligne du relevé (décision 14)", () => {
  const proposition = (ligneCsvId: string, ...paiementIds: string[]) => ({
    ligneCsvId,
    candidats: paiementIds.map((paiementId) => ({ paiementId, criteresCorrespondants: ["montant" as const, "date" as const] }))
  });
  // Deux virements de 400,00 € pour une échéance de 800,00 € ; le premier
  // (ligne-0) est déjà rapproché.
  const lignes = [ligne("ligne-0", "2026-09-04", "400,00", "VIR DUPONT"), ligne("ligne-1", "2026-09-06", "400,00", "VIR DUPONT")];
  const premierePart = { paiementId: "p1", dateVersement: "2026-09-04", montant: "400.00", referenceRapprochement: " VIR DUPONT " };

  it("seconde part : plus signalée (le versement est la première ligne du relevé)", () => {
    expect(candidatsAvecVersementSimilaire(lignes, [proposition("ligne-1", "p1")], [premierePart]).size).toBe(0);
  });

  it("la première ligne elle-même reste signalée (c'est son propre rapprochement, « déjà rapprochée »)", () => {
    expect([...candidatsAvecVersementSimilaire(lignes, [proposition("ligne-0", "p1")], [premierePart])]).toEqual(["ligne-0|p1"]);
  });

  it("versement saisi à la main (sans référence) : toujours signalé", () => {
    const aLaMain = { ...premierePart, referenceRapprochement: null };
    expect([...candidatsAvecVersementSimilaire(lignes, [proposition("ligne-1", "p1")], [aLaMain])]).toEqual(["ligne-1|p1"]);
  });

  it("référence d'une ligne absente de ce relevé, ou autre date, ou autre montant : toujours signalé", () => {
    const signale = (versement: typeof premierePart) =>
      candidatsAvecVersementSimilaire(lignes, [proposition("ligne-1", "p1")], [versement]).size;
    expect(signale({ ...premierePart, referenceRapprochement: "VIR AUTRE RELEVE" })).toBe(1);
    expect(signale({ ...premierePart, dateVersement: "2026-09-05" })).toBe(1);
    // 400,00 € reçu, mais la ligne du relevé fait 400,01 € : pas la même.
    expect(
      candidatsAvecVersementSimilaire(
        [ligne("ligne-0", "2026-09-04", "400,01", "VIR DUPONT"), lignes[1]!],
        [proposition("ligne-1", "p1")],
        [premierePart]
      ).size
    ).toBe(1);
  });

  it("même exception pour le versement d'une autre échéance du même bail (défaut T5)", () => {
    const bailParPaiement = new Map([["p-sept", "bail-1"]]);
    const surOctobre = { ...premierePart, paiementId: "p-oct", bailId: "bail-1", dateEcheance: "2026-10-01" };
    expect(candidatsAvecVersementSurAutreEcheance(lignes, [proposition("ligne-1", "p-sept")], bailParPaiement, [surOctobre]).size).toBe(0);
    expect(
      candidatsAvecVersementSurAutreEcheance(lignes, [proposition("ligne-1", "p-sept")], bailParPaiement, [
        { ...surOctobre, referenceRapprochement: null }
      ]).size
    ).toBe(1);
  });
});
