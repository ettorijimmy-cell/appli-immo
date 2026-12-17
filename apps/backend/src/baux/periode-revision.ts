import { traitementDeLaPeriode } from "core";
import { revisionLoyer, tache, type Database } from "db";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";

// Décision 2 de Jimmy du 2026-12-11 16 h 40 : une seule indexation par
// période [date convenue, limite[, pour la révision faite hors Briky
// (BauxService) comme pour l'application d'une tâche (TachesService).
// Lecture seule ; la règle vit dans packages/core (traitementDeLaPeriode).
export async function traitementPeriodeRevision(
  executeur: Pick<Database, "select">,
  params: { bailId: string; dateDebutBail: string; dateConvenue: string; tacheExclueId?: string }
): Promise<{ dateEffet: string | null } | null> {
  const indexations = await executeur
    .select({ dateEffet: revisionLoyer.dateEffet, tacheId: revisionLoyer.tacheId, dateConvenueTache: tache.dateEcheance })
    .from(revisionLoyer)
    .leftJoin(tache, eq(tache.id, revisionLoyer.tacheId))
    .where(
      and(eq(revisionLoyer.bailId, params.bailId), eq(revisionLoyer.nature, "indexation"), isNull(revisionLoyer.archivedAt))
    );
  const tachesTraitees = await executeur
    .select({ dateEcheance: tache.dateEcheance })
    .from(tache)
    .where(
      and(
        eq(tache.bailId, params.bailId),
        eq(tache.type, "revision_loyer"),
        inArray(tache.statut, ["en_cours", "fait"]),
        // Défaut R3 (mineur 5 de la seconde relecture B4) : une tâche
        // archivée ne compte plus.
        isNull(tache.archivedAt),
        ...(params.tacheExclueId ? [ne(tache.id, params.tacheExclueId)] : [])
      )
    );
  return traitementDeLaPeriode({
    dateDebutBail: params.dateDebutBail,
    dateConvenue: params.dateConvenue,
    indexations: indexations
      .filter((i) => i.tacheId === null || i.tacheId !== params.tacheExclueId)
      .map((i) => ({ dateEffet: i.dateEffet, dateConvenueTache: i.tacheId === null ? null : i.dateConvenueTache })),
    tachesTraitees: tachesTraitees.flatMap((t) => (t.dateEcheance ? [t.dateEcheance] : []))
  });
}
