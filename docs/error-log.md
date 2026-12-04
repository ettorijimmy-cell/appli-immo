# Journal d'erreur

Objectif : éviter de retomber deux fois dans le même piège, et donner à
Claude Code une mémoire des problèmes déjà résolus sur ce projet — un bug
similaire dans un module différent se résout souvent de la même façon.

À consigner : tout bug non trivial, toute erreur qui a pris plus de
quelques minutes à diagnostiquer, tout comportement surprenant d'une
librairie (PowerSync, Drizzle, Electron en particulier).
Pas besoin de consigner une simple faute de frappe ou un oubli d'import.

## Format

Copier ce modèle pour chaque entrée, la plus récente en premier.

```
### [AAAA-MM-JJ] Titre court du problème

**Symptôme** : ce qui a été observé (message d'erreur, comportement inattendu)

**Contexte** : module concerné, ce qui était en cours de développement

**Cause** : la cause réelle, une fois identifiée — pas juste le correctif

**Solution** : ce qui a résolu le problème

**Fichiers concernés** : chemins des fichiers modifiés

**À surveiller** : si le problème peut resurgir ailleurs dans le code
```

---

## Entrées

### [2026-12-03] Rapprochement CSV confirmé deux fois par un double-clic

**Symptôme** : dans Finances › Import CSV, un double-clic sur « Confirmer
ce rapprochement » créait deux versements du même montant sur l'échéance,
donc un trop-perçu.

**Contexte** : chantier des tests d'interface du desktop, parcours 11
(import d'un relevé CSV).

**Cause** : le bouton n'était pas désactivé pendant l'envoi, et
`POST /versements` n'a pas de clé d'idempotence : le serveur ne peut pas
reconnaître une seconde requête identique.

**Solution** (`b061529`) : la confirmation est verrouillée **par ligne du
relevé** pendant l'envoi. Un état React désactive le bouton (« Enregistrement… »)
et une référence bloque aussitôt un second appel arrivé avant le nouveau
rendu. Le verrou est libéré au succès comme à l'erreur, pour permettre un
nouvel essai. Une ligne de relevé est un seul mouvement d'argent : tous ses
candidats sont bloqués ensemble. Le même commit affiche le solde restant
d'une échéance partielle sur son candidat.

**Test** : `apps/desktop/e2e/import-csv.spec.ts`, double-clic → un seul
versement, vérifié par l'API. Le test était rouge avec les deux protections
neutralisées ; chacune suffit seule.

**Fichiers concernés** :
`apps/desktop/src/renderer/src/finances/ImportCsvFusionneView.tsx`.

**À surveiller** : la protection est côté écran seulement. La clé
d'idempotence serveur reste au backlog (section « Tests d'interface du
desktop »). Le réimport d'un relevé déjà rapproché est traité à part, par
deux avertissements (`cb9f9e8`, docs/data-dictionary.md, rapprochement CSV).

### [2026-12-03] Versement créé sans auteur (`updated_by` vide)

**Symptôme** : un versement créé (saisie dans Finances, confirmation d'un
rapprochement CSV) avait `updated_by` à NULL ; seule une annulation
ultérieure écrivait un auteur.

**Contexte** : parcours 11 des tests d'interface, constaté par l'API.

**Cause** : `VersementsService.ajouter` n'écrivait pas `updatedBy` à
l'insertion. Les colonnes d'audit n'étaient posées qu'aux modifications.
L'oubli est général à la création : 59 insertions sur 64 dans
apps/backend (relevé du 2026-12-03, voir docs/backlog.md).

**Solution** (`e541124`) : `updated_by` = utilisateur courant
(`RequestContextService`, même source que l'annulation), NULL hors
contexte HTTP. Même transaction, même verrou du bail.

**Test** : intégration (`annulation-versement-rembourse.integration.spec.ts`),
auteur dans la réponse et en base.

**Fichiers concernés** : `apps/backend/src/versements/versements.service.ts`.

**À surveiller** : **les versements créés avant `e541124` gardent un
`updated_by` vide** (aucune reprise, décision du 2026-12-03). Un auteur
vide sur un ancien versement n'est donc pas une anomalie.

### [2026-12-03] Loyer d'un mois à venir jamais recréé après l'annulation ou le recul d'un préavis (défaut B)

**Symptôme** : après l'annulation d'un préavis (ou le recul de sa date de
fin), un mois à venir dont l'échéance de loyer avait été archivée par la
déclaration restait sans loyer, alors qu'il redevenait dû.

**Contexte** : parcours 8 des tests d'interface (préavis).

**Cause** : `planRealignementEcheances` ne créait les mois manquants que
jusqu'au mois courant. Le job mensuel ne générait jamais ce mois : sa
requête d'existence compte aussi les échéances **archivées** du mois.

**Solution** (`e9fb964`, piste (b) et option (b) du 2026-12-03) :
l'annulation et le recul recréent aussi les mois à venir redevenus dus qui
ont une échéance archivée **depuis la déclaration du préavis en cours** et
aucune active. Règle détaillée : docs/data-dictionary.md, `baux`,
réalignement.

**Test** : packages/core (`preavis.test.ts`) ; intégration
(`preavis.integration.spec.ts`, `preavis-reparation.integration.spec.ts`) ;
e2e parcours 8 (`preavis.spec.ts`), mois recréé à l'annulation, vu rouge
sur une casse volontaire.

**Fichiers concernés** : `packages/core/src/baux/preavis.ts`,
`apps/backend/src/baux/preavis.service.ts`,
`apps/desktop/src/renderer/src/lib/textes-preavis.ts`.

**À surveiller** : les préavis déclarés **avant** le correctif sont
exclus, car leurs archivages précèdent leur `declaree_le` de quelques
millisecondes. Les requêtes 14 et 15 du script de contrôle de production
le vérifient (lecture seule) ; elles ont rendu 0 ligne avant le
déploiement du 2026-12-04. Une révision de loyer appliquée après la
recréation ne met pas le mois recréé à jour (backlog).

### [2026-12-03] argon2 0.45.1 : paramètres de l'empreinte dans le mauvais ordre

**Symptôme** : aucun à l'usage. npm marque argon2 0.45.1 « deprecated :
bug in hash encoding ».

**Contexte** : montée de version vérifiée pendant le chantier des tests
d'interface.

**Cause** : argon2 0.45.1, utilisé depuis le premier commit, écrit les
paramètres de l'empreinte dans l'ordre m,p,t au lieu de m,t,p, exigé par
le format PHC. Le sel et le hash sont identiques d'une version à l'autre.
Sources : notes de version node-argon2 0.45.2, PR #562, issue #559.

**Solution** (`1abb8cc`, option (a) du 2026-12-03) : montée à `^0.45.2`.
Aucune réécriture des empreintes existantes. Un essai croisé hors dépôt l'a
montré : 0.45.2 vérifie les empreintes 0.45.1 et inversement, et un
mauvais mot de passe est refusé dans les deux sens. La connexion n'est
donc jamais bloquée, et un retour arrière à 0.45.1 reste sûr.

**Test** : `apps/backend/src/auth/argon2-format.spec.ts`. Une nouvelle
empreinte est en ordre m,t,p ; une empreinte figée au format 0.45.1 est
acceptée par `argon2.verify` et `AuthService.validateUser`, et un mauvais
mot de passe est refusé.

**Fichiers concernés** : `apps/backend/package.json`, `pnpm-lock.yaml`.

**À surveiller** : `needsRehash` ne signale pas l'ancien ordre. Les
empreintes existantes le gardent jusqu'à un nouveau `pnpm seed:user`. Si
un autre outil qu'argon2 pour Node devait un jour lire ces empreintes
(vérificateur PHC strict), il faudrait les réécrire à la connexion
(backlog).

### [2026-12-03] « Impossible de charger l'état des lieux » sur tout bail sans état des lieux (défaut A)

**Symptôme** : la fiche de tout bail sans état des lieux affichait
« Impossible de charger l'état des lieux ». Le mobile avait le même
défaut sur sa page d'état des lieux.

**Contexte** : parcours 10 des tests d'interface (création d'un bail).

