import { describe, expect, it } from "vitest";
import {
  echeancesSauteesACreer,
  refuserSiPlafondEcheancesDepasse,
  refuserSiEcheancePayeeApresNouvelleFin,
  refuserSiRevisionDepuisPremierMoisTouche,
  RefusRealignement,
  planRealignementEcheances,
  type BailRealignement,
  type EcheanceARealigner
} from "./preavis";
import { classerPreavisARegulariser } from "./preavis-a-regulariser";
import {
  choixReparationPreavis,
  formeDuChoixReparation,
  MESSAGE_RESILIATION_PREAVIS_INCOHERENT,
  messageRefusPreavisIncoherent,
  motifClotureReparationPreavis
} from "./reparation-preavis";

// Commit 9 des petites suites : réparation des préavis incohérents.
const BAIL: BailRealignement = { loyerMensuel: "500.00", provisionsCharges: "50.00", dateDebut: "2026-10-01", jourEcheance: 5 };

function pleine(id: string, dateEcheance: string): EcheanceARealigner {
  return {
    id,
    dateEcheance,
    montant: "550.00",
    loyerHorsCharges: "500.00",
    charges: "50.00",
    statut: "impaye",
    versements: [],
    remboursements: []
  };
}

// Échéances existantes vues par le rattrapage : non archivées, sauf « archivees ».
const actives = (...dates: string[]) =>
  dates.map((dateEcheance) => ({ dateEcheance, archivee: false, montant: "550.00", montantRecu: "0.00" }));
const archivees = (...dates: string[]) =>
  dates.map((dateEcheance) => ({ dateEcheance, archivee: true, montant: "550.00", montantRecu: "0.00" }));
const payee = (dateEcheance: string, montantRecu: string) => ({ dateEcheance, archivee: false, montant: "550.00", montantRecu });

const OCT_JAN = [
  pleine("oct", "2026-10-05"),
  pleine("nov", "2026-11-05"),
  pleine("dec", "2026-12-05"),
  pleine("jan", "2027-01-05")
];

describe("preuve : bail en préavis dont baux.date_fin est vide", () => {
  // Le job a généré octobre à janvier ; baux.date_fin vidée en février, le
  // job (echeanceRecurrenteAGenerer lève « Bail en préavis sans date de
  // fin. ») a sauté février et mars. Option 2a le 20/03 : la date du préavis
  // (15/04) devient la date de fin du bail, ancienneFin = null.
  it("constat : le réalignement depuis ancienneFin = null ne crée aucun mois (cas d'une déclaration)", () => {
    const plan = planRealignementEcheances({
      bail: BAIL,
      ancienneFin: null,
      nouvelleFin: "2027-04-15",
      echeances: OCT_JAN,
      dateReference: "2027-03-20"
    });
    expect(plan.creations).toEqual([]);
  });

  it("echeancesSauteesACreer crée février et mars pleins (avril le sera par le job, au prorata)", () => {
    expect(
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: actives(...OCT_JAN.map((e) => e.dateEcheance)),
        dateReference: "2027-03-20"
      })
    ).toEqual([
      { dateEcheance: "2027-02-05", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00" },
      { dateEcheance: "2027-03-05", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00" }
    ]);
  });
});

