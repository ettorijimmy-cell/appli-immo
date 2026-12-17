import { NotFoundException } from "@nestjs/common";
import {
  formaterDateCourteFr,
  formaterListeNoms,
  formaterMontantChiffres,
  montantEnCentimes,
  resoudreModeleCourrier
} from "core";
import { appartements, bailLocataires, bien, locataires, modeleCourrier, type Database } from "db";
import { and, eq, isNull } from "drizzle-orm";

export const CODE_MODELE_REVISION_LOYER = "revision_loyer";

export type CourrierRevision = ReturnType<typeof resoudreModeleCourrier>;

/**
 * Montant imprimé dans un e-mail : « 1 250,50 », sans « € » (le modèle de
 * courrier le porte), avec la fonction des documents Word. Décision 36 du
 * 2026-12-17 : dates JJ/MM/AAAA (formaterDateCourteFr) et montants avec une
 * virgule dans tous les e-mails ; le format est posé dans les variables,
 * jamais dans les modèles stockés en base.
 */
export function montantCourrier(montant: string): string {
  return formaterMontantChiffres(montantEnCentimes(montant));
}

/**
 * Seule fonction qui produit le courrier de révision de loyer : à
 * l'application d'une tâche (TachesService.appliquerRevision) et à sa
 * régénération après « Corriger le loyer » (BauxService.corrigerLoyer,
 * décision de Jimmy du 2026-12-11 17 h 40). Même modèle `revision_loyer`,
 * mêmes variables. Lit avec l'exécuteur fourni (la transaction de
 * l'appelant). Renvoie null si le modèle de courrier manque : chaque
 * appelant refuse alors avec son propre message, sans rien écrire.
 */
export async function preparerCourrierRevision(
  executeur: Pick<Database, "select">,
  params: { bailId: string; appartementId: string; loyerAvant: string; loyerApres: string; dateEffet: string }
): Promise<CourrierRevision | null> {
  const [modele] = await executeur
    .select({ objet: modeleCourrier.objet, corps: modeleCourrier.corps })
    .from(modeleCourrier)
    .where(eq(modeleCourrier.code, CODE_MODELE_REVISION_LOYER))
    .limit(1);
  if (!modele) {
    return null;
  }
  const [logement] = await executeur
    .select({ numero: appartements.numero, nomBien: bien.nom, adresseBien: bien.adresse })
    .from(appartements)
    .innerJoin(bien, eq(bien.id, appartements.bienId))
    .where(eq(appartements.id, params.appartementId))
    .limit(1);
  if (!logement) {
    throw new NotFoundException("Appartement ou bien introuvable");
  }
  const liensLocataires = await executeur
    .select({ prenom: locataires.prenom, nom: locataires.nom })
    .from(bailLocataires)
    .innerJoin(locataires, eq(locataires.id, bailLocataires.locataireId))
    .where(and(eq(bailLocataires.bailId, params.bailId), isNull(bailLocataires.archivedAt)))
    .orderBy(bailLocataires.createdAt);
  const nomLocataire = formaterListeNoms(liensLocataires.map((l) => `${l.prenom} ${l.nom}`));
  const libelleBien = `${logement.nomBien ?? logement.adresseBien} — n°${logement.numero}`;
  return resoudreModeleCourrier(
    { objet: modele.objet, corps: modele.corps },
    {
      nomLocataire,
      libelleBien,
      loyerAvant: montantCourrier(params.loyerAvant),
      loyerApres: montantCourrier(params.loyerApres),
      dateEffet: formaterDateCourteFr(params.dateEffet)
    }
  );
}
