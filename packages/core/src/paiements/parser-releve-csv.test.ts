import { describe, expect, it } from "vitest";
import { parserReleveCsv } from "./parser-releve-csv";

describe("parserReleveCsv", () => {
  it("parse un CSV simple séparé par des virgules", () => {
    const csv = "Date,Montant,Libelle\n2026-08-05,850.00,VIR DUPONT LOYER AOUT\n";
    expect(parserReleveCsv(csv)).toEqual([
      { date: "2026-08-05", montant: "850.00", libelle: "VIR DUPONT LOYER AOUT" }
    ]);
  });

  it("parse un CSV séparé par des points-virgules (export bancaire français)", () => {
    const csv = "Date;Montant;Libelle\n05/08/2026;850,00;VIR DUPONT LOYER AOUT\n";
    expect(parserReleveCsv(csv)).toEqual([
      { date: "2026-08-05", montant: "850,00", libelle: "VIR DUPONT LOYER AOUT" }
    ]);
  });

  it("reconnaît les en-têtes insensibles à la casse et aux accents", () => {
    const csv = "DATE;MONTANT;LIBELLÉ\n2026-08-05;850.00;Test\n";
    expect(parserReleveCsv(csv)).toHaveLength(1);
  });

  it("gère les champs entre guillemets contenant le délimiteur", () => {
    const csv = 'Date,Montant,Libelle\n2026-08-05,850.00,"VIR, DUPONT, LOYER"\n';
    expect(parserReleveCsv(csv)[0]?.libelle).toBe("VIR, DUPONT, LOYER");
  });

  it("gère les guillemets doublés (guillemet littéral échappé)", () => {
    const csv = 'Date,Montant,Libelle\n2026-08-05,850.00,"Virement ""DUPONT"" loyer"\n';
    expect(parserReleveCsv(csv)[0]?.libelle).toBe('Virement "DUPONT" loyer');
  });

  it("ignore les lignes vides", () => {
    const csv = "Date,Montant,Libelle\n2026-08-05,850.00,A\n\n2026-08-06,900.00,B\n";
    expect(parserReleveCsv(csv)).toHaveLength(2);
  });

  it("fonctionne sans retour à la ligne final", () => {
    const csv = "Date,Montant,Libelle\n2026-08-05,850.00,A";
    expect(parserReleveCsv(csv)).toHaveLength(1);
  });

  it("rejette un fichier vide", () => {
    expect(() => parserReleveCsv("")).toThrow(/vide/i);
  });

  it("rejette un CSV sans colonne date", () => {
    const csv = "Montant,Libelle\n850.00,A\n";
    expect(() => parserReleveCsv(csv)).toThrow(/date/i);
  });

  it("rejette un CSV sans colonne montant", () => {
    const csv = "Date,Libelle\n2026-08-05,A\n";
    expect(() => parserReleveCsv(csv)).toThrow(/montant/i);
  });

  it("rejette une ligne incomplète (montant manquant)", () => {
    const csv = "Date,Montant,Libelle\n2026-08-05,,A\n";
    expect(() => parserReleveCsv(csv)).toThrow(/ligne 2/i);
  });

  it("rejette une date dans un format non reconnu", () => {
    const csv = "Date,Montant,Libelle\n2026/08/05,850.00,A\n";
    expect(() => parserReleveCsv(csv)).toThrow(/date invalide/i);
  });

  // Décision 4 du 2026-12-14 : une date qui n'existe pas est refusée.
  it.each(["30/02/2026", "31/04/2026", "29/02/2027", "2026-02-30", "00/01/2026", "15/13/2026"])(
    "rejette la date impossible %s",
    (date) => {
      const csv = `Date,Montant,Libelle\n${date},850.00,A\n`;
      expect(() => parserReleveCsv(csv)).toThrow(`Date invalide dans le CSV : "${date}"`);
    }
  );

  it("accepte le 29 février d'une année bissextile, dans les deux formats", () => {
    const csv = "Date,Montant,Libelle\n29/02/2028,850.00,A\n2028-02-29,850.00,B\n";
    expect(parserReleveCsv(csv).map((ligne) => ligne.date)).toEqual(["2028-02-29", "2028-02-29"]);
  });

  it("rejette un en-tête ambigu plutôt que de deviner (deux colonnes candidates pour le même champ)", () => {
    // "Libelle" et "Reference" correspondent tous deux aux candidats du
    // champ libellé — prendre la première trouvée serait exactement le
    // genre de supposition silencieuse que ce parseur refuse par ailleurs.
    const csv = "Date,Montant,Libelle,Reference\n2026-08-05,850.00,A,B\n";
    expect(() => parserReleveCsv(csv)).toThrow(/ambiguë/i);
  });

  describe("format à deux colonnes Débit/Crédit", () => {
    it("fusionne une ligne de débit en montant négatif", () => {
      const csv = "Date,Debit,Credit,Libelle\n2026-08-05,450.00,,ASSURANCE HABITATION\n";
      expect(parserReleveCsv(csv)).toEqual([
        { date: "2026-08-05", montant: "-450.00", libelle: "ASSURANCE HABITATION" }
      ]);
    });

    it("fusionne une ligne de crédit en montant positif", () => {
      const csv = "Date,Debit,Credit,Libelle\n2026-08-05,,850.00,VIR DUPONT LOYER AOUT\n";
      expect(parserReleveCsv(csv)).toEqual([
        { date: "2026-08-05", montant: "850.00", libelle: "VIR DUPONT LOYER AOUT" }
      ]);
    });

    it("reconnaît les en-têtes Débit/Crédit accentués, insensibles à la casse", () => {
      const csv = "Date;DÉBIT;CRÉDIT;Libelle\n05/08/2026;120,00;;Facture entretien\n";
      expect(parserReleveCsv(csv)).toEqual([
        { date: "2026-08-05", montant: "-120,00", libelle: "Facture entretien" }
      ]);
    });

    it("retire un signe déjà présent dans la cellule source avant d'appliquer le sien", () => {
      // Un débit stocké avec un signe négatif dans le fichier source (rare
      // mais possible) ne doit jamais devenir positif par double négation.
      const csv = "Date,Debit,Credit,Libelle\n2026-08-05,-450.00,,ASSURANCE\n";
      expect(parserReleveCsv(csv)[0]?.montant).toBe("-450.00");
    });

    it("rejette une ligne avec débit ET crédit renseignés simultanément", () => {
      const csv = "Date,Debit,Credit,Libelle\n2026-08-05,100.00,50.00,ERREUR FORMAT\n";
      expect(() => parserReleveCsv(csv)).toThrow(/ligne 2.*ambiguë/i);
    });

    it("rejette une ligne sans débit ni crédit renseigné", () => {
      const csv = "Date,Debit,Credit,Libelle\n2026-08-05,,,LIGNE VIDE\n";
      expect(() => parserReleveCsv(csv)).toThrow(/ligne 2/i);
    });

    it("rejette un en-tête avec une colonne débit mais sans colonne crédit", () => {
      const csv = "Date,Debit,Libelle\n2026-08-05,450.00,ASSURANCE\n";
      expect(() => parserReleveCsv(csv)).toThrow(/crédit/i);
    });

    it("ne bascule jamais en mode deux colonnes sur la seule présence d'une colonne crédit", () => {
      // "credit" est aussi un candidat du format historique à colonne
      // unique — seule la présence d'une colonne "débit" doit faire
      // basculer le format, jamais "crédit" seule.
      const csv = "Date,Credit,Libelle\n2026-08-05,850.00,VIR DUPONT LOYER AOUT\n";
      expect(parserReleveCsv(csv)).toEqual([
        { date: "2026-08-05", montant: "850.00", libelle: "VIR DUPONT LOYER AOUT" }
      ]);
    });
  });
});

// Défaut T2 de l'audit du 2026-12-14 : un montant ambigu est refusé avec le
// numéro de ligne, au lieu d'être lu de travers (1,23 € ou 12,34 €).
describe("parserReleveCsv : montants (défaut T2)", () => {
  it("lit « 1.234,56 » (point des milliers) tel quel, converti plus loin en 1234.56", () => {
    const [ligne] = parserReleveCsv('Date;Montant;Libelle\n05/08/2026;"1.234,56";A\n');
    expect(ligne?.montant).toBe("1.234,56");
  });

  it.each(["1.234.56", "12,345", "1,234.56"])("rejette le montant ambigu %s", (montant) => {
    const csv = `Date;Montant;Libelle\n05/08/2026;${montant};A\n`;
    expect(() => parserReleveCsv(csv)).toThrow(`Montant invalide dans le CSV, ligne 2 : "${montant}"`);
  });

  it("rejette aussi un montant ambigu en colonnes débit/crédit", () => {
    const csv = "Date;Libelle;Debit;Credit\n05/08/2026;A;12,345;\n";
    expect(() => parserReleveCsv(csv)).toThrow('Montant invalide dans le CSV, ligne 2 : "-12,345"');
  });
});