describe("echeancesSauteesACreer", () => {
  it("fin déjà passée : jusqu'au mois de fin, au prorata (15/04 : 275,00 = 250 + 25)", () => {
    expect(
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: actives("2027-01-05", "2027-02-05"),
        dateReference: "2027-06-10"
      })
    ).toEqual([
      { dateEcheance: "2027-03-05", montant: "550.00", loyerHorsCharges: "500.00", charges: "50.00" },
      { dateEcheance: "2027-04-05", montant: "275.00", loyerHorsCharges: "250.00", charges: "25.00" }
    ]);
  });

  // Décision de Jimmy du 2026-11-29 soir (Q2) : départ après la dernière
  // échéance NON archivée ; un mois déjà couvert, archivé compris, est sauté.
  it("un mois archivé déjà couvert est sauté (jamais remplacé) : départ après janvier, mars archivé → février seul", () => {
    expect(
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: [...actives("2027-01-05"), ...archivees("2027-03-05")],
        dateReference: "2027-03-20"
      }).map((e) => e.dateEcheance)
    ).toEqual(["2027-02-05"]);
  });

  it("une échéance future mal datée, archivée, ne masque plus le rattrapage", () => {
    expect(
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: [...actives(...OCT_JAN.map((e) => e.dateEcheance)), ...archivees("2027-09-05")],
        dateReference: "2027-03-20"
      }).map((e) => e.dateEcheance)
    ).toEqual(["2027-02-05", "2027-03-05"]);
  });

  // Décisions de Jimmy du 2026-11-29 (Q3, puis Q6 et Q7 à 22 h 49) : le
  // départ est cherché parmi les mois <= min(mois de fin, mois courant) ;
  // dès qu'un rattrapage est en jeu, une échéance NON archivée datée
  // au-delà est refusée (409) : elle est à vérifier et corriger d'abord.
  it("Q6 : échéance non archivée mal datée au 05/09/2027 (fin le 15/04, après la fin) : refus qui la nomme", () => {
    const appel = () =>
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: actives(...OCT_JAN.map((e) => e.dateEcheance), "2027-09-05"),
        dateReference: "2027-03-20"
      });
    expect(appel).toThrow(RefusRealignement);
    expect(appel).toThrow(
      "Rattrapage refusé : l'échéance de loyer du 05/09/2027 (550,00 €, versements reçus : 0,00 €) est datée après la période à rattraper (jusqu'à mars 2027). Rien n'a été modifié. Vérifiez-la et corrigez-la d'abord (Finances : corrigez sa date si elle est erronée, ou archivez-la si elle a été créée par erreur), ou attendez son mois si elle a été créée en avance, puis réparez le préavis."
    );
  });

  it("Q6 : fin postérieure au mois courant, échéance non archivée entre les deux (05/09/2027) : refus", () => {
    expect(() =>
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-10-15",
        echeancesExistantes: actives(...OCT_JAN.map((e) => e.dateEcheance), "2027-09-05"),
        dateReference: "2027-03-20"
      })
    ).toThrow("Rattrapage refusé : l'échéance de loyer du 05/09/2027 (550,00 €, versements reçus : 0,00 €)");
  });

  it("Q7 : échéance payée après la fin (05/09/2027, 550 € reçus) : refus qui mentionne les versements ; plusieurs : comptées", () => {
    expect(() =>
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: [...actives(...OCT_JAN.map((e) => e.dateEcheance)), payee("2027-09-05", "550.00"), ...actives("2027-11-05")],
        dateReference: "2027-03-20"
      })
    ).toThrow(
      "Rattrapage refusé : l'échéance de loyer du 05/09/2027 (550,00 €, versements reçus : 550,00 €) est datée après la période à rattraper (jusqu'à mars 2027). 1 autre échéance non archivée est aussi datée après cette période. Rien n'a été modifié."
    );
  });

  it("Q6 : sans rattrapage (aucun mois à créer), une échéance au-delà ne bloque rien", () => {
    expect(
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: actives(...OCT_JAN.map((e) => e.dateEcheance), "2027-02-05", "2027-03-05", "2027-09-05"),
        dateReference: "2027-03-20"
      })
    ).toEqual([]);
  });

  // Q8 et Q9 (décisions de Jimmy du 2026-11-30) : refus si une révision a
  // une date retenue (la plus tardive de date_effet et de la date
  // d'application) au 1er jour du premier mois touché ou après ; pas de
  // borne haute.
  const revision = (dateEffet: string, dateApplication = dateEffet) => ({ dateEffet, dateApplication });
  const MESSAGE_REVISION = (date: string, mois: string) =>
    `Rattrapage refusé : le loyer de ce bail a été révisé le ${date}, pendant ou après la période des échéances à créer ou recalculer (à partir ${mois}). Rien n'a été modifié. Créez ou corrigez ces mois à la main avec le montant applicable à chacun (Finances, « Nouveau paiement »), puis réparez le préavis.`;

  it("Q8/Q9 : révision pendant la période, au 1er jour du premier mois touché, ou après (pas de borne haute) → refus", () => {
    expect(() => refuserSiRevisionDepuisPremierMoisTouche("2027-02", [revision("2027-03-01")])).toThrow(RefusRealignement);
    expect(() => refuserSiRevisionDepuisPremierMoisTouche("2027-02", [revision("2027-03-01")])).toThrow(
      MESSAGE_REVISION("01/03/2027", "de février 2027")
    );
    expect(() => refuserSiRevisionDepuisPremierMoisTouche("2027-02", [revision("2027-02-01")])).toThrow(
      MESSAGE_REVISION("01/02/2027", "de février 2027")
    );
    expect(() => refuserSiRevisionDepuisPremierMoisTouche("2027-02", [revision("2027-09-01")])).toThrow(
      MESSAGE_REVISION("01/09/2027", "de février 2027")
    );
  });

  it("Q9 : révision appliquée en retard (effet le 10/01, appliquée le 12/03) → refus, date d'application citée", () => {
    expect(() => refuserSiRevisionDepuisPremierMoisTouche("2027-02", [revision("2027-01-10", "2027-03-12")])).toThrow(
      MESSAGE_REVISION("12/03/2027", "de février 2027")
    );
  });

  it("Q8/Q9 : révisions toutes antérieures au premier mois touché → accepté ; plusieurs : la plus ancienne retenue citée", () => {
    expect(() =>
      refuserSiRevisionDepuisPremierMoisTouche("2027-02", [revision("2026-01-10", "2026-01-15"), revision("2027-01-31")])
    ).not.toThrow();
    expect(() => refuserSiRevisionDepuisPremierMoisTouche(null, [revision("2027-03-01")])).not.toThrow();
    expect(() =>
      refuserSiRevisionDepuisPremierMoisTouche("2027-02", [revision("2027-09-01"), revision("2027-01-10", "2027-04-02")])
    ).toThrow(MESSAGE_REVISION("02/04/2027", "de février 2027"));
  });

  // Q10 resserré (décision de Jimmy du 2026-11-30 matin, commit 9b) :
  // refus seulement si la réparation CRÉE au moins un mois ET qu'une
  // échéance non archivée avec versements est datée après la NOUVELLE fin.
  const paye = (dateEcheance: string, montantRecu = "800.00", archivee = false) => ({
    dateEcheance,
    archivee,
    montant: "800.00",
    montantRecu
  });

  it("Q10 : exemple d'origine (nouvelle fin 30/09, août créé, échéance du 05/10 payée 800 €) → refus qui la nomme", () => {
    const appel = () =>
      refuserSiEcheancePayeeApresNouvelleFin("2027-09-30", 1, [paye("2027-07-05"), paye("2027-10-05"), paye("2027-11-05", "100.00")]);
    expect(appel).toThrow(RefusRealignement);
    expect(appel).toThrow("Réparation refusée : l'échéance de loyer du 05/10/2027 (800,00 €, versements reçus : 800,00 €) est datée après la nouvelle date de fin (30/09/2027) et a reçu des versements, alors que la réparation va créer des échéances impayées. 1 autre échéance dans ce cas. Rien n'a été modifié. Vérifiez-la et corrigez-la d'abord (Finances : corrigez sa date si elle est erronée, ou archivez le versement saisi sur le mauvais mois puis saisissez-le de nouveau sur le bon), puis réparez le préavis.");
  });

  it("Q10 : clôture sur bail actif (nouvelle fin vide) → jamais refusée, même avec des mois payés après l'ancienne fin", () => {
    expect(() => refuserSiEcheancePayeeApresNouvelleFin(null, 3, [paye("2027-05-05"), paye("2027-06-05")])).not.toThrow();
  });

  it("Q10 : 2b, mois payés jusqu'à la nouvelle fin (juillet à septembre), aucune création → accepté", () => {
    expect(() =>
      refuserSiEcheancePayeeApresNouvelleFin("2027-09-30", 0, [paye("2027-07-05"), paye("2027-08-05"), paye("2027-09-05")])
    ).not.toThrow();
  });

  it("Q10 : échéance payée DANS le mois de la nouvelle fin, avec créations → accepté (strictement après seulement)", () => {
    expect(() => refuserSiEcheancePayeeApresNouvelleFin("2027-09-30", 2, [paye("2027-09-05")])).not.toThrow();
  });

  it("Q10 : aucune création → accepté même avec une échéance payée après la nouvelle fin ; sans versement ou archivée → accepté", () => {
    expect(() => refuserSiEcheancePayeeApresNouvelleFin("2027-09-30", 0, [paye("2027-10-05")])).not.toThrow();
    expect(() =>
      refuserSiEcheancePayeeApresNouvelleFin("2027-09-30", 2, [paye("2027-10-05", "0.00"), paye("2027-11-05", "800.00", true)])
    ).not.toThrow();
  });

  it("plafond : exactement 12 mois → acceptés", () => {
    const creations = echeancesSauteesACreer({
      bail: BAIL,
      nouvelleFin: "2027-04-15",
      echeancesExistantes: actives("2026-02-05"),
      dateReference: "2027-02-20"
    });
    expect(creations).toHaveLength(12);
    expect(creations[0]!.dateEcheance).toBe("2026-03-05");
    expect(creations[11]!.dateEcheance).toBe("2027-02-05");
  });

  it("plafond : 13 mois → refus explicite (RefusRealignement)", () => {
    const appel = () =>
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: actives("2026-02-05"),
        dateReference: "2027-03-20"
      });
    expect(appel).toThrow(RefusRealignement);
    expect(appel).toThrow(
      "Rattrapage refusé : 13 échéances de loyer impayées seraient créées (de mars 2026 à mars 2027), au-delà du plafond de 12 mois. Rien n'a été modifié. Vérifiez les échéances de ce bail ; au besoin, créez d'abord à la main les mois manquants les plus anciens (Finances, « Nouveau paiement »), jusqu'à ce qu'il en reste 12 au plus, puis réparez le préavis."
    );
  });

  // Q4 : même plafond pour toutes les créations d'une réparation.
  it("refuserSiPlafondEcheancesDepasse : 12 acceptées, 13 refusées avec le message du plafond", () => {
    const dates = (n: number) => Array.from({ length: n }, (_, i) => `${2026 + Math.floor((i + 2) / 12)}-${String(((i + 2) % 12) + 1).padStart(2, "0")}-05`);
    expect(() => refuserSiPlafondEcheancesDepasse(dates(12))).not.toThrow();
    expect(() => refuserSiPlafondEcheancesDepasse(dates(13))).toThrow(RefusRealignement);
    expect(() => refuserSiPlafondEcheancesDepasse(dates(13))).toThrow(
      "Rattrapage refusé : 13 échéances de loyer impayées seraient créées (de mars 2026 à mars 2027), au-delà du plafond de 12 mois."
    );
  });

  it("vieux bail dont seule l'échéance d'entrée existe : refus du plafond", () => {
    expect(() =>
      echeancesSauteesACreer({
        bail: { ...BAIL, dateDebut: "2015-06-01" },
        nouvelleFin: "2027-04-15",
        echeancesExistantes: actives("2015-06-01"),
        dateReference: "2027-03-20"
      })
    ).toThrow("Rattrapage refusé : 141 échéances de loyer impayées seraient créées (de juillet 2015 à mars 2027)");
  });

  it("aucune échéance non archivée : départ au mois d'entrée, mois archivés sautés", () => {
    expect(
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: archivees("2026-10-01", "2026-11-05"),
        dateReference: "2026-12-10"
      }).map((e) => e.dateEcheance)
    ).toEqual(["2026-12-05"]);
  });

  it("un trou ANCIEN (avant la dernière échéance) n'est pas comblé", () => {
    expect(
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: actives("2026-10-05", "2026-12-05"),
        dateReference: "2027-01-10"
      }).map((e) => e.dateEcheance)
    ).toEqual(["2027-01-05"]);
  });

  it("aucune échéance : depuis le mois d'entrée, proratisé depuis l'entrée (entrée le 16/10 : 16/31 de 550 = 283,87, comme activer())", () => {
    const creations = echeancesSauteesACreer({
      bail: { ...BAIL, dateDebut: "2026-10-16" },
      nouvelleFin: "2027-04-15",
      echeancesExistantes: [],
      dateReference: "2026-11-20"
    });
    expect(creations.map((e) => e.dateEcheance)).toEqual(["2026-10-16", "2026-11-05"]);
    expect(creations[0]).toMatchObject({ montant: "283.87", loyerHorsCharges: "258.07", charges: "25.80" });
  });

  it("mois courant déjà couvert : rien", () => {
    expect(
      echeancesSauteesACreer({
        bail: BAIL,
        nouvelleFin: "2027-04-15",
        echeancesExistantes: actives("2027-03-05"),
        dateReference: "2027-03-20"
      })
    ).toEqual([]);
  });

  it("refus : date invalide, fin avant l'entrée", () => {
    const base = { bail: BAIL, echeancesExistantes: [], dateReference: "2027-03-20" };
    expect(() => echeancesSauteesACreer({ ...base, nouvelleFin: "2027-02-30" })).toThrow(/date/);
    expect(() => echeancesSauteesACreer({ ...base, nouvelleFin: "2026-09-30" })).toThrow(/précède la date de début/);
  });
});

