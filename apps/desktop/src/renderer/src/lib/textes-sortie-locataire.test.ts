import { describe, expect, it } from "vitest";
import {
  AIDE_DATE_LRAR,
  AIDE_ETAT_DES_LIEUX_SORTIE,
  AIDE_RETENUE_REGULARISATION_DEFINITIVE,
  citationDelaiArt22,
  LIBELLE_BOUTON_RESTITUER,
  LIBELLE_SOLDE_IMMEDIAT,
  LIBELLES_ETAT_DES_LIEUX_SORTIE,
  LIBELLES_MODE_REMISE_CLES,
  libelleDateRemiseCles,
  MENTION_INDICATIF,
  LIBELLE_LIEN_CHARGES,
  lienEcranCharges,
  MESSAGE_ERREUR_SORTIES_A_REGULARISER,
  MESSAGE_ERREUR_SORTIE,
  MESSAGE_REMBOURSEMENT_PAR_SORTIE,
  obligationsAAfficher,
  texteArchivageSortie,
  texteMajoration,
  texteObligation,
  textePlafondProvision,
  texteRemiseCles,
  texteLigneRestitution,
  texteRegularisationSortie,
  TITRE_SORTIES_A_REGULARISER,
  TITRE_SORTIE_LOCATAIRE
} from "./textes-sortie-locataire";

// Sortie du locataire et restitution du dépôt (petites suites, commit 11,
// décisions de Jimmy du 2026-11-30). Citations exactes de la loi n° 89-462,
// art. 22 (tmp/textes-legaux-art22-23.md). Milliers séparés par une espace
// insécable (formaterMontantChiffres).

describe("formulaire de la sortie du locataire", () => {
  it("titres, libellés et aides", () => {
    expect(TITRE_SORTIE_LOCATAIRE).toBe("Sortie du locataire");
    expect(LIBELLES_MODE_REMISE_CLES).toEqual({
      main_propre: "En main propre",
      lrar: "Par lettre recommandée avec avis de réception"
    });
    expect(libelleDateRemiseCles("main_propre")).toBe("Date de remise des clés");
    expect(libelleDateRemiseCles("lrar")).toBe("Date de réception");
    expect(AIDE_DATE_LRAR).toBe(
      "Date à laquelle vous avez reçu les clés envoyées par lettre recommandée : en cas de doute, retenez la plus ancienne."
    );
    expect(LIBELLES_ETAT_DES_LIEUX_SORTIE).toEqual({
      conforme: "Conforme à l'état des lieux d'entrée",
      non_conforme: "Non conforme",
      non_renseigne: "Non renseigné"
    });
    expect(AIDE_ETAT_DES_LIEUX_SORTIE).toBe(
      "Délai d'un mois seulement si vous déclarez l'état des lieux de sortie conforme à celui d'entrée ; sinon, deux mois."
    );
    expect(LIBELLE_SOLDE_IMMEDIAT).toBe("Solde immédiat convenu avec le locataire (aucune provision conservée)");
    expect(MESSAGE_ERREUR_SORTIE).toBe("Impossible de charger la sortie du locataire.");
  });

  it("phrase de l'art. 22 selon l'état des lieux déclaré", () => {
    expect(citationDelaiArt22("conforme")).toBe(
      "« Il est restitué dans un délai maximal d'un mois à compter de la remise des clés par le locataire lorsque l'état des lieux de sortie est conforme à l'état des lieux d'entrée » (loi n° 89-462, art. 22)."
    );
    const deuxMois =
      "« Il est restitué dans un délai maximal de deux mois à compter de la remise en main propre, ou par lettre recommandée avec demande d'avis de réception, des clés au bailleur ou à son mandataire » (loi n° 89-462, art. 22).";
    expect(citationDelaiArt22("non_conforme")).toBe(deuxMois);
    expect(citationDelaiArt22("non_renseigne")).toBe(deuxMois);
  });

  it("résumé de la remise des clés", () => {
    expect(texteRemiseCles({ dateRemiseCles: "2026-01-31", modeRemiseCles: "main_propre", etatDesLieuxSortie: "non_renseigne" })).toBe(
      "Clés remises en main propre le 31/01/2026 ; état des lieux de sortie : non renseigné."
    );
    expect(texteRemiseCles({ dateRemiseCles: "2026-02-03", modeRemiseCles: "lrar", etatDesLieuxSortie: "conforme" })).toBe(
      "Clés reçues par lettre recommandée le 03/02/2026 ; état des lieux de sortie : conforme à l'état des lieux d'entrée."
    );
  });

  it("plafond de la provision et archivage", () => {
    expect(textePlafondProvision(20000, 100000)).toBe("Provision possible : 200,00 € au plus (20 % du dépôt réellement reçu, 1 000,00 €).");
    expect(texteArchivageSortie({ dateRemiseCles: "2026-01-31" })).toEqual({
      titre: "Archiver la sortie du locataire ?",
      objet: "Remise des clés du 31/01/2026",
      explication:
        "La sortie passe dans l'historique du bail et n'apparaît plus dans « Dépôts à restituer ». Elle ne pourra pas être désarchivée : pour corriger une erreur, enregistrez ensuite une nouvelle sortie. Les remboursements déjà saisis ne sont pas modifiés.",
      libelleConfirmer: "Archiver",
      libelleEnCours: "Archivage…",
      messageRepli: "Impossible d'archiver la sortie du locataire."
    });
  });
});

