// Décision 11 (2026-12-12) : photos gardées en taille d'origine, même hors
// connexion ; prévenir quand l'espace du téléphone devient insuffisant, et
// demander au navigateur de ne pas effacer les données de l'application.

// En dessous de cette marge (ou de trois photos de la même taille), le
// téléphone est jugé presque plein.
export const MARGE_ESPACE_OCTETS = 50 * 1024 * 1024;

export function espaceRestantInsuffisant(
  estimation: { quota?: number | undefined; usage?: number | undefined },
  tailleAjoutee: number
): boolean {
  if (estimation.quota === undefined || estimation.usage === undefined) {
    // Navigateur sans estimation : rien à dire.
    return false;
  }
  const restant = estimation.quota - estimation.usage - tailleAjoutee;
  return restant < Math.max(MARGE_ESPACE_OCTETS, 3 * tailleAjoutee);
}

export async function espaceInsuffisant(tailleAjoutee: number): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
      return false;
    }
    return espaceRestantInsuffisant(await navigator.storage.estimate(), tailleAjoutee);
  } catch {
    return false;
  }
}

// Sans effet visible : le navigateur décide (Chrome l'accorde souvent à une
// application installée ; Safari peut tout de même effacer les données
// d'un site inutilisé pendant plusieurs jours, à vérifier à l'essai réel).
export function demanderStockagePersistant(): void {
  try {
    if (typeof navigator !== "undefined" && navigator.storage?.persist) {
      void navigator.storage.persist().catch(() => undefined);
    }
  } catch {
    // jamais bloquant
  }
}