describe("choixReparationPreavis", () => {
  const aujourdHui = "2027-03-20";

  it("forme 1 (sans préavis actif) : enregistrer le préavis manquant seulement", () => {
    const classement = classerPreavisARegulariser({ statut: "preavis", dateFin: "2027-04-15" }, null, aujourdHui);
    expect(choixReparationPreavis(classement)).toEqual(["enregistrer_preavis_manquant"]);
  });

  it("forme 2 (dates divergentes) : date du préavis ou date du bail", () => {
    const classement = classerPreavisARegulariser({ statut: "preavis", dateFin: "2027-05-31" }, { dateFin: "2027-04-15" }, aujourdHui);
    expect(choixReparationPreavis(classement)).toEqual(["date_du_preavis", "date_du_bail"]);
  });

  it("forme 2, baux.date_fin vide : date du préavis seulement", () => {
    const classement = classerPreavisARegulariser({ statut: "preavis", dateFin: null }, { dateFin: "2027-04-15" }, aujourdHui);
    expect(choixReparationPreavis(classement)).toEqual(["date_du_preavis"]);
  });

  it("forme 3 (préavis ouvert hors préavis) : clore", () => {
    for (const statut of ["actif", "brouillon", "resilie", "archive"] as const) {
      const classement = classerPreavisARegulariser({ statut, dateFin: null }, { dateFin: "2027-04-15" }, aujourdHui);
      expect(choixReparationPreavis(classement)).toEqual(["clore_preavis"]);
    }
  });

  it("cohérent ou échu : aucun choix", () => {
    expect(choixReparationPreavis(null)).toEqual([]);
    expect(choixReparationPreavis({ motif: "preavis_echu", dateFin: "2027-03-15" })).toEqual([]);
  });

  it("forme de chaque choix", () => {
    expect(formeDuChoixReparation("enregistrer_preavis_manquant")).toBe("sans_preavis_actif");
    expect(formeDuChoixReparation("date_du_preavis")).toBe("date_fin_divergente");
    expect(formeDuChoixReparation("date_du_bail")).toBe("date_fin_divergente");
    expect(formeDuChoixReparation("clore_preavis")).toBe("preavis_actif_hors_preavis");
  });
});