**Cause** : `GET /etats-des-lieux?bailId=` renvoie `null` pour un bail
sans état des lieux. NestJS répond alors 200 avec un corps **vide**, et
`authenticatedFetch` appelait `response.json()`, qui lève une
`SyntaxError`. Par ailleurs, l'appartenance du bail n'était contrôlée que
par ricochet : un bail d'une autre organisation sans état des lieux
répondait 200 `null`.

**Solution** (`548c8c8`) : desktop et mobile-web lisent un 200 au corps
vide comme `null`. Côté serveur, `findByBailId` contrôle d'abord le bail :
404 « Bail introuvable », identique pour un bail inexistant ou d'une autre
organisation. Effet de bord voulu : l'abonnement calendrier sans jeton
n'affiche plus d'erreur.

**Test** : tests unitaires de `authenticatedFetch` (desktop et mobile) ;
intégration `etats-des-lieux-scoping.integration.spec.ts` ; e2e
`creation-bail.spec.ts` (« Aucun état des lieux pour ce bail. », aucune
alerte).

**Fichiers concernés** :
`apps/desktop/src/renderer/src/lib/authenticated-fetch.ts`,
`apps/mobile-web/src/lib/authenticated-fetch.ts`,
`apps/backend/src/etats-des-lieux/etats-des-lieux.service.ts`.

**À surveiller** : toute route qui renvoie `null`. Un `bailId` qui n'est
pas un UUID donne encore 500 au lieu de 400 (`ParseUUIDPipe` manquant,
backlog).

### [2026-12-02] Sortie du locataire introuvable à l'écran pour un bail archivé

**Symptôme** : la sortie du locataire d'un bail archivé n'était visible
sur aucun écran. Le lien « Ouvrir » de la carte « Sorties à régulariser »
n'ouvrait que la section préavis. Or la date d'approbation des comptes de
l'immeuble, qui fait courir le délai du solde du dépôt (loi n° 89-462,
art. 22, al. 5), se saisit souvent après l'archivage.

**Contexte** : parcours 5 et 6 des tests d'interface.

**Cause** : `BailActuelTab` ne passe à `BailActuelDetail` qu'un bail en
cours ou résilié. Le backend permet pourtant de modifier une sortie sur un
bail archivé.

**Solution** (`5a9e110`) : `SortieBailCible`, sur le modèle de
`PreavisBailCible`, affiche la section « Sortie du locataire » du bail
ciblé par `?bailId=` quand sa sortie est active. Couvre aussi un bail
résilié remplacé par un nouveau bail.

**Test** : e2e `sortie-archive.spec.ts`. Le bail archivé s'ouvre depuis
la carte, la date d'approbation est saisie, et la date limite du solde
s'affiche à l'écran et par l'API.

**Fichiers concernés** :
`apps/desktop/src/renderer/src/patrimoine/BailTabs.tsx`.

### [2026-12-02] « Dépôt à restituer … : 0,00 € » sur un bail sans dépôt

**Symptôme** : pour un bail sans dépôt de garantie, la section « Sortie
du locataire » affichait une obligation de restitution de 0,00 €.

**Contexte** : parcours 6 des tests d'interface.

**Cause** : la section listait toutes les obligations, alors que la carte
« Sorties à régulariser » filtre déjà les montants nuls
(`obligationsEnAttente`, packages/core).

**Solution** (`641be6d`) : `obligationsAAfficher`
(`lib/textes-sortie-locataire.ts`) masque les montants nuls. Une
obligation déjà réglée reste affichée (« restitué le … »), contrairement à
la carte.

**Test** : tests unitaires (`textes-sortie-locataire.test.ts`) ; e2e
`carte-charges.spec.ts`, bail sans provisions ni dépôt.

**Fichiers concernés** :
`apps/desktop/src/renderer/src/lib/textes-sortie-locataire.ts`,
`apps/desktop/src/renderer/src/patrimoine/SortieLocataireSection.tsx`.

### [2026-12-02] Clé React manquante dans la liste des paiements

**Symptôme** : React émettait « Each child in a list should have a unique
"key" prop » à chaque affichage de la liste de Finances.

**Contexte** : trouvé par la fixture des tests d'interface qui fait
échouer un test sur toute erreur de console.

**Cause** : dans `FinancesListView`, le fragment qui regroupe la ligne
d'un paiement et son panneau de versements n'avait pas de clé ; les clés
étaient posées sur les `<tr>` intérieurs.

**Solution** (`4a4fbcd`) : clé déplacée sur un `Fragment`. Aucun
changement de comportement.

**Test** : tout parcours e2e qui affiche Finances (`encaissement.spec.ts`
notamment) échoue sur une erreur de console (`apps/desktop/e2e/fixtures.ts`).

**Fichiers concernés** :
`apps/desktop/src/renderer/src/finances/FinancesListView.tsx`.

### [2026-11-29] Bail en préavis sans date de fin : le job des échéances le saute chaque mois

**Symptôme** : pour un bail au statut `preavis` dont `baux.date_fin` est
vide (donnée incohérente : écriture à la main, retour arrière), le job
mensuel lève « Bail en préavis sans date de fin. » et passe au bail
suivant : aucune échéance n'est créée pour ce bail, mois après mois, sans
signal dans l'application.

**Contexte** : petites suites, commit 9 (réparation des préavis
incohérents) ; prouvé par un test d'intégration.

**Cause** : le job s'arrête au mois de `baux.date_fin` pour un bail en
préavis ; sans date, il ne peut pas décider et refuse le bail entier.

**Solution** : le bail apparaît sur la carte « Préavis à régulariser »
(`9943769`) ; « Réparer le préavis » (`a09d573`, `271950d`) recrée les mois
sautés (`echeancesSauteesACreer`, packages/core) : départ après la
dernière échéance de loyer non archivée, mois déjà couverts sautés,
plafond de 12 mois (409 au-delà), mois listés dans la confirmation avec
l'avertissement « Elles seront créées impayées : rapprochez les paiements
déjà reçus pour ces mois. ».

**Fichiers concernés** : `packages/core/src/baux/preavis.ts`,
`apps/backend/src/baux/preavis.service.ts`,
`apps/desktop/src/renderer/src/patrimoine/PreavisSection.tsx`.

**À surveiller** : tout chemin qui écrirait `statut = 'preavis'` sans
`date_fin` (seul `PreavisService` le fait, avec la date).

### [2026-11-28] Régularisation des charges : jour frontière compté dans deux bilans

**Symptôme** : deux bilans consécutifs d'un même bail comptaient chacun
les provisions et les dépenses du jour où l'un finit et l'autre commence
(test : 80 € de provisions et 100 € de charges du jour anniversaire,
comptés dans les deux bilans). Cas réel en base de dev : deux bilans
manuels qui se chevauchent d'un jour (un versement, une dépense comptés
deux fois).

**Contexte** : petites suites, commit 7 ; défaut relevé par l'audit du
2026-11-22, prouvé par un test d'intégration avant correction.

**Cause** : bornes incluses des deux côtés (`gte`/`lte`) dans
`calculerBilanPourBail`, alors que la période suivante reprenait LE jour
de fin du bilan précédent (écran Charges et déclenchement automatique,
anniversaire précédent → anniversaire du jour). La phrase « évite … tout
double comptage » du dictionnaire de données était donc fausse.

**Solution** (`7ecbca9`) : période suivante au lendemain de la fin du
dernier bilan (`debutPeriodeRegularisationApres`, packages/core) ;
déclenchement automatique jusqu'à la veille de l'anniversaire ;
déclenchement manuel refusé (409) s'il chevauche un bilan existant ou si
sa fin n'est pas au plus tard la veille (Paris). Les bilans déjà
enregistrés ne sont pas corrigés (requêtes de contrôle passées en
production avant le déploiement).

