// Garde-fou horaire du lanceur des tests d'interface du desktop
// (scripts/test-e2e-desktop-clean.mjs, décision 2 de Jimmy du 2026-12-02).
//
// Le backend de test garde ses tâches planifiées, dont le job
// AlertesJobService (@Cron EVERY_DAY_AT_1AM, apps/backend/src/alertes/
// alertes-job.service.ts) qui génère les échéances de loyer du mois. Lancé
// pendant une suite, il ajouterait une échéance aux baux créés par les
// tests : échec bruyant, mais faux. Le lanceur refuse donc de démarrer de
// 00:55 à 01:10 (01:10:00 exclu), en heure LOCALE du processus — celle du
// backend qu'il lance (sur le poste : heure du poste ; en CI : UTC).
// Aucun changement du backend.

export const DEBUT_FENETRE_JOB_1H = "00:55";
export const FIN_FENETRE_JOB_1H = "01:10";

const DEBUT_MINUTES = 55;
const FIN_MINUTES = 70;

/**
 * Message de refus si `maintenant` (heure locale) tombe dans la fenêtre
 * [00:55, 01:10), sinon null. Fonction pure : l'heure est injectée.
 */
export function refusHoraireE2e(maintenant) {
  const minutes = maintenant.getHours() * 60 + maintenant.getMinutes();
  if (minutes < DEBUT_MINUTES || minutes >= FIN_MINUTES) {
    return null;
  }
  const heure = `${String(maintenant.getHours()).padStart(2, "0")}:${String(maintenant.getMinutes()).padStart(2, "0")}`;
  return (
    `Refus : il est ${heure} (heure locale). Les tests d'interface du desktop ne démarrent pas entre ` +
    `${DEBUT_FENETRE_JOB_1H} et ${FIN_FENETRE_JOB_1H} : le job @Cron de 1 h du backend (génération des ` +
    `échéances de loyer, AlertesJobService) tourne aussi dans le backend de test et ajouterait des ` +
    `échéances aux baux créés par les tests. Relancez après ${FIN_FENETRE_JOB_1H}. Aucune commande lancée.`
  );
}