describe("motifClotureReparationPreavis", () => {
  it("actif, brouillon : annule ; résilié : resilie ; archivé : selon date_resiliation", () => {
    expect(motifClotureReparationPreavis("actif", null)).toBe("annule");
    expect(motifClotureReparationPreavis("brouillon", null)).toBe("annule");
    expect(motifClotureReparationPreavis("resilie", new Date())).toBe("resilie");
    expect(motifClotureReparationPreavis("archive", "2027-04-15T10:00:00Z")).toBe("resilie");
    expect(motifClotureReparationPreavis("archive", null)).toBe("annule");
  });

  it("bail en préavis : erreur (ce n'est pas la forme 3)", () => {
    expect(() => motifClotureReparationPreavis("preavis", null)).toThrow();
  });
});

describe("messageRefusPreavisIncoherent (textes du § 1.4)", () => {
  const forme1 = { motif: "preavis_incoherent", forme: "sans_preavis_actif", statut: "preavis", dateFinBail: "2027-04-15", dateFinPreavis: null } as const;
  const forme2 = { motif: "preavis_incoherent", forme: "date_fin_divergente", statut: "preavis", dateFinBail: null, dateFinPreavis: "2027-04-15" } as const;
  const forme3 = { motif: "preavis_incoherent", forme: "preavis_actif_hors_preavis", statut: "actif", dateFinBail: null, dateFinPreavis: "2027-04-15" } as const;

  it("déclarer, corriger ou annuler", () => {
    expect(messageRefusPreavisIncoherent(forme1)).toBe(
      "Le bail est en préavis, mais aucun préavis n'est enregistré : réparez le préavis depuis la fiche du bail (« Réparer le préavis »)."
    );
    expect(messageRefusPreavisIncoherent(forme2)).toBe(
      "La date de fin du bail (non renseignée) ne correspond pas à celle du préavis (15/04/2027) : réparez le préavis depuis la fiche du bail (« Réparer le préavis »)."
    );
  });

  it("déclarer sur un bail actif dont un préavis est resté ouvert", () => {
    expect(messageRefusPreavisIncoherent(forme3)).toBe(
      "Un préavis est resté ouvert sur ce bail alors qu'il n'est pas en préavis : réparez-le depuis la fiche du bail avant d'en déclarer un nouveau."
    );
  });

  it("résilier", () => {
    expect(MESSAGE_RESILIATION_PREAVIS_INCOHERENT).toBe(
      "Le préavis de ce bail est incohérent (date de fin du bail différente de celle du préavis, ou préavis introuvable) : réparez le préavis depuis la fiche du bail (« Réparer le préavis ») avant de résilier."
    );
  });
});
