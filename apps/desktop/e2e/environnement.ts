import { join } from "node:path";
import { PORT_BACKEND_E2E, PORT_RENDERER_E2E } from "./cible-e2e.mjs";

// Valeurs fournies par scripts/test-e2e-desktop-clean.mjs, jamais écrites
// sur disque par le lanceur. Lues à la demande (pas au chargement du
// module) pour que playwright.config.ts puisse d'abord appliquer son
// garde-fou de cible et donner un message clair.

export const URL_RENDERER_E2E = `http://localhost:${PORT_RENDERER_E2E}`;
export const URL_BACKEND_E2E = `http://localhost:${PORT_BACKEND_E2E}`;

// Clé de localStorage du jeton (src/renderer/src/auth/auth-events.ts).
export const CLE_JETON = "appli-immo:access-token";

function lire(nom: string): string {
  const valeur = process.env[nom];
  if (!valeur) {
    throw new Error(`${nom} absente : lancer les tests par « pnpm test:e2e:desktop:clean », jamais directement.`);
  }
  return valeur;
}

export function dossierEtatE2e(): string {
  return lire("E2E_DOSSIER_ETAT");
}

export function cheminEtatConnexion(): string {
  return join(dossierEtatE2e(), "etat-connexion.json");
}

export function compteDeTest(): { email: string; motDePasse: string } {
  return { email: lire("E2E_EMAIL"), motDePasse: lire("E2E_MOT_DE_PASSE") };
}
