import { estDateIsoValide, refusDateFuture } from "core";
import { isISO8601, ValidateBy, type ValidationArguments } from "class-validator";
import { dateDuJourParis } from "./date-paris";

/**
 * Date saisie qui existe réellement (décision 4 de Jimmy du 2026-12-14,
 * défaut T8 de l'audit) : « 2026-02-30 », « 2026-04-31 » ou un 29 février
 * hors année bissextile sont refusés par un 400 en français, au lieu de
 * passer la validation puis d'échouer dans Postgres (500).
 *
 * - par défaut, une date AAAA-MM-JJ exactement (colonnes `date`), contrôlée
 *   par la règle pure `estDateIsoValide` (packages/core), la même que pour
 *   le relevé CSV ;
 * - `horodatage: true` pour une colonne `timestamp` (événements du
 *   calendrier) : ISO 8601 complet, date contrôlée de la même façon
 *   (`isISO8601` en mode strict).
 *
 * `message` : texte complet du refus, en français. Ne rend pas le champ
 * facultatif : `@IsOptional()` reste posé à part.
 */
export function DateValide(message: string, options: { horodatage?: boolean } = {}): PropertyDecorator {
  return ValidateBy(
    {
      name: "dateValide",
      validator: {
        validate: (valeur: unknown): boolean => {
          if (typeof valeur !== "string") {
            return false;
          }
          if (options.horodatage) {
            return isISO8601(valeur, { strict: true });
          }
          return estDateIsoValide(valeur);
        },
        defaultMessage: (): string => message
      }
    },
    { message }
  );
}

/**
 * Date qui ne peut pas être après aujourd'hui, date de Paris (décision 18
 * de Jimmy du 2026-12-17) : 400 « La date de naissance (JJ/MM/AAAA) ne peut
 * pas être après aujourd'hui (JJ/MM/AAAA). », même règle et même message
 * que le versement (`refusDateFuture`, packages/core). Le jour même est
 * accepté. Une valeur absente ou qui n'est pas une date existante n'est pas
 * jugée ici : `@IsOptional()` et `@DateValide` s'en chargent.
 */
export function PasApresAujourdhui(libelle: string): PropertyDecorator {
  return ValidateBy({
    name: "pasApresAujourdhui",
    validator: {
      validate: (valeur: unknown): boolean =>
        typeof valeur !== "string" || !estDateIsoValide(valeur) || refusDateFuture(libelle, valeur, dateDuJourParis()) === null,
      defaultMessage: (args?: ValidationArguments): string =>
        refusDateFuture(libelle, String(args?.value), dateDuJourParis()) ?? ""
    }
  });
}

/** Message commun : « La date … n'existe pas ou n'est pas au format AAAA-MM-JJ. » */
export function messageDateInvalide(libelle: string): string {
  return `Date invalide pour « ${libelle} » : saisissez une date qui existe, au format AAAA-MM-JJ.`;
}
