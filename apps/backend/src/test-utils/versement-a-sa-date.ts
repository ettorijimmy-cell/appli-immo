import { vi } from "vitest";
import { dateDuJourParis } from "../common/date-paris";

/**
 * Pour les tests qui figent la date du jour (`vi.useFakeTimers({ toFake:
 * ["Date"] })`) et créent un versement daté APRÈS cette date. Depuis la
 * décision 4 du 2026-12-14, VersementsService refuse un versement daté
 * après aujourd'hui (Paris) : l'horloge simulée est avancée jusqu'à la
 * date du versement le temps de l'appel (le versement est saisi le jour
 * où il a été reçu), puis remise à sa valeur. Les données créées restent
 * celles d'avant la règle. Sans effet si la date n'est pas dans le futur.
 */
export async function aLaDateDuVersement<T>(dateVersement: string, appel: () => Promise<T>): Promise<T> {
  if (dateVersement <= dateDuJourParis()) {
    return appel();
  }
  const avant = new Date();
  vi.setSystemTime(new Date(`${dateVersement}T10:00:00Z`));
  try {
    return await appel();
  } finally {
    vi.setSystemTime(avant);
  }
}
