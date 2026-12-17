import { describe, expect, it } from "vitest";
import {
  choisirIndicesRevision,
  MESSAGE_REVISION_INTERDITE_DPE,
  messageRevisionEnAttenteIndices,
  revisionInterditeParDpe,
  type IndiceIrlConnu
} from "./choix-indices-revision";

// Défaut R4 de l'audit du 2026-12-14 : avertissement par bail en attente.
describe("messageRevisionEnAttenteIndices", () => {
  it("DATE_JO absente : bail, date, trimestre et raison en clair", () => {
    expect(
      messageRevisionEnAttenteIndices({
        bailId: "bail-1",
        dateRevision: "2026-06-15",
        trimestre: 1,
        raison: "date_publication_inconnue"
      })
    ).toBe(
      "Révision du bail bail-1 (date de révision 2026-06-15, trimestre 1) en attente des indices IRL : un indice récent n'a pas de date de publication au JO (DATE_JO absente). Le job repassera demain."
    );
  });

  it("chaque raison d'attente a un libellé", () => {
    for (const raison of [
      "verification_insee_anterieure",
      "date_publication_inconnue",
      "aucun_indice_publie",
      "indice_precedent_absent"
    ] as const) {
      expect(messageRevisionEnAttenteIndices({ bailId: "b", dateRevision: "2026-06-15", trimestre: 2, raison })).not.toContain(
        "undefined"
      );
    }
  });
});

// Loi n° 89-462, art. 17-1 I (tmp/textes-legaux-art22-23.md) : la variation
// « ne peut excéder, à la hausse, la variation d'un indice de référence des
// loyers publié par l'Institut national de la statistique et des études
// économiques chaque trimestre ». Décision 1 de Jimmy (2026-12-11 10 h 47) :
// le dernier indice du trimestre de référence PUBLIÉ à la date de la
// révision (date convenue = anniversaire), comparé au même trimestre de
// l'année précédente.

const T4: IndiceIrlConnu[] = [
  { annee: 2024, valeur: "144.64", datePublication: "2025-01-15" },
  { annee: 2025, valeur: "146.68", datePublication: "2026-01-14" },
  { annee: 2026, valeur: "148.90", datePublication: "2027-01-14" }
];

describe("choisirIndicesRevision", () => {
  it("prend le dernier indice publié à la date de la révision, pas celui de l'année de l'anniversaire", () => {
    // Anniversaire au 01/02/2026, T4 : le T4 2026 n'existe pas encore (paru
    // en 2027) ; le dernier T4 publié au 01/02/2026 est le T4 2025.
    const resultat = choisirIndicesRevision({
      dateRevision: "2026-02-01",
      indicesDuTrimestre: T4,
      dateDerniereVerificationInsee: "2027-02-01"
    });
    expect(resultat).toEqual({
      statut: "ok",
      reference: { annee: 2025, valeur: "146.68", datePublication: "2026-01-14" },
      precedent: { annee: 2024, valeur: "144.64" }
    });
  });

  it("indice publié le jour même de la révision : retenu", () => {
    const resultat = choisirIndicesRevision({
      dateRevision: "2026-01-14",
      indicesDuTrimestre: T4,
      dateDerniereVerificationInsee: "2026-01-15"
    });
    expect(resultat.statut === "ok" && resultat.reference.annee).toBe(2025);
  });

  it("veille de la publication : l'indice de l'année d'avant", () => {
    const resultat = choisirIndicesRevision({
      dateRevision: "2026-01-13",
      indicesDuTrimestre: T4.concat([{ annee: 2023, valeur: "142.06", datePublication: "2024-01-12" }]),
      dateDerniereVerificationInsee: "2026-02-01"
    });
    expect(resultat).toMatchObject({ statut: "ok", reference: { annee: 2024 }, precedent: { annee: 2023, valeur: "142.06" } });
  });

  it("aucune vérification INSEE après la date de la révision : en attente (la base peut ignorer un indice paru)", () => {
    expect(
      choisirIndicesRevision({ dateRevision: "2026-02-01", indicesDuTrimestre: T4, dateDerniereVerificationInsee: "2026-02-01" })
    ).toEqual({ statut: "attente", raison: "verification_insee_anterieure" });
    expect(
      choisirIndicesRevision({ dateRevision: "2026-02-01", indicesDuTrimestre: T4, dateDerniereVerificationInsee: null })
    ).toEqual({ statut: "attente", raison: "verification_insee_anterieure" });
  });

  it("date de publication inconnue sur un indice plus récent : en attente, jamais un indice plus ancien à sa place", () => {
    const indices: IndiceIrlConnu[] = [
      { annee: 2024, valeur: "144.64", datePublication: "2025-01-15" },
      { annee: 2025, valeur: "146.68", datePublication: null }
    ];
    expect(
      choisirIndicesRevision({ dateRevision: "2026-02-01", indicesDuTrimestre: indices, dateDerniereVerificationInsee: "2026-03-01" })
    ).toEqual({ statut: "attente", raison: "date_publication_inconnue" });
  });

  it("aucun indice publié à la date de la révision", () => {
    expect(
      choisirIndicesRevision({ dateRevision: "2024-06-01", indicesDuTrimestre: T4, dateDerniereVerificationInsee: "2026-03-01" })
    ).toEqual({ statut: "attente", raison: "aucun_indice_publie" });
  });

  it("indice de l'année précédente absent : en attente", () => {
    expect(
      choisirIndicesRevision({
        dateRevision: "2026-02-01",
        indicesDuTrimestre: [{ annee: 2025, valeur: "146.68", datePublication: "2026-01-14" }],
        dateDerniereVerificationInsee: "2026-03-01"
      })
    ).toEqual({ statut: "attente", raison: "indice_precedent_absent" });
  });

  it("ordre des indices reçus indifférent", () => {
    const resultat = choisirIndicesRevision({
      dateRevision: "2026-02-01",
      indicesDuTrimestre: [...T4].reverse(),
      dateDerniereVerificationInsee: "2026-03-01"
    });
    expect(resultat.statut === "ok" && resultat.reference.annee).toBe(2025);
  });
});

describe("revisionInterditeParDpe (art. 17-1 III)", () => {
  it("classe F ou G : révision interdite", () => {
    expect(revisionInterditeParDpe("F")).toBe(true);
    expect(revisionInterditeParDpe("G")).toBe(true);
  });

  it("classes A à E ou classe inconnue : pas d'interdiction (l'inconnue donne un avertissement ailleurs)", () => {
    for (const classe of ["A", "B", "C", "D", "E"] as const) {
      expect(revisionInterditeParDpe(classe)).toBe(false);
    }
    expect(revisionInterditeParDpe(null)).toBe(false);
  });

  it("message citant l'article", () => {
    expect(MESSAGE_REVISION_INTERDITE_DPE).toBe(
      "Révision impossible : le logement est classé F ou G au DPE. La révision du loyer ne peut pas être appliquée dans les logements de la classe F ou de la classe G (loi n° 89-462, art. 17-1, III)."
    );
  });
});