**Fichiers concernés** : `packages/core/src/charges/periode-regularisation.ts`,
`apps/backend/src/regularisation-charges/regularisation-charges.service.ts`,
`apps/backend/src/taches/taches-job.service.ts`,
`apps/desktop/src/renderer/src/charges/periode-par-defaut.ts`.

**À surveiller** : toute nouvelle période calculée à partir d'un bilan
(régularisation de sortie, `68997d2`, utilise la même fonction).

### [2026-11-08] pg_restore ne trouve pas le dump copié dans le conteneur — Git Bash convertit les chemins commençant par /

**Symptôme** : pendant la bascule de la base de dev de PostgreSQL 16 à 17.11, `docker compose cp` copie bien le dump dans `/tmp/avant_pg17.dump` du conteneur, mais `docker compose exec -T postgres pg_restore … /tmp/avant_pg17.dump` échoue (code de sortie 1) : `pg_restore: error: could not open input file "C:/Users/jimmy/AppData/Local/Temp/avant_pg17.dump": No such file or directory`.

**Contexte** : chantier d'alignement de Postgres sur la production (17), étape de restauration de la procédure de bascule de la base de dev, lancée en Git Bash.

**Cause** : Git Bash (MSYS) convertit en chemin Windows tout argument qui commence par `/` avant de le passer à un exécutable Windows comme `docker.exe`. `/tmp/avant_pg17.dump` est devenu `C:/Users/jimmy/AppData/Local/Temp/avant_pg17.dump`, un chemin qui n'existe pas dans le conteneur. Les commandes `docker run` de la même procédure portaient déjà `MSYS_NO_PATHCONV=1` ; la commande `pg_restore` ne la portait pas.

**Solution** : préfixer par `MSYS_NO_PATHCONV=1` toute commande Docker (`docker run`, `docker exec`, `docker compose exec`, `docker compose cp`) qui passe un chemin du conteneur. Sans conséquence : `pg_restore` n'avait rien écrit (base vérifiée vide, 0 table et 0 type enum), et la reprise avec la variable a réussi (code 0, comptages identiques sur les 56 tables).

**Fichiers concernés** : docs/procedure-montee-version-postgres-dev.md

**À surveiller** : toute future commande ou documentation qui passe un chemin du conteneur à Docker depuis Git Bash. Ce n'est pas un problème sous PowerShell ni sous Linux, mais les commandes de ce projet sont données pour Git Bash.

### [2026-11-01] Port SMTP 465 bloqué en sortie des Serverless Containers Scaleway

**Symptôme** : `GET /diagnostic/smtp` en production : port 465 en échec `ESOCKET` à la connexion, port 587 entièrement fonctionnel (connexion, EHLO, STARTTLS, authentification, `SIZE 35882577`). Tout envoi passant par `smtp.gmail.com:465` ne pouvait pas partir.

**Contexte** : audit de l'étape 5 (remise de l'état des lieux par mail). `SmtpEnvoiService` avait été écrit et testé uniquement avec nodemailer simulé ; IMAP (port 993) fonctionnait, ce qui masquait le problème, et rien ne prouvait qu'un envoi ait jamais réussi en production.

**Cause** : Scaleway interdit le trafic sortant vers les ports 25 et 465 depuis les Serverless Containers, sauf vers son service Transactional Email.

**Solution** : passage sur le port 587 avec STARTTLS obligatoire (`requireTLS`), délais bornés (commit `9279fe3`). Route `GET /diagnostic/smtp` conservée : elle teste les deux ports sans envoyer de mail.

**Fichiers concernés** : `apps/backend/src/messagerie/smtp-envoi.service.ts`, `apps/backend/src/diagnostic/diagnostic-smtp.service.ts`

**À surveiller** : un service sortant ne se valide pas avec un simulateur seul. Avant de dépendre d'un port sortant en production, le vérifier depuis l'hébergement réel. Le diagnostic prouve la connexion, pas la livraison d'un message.

---

### [2026-10-30] Violation de contrainte unique "sans risque" qui casse pourtant toute la suite d'intégration — transaction explicite partagée des tests, pas la logique applicative

**Symptôme** : un test d'intégration nouvellement écrit (chantier PDF étape
4b, rattrapage des documents figés manquants) échouait avec
`PostgresError: current transaction is aborted, commands ignored until
end of transaction block`, une erreur Postgres générique sans point
d'entrée applicatif clair dans la stack. Les logs du conteneur Postgres de
test (`tmp/test-integration-postgres-*.log`) ont révélé la vraie séquence :
un `duplicate key value violates unique constraint
"documents_etat_des_lieux_fige_unique"`, suivi immédiatement par plusieurs
`current transaction is aborted` sur les requêtes suivantes.

**Contexte** : `EtatDesLieuxPdfService.produireDocumentsFigesEnArrierePlan`
(chantier PDF étape 4) attrape déjà le code Postgres `23505` et continue
silencieusement — un design jugé sûr car la violation ne devait être
qu'un filet contre une vraie course concurrente, jamais le chemin normal.
Le nouveau job planifié/relance à la lecture réutilisait cette même
méthode, qui regénère et retente TOUJOURS l'insertion du `.docx`, même
quand il existe déjà (cas normal d'une relance : un seul des deux
documents manque).

**Cause** : en Postgres, une instruction en échec avorte TOUJOURS la
transaction en cours, même si l'exception JS est attrapée et absorbée par
l'application — attraper l'erreur ne restaure pas l'état de la
transaction. En production, chaque requête HTTP a sa propre
transaction/connexion (effectivement autocommit par appel), donc ce
"filet" ne coûte jamais qu'une insertion perdue, sans effet sur le reste
de la requête. Mais `createTransactionalTestHooks` enveloppe tout un
fichier de test dans UNE SEULE transaction Postgres explicite partagée
(`BEGIN ... ROLLBACK` en fin de test) — toute violation réellement
exécutée dans ce cadre avorte cette transaction partagée, et absolument
toute requête suivante dans le même test (voire le test suivant si la
récupération échoue) échoue à son tour, quel que soit le soin apporté à
l'attraper côté application.

**Solution** : ne jamais retenter une insertion déjà satisfaite — vérifier
la présence du document AVANT de le (re)produire, pas seulement après
coup via l'index unique comme filet de course. Nouvelle méthode
`rattraperDocumentsManquantsEnArrierePlan` (vérifie, puis produit
seulement ce qui manque) distincte de `produireDocumentsFigesEnArrierePlan`
(toujours une première tentative, rien n'existe encore à ce stade —
légitime de s'appuyer uniquement sur l'index unique). Le job planifié et
la relance à la lecture utilisent la première ; seule la réponse de
signature utilise la seconde.

**Fichiers concernés** : `apps/backend/src/etat-des-lieux-pdf/etat-des-lieux-pdf.service.ts`,
`apps/backend/src/etat-des-lieux-pdf/etat-des-lieux-pdf-job.service.ts`.

**À surveiller** : tout nouveau code qui s'appuie sur "l'erreur Postgres
est attrapée donc c'est sans risque" à l'intérieur d'un test utilisant
`createTransactionalTestHooks` — le risque réel n'est jamais pour la
donnée (le ROLLBACK final nettoie tout), mais pour la fiabilité du test
lui-même. Vérifier l'existence avant toute tentative d'insertion dont la
violation est un cas attendu et fréquent (relances), pas seulement un cas
de course rare — l'index unique reste le filet pour la course rare, jamais
le mécanisme normal.

### [2026-09-27] Connexion en production systématiquement rejetée ("Identifiants invalides") — cause réelle : 500 masqué, pas un problème d'identifiants