describe("situation de la restitution", () => {
  const principal = {
    nature: "principal" as const,
    montantDuCentimes: 100000,
    dateLimite: "2026-03-31",
    libelleDateManquante: null,
    dateReglement: null,
    majoration: null
  };

  it("dépôt à restituer, restitué, solde sans date d'approbation", () => {
    expect(texteObligation(principal)).toBe("Dépôt à restituer au plus tard le 31/03/2026 : 1 000,00 €.");
    expect(texteObligation({ ...principal, dateReglement: "2026-03-20" })).toBe(
      "Dépôt à restituer au plus tard le 31/03/2026 : 1 000,00 €, restitué le 20/03/2026."
    );
    expect(
      texteObligation({
        nature: "solde",
        montantDuCentimes: 20000,
        dateLimite: null,
        libelleDateManquante: "Date d'approbation des comptes à saisir",
        dateReglement: null,
        majoration: null
      })
    ).toBe("Solde (provision de l'immeuble collectif) : 200,00 €. Date d'approbation des comptes à saisir.");
    expect(texteObligation({ ...principal, nature: "solde", montantDuCentimes: 20000, dateLimite: "2027-04-30" })).toBe(
      "Solde (provision de l'immeuble collectif) à restituer au plus tard le 30/04/2027 : 200,00 €."
    );
  });

  it("majoration indicative : périodes, loyer, en cours ou arrêtée", () => {
    expect(
      texteMajoration(
        { periodes: 2, debutsDesPeriodes: ["2026-04-01", "2026-05-01"], montantCentimes: 14000, enCours: true, signalementAdresse: null },
        70000
      )
    ).toBe(
      "Majoration indicative : 140,00 € (10 % du loyer hors charges de 700,00 € par période mensuelle commencée en retard : 2 périodes, depuis le 01/04/2026). Elle augmente chaque mois tant que le dépôt n'est pas restitué."
    );
    expect(
      texteMajoration({ periodes: 1, debutsDesPeriodes: ["2027-05-01"], montantCentimes: 7000, enCours: false, signalementAdresse: null }, 70000)
    ).toBe(
      "Majoration indicative : 70,00 € (10 % du loyer hors charges de 700,00 € par période mensuelle commencée en retard : 1 période, depuis le 01/05/2027)."
    );
    expect(MENTION_INDICATIF).toBe("Indicatif : Briky n'enregistre aucune majoration, c'est à vous de décider.");
  });

  it("bouton et carte du tableau de bord", () => {
    expect(LIBELLE_BOUTON_RESTITUER).toBe("Restituer le dépôt");
    expect(MESSAGE_REMBOURSEMENT_PAR_SORTIE).toBe(
      "Sortie du locataire enregistrée : restituez le dépôt depuis la section « Sortie du locataire » (bouton « Restituer le dépôt », montants préremplis selon la provision et ce qui est déjà réglé)."
    );
    expect(TITRE_SORTIES_A_REGULARISER).toBe("Sorties à régulariser");
    expect(MESSAGE_ERREUR_SORTIES_A_REGULARISER).toBe("Impossible de charger les sorties à régulariser.");
    expect(texteLigneRestitution(principal)).toBe("Dépôt à restituer au plus tard le 31/03/2026 : 1 000,00 €.");
    expect(
      texteLigneRestitution({
        ...principal,
        majoration: { periodes: 2, debutsDesPeriodes: ["2026-04-01", "2026-05-01"], montantCentimes: 14000, enCours: true, signalementAdresse: null }
      })
    ).toBe(
      "Dépôt à restituer au plus tard le 31/03/2026 : 1 000,00 €. En retard depuis le 01/04/2026 : majoration indicative de 140,00 € à ce jour."
    );
  });
});

