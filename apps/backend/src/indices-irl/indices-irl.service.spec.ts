import { describe, expect, it } from "vitest";
import { IndicesIrlService, URL_INSEE_IRL } from "./indices-irl.service";

// Réponse INSEE réelle (BDM 001515333, lastNObservations=1), capturée lors
// de la vérification de l'endpoint (docs/backlog.md, section "Édition d'un
// bail") — tronquée aux éléments pertinents pour ce test.
const REPONSE_INSEE_REELLE = `<?xml version='1.0' encoding='UTF-8'?><message:StructureSpecificData xmlns:ss="http://www.sdmx.org/resources/sdmxml/schemas/v2_1/data/structurespecific"><message:DataSet><Series IDBANK="001515333" FREQ="T" TITLE_FR="Indice de référence des loyers (IRL)"><Obs TIME_PERIOD="2026-Q2" OBS_VALUE="148.37" OBS_STATUS="A" OBS_QUAL="DEF" OBS_TYPE="A" DATE_JO="2026-07-12"/></Series></message:DataSet></message:StructureSpecificData>`;

// Plusieurs observations (lot B1 du 2026-12-11 : historique des indices).
// Fixture construite sur le modèle de la réponse réelle ci-dessus ; aucun
// appel réseau dans les tests.
const REPONSE_INSEE_PLUSIEURS = `<?xml version='1.0' encoding='UTF-8'?><message:StructureSpecificData><message:DataSet><Series IDBANK="001515333" FREQ="T"><Obs TIME_PERIOD="2026-Q2" OBS_VALUE="148.37" OBS_STATUS="A" DATE_JO="2026-07-12"/><Obs TIME_PERIOD="2026-Q1" OBS_VALUE="147.10" OBS_STATUS="A" DATE_JO="2026-04-14"/><Obs TIME_PERIOD="2025-Q4" OBS_VALUE="146.68" OBS_STATUS="A" DATE_JO="2026-01-14"/></Series></message:DataSet></message:StructureSpecificData>`;

describe("IndicesIrlService.parserReponseInsee", () => {
  const service = new IndicesIrlService({} as never);

  it("extrait année/trimestre/valeur et date au JO d'une réponse INSEE réelle", () => {
    // La réponse réelle capturée porte bien DATE_JO (décision 1 du
    // 2026-12-11 10 h 47 : date de publication fournie par l'INSEE).
    expect(service.parserReponseInsee(REPONSE_INSEE_REELLE)).toEqual([
      { annee: 2026, trimestre: 2, valeur: "148.37", datePublication: "2026-07-12" }
    ]);
  });

  it("extrait TOUTES les observations d'une réponse à plusieurs trimestres", () => {
    expect(service.parserReponseInsee(REPONSE_INSEE_PLUSIEURS)).toEqual([
      { annee: 2026, trimestre: 2, valeur: "148.37", datePublication: "2026-07-12" },
      { annee: 2026, trimestre: 1, valeur: "147.10", datePublication: "2026-04-14" },
      { annee: 2025, trimestre: 4, valeur: "146.68", datePublication: "2026-01-14" }
    ]);
  });

  it("fonctionne quel que soit l'ordre des attributs dans la balise Obs", () => {
    const xml = `<Obs OBS_VALUE="150.00" DATE_JO="2026-10-15" TIME_PERIOD="2026-Q4" OBS_STATUS="A"/>`;
    expect(service.parserReponseInsee(xml)).toEqual([
      { annee: 2026, trimestre: 4, valeur: "150.00", datePublication: "2026-10-15" }
    ]);
  });

  it("DATE_JO absente : date de publication inconnue (null), l'indice ne sera jamais retenu à l'aveugle", () => {
    expect(service.parserReponseInsee(`<Obs TIME_PERIOD="2026-Q4" OBS_VALUE="150.00"/>`)).toEqual([
      { annee: 2026, trimestre: 4, valeur: "150.00", datePublication: null }
    ]);
  });

  it("DATE_JO présente mais invalide : toute la réponse est rejetée", () => {
    expect(() => service.parserReponseInsee(`<Obs TIME_PERIOD="2026-Q4" OBS_VALUE="150.00" DATE_JO="2026-13-40"/>`)).toThrow(
      /date de publication invalide/i
    );
  });

  it("rejette une réponse sans balise Obs", () => {
    expect(() => service.parserReponseInsee("<Series></Series>")).toThrow(/aucune observation/i);
  });

  it("rejette toute la réponse si une seule observation est inexploitable (jamais d'insertion partielle)", () => {
    expect(() => service.parserReponseInsee(`<Obs OBS_STATUS="A"/>`)).toThrow(/période ou valeur/i);
    expect(() =>
      service.parserReponseInsee(`<Obs TIME_PERIOD="2026-Q2" OBS_VALUE="148.37"/><Obs TIME_PERIOD="2026-Q1"/>`)
    ).toThrow(/période ou valeur/i);
  });
});

describe("URL INSEE", () => {
  it("demande trois ans d'historique (12 trimestres), plus seulement la dernière valeur", () => {
    expect(URL_INSEE_IRL).toBe("https://api.insee.fr/series/BDM/V1/data/SERIES_BDM/001515333?lastNObservations=12");
  });
});
