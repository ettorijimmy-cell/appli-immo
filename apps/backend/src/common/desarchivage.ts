import { ConflictException, NotFoundException } from "@nestjs/common";
import { nomCompletProprietaire } from "core";
import { journalAudit, type Database } from "db";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";

// Désarchivage d'une fiche (petites suites, commit 10, décisions de Jimmy
// du 2026-11-29) : POST /<ressource>/:id/desarchiver, pour SCI, bien,
// propriétaire, appartement, équipement, candidat, sinistre, événement,
// locataire et contact seulement (jamais bail, paiement, versement, remboursement,
// document, état des lieux ni préavis). Ordre :
// 1. 404 d'appartenance (resoudre…AvecAppartenance du service) ;
// 2. 409 « Cette fiche n'est pas archivée. » ;
// 3. dans une transaction : parent(s) relus en FOR KEY SHARE, 409 si l'un est
//    archivé (message qui le nomme : à désarchiver d'abord) — un archivage
//    du parent (FOR UPDATE, qui compte les enfants non archivés) attend
//    donc la fin du désarchivage, ou l'inverse ; jamais de cascade ;
// 4. UPDATE conditionnel (`archived_at IS NOT NULL`) : de deux
//    désarchivages simultanés, un seul passe, l'autre reçoit le 409 ;
// 5. trace dans journal_audit (action « modification », donnees_apres.action
//    = « desarchivage »), sans affichage.

export const MESSAGE_FICHE_NON_ARCHIVEE = "Cette fiche n'est pas archivée.";

interface LigneArchivable {
  archivedAt: Date | null;
}

export function exigerArchiveePourDesarchiver(ligne: LigneArchivable): void {
  if (!ligne.archivedAt) {
    throw new ConflictException(MESSAGE_FICHE_NON_ARCHIVEE);
  }
}

interface TableArchivable extends PgTable {
  id: PgColumn;
  version: PgColumn;
  updatedAt: PgColumn;
  updatedBy: PgColumn;
  archivedAt: PgColumn;
}

type Executeur = Pick<Database, "update" | "select" | "insert">;

// Parent relu en FOR KEY SHARE ; 409 s'il est archivé. `message` reçoit la
// ligne du parent pour le nommer. FOR KEY SHARE suffit (relecture
// financière du 2026-11-30) : les seuls chemins qui archivent une SCI, un
// bien ou un appartement (leurs méthodes archive) prennent la ligne en FOR
// UPDATE, incompatible avec FOR KEY SHARE et gardé jusqu'au commit ; une
// simple modification du parent (FOR NO KEY UPDATE) ne bloque plus le
// désarchivage d'un enfant.
//
// Aussi utilisé à la création et à la modification d'une fiche enfant
// (défaut D4). Ouverts volontairement, sans ce contrôle (décision 17 du
// 2026-12-17) : annexe 1 d'un bien archivé, dépenses sur SCI/bien/
// appartement archivé, documents d'une fiche archivée, état des lieux d'un
// bail archivé.
export async function exigerParentNonArchive<T extends TableArchivable>(
  tx: Executeur,
  table: T,
  parentId: string | null | undefined,
  message: (parent: T["$inferSelect"]) => string
): Promise<void> {
  if (!parentId) {
    return;
  }
  const [parent] = await tx
    .select()
    .from(table as PgTable)
    .where(eq(table.id, parentId))
    .limit(1)
    .for("key share");
  if (parent && (parent as { archivedAt: Date | null }).archivedAt) {
    throw new ConflictException(message(parent as T["$inferSelect"]));
  }
}

export async function desarchiverFiche<T extends TableArchivable>(
  tx: Executeur,
  table: T,
  id: string,
  valeurs: Record<string, unknown>,
  utilisateurId: string | null,
  messageIntrouvable: string
) {
  const [ligne] = await tx
    .update(table)
    .set({
      ...valeurs,
      archivedAt: null,
      updatedAt: new Date(),
      updatedBy: utilisateurId,
      version: sql`${table.version} + 1`
    } as T["$inferInsert"])
    .where(and(eq(table.id, id), isNotNull(table.archivedAt)))
    .returning();
  if (ligne) {
    return ligne;
  }
  const [existante] = await tx
    .select({ id: table.id })
    .from(table as PgTable)
    .where(eq(table.id, id))
    .limit(1);
  if (existante) {
    throw new ConflictException(MESSAGE_FICHE_NON_ARCHIVEE);
  }
  throw new NotFoundException(messageIntrouvable);
}

export async function tracerDesarchivage(
  tx: Executeur,
  entiteType: string,
  entiteId: string,
  utilisateurId: string | null,
  avant: { archivedAt: Date | null; statut?: string | null },
  statutApres?: string | null
): Promise<void> {
  await tx.insert(journalAudit).values({
    entiteType,
    entiteId,
    action: "modification",
    donneesAvant: { archivedAt: avant.archivedAt?.toISOString() ?? null, statut: avant.statut ?? null },
    donneesApres: { action: "desarchivage", statut: statutApres ?? avant.statut ?? null },
    utilisateurId
  });
}

// Nom d'un bien dans un message (nom, sinon adresse).
export function nomBien(ligne: { nom: string | null; adresse: string }): string {
  return ligne.nom ?? ligne.adresse;
}

// Messages du 409 « parent archivé » : ils nomment le parent à désarchiver
// d'abord (décision de Jimmy du 2026-11-30).
export function messageSciArchivee(sci: { nom: string }): string {
  return `La SCI « ${sci.nom} » est archivée : désarchivez-la d'abord.`;
}

export function messageProprietaireArchive(proprietaire: { prenom: string | null; nom: string }): string {
  return `Le propriétaire « ${nomCompletProprietaire(proprietaire)} » est archivé : désarchivez-le d'abord.`;
}

export function messageBienArchive(ligne: { nom: string | null; adresse: string }): string {
  return `Le bien « ${nomBien(ligne)} » est archivé : désarchivez-le d'abord.`;
}

export function messageAppartementArchive(appartement: { numero: string }): string {
  return `L'appartement n° ${appartement.numero} est archivé : désarchivez-le d'abord.`;
}

export function messageLocataireArchive(locataire: { prenom: string; nom: string }): string {
  return `Le locataire ${locataire.prenom} ${locataire.nom} est archivé : désarchivez-le d'abord.`;
}

// Un bail archivé ne se désarchive pas (aucune route) : le message ne le
// propose donc pas (défaut D4 de l'audit du 2026-12-14).
export function messageBailArchive(): string {
  return "Ce bail est archivé : on ne peut plus y ajouter ni y modifier de garant, ni y rattacher de locataire.";
}
