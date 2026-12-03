// Garde-fou horaire du lanceur des tests d'interface du desktop
// (scripts/test-e2e-desktop-clean.mjs, décision 2 de Jimmy du 2026-12-02,
// étendu par la décision 1 du 2026-12-03).
//
// Le backend de test garde ses tâches planifiées. Trois jobs @Cron
// quotidiens écrivent dans les données des tests ; lancés pendant une
// suite, ils la feraient échouer (bruyamment, mais à tort) :
// - 1 h, AlertesJobService (apps/backend/src/alertes/alertes-job.service.ts) :
//   génère les échéances de loyer du mois des baux créés par les tests ;
// - 3 h, IndicesIrlJobService (apps/backend/src/indices-irl/indices-irl-job.service.ts) :
//   interroge l'INSEE (bloqué en test, ou une vraie valeur ajoutée si le
//   backend a accès à Internet) et peut changer l'IRL que lit la génération
//   du bail ;
// - 4 h, TachesJobService (apps/backend/src/taches/taches-job.service.ts) :
//   tâches et bilans de régularisation des baux à leur date anniversaire.
// Le lanceur refuse donc de démarrer de 00:55 à 01:10, de 02:55 à 03:10 et
// de 03:55 à 04:10 (borne de fin exclue), en heure LOCALE du processus —
// celle du backend qu'il lance (sur le poste : heure du poste ; en CI : UTC).
// Aucun changement du backend.

export const DEBUT_FENETRE_JOB_1H = "00:55";
export const FIN_FENETRE_JOB_1H = "01:10";

const FENETRES = [
  {
    debut: DEBUT_FENETRE_JOB_1H,
    fin: FIN_FENETRE_JOB_1H,
    heureJob: 1,
    effet:
      "(génération des échéances de loyer, AlertesJobService) tourne aussi dans le backend de test et ajouterait des échéances aux baux créés par les tests"
  },
  {
    debut: "02:55",
    fin: "03:10",
    heureJob: 3,
    effet:
      "(indice de référence des loyers, IndicesIrlJobService) tourne aussi dans le backend de test et pourrait changer l'IRL lu par la génération du bail"
  },
  {
    debut: "03:55",
    fin: "04:10",
    heureJob: 4,
    effet:
      "(tâches et bilans de régularisation, TachesJobService) tourne aussi dans le backend de test et ajouterait des tâches ou des bilans aux baux créés par les tests"
  }
];

function enMinutes(heureMinute) {
  const [heures, minutes] = heureMinute.split(":").map(Number);
  return heures * 60 + minutes;
}

/**
 * Message de refus si `maintenant` (heure locale) tombe dans l'une des
 * fenêtres [début, fin), sinon null. Fonction pure : l'heure est injectée.
 */
export function refusHoraireE2e(maintenant) {
  const minutes = maintenant.getHours() * 60 + maintenant.getMinutes();
  const fenetre = FENETRES.find(({ debut, fin }) => minutes >= enMinutes(debut) && minutes < enMinutes(fin));
  if (!fenetre) {
    return null;
  }
  const heure = `${String(maintenant.getHours()).padStart(2, "0")}:${String(maintenant.getMinutes()).padStart(2, "0")}`;
  return (
    `Refus : il est ${heure} (heure locale). Les tests d'interface du desktop ne démarrent pas entre ` +
    `${fenetre.debut} et ${fenetre.fin} : le job @Cron de ${fenetre.heureJob} h du backend ${fenetre.effet}. ` +
    `Relancez après ${fenetre.fin}. Aucune commande lancée.`
  );
}
