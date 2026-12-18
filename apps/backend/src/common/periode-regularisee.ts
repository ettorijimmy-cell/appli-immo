import { avertissementSaisiePeriodeRegularisee, periodeRegulariseeContenant, type NatureSaisieRegularisee } from "core";
import { baux, bilanRegularisationCharges, type Database } from "db";
import { and, eq, gte, isNull, lte } from "drizzle-orm";

// Décision 12 du 2026-12-14 (défaut D8) : avertissement quand une saisie
// tombe dans une période de charges déjà régularisée. Lecture seule ; le
// contrôle d'appartenance est fait par l'appelant (bail ou logement déjà
// vérifiés). Bilans du bail (versement) ou de tous les baux du logement
// (dépense récupérable : le bilan lit les dépenses du logement).

export async function avertissementPeriodeRegulariseeDuBail(
  executeur: Pick<Database, "select">,
  bailId: string,
  date: string,
  nature: NatureSaisieRegularisee
): Promise<string | null> {
  const bilans = await executeur
    .select({ periodeDebut: bilanRegularisationCharges.periodeDebut, periodeFin: bilanRegularisationCharges.periodeFin })
    .from(bilanRegularisationCharges)
    .where(
      and(
        eq(bilanRegularisationCharges.bailId, bailId),
        lte(bilanRegularisationCharges.periodeDebut, date),
        gte(bilanRegularisationCharges.periodeFin, date),
        isNull(bilanRegularisationCharges.archivedAt)
      )
    );
  const periode = periodeRegulariseeContenant(date, bilans);
  return periode ? avertissementSaisiePeriodeRegularisee(nature, periode) : null;
}

export async function avertissementPeriodeRegulariseeDuLogement(
  executeur: Pick<Database, "select">,
  appartementId: string,
  date: string
): Promise<string | null> {
  const bilans = await executeur
    .select({ periodeDebut: bilanRegularisationCharges.periodeDebut, periodeFin: bilanRegularisationCharges.periodeFin })
    .from(bilanRegularisationCharges)
    .innerJoin(baux, eq(baux.id, bilanRegularisationCharges.bailId))
    .where(
      and(
        eq(baux.appartementId, appartementId),
        lte(bilanRegularisationCharges.periodeDebut, date),
        gte(bilanRegularisationCharges.periodeFin, date),
        isNull(bilanRegularisationCharges.archivedAt)
      )
    );
  const periode = periodeRegulariseeContenant(date, bilans);
  return periode ? avertissementSaisiePeriodeRegularisee("depense", periode) : null;
}
