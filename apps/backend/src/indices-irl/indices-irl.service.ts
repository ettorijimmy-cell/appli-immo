import { Inject, Injectable } from "@nestjs/common";
import { estDateIsoValide, type IndiceIrlConnu } from "core";
import { indicesIrl, type Database } from "db";
import { and, desc, eq, max, sql } from "drizzle-orm";
import { dateDuJourParis } from "../common/date-paris";
import { DATABASE_CONNECTION } from "../database/database.module";

// Série BDM 001515333 = "Indice de référence des loyers (IRL)" — point
// d'accès confirmé par test direct (pas supposé), voir docs/backlog.md,
// section "Édition d'un bail". `lastNObservations=12` (lot B1 du
// 2026-12-11) : trois ans d'historique, et plus seulement la dernière
// valeur. Une révision a besoin de deux indices du même trimestre, un an
// d'écart, et le rattrapage des révisions manquées (B2) peut porter sur un
// trimestre déjà ancien. Chaque passage du job complète les trimestres
// manquants ; une valeur connue n'est jamais réécrite.
export const URL_INSEE_IRL = "https://api.insee.fr/series/BDM/V1/data/SERIES_BDM/001515333?lastNObservations=12";

export interface ObservationIrl {
  annee: number;
  trimestre: number;
  valeur: string;
  // Date au Journal officiel (`DATE_JO`), null si l'INSEE ne la donne pas
  // pour cette observation : l'indice ne sera alors jamais retenu pour une
  // révision tant qu'elle manque (choisirIndicesRevision).
  datePublication: string | null;
}

@Injectable()
export class IndicesIrlService {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: Database) {}

  /**
   * Réponse INSEE en XML SDMX-ML — une balise <Obs TIME_PERIOD="AAAA-Qn"
   * OBS_VALUE="..." .../> par trimestre demandé. Parsing par expression
   * régulière plutôt qu'un parseur XML complet : structure fixe et déjà
   * vérifiée, pas de dépendance supplémentaire pour un seul usage. Une
   * seule observation inexploitable rejette toute la réponse : jamais
   * d'insertion partielle.
   */
  parserReponseInsee(xml: string): ObservationIrl[] {
    const balises = xml.match(/<Obs\b[^>]*\/>/g);
    if (!balises || balises.length === 0) {
      throw new Error("Réponse INSEE inattendue : aucune observation trouvée");
    }
    return balises.map((obsTag) => {
      const periode = obsTag.match(/TIME_PERIOD="(\d{4})-Q([1-4])"/);
      const valeur = obsTag.match(/OBS_VALUE="([\d.]+)"/);
      if (!periode || !valeur) {
        throw new Error("Réponse INSEE inattendue : période ou valeur manquante dans l'observation");
      }
      const dateJo = obsTag.match(/DATE_JO="([^"]*)"/);
      let datePublication: string | null = null;
      if (dateJo) {
        if (!estDateIsoValide(dateJo[1] as string)) {
          throw new Error(`Réponse INSEE inattendue : date de publication invalide ("${dateJo[1]}")`);
        }
        datePublication = dateJo[1] as string;
      }
      return { annee: Number(periode[1]), trimestre: Number(periode[2]), valeur: valeur[1] as string, datePublication };
    });
  }

  async recupererObservationsInsee(): Promise<ObservationIrl[]> {
    const reponse = await fetch(URL_INSEE_IRL);
    if (!reponse.ok) {
      throw new Error(`L'API INSEE a répondu avec le statut ${reponse.status}`);
    }
    const xml = await reponse.text();
    return this.parserReponseInsee(xml);
  }

  // Idempotent : une ligne n'est ajoutée que pour un (année, trimestre)
  // pas encore connu — une valeur déjà publiée n'est JAMAIS réécrite
  // (contrainte d'unicité indices_irl_annee_trimestre_unique). Sur une
  // ligne existante, seules `date_publication` (si encore vide, jamais
  // réécrite ensuite) et `date_derniere_verification` sont mises à jour
  // (lot B1, décision 1 du 2026-12-11 10 h 47). Une seule transaction :
  // aucune écriture partielle. Renvoie le nombre de trimestres ajoutés.
  async synchroniser(): Promise<number> {
    const observations = await this.recupererObservationsInsee();
    const maintenant = new Date();
    return this.db.transaction(async (tx) => {
      const inserees = await tx
        .insert(indicesIrl)
        .values(observations.map((o) => ({ ...o, dateDerniereVerification: maintenant })))
        .onConflictDoNothing()
        .returning({ id: indicesIrl.id });
      for (const observation of observations) {
        await tx
          .update(indicesIrl)
          .set({
            datePublication: sql`COALESCE(${indicesIrl.datePublication}, ${observation.datePublication}::date)`,
            dateDerniereVerification: maintenant
          })
          .where(and(eq(indicesIrl.annee, observation.annee), eq(indicesIrl.trimestre, observation.trimestre)));
      }
      return inserees.length;
    });
  }

  /**
   * Date (heure de Paris) de la dernière synchronisation INSEE réussie,
   * null s'il n'y en a jamais eu depuis la migration 0081. Une révision
   * n'est proposée que si elle est strictement postérieure à sa date
   * (choisirIndicesRevision).
   */
  async dateDerniereVerificationInsee(): Promise<string | null> {
    const [ligne] = await this.db
      .select({ derniere: max(indicesIrl.dateDerniereVerification) })
      .from(indicesIrl);
    return ligne?.derniere ? dateDuJourParis(ligne.derniere) : null;
  }

  /** Indices connus d'un trimestre, pour choisirIndicesRevision. */
  async indicesDuTrimestre(trimestre: number): Promise<IndiceIrlConnu[]> {
    return this.db
      .select({ annee: indicesIrl.annee, valeur: indicesIrl.valeur, datePublication: indicesIrl.datePublication })
      .from(indicesIrl)
      .where(eq(indicesIrl.trimestre, trimestre));
  }

  async obtenirDerniereValeur() {
    const [ligne] = await this.db
      .select()
      .from(indicesIrl)
      .orderBy(desc(indicesIrl.annee), desc(indicesIrl.trimestre))
      .limit(1);
    return ligne ?? null;
  }

  // Lookup ciblé (Module Tâches, Étape 5, docs/backlog.md) — nécessaire à
  // la révision de loyer, qui a besoin de deux valeurs précises (même
  // trimestre, deux années différentes), pas seulement la dernière connue.
  // Retourne null si l'indice n'est pas encore publié pour ce couple,
  // jamais une erreur : c'est un signal normal, pas anormal (le job
  // réessaiera le lendemain).
  async trouverValeur(annee: number, trimestre: number) {
    const [ligne] = await this.db
      .select()
      .from(indicesIrl)
      .where(and(eq(indicesIrl.annee, annee), eq(indicesIrl.trimestre, trimestre)))
      .limit(1);
    return ligne ?? null;
  }
}