// Petites suites, commit 8 : régularisation des charges de sortie
// (décisions de Jimmy du 2026-12-01 ; Q2 : seulement la date limite de
// restitution, sans conseil).
describe("régularisation des charges de sortie", () => {
  it("à faire : unique ou provisoire, période et date limite de restitution du dépôt", () => {
    const aFaire = {
      etat: "a_faire" as const,
      nature: "unique" as const,
      periodeDebut: "2025-01-01",
      periodeFin: "2026-01-31",
      dateLimiteRestitution: "2026-03-31"
    };
    expect(texteRegularisationSortie(aFaire)).toBe(
      "Régularisation des charges de sortie à faire (période du 01/01/2025 au 31/01/2026). Date limite de restitution du dépôt : 31/03/2026."
    );
    expect(texteRegularisationSortie({ ...aFaire, nature: "provisoire" })).toBe(
      "Régularisation provisoire des charges de sortie à faire (période du 01/01/2025 au 31/01/2026). Date limite de restitution du dépôt : 31/03/2026."
    );
  });

  it("définitive (immeuble collectif) : à saisir comme solde du dépôt, avec la date limite du solde ou la date d'approbation à saisir", () => {
    expect(texteRegularisationSortie({ etat: "definitive_a_faire", dateLimite: "2027-04-30", libelleDateManquante: null })).toBe(
      "Régularisation définitive des charges de sortie à faire, à saisir comme solde du dépôt : au plus tard le 30/04/2027."
    );
    expect(
      texteRegularisationSortie({
        etat: "definitive_a_faire",
        dateLimite: null,
        libelleDateManquante: "Date d'approbation des comptes à saisir"
      })
    ).toBe("Régularisation définitive des charges de sortie à faire, à saisir comme solde du dépôt. Date d'approbation des comptes à saisir.");
  });

  it("sans provisions, faite, ou rien à signaler", () => {
    expect(texteRegularisationSortie({ etat: "sans_provisions" })).toBe(
      "Aucune régularisation des charges de sortie : aucune provision pour charges n'a été versée sur ce bail."
    );
    expect(texteRegularisationSortie({ etat: "faite" })).toBe("Régularisation des charges de sortie faite.");
    expect(texteRegularisationSortie(null)).toBeNull();
  });

  it("lien vers l'écran Charges, bail présélectionné", () => {
    expect(LIBELLE_LIEN_CHARGES).toBe("Ouvrir l'écran Charges");
    expect(lienEcranCharges("01a1e0e5-43e1-7954-b1aa-d1d3172d6cd7")).toBe("/charges?bailId=01a1e0e5-43e1-7954-b1aa-d1d3172d6cd7");
  });
});

// Montants nuls masqués dans la section « Sortie du locataire », comme dans
// la carte (obligationsEnAttente) ; une obligation déjà réglée reste
// affichée (« restitué le … »), contrairement à la carte.
describe("obligationsAAfficher", () => {
  const obligation = (montantDuCentimes: number, dateReglement: string | null = null) => ({
    montantDuCentimes,
    dateLimite: "2026-12-27",
    libelleDateManquante: null,
    dateReglement,
    majoration: null
  });

  it("aucune situation : rien", () => {
    expect(obligationsAAfficher(null)).toEqual([]);
  });

  it("bail sans dépôt : principal à 0 masqué", () => {
    expect(obligationsAAfficher({ principal: obligation(0), solde: null })).toEqual([]);
  });

  it("principal dû, solde à 0 masqué", () => {
    expect(obligationsAAfficher({ principal: obligation(70000), solde: obligation(0) })).toEqual([
      { nature: "principal", ...obligation(70000) }
    ]);
  });

  it("principal puis solde, dans cet ordre ; une obligation réglée reste affichée", () => {
    expect(obligationsAAfficher({ principal: obligation(60000, "2026-12-02"), solde: obligation(10000) })).toEqual([
      { nature: "principal", ...obligation(60000, "2026-12-02") },
      { nature: "solde", ...obligation(10000) }
    ]);
  });
});

// Texte d'aide Q4 (décision de Jimmy du 2026-12-04, 08 h 40) : retenue de
// régularisation définitive saisie sur le solde du dépôt, motif EXISTANT
// « Charges impayées » ; justificatif attendu = décompte / comptes
// approuvés de l'immeuble ; l'application accepte tout document.
describe("aide à la retenue de régularisation définitive (Q4)", () => {
  it("texte exact, prudent", () => {
    expect(AIDE_RETENUE_REGULARISATION_DEFINITIVE).toBe(
      "Solde du dépôt (régularisation définitive des charges) : si cette régularisation fait apparaître des charges dues par le locataire, vous pouvez les retenir sur ce solde, dans sa limite, avec le motif « Charges impayées ». Justificatif attendu : le décompte de régularisation établi d'après les comptes approuvés de l'immeuble. L'application accepte tout document : vérifiez qu'il justifie bien le montant retenu."
    );
  });
});