**Symptôme** : l'app installée (build electron-builder) affichait
"Identifiants invalides" à chaque tentative de connexion contre le backend
de production, y compris avec des identifiants confirmés corrects (ligne
`utilisateurs` vérifiée en base, mot de passe réinitialisé et recontrôlé).
Un appel direct `curl` sur `POST /auth/login` révélait la vraie nature du
problème : `500 Internal server error`, jamais un `401` — le message
"Identifiants invalides" affiché par le renderer est générique pour toute
réponse non-2xx (voir `apps/desktop/src/renderer/src/auth/api.ts`), donc
un 500 s'affichait identiquement à un vrai rejet d'identifiants. `GET
/health` répondait normalement (`200`), ce qui a permis d'isoler le
problème à tout endpoint touchant la base — `/health` ne fait aucune
requête Postgres par construction.

**Contexte** : premier déploiement réel du backend sur Scaleway Serverless
Containers (tâche liée à l'hébergement backend), après plusieurs semaines
où seule la base de dev locale avait servi aux tests de connexion. Aucune
requête `/auth/login` n'apparaissait non plus dans les logs applicatifs —
red herring initial, écarté après avoir confirmé que ce backend n'a aucun
middleware de logging d'accès HTTP et que NestJS ne journalise jamais par
défaut une exception "attendue" (4xx) — seulement les 5xx/non gérées.

**Cause** : la restriction des IPs autorisées sur l'instance Postgres de
production (voir entrée du 2026-08-12 ci-dessous, `0.0.0.0/0` → 6 IP
précises : les 5 IP PowerSync Cloud EU + l'IP personnelle du propriétaire
pour l'administration manuelle) avait été posée **avant** le déploiement
du Serverless Container backend. L'IP sortante de ce conteneur n'a donc
jamais figuré dans cette liste. Toute requête touchant la base — dont
`/auth/login` via `UsersService.findByEmail()` — se heurtait au firewall
réseau de l'instance Postgres, levait une exception de connexion non
interceptée, et NestJS renvoyait son 500 générique par défaut. Le code
d'authentification lui-même (`AuthService.validateUser()`, argon2, JWT)
était intact et non concerné — confirmé par reproduction réussie en dev
local (base différente, pas soumise à cette restriction) et par relecture
de l'historique git complet du fichier depuis l'introduction d'
`organisationId` dans le payload JWT.

**Solution** : rattachement de l'instance Postgres de production et du
Serverless Container backend à un Réseau Privé (VPC) Scaleway dédié.
`DATABASE_URL` du conteneur pointe désormais vers l'IP privée de la base
(`172.16.8.2:5432`) plutôt que son IP publique — le trafic applicatif du
backend vers Postgres passe par l'interface privée, hors du champ de la
liste d'IP publiques. Confirmé par bascule `500` → `401` d'un appel
`/auth/login` avec un mot de passe volontairement faux (preuve de
connectivité base sans avoir besoin de tester avec un vrai mot de passe),
puis par une connexion réussie de bout en bout depuis l'app installée.

**Fichiers concernés** : aucun changement de code — configuration
infrastructure uniquement (Réseau Privé Scaleway + variable d'environnement
`DATABASE_URL` du Serverless Container).

**À surveiller** : la liste des 6 IP publiques autorisées sur Postgres
(PowerSync Cloud EU + IP personnelle du propriétaire) reste inchangée et
nécessaire — ces deux usages continuent de passer par l'endpoint public,
indépendamment du Réseau Privé. Si le Serverless Container est un jour
redéployé depuis un autre projet/région Scaleway ou remplacé par un autre
type de compute, vérifier que le nouveau rattachement au Réseau Privé
suit — rien dans le code n'empêcherait la même régression de se reproduire
silencieusement (toujours masquée en 500 générique, jamais un message
clair). Deux limites structurelles ont rendu ce diagnostic plus long que
nécessaire, consignées comme dette technique séparée (voir
docs/backlog.md, section Dette technique) : absence de logging des
requêtes HTTP, et message "Identifiants invalides" générique côté
frontend pour toute erreur non-2xx.

### [2026-09-07] ImportCsvDepensesView proposait les lignes de crédit comme candidates de dépense

**Symptôme** : confirmé par test manuel Electron — dans l'écran d'import
CSV du module Dépenses, une ligne de crédit (encaissement, montant positif
dans le CSV parsé) était affichée avec les mêmes sélecteurs catégorie/
rattachement et le même bouton "Créer cette dépense" actif qu'une ligne de
débit. Un encaissement (remboursement, virement reçu) aurait donc pu être
créé comme une dépense.

**Contexte** : Module Charges et fiscalité, Étape 1 (import CSV dépenses).
Le besoin de filtrer les lignes au signe négatif avait été identifié
explicitement pendant l'audit préalable de cette étape ("il faut filtrer
aux lignes négatives... dans le nouveau flux dépenses, pas dans
`parserReleveCsv`"), mais ce filtrage n'avait en réalité jamais été codé
dans `ImportCsvDepensesView.tsx` — chaque ligne, quel que soit son signe,
recevait le même rendu actionnable.

**Cause** : absence totale de vérification du signe du montant avant
d'afficher les contrôles de création dans la boucle de rendu des lignes
CSV — un oubli d'implémentation malgré l'intention documentée au moment de
l'audit.

**Solution** : ajout de `estMontantNegatif` (packages/core, manipulation
purement textuelle du signe, même famille que `valeurAbsolueMontant`).
`ImportCsvDepensesView` calcule `estDebit = estMontantNegatif(ligne.montant)`
pour chaque ligne : seules les lignes de débit affichent les sélecteurs et
le bouton de création ; les lignes de crédit affichent un message
"Encaissement (crédit) — non applicable à une dépense", jamais masquées
silencieusement (cohérent avec le reste de l'interface, qui montre toujours
toutes les lignes du CSV). Garde-fou supplémentaire dans
`handleConfirmer` : retourne immédiatement si la ligne n'est pas un débit,
même si l'état React permettait par erreur d'atteindre cette fonction.

**Fichiers concernés** :
`packages/core/src/paiements/montant.ts` (+ test),
`apps/desktop/src/renderer/src/depenses/ImportCsvDepensesView.tsx`.

**À surveiller** : toute future vue qui affiche des lignes de CSV brutes
côté dépenses doit répéter ce filtrage — il n'existe pas de composant
partagé qui l'appliquerait automatiquement. Le garde-fou backend
(`CreateDepenseDto` rejette un montant négatif, voir revue
financial-logic-reviewer du 2026-09-07 ci-dessus) empêcherait bien la
création effective si ce filtrage frontend venait à disparaître, mais
laisserait un bouton actif menant systématiquement à une erreur — pas
acceptable comme unique garde-fou, seulement en défense en profondeur.

### [2026-08-27] DELETE de nettoyage scopé par nom plutôt que par ID — bloqué par une contrainte FK, pas par une vérification préalable

**Symptôme** : en nettoyant les données de test créées pour vérifier de
bout en bout les scripts corrigés après la migration bien (dette
différée, seed-test-*.ts), un `DELETE FROM locataires WHERE id IN (...)
OR nom = 'Testeur' AND prenom = 'Loca'` a matché, en plus du locataire
jetable créé pour ce test, un second locataire réel préexistant portant
le même nom/prénom. Postgres a rejeté la suppression de ce second
locataire avec `ERROR: update or delete on table "locataires" violates
foreign key constraint "bail_locataires_locataire_id_locataires_id_fk"`
(il restait référencé par un `bail_locataires` réel), ce qui a fait
échouer et annuler l'intégralité du bloc `DO $$ ... $$` (y compris les
suppressions déjà effectuées plus tôt dans le même bloc — état des lieux,
alertes, etc., toutes rollback atomiquement avec lui).

**Contexte** : vérification de bout en bout des scripts `seed-test-*.ts`
réécrits pour passer par `BienService`/`AppartementsService` (dette
différée de la migration bien, docs/backlog.md) — nettoyage d'une fixture
jetable (`SCI Verif Migration Bien`) après confirmation que chaque script
fonctionnait réellement.

**Cause** : la clause de nettoyage utilisait un critère par attribut
(`nom`/`prenom`) au lieu de se limiter aux IDs exacts effectivement créés
et déjà connus (imprimés par les scripts eux-mêmes). Rien dans ma propre
démarche n'a détecté le problème avant exécution — ni relecture de la
clause `WHERE`, ni dry-run. La suppression a réellement été envoyée à
Postgres ; seule une contrainte de clé étrangère côté base (comportement
par défaut `RESTRICT`, pas de `CASCADE` sur `bail_locataires_locataire_id_
locataires_id_fk`) a empêché la perte de données, et uniquement parce que
ce locataire précis était encore référencé ailleurs au moment exact de la
tentative — une coïncidence favorable, pas un garde-fou fiable.

**Solution** : nouvelle tentative de nettoyage scopée exclusivement sur
les IDs exacts capturés dans la sortie console des scripts (aucune clause
par nom/attribut), exécutée avec succès. Vérification après coup, sur les
28 tables potentiellement concernées, qu'aucune ligne de la fixture
jetable ne subsistait (le rollback atomique du bloc raté avait bien tout
annulé, y compris les suppressions antérieures dans le même bloc — pas de
données orphelines). Règle formalisée dans CLAUDE.md, section "Règles
importantes" : tout DELETE de nettoyage scopé exclusivement par ID exact,
jamais par attribut, jamais en bloc transactionnel unique sans relecture
préalable de la clause WHERE.

**Fichiers concernés** : aucun fichier de code (incident opérationnel lors
d'une vérification manuelle, pas un bug de code) — voir CLAUDE.md pour la
règle qui en découle.

**À surveiller** : toute future session de nettoyage de données de test
locales, en particulier quand les valeurs de test (noms, emails, marqueurs
littéraux) sont réutilisées d'un script à l'autre ou d'une session à
l'autre — le risque de collision par attribut existe précisément parce
que ces valeurs sont volontairement stables et répétées.

### [2026-08-11] Le préfixe SCW_ est réservé par Scaleway — inutilisable pour des secrets applicatifs

**Symptôme** : le formulaire de création de secret Serverless Containers,
dans la console Scaleway, refuse toute variable dont le nom commence par
`SCW_` avec le message "SCW_* is a prefix reserved by Scaleway", repéré
avant toute saisie grâce à la vérification préalable demandée par
l'utilisateur (voir consigne standing : confirmer chaque étape de
configuration de production avant d'agir).

**Contexte** : hébergement backend (étape 5, déploiement Serverless
Containers) — les trois secrets pilotant le backend Object Storage du
Module 4 avaient été nommés `SCW_ACCESS_KEY`/`SCW_SECRET_KEY`/
`SCW_BUCKET_NAME`, par cohérence avec `DATABASE_URL` (bascule dev/prod).

**Cause** : Scaleway réserve tout le préfixe `SCW_` à sa propre
configuration produit (ex. validation de token) sur Serverless Containers
— confirmé à la fois par le message du formulaire et par la documentation
Scaleway (recherche web, pas de mémoire). Ce n'est pas limité aux
variables auto-injectées comme `SCW_REGION` : toute variable utilisateur
du même préfixe est rejetée à la création.

**Solution** : renommage des trois variables, dans le code et partout où
elles sont documentées, sans préfixe `SCW_` :
`OBJECT_STORAGE_ACCESS_KEY`/`OBJECT_STORAGE_SECRET_KEY`/
`OBJECT_STORAGE_BUCKET_NAME`. Les valeurs elles-mêmes restent les
identifiants Scaleway (Access Key/Secret Key) — seul le nom de la
variable d'environnement change.

**Fichiers concernés** : `apps/backend/src/documents/storage/
document-storage.service.ts`, `.env.example`, `docs/data-dictionary.md`,
`docs/integrations.md`, cette entrée et l'entrée du 2026-08-11 sur
`turbo.json`/`globalEnv` (exemple de joker mis à jour).

**À surveiller** : toute future variable d'environnement liée à
Scaleway (ex. si un jour une clé API Scaleway distincte est introduite)
doit être nommée sans le préfixe `SCW_`, quel que soit le produit
Scaleway concerné (pas seulement Serverless Containers — la réservation
est documentée au niveau plateforme).

### [2026-08-11] La vraie cause racine : Turborepo ne transmettait pas DATABASE_URL à test:integration

**Résout définitivement les trois entrées précédentes du 2026-08-11 et
celle du 2026-08-10.** `begin()` qui bloquait et `afterEach` qui masquait
l'erreur (voir entrée suivante) étaient de vrais bugs, corrigés à juste
titre — mais ni l'un ni l'autre n'était LA cause du premier échec CI.
Celle-ci ne pouvait être trouvée qu'en reproduisant *exactement* la
commande que `ci.yml` exécute (`pnpm test:integration` depuis la racine
du dépôt, donc via `turbo run test:integration`) — jamais fait avant
cette entrée : toutes les tentatives précédentes lançaient `vitest`
directement ou depuis `apps/backend`, contournant Turborepo.

**Symptôme réel, confirmé par reproduction locale exacte** :
`DATABASE_URL='postgres://bogus@127.0.0.1:1/x' pnpm test:integration`
(depuis la racine) fait passer les 139 tests — la valeur bogus n'est
**jamais lue**. Turborepo, sans déclaration explicite dans `turbo.json`,
ne transmet pas une variable d'environnement arbitraire au processus
enfant qu'il lance pour `test:integration` : `process.env.DATABASE_URL`
vaut `undefined` côté vitest, et `packages/db/src/client.ts` retombe
silencieusement sur `DEFAULT_DEV_DATABASE_URL` (port 5433). En CI, rien
n'écoute sur ce port (le service Postgres de `ci.yml` est sur 5432) —
d'où `ECONNREFUSED 127.0.0.1:5433`. **Jamais reproduit dans les
nombreuses tentatives précédentes de cette investigation** parce que le
vrai Postgres de dev tournait réellement sur le port 5433 pendant toute
la session : le repli silencieux se connectait "par accident" à une vraie
base (la mauvaise, mais joignable), masquant totalement le problème.
`db:migrate` et `pnpm seed:inventaire-meuble` (lancés en `pnpm` direct,
jamais via `turbo run`) recevaient `DATABASE_URL` normalement — d'où leur
succès systématique en CI, qui a longtemps détourné le diagnostic vers
autre chose que Turborepo.

**Effet de bord découvert pendant la reproduction** : avec une URL
réellement injoignable (au lieu d'un simple repli vers un port fermé),
le processus worker Vitest (Tinypool) plante entièrement — `Unhandled
'error' event` sur le socket bas niveau du client `postgres`, hors de
portée d'un `try/catch` applicatif — plutôt que de faire échouer les
tests un par un proprement. Ceci explique le dernier run CI en échec
observé après les deux correctifs précédents : aucune annotation
individuelle par test, seulement "Process completed with exit code 1"
— le worker entier s'est arrêté avant que Vitest ne puisse générer son
rapport normal. Ce plantage ne se produit qu'en cas d'échec de connexion
réel ; une fois `DATABASE_URL` correctement transmise vers un Postgres
réellement joignable (le cas normal en CI une fois ce correctif posé),
il ne se déclenche pas.

**Solution** : `globalEnv: ["DATABASE_URL"]` ajouté à `turbo.json`.
Vérifié par reproduction exacte de la commande CI (`pnpm test:integration`
depuis la racine) : une URL bogue explicite provoque désormais une vraie
erreur de connexion (au lieu d'un repli silencieux réussi), et une URL
valide vers une base fraîchement créée et nommée distinctement (jamais
utilisée ailleurs dans cette session, pour exclure toute coïncidence)
fait passer les 139 tests.

**Fichiers concernés** : `turbo.json`.

**À surveiller — confirmé, pas une supposition (2026-08-11, après coup)** :
`npx turbo run test --filter=backend --dry=json` affiche
`"envMode": "strict"` (mode par défaut de cette version de Turborepo,
jamais surchargé dans `turbo.json`) et, pour chaque tâche,
`"specified": { "env": ["DATABASE_URL"], "passThroughEnv": null }` — donc
**aucun mécanisme automatique** ne transmet une variable non déclarée,
seule `DATABASE_URL` est laissée passer aujourd'hui. Concrètement : le
jour où un module ajoute de vrais tests d'intégration contre le bucket
Object Storage réel en CI (`OBJECT_STORAGE_ACCESS_KEY`/
`OBJECT_STORAGE_SECRET_KEY`/`OBJECT_STORAGE_BUCKET_NAME`, ou toute autre
variable future dont dépend un `run:` de `ci.yml` délégué à `turbo run` —
pas seulement `test:integration`, `build`/`test`/`dev` y sont tout aussi
exposés), il faudra l'ajouter
explicitement à `globalEnv` dans `turbo.json` (ou au tableau `env` de la
tâche concernée si elle ne doit pas être globale) — sinon exactement le
même repli silencieux vers une valeur de dev locale se reproduira, avec
le même effet masquant en local tant qu'un service du même nom écoute
par coïncidence sur le port/l'identifiant par défaut. Turborepo accepte
un joker en suffixe (`"OBJECT_STORAGE_*"`) si plusieurs variables du même
préfixe doivent être ajoutées d'un coup — pas de correspondance partielle
ailleurs qu'en fin de chaîne.

### [2026-08-11] Vraie cause trouvée : begin() bloquait pour toujours en cas d'échec de connexion (transactional-test.ts)

**Résout l'entrée précédente ([2026-08-10]) — le diagnostic initial était
faux : ce n'était pas isolé à `alertes.integration.spec.ts`.** Deux
mauvaises pistes (hook timeout, contention inter-fichiers) ont été
essayées et réfutées par des runs CI réels avant celle-ci — voir le
tableau ci-dessous. Le fichier `.integration.spec.ts` sur lequel portait
le diagnostic ne comptait que pour 10 des ~50 annotations affichées par
l'API GitHub Checks (limite de pagination jamais vérifiée à l'époque) ;
**les 12 fichiers, 139 tests, échouaient en réalité tous identiquement**,
confirmé par le log brut complet téléchargé (pas l'API).

**Symptôme réel** : `TypeError: Cannot read properties of undefined
(reading 'close')` sur `await moduleRef.close();` dans `afterEach`,
répété à l'identique dans les 12 fichiers `*.integration.spec.ts`, sans
exception.

**Cause réelle, dans le helper partagé
`apps/backend/src/test-utils/transactional-test.ts`** : `begin()` retourne
une promesse (`ready`) qui n'est résolue que depuis l'INTÉRIEUR du
callback passé à `rootDb.transaction(callback)`, via `markReady(tx)`. Si
`rootDb.transaction(...)` échoue à établir la transaction AVANT même
d'invoquer ce callback (ex. connexion Postgres impossible), le rejet part
sur une chaîne de promesses complètement différente
(`transactionSettled`, alimentée par le `.catch()` du `.transaction(...)`)
que personne n'attend à ce moment-là — `rollback()` ne l'attend que plus
tard, dans `afterEach`, qui n'est jamais atteint puisque `beforeEach` est
toujours bloqué sur `await begin()`. Résultat : `ready` ne se résout
**ni ne rejette jamais** — `beforeEach` bloque indéfiniment sur
`db = await begin();`, sans même atteindre la ligne qui construit
`moduleRef`. D'où le symptôme : `moduleRef` reste à `undefined` pour
toujours, dans les 12 fichiers, puisqu'ils utilisent tous le même helper.
Jamais reproduit en local car ma connexion Postgres locale n'a jamais
échoué à s'établir dans aucune tentative — le chemin de blocage n'a donc
jamais été emprunté chez moi, quelle que soit la charge/le CPU simulés.

**Pourquoi les deux pistes précédentes ont semblé produire un effet sans
rien régler** : `hookTimeout: 30000` a retardé l'échec (Vitest finissait
par abandonner le hook bloqué après 30 s au lieu de 10 s) sans jamais le
corriger — c'est la fuite de promesse elle-même, pas le délai, qui était
en cause. La sérialisation (`singleThread`) n'avait aucune raison d'avoir
un effet, puisque le blocage ne dépend d'aucune concurrence entre
fichiers — chaque fichier bloque pour la même raison, seul, l'un après
l'autre.

**Solution** : `begin()` capture désormais aussi la fonction `reject` de
`ready` (`markFailed`). Si `rootDb.transaction(...)` rejette pour une
raison autre que le `RollbackSignal` interne, `begin()` rejette
immédiatement avec la vraie erreur au lieu de bloquer. Sans effet si
`ready` est déjà résolue (un `reject()` après un `resolve()` est un
no-op standard des Promise JS). Testé par reproduction exacte du
scénario (un faux `rootDb.transaction` qui rejette avant d'appeler son
callback) dans `apps/backend/src/test-utils/transactional-test.spec.ts` —
confirme que `begin()` rejette avec la vraie erreur au lieu de bloquer,
et que `rollback()` (appelé depuis `afterEach` même quand `beforeEach` a
déjà jeté) l'expose une seconde fois proprement, sans rejet non
intercepté.

**Ce qui reste à découvrir** : ce correctif fait remonter la vraie erreur
au lieu de la masquer par un blocage — il ne dit pas *pourquoi*
`rootDb.transaction(...)` échouait à se connecter sur le runner GitHub
Actions. La prochaine exécution CI en échec (s'il y en a une) affichera
désormais le vrai message d'erreur Postgres/réseau directement dans les
annotations, sans qu'il faille retourner chercher dans un log brut.

**Fichiers concernés** :
`apps/backend/src/test-utils/transactional-test.ts`,
`apps/backend/src/test-utils/transactional-test.spec.ts` (nouveau).

**À surveiller** : tout futur helper de test qui résout une promesse
depuis l'intérieur d'un callback asynchrone (pattern "défère la
résolution à un événement interne") doit systématiquement aussi câbler le
chemin d'échec vers la même promesse — sinon le même type de blocage
silencieux, indiscernable d'un vrai timeout ou d'une erreur applicative,
peut resurgir ailleurs.

| Piste | Testée comment | Résultat |
|---|---|---|
| Hook Vitest trop court | `hookTimeout: 30000`, run CI réel observé | Retardait l'échec de ~24 min, ne le corrigeait pas |
| Contention inter-fichiers | Suite sérialisée, run CI réel observé | Aucun effet — même échec en isolation totale |
| **`begin()` ne propage pas l'échec de connexion** | Bug lu directement dans le code, test unitaire dédié qui reproduit le scénario exact | **Cause confirmée et corrigée** |

### [2026-08-10] CI jamais poussé sur GitHub — deux écarts local/CI découverts au premier vrai run

**Symptôme** : deux bugs distincts, jamais détectés jusqu'ici :
1. `apps/backend/src/documents/storage/document-storage.service.ts`
   (service de stockage local des documents, utilisé depuis le Module 4)
   n'avait jamais été commité — code réellement en usage, invisible à git.
2. Sur un Postgres fraîchement migré (sans base de dev déjà seedée), 3
   tests d'intégration échouent : `getCatalogueInventaire()` attend 88
   lignes et en trouve 0, `submitInventaire()` échoue à la même cause, et
   la génération du docx état des lieux ne trouve pas "ÉLECTRO-MÉNAGER"
   dans le texte produit (conséquence en cascade du catalogue vide).

**Contexte** : 70 commits locaux accumulés sur plusieurs semaines de
développement (tous les modules du MVP), jamais poussés vers
`origin/main` — resté au tout premier commit du dépôt
(`chore: ajout du .gitignore`). Le pipeline CI (`.github/workflows/ci.yml`,
déclenché `on: push`/`pull_request`) n'avait donc *jamais tourné pour de
vrai* sur ce projet, malgré des dizaines d'entrées de backlog/tâches
mentionnant "pipeline complet" — ce "pipeline complet" n'a toujours
désigné que les commandes `pnpm lint`/`typecheck`/`test`/`test:integration`
exécutées localement, jamais une exécution GitHub Actions réelle.

**Cause (bug 1)** : `.gitignore` contenait un motif non ancré `storage/`,
destiné à exclure `apps/backend/storage/` (blobs de documents chiffrés,
données réelles) mais qui excluait en réalité TOUT dossier nommé
`storage/` dans le dépôt, y compris `apps/backend/src/documents/storage/`
(code source). Le fichier existait et tournait localement (le système de
fichiers ne se soucie pas de ce que git suit), donc jamais repéré — un
`git clone` frais (ce que fait tout runner CI) ne l'aurait jamais eu, et
`documents.service.ts` aurait échoué au typecheck immédiatement.

**Cause (bug 2)** : `elements_inventaire_meuble` (catalogue de 88 éléments
d'inventaire meublé) n'est peuplée que par le script
`pnpm seed:inventaire-meuble`, jamais appelé automatiquement — ni par les
migrations Drizzle, ni par `ci.yml`. En local, la base de dev
(`appli_immo_dev`, port 5433) avait été seedée une fois manuellement des
semaines plus tôt et n'a plus jamais été recréée depuis, masquant
totalement la dépendance. Un Postgres neuf (le service éphémère de CI, ou
n'importe quel nouvel environnement) migre les tables mais ne les peuple
jamais de données de référence.

**Solution** :
1. `.gitignore` : motif ancré `/apps/backend/storage/` au lieu de
   `storage/` (commit séparé, avant tout autre changement).
   `document-storage.service.ts` récupéré dans un commit dédié, contenu
   identique à celui réellement en usage.
2. `.github/workflows/ci.yml` : nouvelle étape `pnpm seed:inventaire-meuble`
   entre les migrations et `pnpm test:integration`.
3. Les deux correctifs vérifiés par reproduction réelle : conteneur
   Postgres jetable (`docker run postgres:16`, base neuve), migrations
   appliquées, `test:integration` lancé — échec reproduit à l'identique de
   ce que CI a montré, puis confirmé résolu après le seed, avant de
   pousser le correctif.

**Fichiers concernés** : `.gitignore`,
`apps/backend/src/documents/storage/document-storage.service.ts`,
`.github/workflows/ci.yml`.

**À surveiller** : ce projet a maintenant un vrai historique de CI passé
au vert — ne plus jamais accumuler des dizaines de commits locaux sans
pousser. Pour toute nouvelle table de référence/catalogue seedée
manuellement en local (sur le modèle d'`elements_inventaire_meuble`),
vérifier explicitement qu'un test d'intégration qui en dépend échoue bien
sur un Postgres neuf, jamais seulement sur la base de dev locale
persistante — sinon le même piège se reproduira silencieusement à chaque
nouvelle table de ce genre.

### [2026-07-29] Navigation sidebar bloquée depuis une fiche profonde (Patrimoine, Locataires)

**Symptôme** : depuis une fiche imbriquée (SCI → Immeuble → Appartement, ou
fiche Locataire), cliquer sur une autre entrée de la sidebar (ex. Tableau
de bord) ne déclenchait aucune navigation. Il fallait remonter
manuellement la hiérarchie jusqu'au niveau liste avant qu'un changement de
section fonctionne à nouveau. Confirmé systémique : touchait tout écran
avec un état de navigation en profondeur (pas seulement Patrimoine).

**Contexte** : Module 7, finalisation du fil d'Ariane
(`breadcrumb-context.tsx`) sur les fiches `SciDetailView`,
`ImmeubleDetailView`, `AppartementDetailView`, `LocataireDetailView`.

**Cause** : boucle de rendu infinie dans `useBreadcrumbSegments`. Son effet
dépendait de `ctx` (l'objet de contexte entier), que `BreadcrumbProvider`
recrée (`useMemo`) à chaque changement de `segments`. Séquence : l'effet
appelle `setSegments(segments)` → nouvel objet `ctx` → la fiche se re-rend
avec ce nouveau `ctx` → dépendance d'effet changée → nettoyage
(`setSegments([])`) → nouvel objet `ctx` → effet redéclenché →
`setSegments(segments)` → … Boucle continue tant qu'une fiche appelant ce
hook restait montée, saturant le thread JS au point de rendre les clics
(y compris sidebar) pratiquement impossibles à faire aboutir. La boucle ne
s'arrêtait que quand le composant se démontait — donc uniquement en
remontant jusqu'au niveau liste, seul niveau qui n'appelle pas ce hook.

**Solution** : dépendre de `ctx?.setSegments` (identité stable, issue de
`useState`) plutôt que de `ctx` lui-même dans le tableau de dépendances de
l'effet.

**Fichiers concernés** :
`apps/desktop/src/renderer/src/layout/breadcrumb-context.tsx`

**À surveiller** : tout futur hook consommant `BreadcrumbContext` (ou tout
autre contexte dont la valeur est recréée via `useMemo` sur un état qu'un
effet consommateur modifie lui-même) doit dépendre des fonctions stables
extraites du contexte, jamais de l'objet de contexte entier.

### [2026-07-27] Confirmation d'un rapprochement CSV échouait en 400 (virgule décimale)

**Symptôme** : cliquer sur "Confirmer ce rapprochement" (import CSV,
Finances) échouait systématiquement avec `ApiError: Requête échouée (400)`
— aucun détail affiché dans l'app.

**Contexte** : Module 5 (Finances), écran de rapprochement bancaire, test
manuel réel avec un fichier CSV au format bancaire français (virgule
décimale, ex. `850,00`).

**Cause** : `EnregistrerPaiementDto.montantPaye` portait `@IsNumberString()`
sans option de locale — `validator.isNumeric` n'accepte par défaut que le
point comme séparateur décimal, jamais la virgule (vérifié empiriquement :
`isNumeric("850,00")` → `false`, `isNumeric("850,00", {locale:"fr-FR"})` →
`true`). `RapprochementCsvView.tsx` transmettait le montant de la ligne CSV
tel quel, sans normalisation — le format français bancaire que le parseur
CSV est censé absorber n'était en réalité jamais converti sur le chemin
`montantPaye`. Effet de bord découvert au passage : `authenticated-fetch.ts`
(`extraireMessageErreur`) ne gérait que `message` en tant que chaîne, alors
que NestJS renvoie un tableau de chaînes par défaut sur un rejet de
`ValidationPipe` — d'où l'absence totale de détail dans l'app.

**Solution** : extraire la normalisation virgule/point/espaces déjà
présente dans `montantEnCentimes` en une fonction exportée
`normaliserMontant` (`packages/core`), seule définition de "comment
interpréter un montant en euros" dans tout le code. Appelée aux deux
endroits où un montant entre dans le système : `RapprochementCsvView.tsx`
avant l'appel à `enregistrerPaiement`, et un `@Transform` (class-transformer)
sur les 3 DTO paiements (`create`/`update`/`enregistrer`), exécuté avant
`@IsNumberString()`. `apps/desktop` dépend désormais de `packages/core`
(`workspace:*`) — première consommation directe du package par le
renderer, jusqu'ici uniquement utilisé par `apps/backend`.

**Fichiers concernés** : `packages/core/src/paiements/montant.ts`,
`apps/backend/src/paiements/dto/{create,update,enregistrer}-paiement.dto.ts`,
`apps/desktop/src/renderer/src/finances/RapprochementCsvView.tsx`,
`apps/desktop/package.json`.

**À surveiller** : tout futur champ montant (Charges, Travaux...) doit
passer par `normaliserMontant` des deux côtés (DTO + tout appelant
frontend qui construit lui-même la valeur, pas juste un champ de
formulaire HTML `type="number"` qui produit toujours un point). Par
ailleurs, `authenticated-fetch.ts` ne remonte toujours pas un `message`
sous forme de tableau (cas `ValidationPipe`) — un futur bug de validation
DTO redonnera le même symptôme trompeur ("Requête échouée (4xx)" sans
détail) tant que ce n'est pas corrigé séparément.

### [2026-07-26] CSP bloquait le login Electron ("Identifiants invalides" trompeur)

**Symptôme** : le login échouait systématiquement avec "Identifiants
invalides", laissant croire à un problème de mot de passe/Argon2. La
vraie cause, visible uniquement dans les DevTools du renderer : "Fetch
API cannot load http://localhost:3000/auth/login. Refused to connect
because it violates the document's Content Security Policy."

**Contexte** : écran de connexion Electron (Module 0), premier essai de
connexion réel après mise en place du Postgres de dev persistant.

**Cause** : la CSP (`default-src 'self'; script-src 'self'`) n'avait pas
de `connect-src` explicite ; `default-src 'self'` s'appliquait donc en
repli et bloquait tout fetch vers une origine différente de celle du
document (le backend sur `localhost:3000`).

**Solution** : ajouter `connect-src 'self' <origine backend>` à la CSP,
paramétré via `VITE_API_URL` (même variable que
`lib/api-config.ts`) plutôt que codé en dur. CSP différenciée dev/prod
(`electron.vite.config.ts`) car le client HMR de Vite a en plus besoin de
`style-src 'unsafe-inline'` en dev uniquement (jamais présent en
production).

Correctif appliqué en deux temps : un premier correctif (regex sur la
balise `<meta>` dans `transformIndexHtml`) a lui-même échoué
silencieusement à cause d'une mise en forme multi-ligne de la balise
source, avant d'être remplacé par un placeholder littéral (`__CSP__`)
recherché par simple correspondance de chaîne, avec échec bruyant du
build si le placeholder est absent.

**Fichiers concernés** : `apps/desktop/src/renderer/index.html`,
`apps/desktop/electron.vite.config.ts`, `.env.example`.

**À surveiller** : tout futur module ajoutant un nouvel appel réseau
depuis le renderer (pas seulement vers le backend — tout `fetch`/XHR/
WebSocket) devra vérifier que l'origine appelée est bien whitelistée
dans `connect-src`, sous peine du même symptôme trompeur. Si un jour une
nouvelle origine backend doit être autorisée (ex. Scaleway en
production), il suffit de renseigner `VITE_API_URL` — ne jamais coder
une origine en dur dans la CSP. Plus généralement : un échec applicatif
côté renderer (ici "Identifiants invalides") peut être un faux symptôme
qui cache un blocage réseau, jamais un vrai problème d'authentification
— vérifier la console DevTools du renderer avant de suspecter la logique
métier (ici Argon2/le hash).

### [2026-07-25] Guard JWT injectable dans un module mais pas dans un autre

**Symptôme** : `UnknownDependenciesException` au démarrage (ou à la
construction du TestingModule) — `Nest can't resolve dependencies of the
JwtAuthGuard (?). Please make sure that the argument JwtService at index
[0] is available in the XyzModule module.` Le message cible un module
précis (ex. `ComptesBancairesSciModule`) qui n'importe même pas
explicitement `AuthModule` ; un autre module utilisant exactement le même
`@UseGuards(JwtAuthGuard)` (ex. `ScisModule`) démarre sans problème.

**Contexte** : Module 1 (SCI), ajout de `ScisController` et
`ComptesBancairesSciController`, tous deux protégés par
`@UseGuards(JwtAuthGuard)`. Reproduit à la fois dans le TestingModule
(`scis.integration.spec.ts`) et dans le vrai serveur démarré via
`NestFactory.create(AppModule)` — ce n'est donc pas un artefact du
harnais de test.

**Cause** : `AuthModule` exportait `JwtAuthGuard` mais pas `JwtService`
(ni le `JwtModule` qui le fournit). Exporter une classe n'exporte pas
transitivement ses propres dépendances internes. Quand Nest a besoin de
(re)construire une instance de `JwtAuthGuard` pour un module consommateur,
il lui faut aussi que `JwtService` soit résolvable depuis ce module —
sinon la construction échoue, et l'échec est attribué au module
consommateur (pas à `AuthModule`), ce qui égare le diagnostic. Passer
`AuthModule` en `@Global()` seul n'a pas suffi : `@Global()` ne rend
disponibles que les exports du module marqué global, pas ceux de ses
propres imports non ré-exportés.

**Solution** : capturer l'instance de `JwtModule.registerAsync(...)` dans
une variable et l'ajouter à la fois à `imports` et à `exports` d'
`AuthModule` (en plus de `JwtAuthGuard`), pour que `JwtService` soit
transitivement disponible partout où `AuthModule` est accessible.
Combiné à `@Global()` sur `AuthModule`, tout futur module protégé par
`@UseGuards(JwtAuthGuard)` fonctionne sans rien importer explicitement.

**Fichiers concernés** : `apps/backend/src/auth/auth.module.ts`.

**À surveiller** : si un jour un guard/intercepteur/pipe exporté d'un
module a lui-même des dépendances non triviales, vérifier que TOUTES ses
dépendances (pas seulement la classe elle-même) sont exportées par le
module d'origine — sinon le même symptôme resurgira, avec un message
d'erreur qui pointe vers le mauvais module (le consommateur, pas
l'origine du problème). Toujours vérifier contre le vrai serveur démarré
en plus du TestingModule avant de conclure qu'un correctif fonctionne.

### [2026-07-24] Injection de dépendances NestJS cassée sous Vitest

**Symptôme** : dans un test utilisant `Test.createTestingModule(...)` (NestJS
Testing), un service injecté par type implicite dans un constructeur
(`constructor(private readonly usersService: UsersService)`, sans
`@Inject()` explicite) est `undefined` à l'exécution — erreur
`TypeError: Cannot read properties of undefined (reading '...')` sur le
premier appel à une méthode de ce service.

**Contexte** : premier test d'intégration réel (`auth.integration.spec.ts`,
Module 0) construisant un `AuthService` via un vrai `TestingModule`
NestJS plutôt qu'en l'instanciant à la main.

**Cause** : Vitest transforme le TypeScript via esbuild (transform Vite),
qui n'émet pas `emitDecoratorMetadata`. NestJS s'appuie sur les métadonnées
`design:paramtypes` (émises par `tsc` avec `emitDecoratorMetadata: true`)
pour résoudre les types de paramètres de constructeur non annotés par
`@Inject()`. Sans ces métadonnées, le conteneur DI ne sait pas quoi
injecter. Les tests unitaires classiques (instanciation manuelle
`new AuthService(usersService, jwtService)`) ne sont pas affectés, seuls
les tests passant par le conteneur DI de NestJS le sont.

**Solution** : ajouter `unplugin-swc` + `@swc/core` comme plugin Vite dans
la config Vitest du package concerné, à la racine du package (pas dans un
sous-dossier de module) pour que ça s'applique automatiquement à tout
futur module. `unplugin-swc` lit `experimentalDecorators` /
`emitDecoratorMetadata` depuis le `tsconfig.json` du package et les
respecte, contrairement à esbuild.

**Fichiers concernés** : `apps/backend/vitest.config.ts`,
`apps/backend/vitest.integration.config.ts`, `apps/backend/package.json`
(devDependencies `unplugin-swc`, `@swc/core`), `pnpm-workspace.yaml`
(`allowBuilds.'@swc/core'`).

**À surveiller** : ce n'est pas un problème propre au module auth — c'est
un problème de configuration Vitest au niveau du package apps/backend tout
entier. N'importe quel futur module NestJS testé via
`Test.createTestingModule` (ex. finances, documents, alertes...) aurait le
même symptôme si la config Vitest utilisée ne chargeait pas ce plugin. Le
correctif est déjà au bon niveau (vitest.config.ts et
vitest.integration.config.ts à la racine d'apps/backend, pas dans
src/auth/), donc aucune action requise à la création d'un nouveau module —
mais si quelqu'un crée un jour une config Vitest supplémentaire (par
module, par exemple) sans repartir de celles-ci, le bug resurgira
silencieusement.
