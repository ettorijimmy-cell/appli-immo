import type { BrowserContext, Page } from "@playwright/test";

// Simulation de window.api (src/preload/index.ts) : le renderer tourne ici
// dans Chromium, sans Electron ni preload. Installée par addInitScript, donc
// avant tout script de la page.
// - documents.ouvrirTemporaire et shell.openExternal n'ouvrent rien :
//   ils enregistrent l'appel, que le test peut relire.
// Aucun jeton n'est enregistré (seulement le canal, et pour les documents
// le nom et la taille).

export interface AppelApiElectron {
  canal: "shell:openExternal" | "documents:ouvrirTemporaire";
  url?: string;
  nomFichier?: string;
  taille?: number;
}

function installerApiSimulee(): void {
  const appels: AppelApiElectron[] = [];
  const fenetre = window as unknown as { api: unknown; __appelsApiElectron: AppelApiElectron[] };
  fenetre.__appelsApiElectron = appels;
  fenetre.api = {
    shell: {
      openExternal: async (url: string): Promise<void> => {
        appels.push({ canal: "shell:openExternal", url });
      }
    },
    documents: {
      ouvrirTemporaire: async (buffer: ArrayBuffer, nomFichier: string): Promise<void> => {
        appels.push({ canal: "documents:ouvrirTemporaire", nomFichier, taille: buffer.byteLength });
      }
    }
  };
}

export async function simulerApiElectron(context: BrowserContext): Promise<void> {
  await context.addInitScript(installerApiSimulee);
}

export async function appelsApiElectron(page: Page): Promise<AppelApiElectron[]> {
  return page.evaluate(
    () => (window as unknown as { __appelsApiElectron?: AppelApiElectron[] }).__appelsApiElectron ?? []
  );
}
