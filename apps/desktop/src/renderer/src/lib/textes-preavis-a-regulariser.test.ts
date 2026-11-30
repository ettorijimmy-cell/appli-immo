import { describe, expect, it } from "vitest";
import {
  avertissementPreavisEcoule,
  libelleBailPreavisARegulariser,
  lienBailPreavisARegulariser,
  MESSAGE_ERREUR_PREAVIS_A_REGULARISER,
  textePreavisARegulariser,
  textePreavisEcoule,
  TITRE_PREAVIS_A_REGULARISER
} from "./textes-preavis";

// Carte « Préavis à régulariser » du tableau de bord (commit 6 des petites
// suites, compléments du 2026-11-28).

describe("carte « Préavis à régulariser »", () => {
  it("titre et message d'erreur", () => {
    expect(TITRE_PREAVIS_A_REGULARISER).toBe("Préavis à régulariser");
    expect(MESSAGE_ERREUR_PREAVIS_A_REGULARISER).toBe("Impossible de charger les préavis à régulariser.");
  });

  it("préavis échu : même texte que l'avertissement de la fiche du bail", () => {
    const texte = "Préavis écoulé depuis le 15/04/2027 : pensez à résilier le bail (au plus tard à cette date).";
    expect(textePreavisEcoule("2027-04-15")).toBe(texte);
    expect(avertissementPreavisEcoule("2027-04-15", "2027-04-16")).toBe(texte);
    expect(textePreavisARegulariser({ motif: "preavis_echu", dateFin: "2027-04-15" })).toBe(texte);
  });

  it("bail en préavis sans préavis enregistré", () => {
    expect(
      textePreavisARegulariser({
        motif: "preavis_incoherent",
        forme: "sans_preavis_actif",
        statut: "preavis",
        dateFinBail: "2027-04-15",
        dateFinPreavis: null
      })
    ).toBe(
      "Préavis incohérent : le bail est en préavis mais aucun préavis n'est enregistré. La correction, l'annulation et la résiliation du bail sont refusées tant qu'il n'est pas réparé : ouvrez la fiche du bail."
    );
  });

  it("date de fin du bail différente de celle du préavis, ou non renseignée", () => {
    expect(
      textePreavisARegulariser({
        motif: "preavis_incoherent",
        forme: "date_fin_divergente",
        statut: "preavis",
        dateFinBail: "2027-05-31",
        dateFinPreavis: "2027-04-15"
      })
    ).toBe(
      "Préavis incohérent : la date de fin du bail (31/05/2027) ne correspond pas à celle du préavis (15/04/2027). La correction, l'annulation et la résiliation du bail sont refusées tant qu'il n'est pas réparé : ouvrez la fiche du bail."
    );
    expect(
      textePreavisARegulariser({
        motif: "preavis_incoherent",
        forme: "date_fin_divergente",
        statut: "preavis",
        dateFinBail: null,
        dateFinPreavis: "2027-04-15"
      })
    ).toBe(
      "Préavis incohérent : la date de fin du bail (non renseignée) ne correspond pas à celle du préavis (15/04/2027). La correction, l'annulation et la résiliation du bail sont refusées tant qu'il n'est pas réparé : ouvrez la fiche du bail."
    );
  });

  it("préavis resté ouvert sur un bail qui n'est pas en préavis", () => {
    expect(
      textePreavisARegulariser({
        motif: "preavis_incoherent",
        forme: "preavis_actif_hors_preavis",
        statut: "resilie",
        dateFinBail: "2027-04-15",
        dateFinPreavis: "2027-04-15"
      })
    ).toBe(
      "Préavis incohérent : un préavis (fin le 15/04/2027) est resté ouvert alors que le bail est au statut « Résilié ». Réparez-le depuis la fiche du bail."
    );
  });

  it("lien « Ouvrir » : onglet Bail de l'appartement, sur le bail concerné (même résilié ou archivé)", () => {
    expect(lienBailPreavisARegulariser({ appartementId: "app-1", bailId: "bail-1" })).toBe(
      "/patrimoine?appartementId=app-1&onglet=bail&bailId=bail-1"
    );
  });

  it("libellé du bail : nom du bien, sinon son adresse, puis le numéro de l'appartement", () => {
    expect(libelleBailPreavisARegulariser({ bienNom: "Immeuble Essai", bienAdresse: "1 rue X", appartementNumero: "A1" })).toBe(
      "Immeuble Essai — n°A1"
    );
    expect(libelleBailPreavisARegulariser({ bienNom: null, bienAdresse: "1 rue X", appartementNumero: "A1" })).toBe(
      "1 rue X — n°A1"
    );
  });
});
