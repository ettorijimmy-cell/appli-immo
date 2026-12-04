// Essai Electron des tests d'interface du desktop (décision de Jimmy du
// 2026-12-04, 17 h 13) : `pnpm test:e2e:desktop:electron:clean`. Local
// Windows seulement, hors CI pour l'instant.
//
// - build de l'application dans apps/desktop/build-e2e-electron (jamais
//   out/), en mode « e2e », avec VITE_API_URL du backend de test, vérifiée
//   dans le renderer construit (et l'URL de production absente) ;
// - même Postgres jetable, mêmes garde-fous (cible 5434 *_e2e, horaires)
//   que les parcours dans Chromium ;
// - dossier userData de test créé vide sous le temp du système (préfixe
//   briky-e2e-), passé à Electron par BRIKY_E2E_USER_DATA_DIR
//   (src/main/dossier-test.ts), supprimé à la fin, même en échec, après
//   revérification de son chemin : la SEULE suppression de l'essai.
//
// Étapes communes : scripts/lanceur-e2e-desktop.mjs. Arguments
// supplémentaires transmis à `playwright test`.
import { lancerTestsE2eDesktop } from "./lanceur-e2e-desktop.mjs";

process.exit(lancerTestsE2eDesktop({ electron: true, argsPlaywright: process.argv.slice(2) }));
