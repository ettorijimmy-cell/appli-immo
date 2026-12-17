import { ConflictException } from "@nestjs/common";
import { calculerMontantRecuTotal, montantEnCentimes, refusRembourseAuDelaDuRecuBail } from "core";
import { paiements, remboursements, versements, type Database } from "db";
import { and, eq, isNull } from "drizzle-orm";

// Décision 16 de Jimmy (2026-12-17) : après l'annulation d'un versement ou
// l'archivage d'une échéance, le total remboursé du bail (remboursements
// actifs, avec ou sans échéance liée) ne dépasse jamais son total reçu
// (versements actifs de toutes ses échéances). À appeler DANS la
// transaction de l'opération, sous le verrou du bail, après l'écriture :
// le refus (409) annule la transaction. La création d'un remboursement
// prend le même verrou : les deux se sérialisent.
export async function exigerRembourseBailCouvert(
  tx: Pick<Database, "select">,
  bailId: string,
  action: string
): Promise<void> {
  const versementsActifs = await tx
    .select({ montant: versements.montant, archivedAt: versements.archivedAt })
    .from(versements)
    .innerJoin(paiements, eq(paiements.id, versements.paiementId))
    .where(and(eq(paiements.bailId, bailId), isNull(versements.archivedAt)));
  const centimesRecus = montantEnCentimes(calculerMontantRecuTotal(versementsActifs));

  const remboursementsActifs = await tx
    .select({
      id: remboursements.id,
      type: remboursements.type,
      montantRembourse: remboursements.montantRembourse,
      dateRemboursement: remboursements.dateRemboursement
    })
    .from(remboursements)
    .where(and(eq(remboursements.bailId, bailId), isNull(remboursements.archivedAt)));

  const refus = refusRembourseAuDelaDuRecuBail(action, centimesRecus, remboursementsActifs);
  if (refus) {
    throw new ConflictException(refus);
  }
}
