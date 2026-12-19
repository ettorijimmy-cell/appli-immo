# Backlog — MVP

Découpage du périmètre MVP en modules ordonnés par dépendances. Chaque
module doit respecter la Definition of Done générale (docs/app-spec.md et
CLAUDE.md) : TypeScript strict, tests packages/core pour toute règle
métier, docs/data-dictionary.md à jour si le schéma change.

Taille estimée indicative : S (quelques jours) / M (environ une semaine) /
L (une à deux semaines) — sert de base à la Phase 11 (Roadmap).

Graphe de dépendances : 0 → 1 → 2 → 3 → {4, 5} → 6 → 7 → 8

---

## Module 0 — Fondations techniques
**Taille : L — bloque tous les autres modules, à ne pas sous-estimer**

- Initialisation monorepo (pnpm workspaces + Turborepo)
- Provisionnement Scaleway : instance Postgres, bucket Object Storage,
  activation explicite de la réplication logique
- Schéma Drizzle initial : `organisations`, `organisation_sci`,
  `utilisateurs`, `journal_audit`
- Première migration
- Configuration PowerSync (Sync Streams de base) branchée sur Postgres —
  Sync Rules, mentionné à l'origine, est désormais qualifié de legacy par
  PowerSync ; Sync Streams est le mécanisme recommandé pour tout nouveau
  projet (voir docs/integrations.md)
- Squelette backend NestJS + module d'authentification (JWT + Argon2)
- Squelette Electron : fenêtre principale, `contextIsolation: true`,
  `nodeIntegration: false`, aucun contenu web distant
- Connexion Electron ↔ PowerSync (base locale SQLite chiffrée)
- Shell de navigation : sidebar à 6 entrées, fil d'Ariane, layout général
  (sans contenu métier)
- Écran de connexion
- Pipeline CI (lint/test/build)

**Critère de complétion** : un utilisateur peut se connecter, l'application
se lance hors ligne avec une base locale vide, la synchronisation avec le
cloud fonctionne dans les deux sens sur une table de test.

---

## Module 1 — SCI
**Taille : S**

- CRUD SCI (créer / modifier / archiver), champ `regime_fiscal` (IS/IR)
  explicite, jamais présupposé
- CRUD comptes bancaires SCI, avec chiffrement applicatif IBAN/BIC
- Rattachement automatique `organisation_sci` (role `proprietaire`) à la
  création d'une SCI
- Écran liste des SCI + fiche SCI

**Critère de complétion** : créer une SCI, lui associer un compte bancaire,
vérifier que l'IBAN n'apparaît jamais en clair en base.

**Écart connu — corrigé.** L'endpoint "modifier" du CRUD SCI listé
ci-dessus n'avait jamais été implémenté — seuls create / findAll /
findById / archiver existaient (`apps/backend/src/scis`). Identifié lors
du Module 2, qui avait implémenté le CRUD complet (dont "modifier") pour
Immeubles/Appartements/Équipements. Corrigé après coup (hors chronologie
des modules) : `PATCH /scis/:id` (`UpdateSciDto`, même pattern que
`UpdateImmeubleDto`) + bouton "Modifier" sur `SciDetailView.tsx`, testé
par un test d'intégration Postgres réel
(`scis.integration.spec.ts`). Le Module 1 est désormais fidèle à sa propre
définition.

---

## Module 2 — Patrimoine
**Taille : M**

- CRUD Immeubles (rattachés à une SCI)
- CRUD Appartements (rattachés à un immeuble), statut
  `vacant / loue / travaux / archive`
- CRUD Équipements (rattachés à un appartement)
- Écran Patrimoine : vue tableau filtrable par SCI / immeuble / statut
- Fiche appartement : onglets Infos et Équipements (les onglets Bail actuel
  et Historique arrivent avec le Module 3)

**Critère de complétion** : parcourir la hiérarchie SCI → immeuble →
appartement depuis l'écran Patrimoine sans naviguer par menus multiples.

---

## Module 3 — Locataires & Baux
**Taille : L**

- CRUD Locataires
- CRUD Garants (rattachés à un bail)
- CRUD Baux (rattachés à un appartement) + table de liaison
  `bail_locataires` pour la colocation
- Règle métier (packages/core) : pré-remplissage du loyer depuis
  `loyer_reference` de l'appartement à la création d'un bail
- Règle métier (packages/core) : passage automatique du statut appartement
  `vacant → loue` à l'activation d'un bail, et l'inverse à sa résiliation
- Fiche locataire complète : coordonnées, garants, bail en cours,
  historique des baux précédents (sections repliables, Phase 6)
- Complétion de la fiche appartement : onglets Bail actuel + Historique
  des baux

**Écart connu (revue financial-logic-reviewer)** : `activer()`
(`apps/backend/src/baux/baux.service.ts`) vérifie désormais directement la
table `baux` (pas seulement le champ miroir `appartements.statut`) pour
empêcher deux baux actifs simultanés sur le même appartement — corrigé
avant de considérer le module terminé. Deux points supplémentaires,
identifiés au même moment et longtemps restés volontairement non traités
(risque jugé faible en usage mono-utilisateur desktop), sont désormais
résolus :
- Concurrence entre deux appels à `activer()` — résolu par un index unique
  partiel Postgres `baux_appartement_id_actif_unique` sur
  `baux(appartement_id) WHERE statut IN ('actif', 'preavis')`, qui garantit
  la cohérence au niveau base indépendamment de tout verrou applicatif
  (`SELECT ... FOR UPDATE` jugé superflu en complément — un index unique
  B-tree sérialise déjà les écritures concurrentes). `activer()` traduit
  une violation de cet index en `ConflictException` propre plutôt que de
  laisser remonter l'erreur SQL brute (`estViolationIndexBauxActifUnique`).
- `UpdateAppartementDto` permettant de forcer `statut: 'loue'` sans bail
  réel — résolu : `AppartementsService.update()` rejette (`ConflictException`)
  toute tentative de passer un appartement à `'loue'` si aucun bail
  `actif`/`preavis` n'existe réellement pour lui, tout en préservant la
  correction légitime d'une désynchronisation existante (la vérification ne
  porte que sur l'existence du bail, jamais sur le chemin par lequel il est
  arrivé à cet état).
- Tests packages/core sur les règles de transition de statut

**Critère de complétion** : créer un bail avec deux colocataires, vérifier
que l'appartement passe automatiquement en statut loué, consulter le
dossier complet d'un locataire sur un seul écran.

---

## Module 4 — Documents
**Taille : M**

- Upload de documents avec lien polymorphe
  (sci / immeuble / appartement / locataire / bail)
- Stockage chiffré sur Scaleway Object Storage — accès exclusivement via
  route backend authentifiée, jamais d'URL publique directe
- Catégorisation selon les valeurs du data-dictionary
- Écran Documents : vue centralisée filtrable par catégorie/statut,
  recherche plein texte sur les noms de fichiers
- Glisser-déposer depuis une fiche (parcours cible de la Phase 6)
- Détection de statut expiré (`date_expiration` dépassée) — brique
  réutilisée telle quelle par le Module 6

**Critère de complétion** : glisser un document sur une fiche locataire,
le retrouver catégorisé dans l'écran Documents, vérifier qu'un document
expiré change bien de statut.

---

## Module 5 — Finances
**Taille : M**

- CRUD Paiements (rattachés à un bail), statut
  `paye / impaye / partiel`
- Écran Finances : liste filtrable par statut, regroupable par SCI ou
  échéance
- Enregistrement d'un paiement en ligne, sans changement d'écran
  (parcours cible de la Phase 6)
- Import CSV pour le rapprochement bancaire semi-automatique
- Logique de rapprochement (correspondance montant/date/référence) dans
  packages/core
- Tests packages/core sur la logique de rapprochement — priorité haute,
  erreur ici = erreur financière

**Critère de complétion** : importer un relevé CSV, voir les paiements
correspondants automatiquement rapprochés, corriger manuellement un
rapprochement incorrect.

---

## Module 6 — Moteur d'alertes
**Taille : M**

- Table `alertes` (data-dictionary)
- Job planifié quotidien côté backend, idempotent (Phase 7)
- Génération des 5 types d'alertes : `bail_fin_proche`, `document_expire`,
  `document_expire_proche`, `entretien_equipement`, `impaye`
- Écran Paramètres : seuils configurables (jours avant échéance) par type
  d'alerte
- Action "traiter une alerte" (statut → `traitee`)
- Tests packages/core sur chaque règle de génération, en particulier
  l'idempotence (le job ne doit jamais dupliquer une alerte)
- **Prérequis de conception (identifié lors du correctif "Cas B" de
  `BauxService.resilier()`, Module 5) — tranché avec l'utilisateur avant
  tout code de ce module** : ce module introduit la génération récurrente
  des échéances de loyer (une par mois, via le job planifié) — jusqu'ici,
  seule la toute première échéance était générée à l'activation d'un bail.
  Décision (voir `docs/data-dictionary.md`, section `baux`, "Décision
  produit — génération récurrente des échéances") : **aucun rattrapage
  automatique** des mois déjà écoulés avant la toute première exécution du
  job — celui-ci ne génère jamais un mois antérieur au mois courant au
  moment où il tourne, seulement le mois courant (jamais sauté, même si
  `jour_echeance` y est déjà dépassé) et les mois suivants. Raison : la
  quasi-totalité des loyers concernés (usage réel de l'application) ont
  très probablement déjà été perçus hors logiciel ; les facturer
  automatiquement créerait de fausses lignes `impaye` et de fausses
  alertes. Le rattrapage de ces mois-là reste une action manuelle et
  explicite de l'utilisateur (formulaire de paiement existant, Module 5).

**Critère de complétion** : faire tourner le job deux fois de suite sur les
mêmes données, vérifier qu'aucune alerte n'est dupliquée (vérifié par test
d'intégration Postgres réel, `apps/backend/src/alertes/alertes.integration.spec.ts`)
— la décision de non-rattrapage ci-dessus étant explicitement tranchée et
documentée, le module est considéré livré.

---

## Module 7 — Tableau de bord
**Taille : S**

- Cartes de synthèse : loyers du mois, impayés, documents
  expirés/manquants, échéances à venir
- Liste des alertes actives avec action "traiter" directement accessible
- Accès rapides : Nouveau paiement, Nouveau bail
- Finalisation du fil d'Ariane sur l'ensemble des fiches

**Critère de complétion** : ouvrir l'application et voir en un coup d'œil
s'il y a un impayé ou une échéance urgente, sans clic (parcours cible
Phase 6).

**Point laissé en suspens à l'ouverture de ce module, tranché après coup.**
Le Module 6 avait posé une vue minimale
(`apps/desktop/src/renderer/src/alertes/AlertesListView.tsx`, montée sur
`TableauDeBordPage.tsx`) — liste des alertes actives + traiter/ignorer +
un bouton "Exécuter le job maintenant" (`POST /alertes/executer-job`) —
uniquement pour satisfaire son propre critère de complétion et permettre
une vérification manuelle sans attendre le cron quotidien (1h du matin).
Ce n'était pas issu d'une conception Module 7, et la décision "garder /
déplacer / retirer" n'avait en réalité jamais été prise au moment de
construire ce module (le bouton et son commentaire "à trancher" sont
restés inchangés jusqu'à un audit de dette technique ultérieur). Tranché
depuis : le bouton est déplacé dans Paramètres
(`apps/desktop/src/renderer/src/alertes/ExecuterJobDiagnostic.tsx`),
étiqueté explicitement comme outil de diagnostic manuel — pas une action
courante de consultation du tableau de bord. La liste "Alertes actives"
avec traiter/ignorer reste sur le tableau de bord : rien dans les cartes
de synthèse du Module 7 (compteur seul, non interactif) ne la remplace.

---

## Module 8 — Palette de commandes (Ctrl+K)
**Taille : M**

- Composant de recherche universelle
- Registre d'actions (nouveau bail, nouveau paiement, etc.)
- Recherche par nom (locataires, appartements)
- Raccourci clavier global
- Vérification des parcours cibles de la Phase 6 (clics réels vs cibles
  mesurées)

**Critère de complétion** : depuis n'importe quel écran, Ctrl+K puis taper
un nom de locataire atteint sa fiche en une frappe + une touche Entrée.

**Cibles chiffrées de la Phase 6** — posées à la conception, jamais
transcrites avant ce module (retrouvées et consignées ici lors du Module 8) :

| Parcours | Cible |
| --- | --- |
| Enregistrer un paiement reçu | 3 clics + 1 raccourci clavier |
| Créer un nouveau bail (locataire existant) | 3 clics + formulaire |
| Consulter le dossier d'un locataire | 1 raccourci + 1 frappe + Entrée |
| Ajouter un document à un dossier | 2 actions |
| Voir les impayés du mois | 0 clic |

Réalisé par la palette de commandes (`apps/desktop/src/renderer/src/command-palette/`) :
- **Enregistrer un paiement reçu** : Ctrl+K → "nouveau paiement" (action) →
  recherche du bail (nom de locataire/immeuble) → sélection → atterrit sur
  Finances filtré sur ce bail (`?bailId=`) → clic "Enregistrer" → clic
  "Enregistrer" (valeurs par défaut pré-remplies). Raccourci + 2 sélections
  dans la palette + 2 clics sur l'écran Finances.
- **Créer un nouveau bail** : Ctrl+K → "nouveau bail" (action) → recherche
  d'un appartement → sélection → atterrit directement sur l'onglet "Bail
  actuel" de cet appartement, formulaire de création déjà ouvert
  (`?appartementId=...&nouveauBail=1`).
- **Consulter le dossier d'un locataire** : Ctrl+K → nom → Entrée →
  `?locataireId=...` (LocatairesPage) → fiche complète directement, sans
  passer par la liste.
- **Ajouter un document / voir les impayés** : déjà satisfaits par
  l'existant (Module 4 glisser-déposer, Module 7 carte "Impayés" du
  tableau de bord dès l'écran d'accueil) — aucun changement nécessaire côté
  Module 8, seulement vérifiés à cette occasion.

Vérifié manuellement dans Electron (SCI, immeuble, appartement, locataire,
les trois parcours ci-dessus).

---

## Dette technique

- **Coupure de la base en pleine transaction (`postgres` 3.4.9)** —
  décisions 23, 25 et 31 de Jimmy (2026-12-17).
  - **Filet de sécurité `uncaughtException` (option A) : écarté (décision
    31).** Essai sur une base jetable : quand l'exception
    (`nextWrite`, socket nulle) est ignorée, la connexion concernée ne sert
    plus jamais. `nextWrite` échoue avant de remettre à zéro `chunk` et
    `nextWriteTimer` : à la reconnexion, plus rien n'est envoyé. Chaque
    requête qui tombe sur cette connexion attend `connect_timeout` (30 s par
    défaut) puis échoue en `CONNECT_TIMEOUT`, jusqu'au redémarrage du
    processus. L'arrêt (code 1, conteneur relancé) est plus sain : il est
    conservé, précédé d'un message clair dans le journal
    (`apps/backend/src/common/journal-arret.ts`, `uncaughtExceptionMonitor`,
    qui observe sans empêcher l'arrêt). Relance du conteneur par Scaleway :
    à vérifier par Jimmy dans la console.
  - **Demi-transaction : corrigée** (décision 31,
    `packages/db/src/garde-transaction.ts`, posée par `createDbClient`).
    Si le code d'une transaction attendait autre chose pendant que sa
    connexion était coupée, sa requête suivante partait sur la connexion
    rouverte, **hors transaction**, et restait enregistrée alors que la
    transaction était rejetée. Le `rollback` ou le `commit` final pouvait
    aussi tomber sur la transaction d'une autre requête, qui avait repris la
    connexion. Désormais, dès que la transaction est terminée ou sa
    connexion perdue, toute requête de son code échoue
    (`TransactionInterrompueError`, message au journal) et la bibliothèque
    n'envoie plus ni `rollback` ni `commit`. C'était aussi la source de
    l'arrêt du processus : 0 exception en 15 s de coupures répétées sous
    charge avec la garde, arrêt immédiat sans elle. Tests avec de vraies
    coupures : `apps/backend/src/database/garde-transaction.integration.spec.ts`.
    Reste, comme avec toute base, qu'une coupure pendant le COMMIT laisse un
    doute (erreur affichée, mais données enregistrées) : recharger l'écran
    avant de recommencer. (La première requête qui rouvrait une connexion
    coupée recevait encore l'erreur de la coupure : corrigé par `postgres`
    4, ci-dessous.)
  - **Relecture des transactions du backend** (65 appels, suivis jusque dans
    les fonctions appelées) : une seule attend un service extérieur,
    `TachesService.envoyerNotification` (SMTP, puis copie de la pièce jointe
    sur S3), voulu pour tenir le verrou de la tâche et protégé par la
    décision 20.
  - **Lectures par une seconde connexion pendant une transaction :
    corrigées** (décision 32). `TachesService.envoyerNotification`
    (destinataire, quittance, boîte mail), `TachesJobService` (bilan de
    régularisation, job annuel et déclenchement manuel) et
    `CandidatsService` (conversion en locataire) lisent par leur
    transaction : plus d'attente sans fin si toutes les connexions sont
    prises. Test avec une seule connexion :
    `apps/backend/src/taches/lectures-dans-transaction.integration.spec.ts`.
    Restent écrites par une autre connexion, pendant l'envoi d'un e-mail
    seulement : la trace d'audit et le journal du message envoyé, qui
    doivent survivre à l'annulation de la transaction.
  - **Passage à `postgres` 4.3.0 : fait** (décisions 25, option C, et 43,
    2026-12-18 ; à livrer au déploiement 2). `postgres` 3.4.9 → 4.3.0 dans
    `packages/db` et `apps/desktop` (e2e) ; `drizzle-orm` reste en 0.38.4,
    aucune autre dépendance ne change. Points à risque vérifiés :
    - types relus : montants (`numeric`) en chaînes, dates en
      `AAAA-MM-JJ`, instants exacts, `count` en chaîne, inchangés (Drizzle
      garde ses propres parseurs de dates). Test de bout en bout, vert avant
      et après : `apps/backend/src/database/types-montants-dates.integration.spec.ts` ;
    - paramètres typés par le serveur (`infer: false`) : aucun `Date` passé
      tel quel dans une requête `sql` brute, aucun `date_trunc` sur un
      paramètre ; `sql.array()` n'était pas utilisé ;
    - module ES seulement : le backend CommonJS le charge par `require`
      (Node 24) ; `drizzle-kit` 0.30.6 l'importe déjà par `import()` ;
      image Docker construite et démarrée (`/health`) contre une base
      jetable ;
    - comportement changé (notes de version 4.1.0) : une transaction coupée
      par le serveur rejette avec son erreur (`57P01`) au lieu de
      `CONNECTION_CLOSED` ; la requête suivante n'hérite plus de la coupure.
      Les 5 attentes correspondantes de `garde-transaction.integration.spec.ts`
      sont adaptées, rien d'autre. Sans effet dans l'application : seule la
      garde regarde ces codes, et elle reconnaît l'erreur FATAL.

    Essai de charge (15 s, base jetable, 8 transactions en parallèle, une
    coupure toutes les 60 ms touchant 30 % des connexions, deux lancements
    par colonne) :

    | | 3.4.9 avec garde | 3.4.9 sans garde | 4.3.0 avec garde | 4.3.0 sans garde |
    |---|---|---|---|---|
    | Transactions | ~3 000 | 23 à 63 | ~3 200 | ~3 100 |
    | Demi-transactions | 0 | 0 | 0 | 0 |
    | Rejetées mais écrites (COMMIT coupé) | 28 et 34 | 0 | 0 | 0 |
    | Exceptions non rattrapées (arrêt du processus) | 0 | 5 (`nextWrite`) | 0 | 0 |
    | Requêtes après les coupures | 19/20, 20/20 | 0/20 après 90 s | 20/20 | 20/20 |
    | Reprise | 0,1 à 0,2 s | jamais | 0,09 s | 0,09 à 0,17 s |

    **Garde et filtre de journal conservés** (décision 43). En 4.3.0, la
    bibliothèque tient seule (même résultat sans la garde) ; la garde ne fait
    plus que doubler ses refus. Le filtre (`journal-arret.ts`) reste un
    filet général pour toute exception non rattrapée. **Retrait de la
    garde : clos le 2026-12-18 (décision de Jimmy), la garde est
    gardée** ; pas de chantier de retrait.

    À vérifier au déploiement 2 : la production lit maintenant `PGSSLMODE`
    (si la variable existe, elle compte) ; l'URL de production garde
    `sslmode=require`.

- **Lot 3 de l'audit du 2026-12-14 (documents)** — décisions 8 à 11 et 24
  de Jimmy (2026-12-14 et 2026-12-17) :
  - **C4, date de fin du bail : corrigé** (décision 8, commit « date de
    fin du bail au dernier jour inclus (C4) »). Le bail imprimait la date
    de début + durée (ex. 2029-07-01 pour un bail du 2026-07-01), soit le
    lendemain du dernier jour ; l'acte de cautionnement imprimait déjà le
    dernier jour inclus. Fonction unique `calculerDateFinBailInitial`
    (packages/core, `dernierJourDePeriode`, même règle que l'expiration de
    l'acte) : bail du 2026-07-01 pour 3 ans → 2029-06-30. Format de la
    date : voir « Format du bail » ci-dessous.
  - **C5, IRL avec un point : corrigé** (décision 9, commit « IRL imprimé
    avec une virgule dans le bail (C5) »). Les deux balises IRL du bail
    (« Valeur IRL » des conditions particulières et « L'indice INSEE au
    jour des présentes ») impriment 148,37 ; même fonction que l'acte de
    cautionnement (`formaterValeurIrl`, packages/core).
  - **Format du bail : aligné sur l'acte** (décision 30 du 2026-12-17,
    commit « dates et montants du bail au format de l'acte »). Toutes les
    dates du bail en JJ/MM/AAAA (naissances, début, fin, « Fait le »,
    versement du précédent locataire) et tous les montants avec une
    virgule et deux décimales (loyer, charges, total, dépôt, honoraires,
    dépenses d'énergie, loyer du précédent locataire ; milliers séparés
    par une espace insécable), avec les fonctions de l'acte
    (`formaterDateCourteFr`, `formaterMontantChiffres`). Surface avec une
    virgule aussi. Test sur le texte complet du document, modèle de test et
    modèle réel.
  - **Format de la quittance : aligné sur le bail** (décision 33 du
    2026-12-17, commit « dates et montants de la quittance au format du
    bail »). Dates de paiement et d'émission en JJ/MM/AAAA, loyer, charges
    et total avec une virgule, mêmes fonctions. Modèle Word inchangé. Test
    sur le texte complet de la quittance.
  - **Modèle de quittance absent de l'image de production : corrigé**
    (décisions 34 et 35), **à déployer**. Dans l'image `3cf87d8`, le
    service le cherchait dans `tmp/`, exclu par `.dockerignore` et jamais
    versionné : « Générer la quittance » et l'envoi de la quittance par
    e-mail y échouent en 500 (« Internal server error »). Modèle désormais
    versionné dans `quittance-document-docx/assets/modele-quittance.docx` et
    copié dans `dist/` (`nest-cli.json`), comme le bail (`1547bc5`) ;
    `QUITTANCE_DOCUMENT_DOCX_TEMPLATE_PATH` reste une surcharge facultative.
    Modèle manquant : message clair au desktop, chemin au journal du
    serveur. `apps/backend/src/common/modeles-word-embarques.spec.ts`
    vérifie que chaque modèle Word lu par un service est versionné et copié
    au build.
  - **Quittance refusée sans dire pourquoi : corrigé** (constaté par Jimmy
    le 2026-12-17, commit « liste des champs manquants de la quittance »).
    La carte de la tâche affiche la liste renvoyée par le backend, pour
    « Générer la quittance » et pour « Envoyer ». Couvert par l'e2e
    (`quittance-tache.spec.ts`) ; envoi par e-mail testé en intégration.
  - **Dates du desktop au format JJ/MM/AAAA : fait** (2026-12-17, commit
    « dates affichées au format français dans le desktop »). Tâches,
    tableau de bord, alertes, finances (paiements, versements, import CSV),
    dépenses, charges, documents, sinistres, calendrier, fiche locataire,
    bail, équipements, état des lieux. Les messages d'alerte gardent leurs
    dates AAAA-MM-JJ en base et sont convertis à l'affichage
    (`lib/dates-affichees.ts`, `messageAlerteAffiche`). Reste à l'ancien
    format : le libellé enregistré d'une dépense répartie (« réparti entre
    les lots le 2026-… »), écrit par le backend.
  - **« Nouveau paiement » : « dont charges » — fait** (décision 41 du
    2026-12-17). Pour un loyer, le formulaire demande les charges,
    préremplies avec ce que le bail prévoit pour le mois
    (`GET /paiements/loyer-prevu`, `echeanceLoyerPrevue` de packages/core :
    prorata du mois d'entrée et du mois de fin, loyer en vigueur à la date) ;
    loyer hors charges = total − charges. L'API accepte encore une échéance
    sans ce champ (desktop installé avant, nombreux appelants de test).
    Provisions : celles en vigueur à la date de l'échéance depuis « Corriger
    les provisions » (lot 5, D2 ; changements antérieurs à la migration 0088
    non historisés, valeur actuelle). Couvert par l'e2e
    (`loyer-charges.spec.ts`).
  - **Loyer saisi inférieur au loyer du bail : avertissement — fait**
    (décision 42 du 2026-12-17). « Nouveau paiement » signale, sans bloquer,
    un total inférieur à ce que le bail prévoit pour le mois (loyer +
    provisions, prorata compris) : un paiement partiel donne un reçu, pas une
    quittance (art. 21). Couvert par l'e2e (`loyer-charges.spec.ts`). Reste
    possible : une échéance saisie à 500 € pour 680 € dus, puis payée, est
    « payée » et reçoit une tâche de quittance ; Briky ne produit pas de
    reçu.
  - **« Compléter loyer / charges » — fait** (décision 41 du 2026-12-17),
    pour une échéance sans détail : saisie à la main avant « dont charges »,
    antérieure au 2026-08-31, ou d'entrée d'un bail activé avant le
    2026-09-17. Dans Finances et sur la carte de la tâche de quittance
    refusée ; le total ne change jamais. Couvert par l'e2e
    (`loyer-charges.spec.ts`, `quittance-tache.spec.ts`).
    Limites connues : un versement dont la période est déjà bilantée n'est
    pas rattrapé dans la régularisation des charges ; une échéance saisie à
    la main empêche toujours le job de créer celle du même mois.
  - **Format des e-mails : aligné sur les documents** (décision 36 du
    2026-12-17, commit « dates et montants des e-mails au format
    français »). Dates JJ/MM/AAAA et montants avec une virgule dans les
    huit courriers générés : quittance, impayé, régularisation des charges,
    révision de loyer (et sa régénération après « Corriger le loyer »),
    entretien d'équipement, document expiré, relance de sinistre, remise de
    l'état des lieux (qui écrivait « 3 novembre 2026 »). La période d'une
    quittance reste « janvier 2026 ». Aucun e-mail n'est généré pour le
    préavis ni pour la restitution du dépôt. Courriers déjà préparés
    (`tache.metadata.notificationCorps`) : non réécrits, ils partent à
    l'ancien format. Reste ouvert : la relance de sinistre imprime le code
    du type (« degat_eaux ») au lieu d'un libellé.
  - **C6, fiche propriétaire : fait** (décisions 10 et 26 à 29 du
    2026-12-17). Table `proprietaire` et `bien.proprietaire_id` (migration
    0085, avec reprise des biens en nom propre), routes `/proprietaires`,
    archivage refusé tant qu'un bien est actif. Détail :
    docs/data-dictionary.md, « proprietaire ».
    Documents : bail (en-tête, mention RGPD) et acte de cautionnement
    portent le nom et l'adresse de la fiche, génération refusée sans
    adresse ; la quittance porte l'adresse du bailleur (fiche ou siège de
    la SCI) sous son nom, sans blocage si elle manque.
    Desktop : propriétaire choisi ou créé dans « Nouveau bien », section
    « Propriétaires en nom propre » et fiche dans Patrimoine ; couvert par
    l'e2e (`fiche-proprietaire.spec.ts`).
    Déploiement : migration **avant** le backend ; entre les deux, l'ancien
    backend ne peut pas créer de bien en nom propre (contrainte
    `bien_proprietaire_coherent`). Ensuite, l'ancien desktop continue de
    marcher (nom seul accepté).
    Suites, hors périmètre : changer le propriétaire d'un bien existant ;
    retirer la colonne `bien.nom_proprietaire` et le champ
    `nomProprietaire` de `POST /biens` quand plus aucun ancien desktop
    n'est installé.
  - **C7, champs de garanties facultatifs : corrigé** (commit « champs de
    garanties obligatoires dans la complétude du bail (C7) »).
    `DonneesCompletudeGenerationBail.garanties` et, par garant,
    `typeGarantie` / `numeroContratVisale` sont obligatoires ; les règles
    d'acceptation (`verifierGarantiesBail`) sont toujours vérifiées. Le
    commentaire « facultatif le temps du commit 3 », devenu faux, est
    retiré. `scripts/completer-fixture-generation-bail.ts` fournit ces
    champs (même contexte que la génération réelle,
    `contexteGarantiesDuBail`). Aucun changement de comportement : le
    backend les fournissait déjà.
  - **C1, date de signature autour de minuit : corrigé** (commit « date
    de la carte Signatures : date d'entrée et de sortie de l'état des
    lieux (C1) »). La carte Signatures (« Fait le … ») et le badge « Figé
    par la signature … du … » affichent `date_entree` / `date_sortie`
    (posées en heure de Paris, celles du document), et non plus l'instant
    de la dernière signature à l'heure du poste. Tests unitaires
    (`figement-carte.test.ts`) ; aucun test e2e ne lit ce texte.
  - **C2, GPS des photos d'origine : corrigé** (décision 11, commit
    « position GPS retirée des photos à l'envoi (C2) »). Sans nouvelle
    dépendance : `apps/backend/src/documents/retirer-position-gps.ts` lit
    les segments du JPEG, retire l'entrée GPSInfo de l'EXIF et met à zéro
    le répertoire GPS ; un paquet XMP qui mentionne « GPS » est
    neutralisé ; un EXIF illisible est neutralisé en entier. Pas de
    ré-encodage : pixels et taille identiques, date de prise de vue
    (DateTimeOriginal) gardée. Appliqué côté serveur à toutes les voies
    d'envoi : `DocumentsService.creerDepuisBuffer` (envoi du desktop, du
    téléphone, et « Classer dans Documents » d'une pièce jointe) et
    `remplacerDocument`, plus la pièce justificative d'un remboursement.
    Photos déjà stockées : non touchées. Le brouillon local du téléphone
    garde la photo d'origine jusqu'à l'envoi (décision « à l'envoi »).
    Tests : unitaires sur une vraie photo JPEG dont l'EXIF (date, GPS) est
    écrit par libvips, EXIF gros-boutiste, XMP, EXIF illisible ;
    intégration (envoi puis relecture du fichier stocké).
    **Clos le 2026-12-18 (décisions de Jimmy)** :
    - **date de prise de vue des photos iPhone** : effacée par Safari
      avant l'envoi ; rien à faire ;
    - **position GPS des PNG, des HEIC et de la seconde image d'un JPEG** :
      non traitée, et rien à faire. Les téléphones envoient du JPEG, déjà
      nettoyé.
  - **C3, police Aptos absente de Gotenberg : classé sans correction**
    (décision 24). Sans objet en production : le modèle du bail est en
    Aptos (police du thème), mais le bail est livré en `.docx`, jamais
    converti en PDF par Gotenberg. Seuls l'état des lieux (Calibri,
    Cambria, Times New Roman, Tahoma) et le diagnostic passent par
    Gotenberg. Seuls les rendus PDF d'un bail faits sur le poste, pour un
    contrôle visuel, sont concernés (police de remplacement). À rouvrir si
    le bail est un jour converti en PDF côté serveur.

- **Chantier financier de la résiliation, conception 1 « clore
  proprement » — résolu (2026-11-14, commits `8b6fb9f` et `55708ef`).**
  Ouvert le même jour en PRIORITÉ après l'audit (trous constatés le
  2026-11-13 dans `BauxService.resilier()` et le job mensuel) :
  échéances générées après une date de fin passée qui restaient dues
  (aggravé par le refus des dates futures, commit `9ac1234`), résiliation
  sans date sans prorata. Décisions de Jimmy du 2026-11-14 ; règles
  détaillées dans `docs/data-dictionary.md`, section baux, « Décision
  produit (clôture financière à la résiliation) ». Résumé :
  - `8b6fb9f` (packages/core, relu par financial-logic-reviewer) : calculs
    purs — décomposition du mois de fin (même règle que l'entrée),
    classement des échéances par rapport au mois de fin, sort d'une
    échéance après la fin, Cas A/B, trop-perçu total, reste à rembourser
    par paiement, mois non dû pour la quittance ;
  - `55708ef` (backend + desktop, relu par financial-logic-reviewer, test
    manuel de Jimmy sur le jeu « Jetable » de l'organisation d'essai) :
    - **date de fin obligatoire** (400), toujours jamais future ;
    - **mois de fin** : Cas A impayé/partiel → montant, décomposition et
      statut au prorata ; payé → inchangé, trop-perçu signalé ; Cas B →
      échéance créée avec sa décomposition ; plusieurs échéances non
      archivées le mois de fin → 409 explicite ;
    - **mois après la fin** : archivés s'ils n'ont aucun versement actif,
      sinon gardés, montant inchangé, tout le reçu en trop-perçu ;
    - **verrou partagé** (`SELECT … FOR UPDATE` sur le bail) entre
      `resilier()` et le job de génération des échéances ;
    - **remboursements en attente** étendus aux mois après la fin, réduits
      paiement par paiement des remboursements déjà saisis ;
    - **quittance refusée** (409) pour un mois non dû, et plus de tâche
      « Quittance mensuelle » pour un tel mois ;
    - desktop : bouton de résiliation désactivé sans date, texte de
      confirmation réécrit, message de résultat (échéances archivées ou
      gardées, reste à rembourser), tous les trop-perçus en attente du
      bail affichés.

  Comportements voulus, à connaître :
  - une échéance du mois de fin **archivée volontairement** (ex. un mois
    offert) est ignorée : le mois est dû, la résiliation en recrée une au
    prorata (décision de Jimmy) ;
  - une échéance de loyer **saisie à la main** au même instant qu'une
    résiliation n'est pas protégée par le verrou (seul le job le prend) :
    risque accepté, action humaine.

  **Consigne provisoire retirée (2026-11-15)** : chantier déployé le
  2026-11-15 (voir « État de la production ») ; la résiliation trie
  elle-même les échéances après la date de fin, plus aucun archivage à la
  main.

- **Conception 2 de la résiliation : vrai préavis — résolu (2026-11-15,
  commits `92e52a3`, `763ad2d`, `02478d0`, `9c6f8ed` et `4a6bb29`).**
  Ouvert le 2026-11-14 : aucun code ne posait le statut `preavis`, et le
  job générait le mois de fin en entier (prorata seulement à la
  résiliation). Textes lus par Jimmy sur Légifrance (loi n° 89-462,
  **art. 15** et **art. 25-8**, versions en vigueur depuis le 29/07/2023) ;
  décisions de Jimmy du 2026-11-15 (1 à 15). Règles détaillées dans
  `docs/data-dictionary.md`, sections `bail_preavis` et `baux`
  (« Décision produit (vrai préavis) »). Résumé :
  - `92e52a3` (packages/core, relu par financial-logic-reviewer) : durée
    proposée (vide : locataire 3 mois, ou 1 avec un motif de l'art. 15 ;
    bailleur 6 ; meublé : locataire 1, bailleur 3), date de fin proposée,
    contrôles de cohérence, décision du job (`echeanceRecurrenteAGenerer`),
    plan de réalignement des échéances (`planRealignementEcheances`) ;
  - `763ad2d` : table `bail_preavis` (migration `0079`), une ligne active
    par bail, correction = archivage + nouvelle ligne, triggers
    anti-suppression et d'immuabilité ; **non synchronisée** (lue par
    l'API), aucun stream PowerSync modifié ;
  - `02478d0` (backend) : déclaration, correction et annulation du préavis
    (`POST`, `PATCH` et `PATCH …/annuler` sur `/baux/:id/preavis`, `GET`
    pour la carte), sous le verrou du bail, échéances réalignées dans la
    même transaction, trace dans le journal d'audit ;
  - `9c6f8ed` (backend) : le job ne génère plus rien après le mois de fin
    d'un bail en préavis et génère ce mois au prorata ; résiliation
    refusée (409) après la fin du préavis, ou si le préavis est
    incohérent, et la ligne active archivée (`resilie`) à la résiliation ;
    `PATCH /baux/:id` refuse `dateFin` pour un bail en préavis et prend le
    verrou ;
  - `4a6bb29` (desktop) : formulaire « Préavis reçu » (date de fin
    proposée « à confirmer », lecture « la veille », confirmation
    obligatoire, rappel art. 15 / 25-8), carte « Préavis » avec historique,
    correction et annulation confirmées, résumé « pour cette action »,
    avertissement préavis écoulé, date de fin grisée dans « Modifier »,
    date max de résiliation ; libellé du statut (« En préavis ») sur le
    desktop et le mobile.

  Test manuel de Jimmy validé le 2026-11-15 sur un bail jetable de
  l'organisation d'essai (déclaration, « Modifier » grisé, corrections
  reculée et avancée, préavis écoulé, refus d'annulation après la fin,
  annulation, refus de résiliation après la fin, résiliation à la fin).

  Comportements voulus, à connaître :
  - **décision 15 — mois déjà remboursé** : si un recul de la date de fin
    ou une annulation rendrait de nouveau dû un mois dont un trop-perçu a
    déjà été remboursé, l'action est **refusée (409)** tant que ce
    remboursement n'est pas corrigé à la main (option (a) choisie par
    Jimmy). Pas de statut calculé sur le reçu net : le statut d'une
    échéance reste calculé sur les versements, partout dans Briky ;
  - un mois remis plein par un recul ou une annulation l'est **même
    payé** (il repasse partiel, décision 9) ; un mois archivé n'est jamais
    désarchivé, il est recréé ;
  - congé du bailleur : le job génère comme pour un congé du locataire
    jusqu'au mois de fin ; Jimmy résilie au départ réel, et la résiliation
    (conception 1) ramène le dernier mois au prorata ;
  - le résumé « Pour cette action : … » s'efface quand on quitte la fiche
    du bail puis qu'on y revient : voulu, le résultat reste visible dans
    Finances (échéances, remboursements en attente) et dans l'historique
    du préavis (remarque de Jimmy au test manuel) ;
  - révision IRL et régularisation automatique : inchangées, baux `actif`
    seulement (décision 11), en attendant l'avis de l'ADIL.

- **Questions ADIL sur le préavis (ouvert, 2026-11-15, décision 14).** À
  poser avant le premier préavis réel ; reprises, avec celles de la sortie
  du locataire et du dépôt de garantie, dans
  `docs/questions-adil-sortie-et-preavis.md` (2026-12-01) ; aucune n'est tranchée dans le
  code, qui laisse Jimmy confirmer ou corriger :
  - **dernier jour du préavis** : 14 ou 15 pour une réception le 15, et
    réception un 31 (Briky propose réception + durée, présentée « à
    confirmer » avec la lecture « la veille ») ;
  - **point de départ pour une LRAR non retirée** (présentation ou
    jamais) ;
  - **indemnité d'occupation** après la fin du préavis (montant, quittance
    ou non) : aujourd'hui la résiliation après la fin est refusée, à gérer
    à part ;
  - **relocation anticipée** : date de fin du loyer, preuve de l'accord du
    bailleur ;
  - **congé du bailleur, départ avant la fin** : jour retenu (départ,
    remise des clés, état des lieux) ;
  - **préavis réduit sans justificatif** joint à la lettre : un mois ou
    trois ;
  - **rétractation du congé** par son auteur (avec ou sans accord de
    l'autre partie) — l'annulation existe dans Briky sans contrôle ;
  - **révision IRL et régularisation des charges pendant le préavis**
    (aujourd'hui non générées pour un bail en préavis, décision 11) ;
  - **quittance d'un dernier mois proratisé** (art. 21) — rejoint
    l'entrée « Quittance d'un mois de fin payé en entier » ci-dessous.

- **Aucune alerte pour un bail en préavis incohérent — résolu (signal :
  carte « Préavis à régulariser », `9943769`, 2026-11-28 ; réparation :
  bouton « Réparer le préavis », `a09d573` et `271950d`, 2026-11-29/30 ;
  voir « Petites suites » ci-dessous).** Entrée d'origine (2026-11-15,
  réserve de financial-logic-reviewer) : Un bail `preavis` sans ligne
  active dans `bail_preavis`, ou dont `date_fin` diffère de celle du
  préavis, n'apparaît par aucun chemin normal (les deux s'écrivent
  ensemble). S'il existe (écriture à la main, retour arrière), la
  correction, l'annulation et la résiliation sont refusées (409) ; le job
  génère selon `baux.date_fin`, ou journalise une erreur si elle est vide,
  mais rien ne le signale dans l'application. À prévoir : une alerte, et une réparation
  guidée.

- **Aucune alerte « préavis échu, bail non résilié » — résolu (carte
  « Préavis à régulariser », motif « préavis échu », `9943769`,
  2026-11-28 ; l'alerte `bail_fin_proche` reste inchangée).** Entrée
  d'origine (2026-11-15, réserve de financial-logic-reviewer) : Seule la fiche du bail affiche un
  avertissement non bloquant une fois la date de fin passée. Le job ne
  génère plus rien, mais le bail reste `preavis`, l'appartement loué, et
  le dépôt de garantie n'est pas traité. À prévoir : une alerte ou une
  tâche dans le moteur d'alertes.

- **Loyer ou provisions modifiés pendant un préavis (ouvert, 2026-11-15,
  réserve de financial-logic-reviewer).** `PATCH /baux/:id` accepte encore
  `loyerMensuel` et `provisionsCharges` pour un bail en préavis : le mois
  de fin déjà proratisé n'est pas recalculé (seuls les mois générés
  ensuite, et ceux qu'une correction recalcule, prennent le nouveau
  montant). À
  trancher : refuser, ou réaligner le mois de fin.

- **Type de bail modifié pendant un préavis (ouvert, 2026-11-15, réserve de
  financial-logic-reviewer).** `typeBail` reste modifiable : la durée et un
  motif de préavis réduit déjà enregistrés peuvent ne plus correspondre
  (motif d'un bail vide sur un meublé). La correction suivante est
  revalidée, pas la ligne en place. À trancher : refuser le changement de
  type pendant un préavis.

- **Quittance : refus « pas un loyer ou pas payé » (400) avant le contrôle
  d'appartenance — résolu (`ce981f9`, 2026-11-22).** Contrôle de type et
  de statut déplacé après le 404 ; test d'intégration (loyer non payé et
  paiement `charges` d'une autre organisation → 404). Entrée d'origine
  (2026-11-14, cloisonnement multi-organisation) :
  `QuittanceDocumentDocxService.genererDocumentQuittanceDocx()` lève le
  400 avant de vérifier l'organisation : pour un paiement d'une autre
  organisation, la réponse est 400 au lieu de 404 (on apprend que le
  paiement existe, voire son type ou son statut). Préexistant, signalé par
  financial-logic-reviewer ; risque faible (UUID v7). Déplacer le contrôle
  d'appartenance en premier, comme le nouveau 409 du mois non dû.

- **Quittance d'un mois de fin payé en entier (ouvert, 2026-11-14,
  question juridique).** Payée avant la résiliation, l'échéance du mois de
  fin n'est pas modifiée : sa quittance atteste le montant plein, alors que
  le surplus est un trop-perçu, pas du loyer. Question pour l'ADIL (avec
  l'art. 21 de la loi n° 89-462 sur le contenu de la quittance) : la
  quittance doit-elle ne porter que le loyer dû au prorata ? À ajouter à la
  liste des questions ADIL avant tout changement.

- **`CreateVersementDto` accepte 0 et les montants négatifs — résolu
  (`81fdd6c`, 2026-11-22).** Règle commune `verifierMontantSaisi`
  (packages/core) et décorateur `MontantSaisi` (backend) sur tous les DTO
  de montant (voir « Petites suites » ci-dessous). Entrée d'origine
  (2026-11-14) : Seul `@IsNumberString()` (`apps/backend/src/versements/
  dto/create-versement.dto.ts`), et aucune CHECK sur `versements.montant`.
  Les calculs de clôture refusent déjà un versement actif négatif (erreur
  explicite ; la ligne est exclue des remboursements en attente avec un
  avertissement dans les logs). À refuser à la saisie (montant > 0,
  deux décimales au plus), signalé par financial-logic-reviewer.

- **Dépôt de garantie : aucun rappel du délai de restitution — résolu
  (`5fe49ba`, 2026-12-01).** Remise des clés (`bail_sortie`), date
  limite de restitution, provision en immeuble collectif, majoration
  indicative, carte du tableau de bord (voir « Petites suites »
  ci-dessous). Entrée d'origine (2026-11-14) : Rien ne se passe à la résiliation, aucune alerte ni tâche
  sur le délai ; la restitution passe par un remboursement manuel.
  Texte à lire : loi n° 89-462, **art. 22** (délai d'un ou deux mois selon
  l'état des lieux, majoration en cas de retard, retenue pour la
  régularisation des charges).

- **Régularisation des charges : rien d'automatique pour un bail résilié
  — résolu (signalement calculé, `68997d2`, 2026-12-01).** Pas de tâche :
  « Régularisation des charges de sortie à faire (période du … au …) »
  dans la section « Sortie du locataire » et la carte « Sorties à
  régulariser », tant qu'aucun bilan ne couvre jusqu'à la date de fin
  (voir « Petites suites » ci-dessous). Entrée d'origine (2026-11-14) : La tâche automatique ne vise que les baux
  `actif` (`TachesJobService.genererTachesRegularisationCharges`) ; pour un
  locataire sorti, seul le calcul manuel existe (écran Charges). Texte à
  lire : loi n° 89-462, **art. 23** ; décret n° 87-713 (charges
  récupérables).

- **Déduction fiscale des remboursements de trop-perçu (ouvert,
  2026-11-14, question fiscale).** Les revenus locatifs (2072 / 2044) sont
  comptés en caisse sur les versements ; un trop-perçu remboursé reste
  compté en recette (les remboursements ne sont pas déduits). À trancher
  après lecture : CGI **art. 29** et **art. 31**, BOFiP
  **BOI-RFPI-BASE-10** (recettes brutes), notices 2044 et 2072 de l'année
  — et l'année de rattachement si le remboursement a lieu l'année
  suivante.

- **Quittances déjà remises pour un mois devenu non dû (ouvert,
  2026-11-14).** Une quittance générée avant la résiliation pour un mois
  ensuite déclaré non dû n'est pas stockée (seule trace :
  `journal_audit`, `quittance_document_genere`) ; rien ne la signale ni ne
  l'annule. Les tâches « Quittance mensuelle » déjà ouvertes pour un tel
  mois restent ouvertes (leur génération est refusée). À traiter avec la
  question ADIL ci-dessus.

- **Archivage sans confirmation ni message d'erreur — résolu (2026-11-14,
  commits `927013a` à `9ac1234`).** Constaté le 2026-11-07 sur les fiches
  locataire, appartement, garant et sinistre (archivage au clic, échec
  silencieux), puis étendu par l'audit du 2026-11-12 à tout le desktop.
  Résumé :
  - `927013a` : modale de confirmation commune (`ConfirmationActionModal`,
    machine d'état `lib/action-confirmee.ts` contre le double clic) et
    message d'erreur commun (`lib/message-erreur-api.ts` : le message du
    backend, jamais « Internal server error ») ;
  - `ac47779` : confirmation et erreur visible à l'archivage depuis les
    fiches (locataire, appartement, bien, bail et ses garants, sinistre,
    documents embarqués), textes
    dans `lib/textes-confirmation.ts`, formulation commune « L'archivage ne
    peut pas être annulé depuis l'application. » ; pour un garant, rappel
    que le retrait ne met pas fin à l'engagement de la caution ;
  - `3f4a494` : confirmation avant la résiliation du bail ;
  - `38eebab` : confirmation sur les autres archivages (SCI, biens,
    paiement, versement, calendrier, candidats, contacts, règles de
    catégorisation, photo) ; sinistres, contacts et candidats archivés
    masqués par défaut (`lib/archives.ts`, `ArchiveToggle`) ;
  - `9ac1234` : le backend refuse (409, message qui dit quoi faire,
    affiché tel quel dans la confirmation, toujours après le 404 d'une autre
    organisation) l'archivage d'un appartement au bail actif ou en préavis,
    d'un locataire encore rattaché à un tel bail, le retrait du dernier
    locataire d'un tel bail, et une date de fin de résiliation future ; le
    refus d'archiver un document réservé donne un libellé lisible ; le champ
    date de fin de la résiliation s'arrête à aujourd'hui (Europe/Paris).

  Testé : tests purs desktop et `core`, 21 tests d'intégration des refus et
  des cas autorisés voisins (`refus-archivage-resiliation.integration.spec.ts`),
  test manuel de Jimmy le 2026-11-14 (jeu « Jetable » de l'organisation
  d'essai). Suites ouvertes ci-dessous.

- **Route de désarchivage absente — résolu (`9f7a609`, 2026-11-30).**
  Neuf fiches se désarchivent (voir « Petites suites » ci-dessous) ; les
  confirmations d'archivage de ces fiches disent désormais « L'archivage
  pourra être annulé depuis la fiche archivée (« Désarchiver »). ».
  Entrée d'origine (2026-11-14) : Aucun endpoint
  ne remet une ligne archivée en service : un archivage par erreur ne se
  corrige qu'en base. D'où la phrase « L'archivage ne peut pas être annulé
  depuis l'application. » dans toutes les confirmations, à retirer quand la
  route existera.

- **Archiver une ligne déjà archivée — résolu (`fad604e`, 2026-11-22).**
  409 « Déjà archivé le JJ/MM/AAAA. » (« Déjà annulé le … » pour un
  versement). Entrée d'origine (2026-11-14) : Les
  `archive()` du backend ne refusent pas une ligne déjà archivée :
  `archived_at` est réécrit, la date d'archivage d'origine est perdue. À
  refuser (409) ou à rendre sans effet.

- **Formulaire « Modifier » accessible sur une fiche archivée — résolu
  (`fad604e`, 2026-11-22).** 409 « Cette fiche est archivée : elle ne peut
  plus être modifiée. » sur 18 entités ; mention à la place de
  Modifier/Enregistrer côté desktop. Entrée d'origine (2026-11-14) : Il permet de remettre un statut `actif` sur une ligne qui
  garde `archived_at` rempli : état incohérent. À masquer sur une fiche
  archivée, et à refuser côté backend.

- **`archiveBail` et `archiveRemboursement` jamais appelés par le desktop
  — résolu (`a2aadb2` et `1b49f31`, 2026-11-23).** Bail en brouillon
  seulement ; remboursement depuis la fiche du bail et l'historique des
  baux. Entrée d'origine (2026-11-14) : Fonctions d'API présentes mais sans écran : à
  brancher (avec confirmation) ou à retirer.

- **Bien et SCI archivables avec des appartements loués — résolu
  (`2063880`, 2026-11-22).** Refus (409) tant qu'il reste un bail actif
  ou en préavis ou des fiches enfants non archivées (décision 5). Entrée
  d'origine (2026-11-14) : L'archivage d'un bien ou d'une SCI n'est pas refusé quand
  un de ses appartements a un bail actif ou en préavis, et ne se propage
  pas (pas de cascade) : les appartements restent actifs sous un parent
  archivé. À trancher : refus (comme pour l'appartement, commit `9ac1234`)
  ou cascade.

- **Absence totale de logging des requêtes HTTP côté backend — résolu
  (commit `98a05ed`, 2026-09-27).** Constaté le même jour pendant le
  diagnostic d'un rejet réseau Postgres masqué en 500 générique (voir
  docs/error-log.md, entrée du même jour) : `main.ts` ne configurait
  aucun middleware d'accès HTTP, et le filtre d'exception par défaut de
  NestJS ne journalisait jamais une exception "attendue" (4xx) —
  seulement les 5xx/non gérées. Résolu par `HttpLoggingInterceptor`
  (`apps/backend/src/common/http-logging.interceptor.ts`), enregistré
  globalement via `APP_INTERCEPTOR` dans `CommonModule` (avant
  `UserContextInterceptor`, pour englober toute la requête dans la
  mesure de durée) — écoute l'évènement `finish` de la réponse plutôt
  qu'un opérateur RxJS, pour garantir un code de statut final fiable même
  sur une exception non gérée. Journalise méthode, route, statut, durée,
  jamais le corps ni les en-têtes sensibles.

- **Message "Identifiants invalides" générique côté frontend pour toute
  réponse non-2xx — résolu (commit `85b4566`, 2026-09-28).** Constaté le
  2026-09-27, même diagnostic (`apps/desktop/src/renderer/src/auth/api.ts`) :
  le client de connexion affichait ce message pour n'importe quel statut
  HTTP différent de 2xx, pas seulement un vrai 401 — un 500 (panne
  serveur, comme l'incident du 2026-09-27) s'affichait donc de façon
  identique à un vrai rejet d'identifiants, ce qui avait significativement
  rallongé ce diagnostic précis. Résolu en réutilisant `ApiError`
  (`lib/authenticated-fetch.ts`) pour distinguer 401 (vrai rejet
  d'identifiants), tout autre statut HTTP (panne serveur) et une erreur
  fetch elle-même (serveur inatteignable) — `LoginPage.tsx` corrigé au
  passage, qui affichait un texte fixe quel que soit le message réel de
  l'erreur.

- **Vérification d'appartenance organisationnelle sur les ids transmis par le
  client — résolu (E2, E3, E5, et `DepensesService` le 2026-10-12).**
  Constaté 2026-09-07 (revue financial-logic-reviewer, Module Charges et
  fiscalité Étape 1) : `DepensesService.create()` n'a jamais vérifié que
  `bienId`/`sciId` transmis par le client appartiennent à l'organisation de
  l'utilisateur authentifié — c'était déjà vrai dans le commit initial du
  module (`21445e8`, 2026-09-07), confirmé par `git log -S` : aucune
  occurrence antérieure d'un contrôle d'organisation sur ces deux champs. Le
  chantier de scoping multi-organisation (Catégorie E, 2026-09-19) a corrigé
  le même défaut sur `BienService.create` (priorité E2,
  `verifierAppartenanceSci`) et `BauxService.create`/`update` (priorité E3,
  `verifierAppartenanceBail`), et le commit `5e1c434` (2026-09-18) a scopé
  `DepensesService.findAll` par organisation — mais **`DepensesService.create`
  n'a jamais été traité par ce chantier** : `bienId`/`sciId` y sont restés
  des oublis non corrigés depuis le constat du 2026-09-07.
  `DocumentsService.verifierEntiteExiste` a été corrigé séparément en
  priorité E5 (`OrganisationResolutionService.resoudreEntiteIdsOrganisation`).
  Un troisième champ, `appartementId`, a été ajouté à `DepensesService.create`
  par le commit `fcb3f50` (2026-10-01) — **après** la clôture du chantier de
  scoping — en reproduisant le même défaut (aucun contrôle d'organisation)
  sur ce nouveau champ. Un `sciId` transmis seul (sans `bienId`/`appartementId`)
  n'était même pas vérifié pour son existence : il partait directement dans
  l'`INSERT`, protégé uniquement par la contrainte de clé étrangère Postgres
  `depense_sci_id_scis_id_fk`.
  **Corrigé le 2026-10-12** (commit `2b175c5`) : réutilisation de
  `OrganisationResolutionService.resoudreEntiteIdsOrganisation` pour les
  trois champs, `NotFoundException` sur un id étranger ou inexistant,
  contrôle sauté hors contexte HTTP (même convention qu'ailleurs), revu par
  financial-logic-reviewer, tests bidirectionnels Org A/Org B. Hors contexte
  HTTP, un `sciId` inexistant reste détecté uniquement par la contrainte SQL
  (comportement inchangé, documenté mais non modifié).

- **IPs autorisées de la base Postgres de production laissées grand ouvertes
  (0.0.0.0/0, "Allow All") — résolu, confirmé directement par le
  propriétaire.** Constaté 2026-08-12 pendant le diagnostic de connexion
  PowerSync (chantier hébergement/synchro) : l'onglet "IPs autorisées" de
  la console Scaleway pour l'instance Postgres de production ne contenait
  qu'une seule entrée, `0.0.0.0/0`, qui autorisait toute adresse IP source
  à tenter une connexion — la couche réseau n'apportait donc aucune
  restriction, la base ne dépendant que des identifiants applicatifs (mot
  de passe `powersync_role`, `appli_immo_app`, etc.) pour se protéger.
  Exposition non négligeable à l'époque : cette base contient des données
  personnelles (locataires, garants) et financières (paiements, IBAN/BIC
  chiffrés) réelles. Restreint depuis aux seules IP réellement
  nécessaires : les 5 IP PowerSync Cloud région EU (`79.125.70.43`,
  `18.200.209.88`, `18.234.18.91`, `18.233.128.219`, `34.202.251.156`,
  voir docs/integrations.md) plus l'IP personnelle actuelle du
  propriétaire pour l'administration ponctuelle (psql direct, migrations
  manuelles) — 6 IP au total, `0.0.0.0/0` n'est plus présent.
  **Suite (2026-12-12)** : PowerSync retiré ; Jimmy a retiré les 5 IP
  PowerSync et une ancienne IP personnelle le 2026-12-12 : il ne reste
  que son IP d'administration actuelle.

- **Chiffrement local de la base SQLite PowerSync — résolu (2026-08-14) ;
  sans objet depuis le retrait de PowerSync (2026-12-12), conservé pour
  une reprise (code au commit `c84f370`).**
  Condition posée le 2026-08-13 (voir historique de conception) avant
  d'étendre la synchronisation au-delà de `scis`, désormais levée :
  `better-sqlite3-multiple-ciphers` remplace `better-sqlite3`
  (`apps/desktop/src/main/powersync/database.worker.ts`, worker dédié —
  voir `electron.vite.config.ts`, entrée de build séparée), clé générée une
  seule fois (`crypto.randomBytes(32)`) et protégée par `safeStorage`
  d'Electron (`apps/desktop/src/main/powersync/encryption-key.ts`), jamais
  redemandée à l'utilisateur. Marqueur de migration à usage unique
  (`powersync-migration-v1-done`) distinguant le premier lancement (purge
  silencieuse d'une éventuelle base de test non chiffrée, seule fois où une
  clé est générée) du régime permanent ensuite (clé absente ou
  indéchiffrable = échec bruyant au démarrage, `dialog.showErrorBox` +
  `app.quit()`, jamais de régénération silencieuse — même principe que
  `JWT_SECRET`/`ENCRYPTION_KEY` côté backend).
  Vérifié par 3 tests réels, pas seulement "l'option est activée dans la
  config" : (1) fichier `.db` brut illisible sans la clé — en-tête sans la
  signature SQLite standard, tentative d'ouverture externe échouant avec
  `"file is not a database"` ; (2) redémarrage complet de l'app (tous
  processus tués puis relancés) — clé réutilisée depuis le trousseau
  système, horodatages de fichiers inchangés, aucune régénération ; (3)
  suppression artificielle du fichier de clé (marqueur conservé) — échec
  bruyant confirmé (aucune fenêtre créée, sortie propre, aucune
  régénération silencieuse).
  Effet de bord découvert et corrigé au passage : ajouter une seconde
  entrée de build (le worker) désactivait silencieusement
  l'externalisation d'`electron` et des dépendances réelles par
  `externalizeDepsPlugin` d'electron-vite (`electron` est en
  `devDependency`, jamais lu par ce plugin ; l'externalisation venait d'un
  préréglage interne au mode "lib" mono-entrée, contourné dès qu'on fournit
  plusieurs entrées) — `index.js` gonflait de 5,6 Ko à plus d'1 Mo et
  cassait le lancement de l'app. Corrigé en listant explicitement
  `electron` + modules Node natifs + dépendances réelles dans
  `rollupOptions.external` (`electron.vite.config.ts`).

- **Sync Stream `scis` utilisait `SELECT *` — corrigé, mais règle à
  respecter pour toute future table (priorité haute, précédent à ne pas
  reproduire).** Découvert le 2026-08-13 en inspectant directement
  `powersync.db` après le premier test réel : le schéma client PowerSync
  (`apps/desktop/src/main/powersync/schema.ts`) ne restreint que la *vue*
  exposée à l'application, jamais ce qui est physiquement stocké sur
  l'appareil. La table interne `ps_data__scis` contenait le JSON complet
  renvoyé par la requête du stream — `adresse`, `code_postal`, `ville`,
  `telephone`, `nom_gerant`, alors que le schéma client ne déclare que
  `nom`/`regime_fiscal`/`statut`. Sans gravité sur `scis` (aucune de ces
  colonnes n'est sensible), mais le mécanisme est le même quelle que soit
  la table : un `SELECT *` dans un futur stream sur `locataires`,
  `garants` ou `paiements` stockerait en clair sur l'appareil des colonnes
  jamais voulues localement, indépendamment de ce que déclare le schéma
  client.
  **Règle absolue pour la suite** : la requête de chaque Sync Stream
  (dashboard PowerSync) doit toujours lister explicitement les colonnes
  voulues, jamais `SELECT *` — même principe que la projection explicite
  déjà appliquée à `DocumentsService.versDto` (voir plus bas dans cette
  section, entrée "Retours d'API non projetés explicitement") : ne jamais laisser
  un mécanisme bas niveau décider implicitement de ce qui sort du système.
  Le stream `scis` a été corrigé dès la découverte (colonnes explicites
  `id, nom, regime_fiscal, statut`), pour servir de modèle correct au
  copié-collé lors de l'extension par domaine (docs/backlog.md, tâche
  associée), pas de mauvais exemple reproduit par habitude.
  **Distinct de la protection de `journal_audit`** (voir
  docs/data-dictionary.md, section Authentification et autorisation) :
  `journal_audit` est absente de `CREATE PUBLICATION powersync FOR TABLE
  (...)` elle-même — protection structurelle, en amont de toute requête de
  stream, qu'aucun `SELECT *` futur ne pourrait contourner puisqu'aucune
  copie de cette table n'existe côté PowerSync. La règle "colonnes
  explicites" ci-dessus ne s'applique qu'aux tables réellement présentes
  dans la publication — pour celles-ci, la vigilance de rédaction de la
  requête est le seul rempart, contrairement à `journal_audit`.

- **Mesurer le temps de synchro réel du Sync Stream `appartements` (3
  niveaux) une fois un volume de données représentatif disponible — non
  fait faute de données de test suffisantes lors du déploiement initial.**
  Constaté le 2026-08-15 lors du déploiement des Sync Streams `immeubles`
  et `appartements` (sous-requête imbriquée à 3 niveaux : `appartements` →
  `immeubles` → `organisation_sci` → `utilisateurs`, jamais testée à cette
  profondeur auparavant, contre 2 niveaux pour `scis`). Tests 1 et 2
  (données remontées localement, absence d'`identifiant_fiscal`) validés
  avec preuve concrète. Test 3 (temps de réponse) volontairement non fait :
  avec seulement 1 ligne par table (données de seed), `ps_stream_subscriptions`
  et `ps_sync_state` montrent un `last_synced_at` identique pour `scis`,
  `immeubles` et `appartements` — PowerSync synchronise les streams
  souscrits en un seul cycle combiné, sans jalon mesurable par flux à ce
  volume, donc aucune mesure obtenue à ce stade n'aurait été représentative
  d'un vrai coût de requête à 3 niveaux. À refaire quand un volume réel sera
  disponible (ex. migration des ~20 biens réels).
  **Contexte ajouté (2026-08-21)** : la mesure elle-même n'a toujours pas
  été faite — mais des streams bien plus profonds que 3 niveaux ont depuis
  été déployés et testés sans problème observé (`diagnostics` à 6 niveaux,
  `alertes`/`document_expire` jusqu'à 7 niveaux d'imbrication). Ça ne
  remplace pas une vraie mesure sur volume réel, mais l'inquiétude
  initiale sur la profondeur de requête ne s'est pas concrétisée en
  pratique jusqu'ici.

- **Trop-perçu non traité à la résiliation d'un bail réglé en cours de mois
  — résolu (commit `4868648`).** Identifié Module 5, lors de la conception
  de la proration des échéances ; complété après revue par
  financial-logic-reviewer sur ce même chantier. `BauxService.resilier()`
  proratise l'échéance de loyer du mois de `date_fin` uniquement si elle
  est encore `impaye`/`partiel` (`docs/data-dictionary.md`, section baux).
  Deux chemins menaient au même trop-perçu non traité, ni calculé, ni
  signalé, ni remboursé :
  1. L'échéance est déjà réglée intégralement (`statut=paye`) au moment de
     la résiliation : le système ne la touche pas du tout.
  2. L'échéance est `partiel` mais le montant déjà versé (`montant_paye`)
     dépasse le nouveau montant proratisé (plus petit que le montant
     mensuel plein) : le recalcul du statut (`calculerStatutPaiement`) la
     fait alors basculer à `paye`, ce qui est correct en soi (tout ce qui
     est dû est réglé), mais laissait le même trop-perçu résiduel non
     traité que le cas 1.
  Résolu par le chantier "versements & remboursements" (table
  `remboursements`, type `trop_percu`) : `BauxService.resilier()` calcule
  et expose `tropPercu` (les deux chemins ci-dessus, via la même
  comparaison `montantRecu`/`montantProratise` — jamais écrit en base,
  décision D3), `TableauDeBordService.getRemboursementsEnAttente()`
  recalcule la même chose à la volée pour rester visible tant qu'aucun
  remboursement ne le couvre, et `RemboursementsSection`
  (`apps/desktop/src/renderer/src/patrimoine/BailTabs.tsx`) affiche le
  bandeau "Trop-perçu signalé" avec bouton "Créer le remboursement" sur
  tout bail résilié concerné — même pattern que le remboursement du dépôt
  de garantie, toujours un acte humain explicite via
  `RemboursementsService.create()`, jamais d'automatisation silencieuse.
  Confirmé visuellement dans Electron le 2026-08-24.

- **Remboursement du dépôt de garantie — modélisé sommairement, motif de
  retenue toujours insuffisant — résolu (2026-08-24).** Le chantier
  "versements & remboursements" avait modélisé le remboursement lui-même
  (table `remboursements`, type `depot_garantie`), avec un simple champ
  `commentaire` texte libre pour justifier un écart entre montant reçu et
  montant remboursé — jugé insuffisant (pas de catégorie exploitable pour
  des statistiques ou un futur contentieux, pas de pièce jointe possible).
  L'utilisateur avait redemandé ce point explicitement le 2026-07-30.
  Résolu par l'ajout d'un motif structuré (`remboursements.motif_retenue`,
  enum `degradation_locative` \| `reparations_locatives_non_effectuees`
  \| `charges_impayees` \| `loyers_impayes` \| `autre`, catégories issues
  de la pratique/jurisprudence — la loi n° 89-462 art. 22 impose une
  justification mais aucune nomenclature) et d'une pièce jointe chiffrée
  (4 colonnes dédiées sur `remboursements`, pas une 7e cible sur le lien
  polymorphe `documents` — relation 1:1 stricte, aucun cycle de vie à
  gérer, voir `docs/data-dictionary.md`, section "Motif de retenue dépôt de
  garantie"). Les deux sont exigés ensemble uniquement pour une retenue
  réelle (`type=depot_garantie` ET `montant_rembourse < montant_origine`),
  validé dans `RemboursementsService.create()`, rejet strict sinon.

- **Aucune validation que `date_fin` ≥ `date_debut` à la résiliation —
  corrigé.** (Identifié par financial-logic-reviewer lors du correctif
  "Cas B" de `BauxService.resilier()`, gap préexistant dans le code
  d'origine du Module 5 — pas introduit par ce correctif.)
  `ResilierBailDto` ne validait que le format de `dateFin`
  (`@IsDateString()`), jamais son ordre chronologique par rapport au début
  réel d'occupation du bail. `resilier()` rejette désormais explicitement
  (`ConflictException`) toute `dateFin` antérieure à `bail.dateDebut`,
  avant tout effet de bord, comparé contre `date_debut` (le vrai début
  d'occupation) et non `date_activation` (purement administrative — voir
  `docs/data-dictionary.md`, section baux).
  **Bug distinct découvert au passage par cette même revue, corrigé dans le
  même correctif** : le "Cas A" de `resilier()` (une échéance couvre déjà
  le mois de résiliation) reproratisait `echeanceDuMois.montant` tel quel
  plutôt que de le recalculer depuis `loyer_mensuel`/`provisions_charges`.
  Si cette échéance était l'échéance d'**entrée** (déjà proratisée depuis
  `date_debut`) et que la résiliation tombait dans le **même mois
  calendaire** que `date_debut`, le montant était reproratisé une seconde
  fois — double-décote silencieuse (~238,80 € facturés au lieu de ~29,03 €
  dans le scénario testé : bail de 900 €/mois entré et résilié le même
  jour). Corrigé en unifiant le calcul (une seule formule, avant la
  branche Cas A/Cas B, avec `date_debut` systématiquement passé en repère
  d'occupation à `calculerProrataOccupationPartielle`) plutôt qu'en
  gardant deux formules indépendantes susceptibles de diverger à nouveau —
  voir `docs/data-dictionary.md`, section baux, pour le détail de
  l'exception "même mois calendaire". Testé
  (`locataires-baux.integration.spec.ts`) : rejet explicite avec vérification
  qu'aucun état n'est modifié, cas limite `dateFin === dateDebut` avec
  montant exact vérifié, non-régression des 3 scénarios de prorata
  préexistants.

- **Versioning des documents (historique des versions) — résolu.** Prévu au
  cahier des charges initial, jamais retranscrit dans le backlog détaillé du
  Module 4 lors de la Phase 10 (écart de transcription, pas une décision de
  scope délibérée), confirmé hors périmètre du Module 4 MVP tel que
  construit à l'époque. Implémenté depuis : `document_precedent_id`
  (auto-référence nullable vers `documents.id`) chaîne un nouvel upload à la
  version qu'il remplace ; `DocumentsService.remplacerDocument()` crée la
  nouvelle ligne puis archive l'ancienne (même mécanisme que `archiver()`)
  dans la même transaction — jamais de suppression physique, jamais deux
  versions `valide` simultanées dans une même chaîne. Endpoint dédié `POST
  /documents/:id/remplacer`. Seule la version courante (non archivée) peut
  être remplacée ; un upload sans lien de version reste toujours possible
  via `DocumentsService.upload()`, y compris pour une entité ayant déjà un
  document archivé manuellement. Voir docs/data-dictionary.md, section
  documents, pour le détail. Affichage d'un historique de versions côté
  desktop : hors périmètre, sujet UX futur.

- **Tableau de bord — dépenses réelles, rentabilité nette et comparaison
  provisions/charges réelles impossibles** tant qu'aucun module de suivi
  des charges/travaux n'existe (Modules 6/9 du cahier des charges initial,
  jamais construits en MVP). Le Module 7 affiche donc un revenu **brut**
  (aucune dépense déduite) et des "provisions collectées" sans comparaison
  aux charges réelles, explicitement étiquetés comme tels pour ne pas
  laisser croire à une rentabilité nette ou une régularisation qui
  n'existent pas. À réévaluer une fois le futur module "Suivi des charges
  et fiscalité" construit (voir section "Modules futurs" ci-dessous).

- **Paiement réglé en plusieurs versements — non représentable tel quel —
  corrigé** (identifié lors de la conception du graphique "Revenus
  locatifs", Module 7 ; limite préexistante du modèle `paiements`, pas
  introduite par ce module ; résolu par le chantier "versements &
  remboursements", `docs/data-dictionary.md"). Une ligne `paiements` ne
  portait qu'un seul couple (`montant_paye`, `date_paiement`) — chaque
  appel à `PaiementsService.enregistrer()` (méthode supprimée depuis)
  écrasait la valeur précédente plutôt que de l'additionner. Un règlement
  en deux versements sur des dates différentes (ex. 400 € le 5, puis
  400 € le 20 pour une échéance de 800 €) ne conservait que le dernier
  appel : tout graphique basé sur la date attribuait alors la totalité à
  la dernière date, pas à la répartition réelle dans le temps. Résolu par
  la table `versements` (un paiement peut désormais avoir plusieurs
  lignes de règlement, chacune attribuée au mois de sa propre date) — les
  colonnes legacy `montant_paye`/`mode`/`date_paiement`/
  `reference_rapprochement` ont été retirées de `paiements` à la Phase 3
  (contract) de ce chantier.

- **Checklist documentaire — backend résolu (2026-08-24), pendant desktop
  restant.** Prévue au cahier des charges initial ("checklist
  documentaire", "indicateur visuel documents manquants"), jamais
  implémentée jusqu'ici : identifié en concevant la carte "Documents
  expirés" du Module 7, qui n'affichait donc que les documents expirés
  (statut déjà calculé), jamais "manquants". Portée simple retenue (pas
  de distinction obligatoire/recommandé) : DPE/élec-gaz/CREP/ERP par
  appartement, pièce d'identité par locataire actif et par garant actif —
  voir `docs/data-dictionary.md`, section "Checklist documentaire", pour
  le détail (règle de complétude, calcul à la volée, et le blocage
  découvert en cours de route : ajout de `garant` comme 7e cible du lien
  polymorphe `documents.entite_type`, absent jusque-là). Reste à faire :
  la carte sur le Tableau de bord desktop, et un moyen d'attacher un
  document à un garant depuis l'UI (inexistant aujourd'hui, contrairement
  à locataire/appartement).

- **Retours d'API non projetés explicitement — RÉSOLU (constaté le
  2026-08-26).** Découvert en corrigeant `DocumentsService.versDto`
  (2026-08-10, `chemin_stockage` — une clé de stockage interne — fuyait
  vers le frontend via un `...document` brut). Grep systématique sur
  `apps/backend/src/**/*.service.ts` avait alors identifié 13 autres
  services renvoyant une ligne Drizzle (`.select()`/`.returning()`)
  directement ou via spread, à l'API, sans liste blanche de champs.
  **En reprenant cette entrée le 2026-08-26 (migration bien, Étape 4)
  pour traiter `appartements.service.ts`/`immeubles.service.ts` : les
  13 fichiers listés à l'origine ont TOUS déjà une méthode `versDto`
  explicite** (vérifié par grep direct sur chacun) — traités au fil de
  l'eau au cours de chantiers ultérieurs sans qu'aucun ne pense à revenir
  corriger cette entrée. Liste d'origine, tous déjà résolus :
  `etats-des-lieux.service.ts`, `appartements.service.ts`,
  `scis.service.ts`, `immeubles.service.ts`, `baux.service.ts`,
  `garants.service.ts`, `remboursements.service.ts`,
  `paiements.service.ts`, `versements.service.ts`,
  `alertes-config.service.ts`, `equipements.service.ts`,
  `bail-locataires.service.ts`, `locataires.service.ts`.

  Cas apparenté, à surveiller séparément : `apps/backend/src/users/
  users.service.ts` (`findByEmail`/`findById`) renvoie aussi la ligne
  brute — donc `mot_de_passe_hash` — mais reste sans risque aujourd'hui
  car aucun `UsersController` n'existe et ses deux seuls appelants
  (`AuthService.validateUser`, `ScisService`) re-projettent avant de
  renvoyer quoi que ce soit plus loin. Le jour où un endpoint utilisateur
  est exposé directement, vérifier qu'il ne réutilise pas ces méthodes
  telles quelles.

- **Bug de backfill initial PowerSync — résolu par contournement
  (2026-08-20).** Découvert sur le Sync Stream `indices_irl` : la donnée
  vide en base (job planifié jamais déclenché en production, task #159
  toujours pending) a d'abord été corrigée (`POST
  /indices-irl/executer-job` déclenché manuellement contre Scaleway,
  1 ligne réelle 2026/T2/148.37 créée) — mais le Sync Stream est resté
  bloqué à `total:0/downloaded:0` malgré tout confirmé par ailleurs :
  table dans la publication Postgres, REPLICA IDENTITY identique aux
  tables fonctionnelles, souscription active côté client, redéploiement
  avec nouveau hash de définition (sans effet — le bucket
  `elements_inventaire_meuble` s'est régénéré normalement au même
  redéploiement, `indices_irl` jamais initialisé), dashboard PowerSync
  "All clear".
  Cause identifiée par élimination : le **backfill initial** du snapshot
  logique Postgres n'a pas capté cette ligne, née *avant* le déploiement
  du stream — problème connu de la réplication logique Postgres/PowerSync
  dans certaines conditions (ordre entre création de la publication et
  écriture de la donnée, ou redémarrage du slot de réplication
  entretemps). Vérifié par un test décisif : une ligne insérée *après*
  coup (`annee=9999, trimestre=9`, marqueur de test) s'est répliquée
  normalement (`total:1/downloaded:1`) alors que la ligne préexistante
  restait invisible — la réplication continue fonctionne, seul le
  backfill initial est en cause.
  **Contournement appliqué** : suppression ciblée par `id` de la ligne
  réelle jamais captée (`apps/backend/scripts/
  delete-indices-irl-backfill-manquant.ts`, script jetable, DELETE
  explicite sur deux lignes précises — jamais un DELETE générique sur la
  table), puis re-déclenchement de `POST /indices-irl/executer-job` pour
  la recapter comme une écriture neuve (nouvel `id`, `date_recuperation`
  reflétant la vraie date de cette nouvelle captation). `indices_irl` est
  la seule table de ce chantier où un `DELETE` a été jugé acceptable :
  aucune contrainte référentielle ne pointe vers `indices_irl.id`
  (vérifié), et la table n'a de toute façon pas de mécanisme d'archivage
  standard (`statut`/`archived_at`) par design.
  **À surveiller pour tout futur Sync Stream déployé avant que sa
  première donnée n'existe** : si une table reste bloquée à
  `total:0/downloaded:0` malgré souscription active et donnée source
  confirmée, tester d'abord si une écriture *nouvelle* se réplique
  (signe de backfill cassé plutôt qu'un problème de réplication
  générale) avant de chercher ailleurs.
  **Incident en cours de route (2026-08-20)** : la ligne réelle
  2026/T2/148.37 a disparu une seconde fois, de façon inattendue, avant
  même d'être supprimée volontairement par le contournement ci-dessus
  (`delete-indices-irl-backfill-manquant.ts` a constaté son absence au
  lieu de la supprimer lui-même). Cause non confirmée avec certitude.
  Hypothèse la plus probable, non prouvée : `bail-document-docx
  .integration.spec.ts` exécute un `DELETE FROM indices_irl` sans
  condition dans deux tests (protégé en théorie par une transaction
  annulée en `afterEach`) — si ce fichier avait tourné à un moment donné
  avec `DATABASE_URL` pointant Scaleway et que le `ROLLBACK` n'avait pas
  abouti (process interrompu avant la fin), la suppression serait restée
  définitive. Pistes explorées et écartées faute de preuve : ni un
  `pnpm test`/`pnpm --filter backend test` lancé manuellement par le
  propriétaire ou par l'agent durant ce chantier, ni un hook Git
  (aucun hook actif dans `.git/hooks/`, uniquement des `.sample`), ni le
  workflow GitHub Actions (`DATABASE_URL` codé en dur vers le Postgres
  éphémère du runner, aucun accès réseau ni secret vers Scaleway). Aucune
  trace dans `journal_audit` (table non instrumentée pour ce type
  d'événement — l'enum `journal_audit_action` n'a même pas de valeur
  "suppression"). **Garde-fou ajouté en prévention** (pas en réponse
  prouvée à cet incident) :
  `apps/backend/src/test-utils/transactional-test.ts`,
  `createTransactionalTestHooks` refuse désormais de démarrer si
  `DATABASE_URL` contient l'IP Postgres de production Scaleway
  (`212.47.241.9`) — protège les 13 fichiers de test d'intégration qui
  utilisent ce helper, pas seulement `bail-document-docx`.
  **Suivi (2026-08-21)** : aucune récidive observée sur le reste du
  chantier PowerSync depuis cet incident — les domaines Documents, État
  des lieux et Alertes se sont tous déployés et testés sans problème
  similaire jusqu'à la clôture complète du chantier.

- **Photos d'origine stockées avec leurs métadonnées, dont le GPS — à traiter
  au chantier RGPD (noté le 2026-11-01).** Seules les images insérées dans les
  documents sont nettoyées. Les fichiers d'origine, chiffrés dans le stockage,
  gardent leur EXIF. Piste : nettoyage à l'upload, à arbitrer avec la perte de
  l'original. **Clos le 2026-12-18 (décision 57 de Jimmy)** : réglé par le
  défaut C2 (lot 3, décision 11), position GPS retirée de chaque photo JPEG
  à l'envoi.

- **Adresses e-mail conservées dans `etat_des_lieux_envoi` — à traiter au
  chantier RGPD (noté le 2026-11-01).** La preuve de remise garde
  `adresse_utilisee` et `nom_destinataire`, y compris après le départ du
  locataire, et la table refuse toute suppression (trigger). À décider avec
  un avis juridique : durée de conservation, et anonymisation par `UPDATE`
  de ces deux colonnes (`message_communication.email_destinataire` et
  `piece_jointe_message` sont concernés de la même façon). Même réouverture
  que `locataires.anonymise_le` ci-dessous.

- **`locataires.anonymise_le` — promesse documentaire retirée, colonne
  conservée (audit 2026-09-22).** Colonne présente depuis la création de
  la table (2026-07-27, `feat: Module 3 — Locataires & Baux`), documentée
  depuis comme mécanisme d'anonymisation RGPD mais jamais implémenté côté
  code — aucun endpoint, job planifié, ou logique de neutralisation ne
  pose ou n'exploite ce champ, et aucun déclencheur n'a même jamais été
  précisé (ni délai automatique, ni action manuelle). Décision : Jimmy
  n'a pas de réponse juridique sur ce que le RGPD exige concrètement ici
  (délai de conservation, droit à l'effacement) — plutôt que de laisser
  cette promesse non tenue trainer indéfiniment dans la documentation,
  `docs/app-spec.md` et `docs/data-dictionary.md` ne la présentent plus
  comme un mécanisme prévu. La colonne reste en base (aucune suppression,
  aucune migration) : elle pourra servir le jour où un avis juridique
  précisera ce qui doit réellement se passer. Réouverture de ce point
  conditionnée à cet avis, pas à une prochaine itération du produit.
  Corrigé au passage : `apps/desktop/src/renderer/src/locataires/api.ts`
  déclarait `anonymiseLe` dans le type frontend `Locataire` alors que le
  backend ne l'envoie jamais (`LocatairesService.versDto()`) et qu'aucun
  composant ne le lit — champ mort retiré du type.

- **Sync Stream `documents` incomplet sur la branche `etat_des_lieux` —
  résolu (2026-08-21).** `documents.entite_id` est une référence
  polymorphe sur 6 cibles (`sci`, `immeuble`, `appartement`, `locataire`,
  `bail`, `etat_des_lieux`). Le Sync Stream `documents` (et
  `diagnostics`, filtré par `document_id IN (documents)`) n'a couvert que
  les 5 branches connues entre le 2026-08-20 et le 2026-08-21 —
  `etat_des_lieux` était exclue, le domaine État des lieux n'ayant pas
  encore de Sync Stream lui-même. La 6e branche (filtrage vers
  `etats_des_lieux`, même chaîne que `baux`) a été ajoutée aux deux
  requêtes dans `docs/powersync-sync-streams.yaml`.

- **Chantier PowerSync — extension par domaine : terminé (2026-08-21).**
  Les 8 domaines prévus ont tous été traités et déployés, domaine par
  domaine : Patrimoine (scis/immeubles/appartements/equipements),
  Locataires & baux (baux/garants/bail_locataires/locataires), Finances
  (paiements/versements/remboursements), Alertes
  (parametres_alertes puis alertes elle-même, terminée en dernier),
  Références globales (indices_irl/elements_inventaire_meuble), Documents
  (documents/diagnostics), État des lieux (12 tables). Une seule
  exclusion volontaire et permanente (au 2026-08-21 ; s'y ajoutent depuis
  le 2026-10-18 `candidat`, `connexion_gmail` et `boite_mail_dediee`) :
  `comptes_bancaires_sci`, jamais de Sync Stream (IBAN/BIC chiffrés,
  consultation exclusivement via
  l'endpoint authentifié dédié, voir plus bas). **32 Sync Streams au
  total (29 au 2026-08-21)** — `docs/powersync-sync-streams.yaml` fait foi comme source de
  vérité versionnée de ce qui est réellement déployé dans le dashboard
  PowerSync, pas ce fichier.

- **Aucun scoping par organisation sur les `findAll()` de la quasi-totalité
  des services backend — trou multi-tenant latent, sans risque aujourd'hui
  (une seule organisation réelle en usage), mais bloquant avant toute
  ouverture à plusieurs organisations réelles (commercialisation SaaS).**
  Découvert le 2026-08-31 pendant l'extension notifications de Tâches :
  `TachesService.findAll()` ne filtrait par aucune organisation, et un
  audit du même défaut sur le reste du backend (grep `async findAll(` sur
  `apps/backend/src/*/*.service.ts`) montre qu'il ne s'agit pas d'une
  exception isolée mais du comportement par défaut de tous les services
  `findAll()` du projet : `BienService`, `AppartementsService`,
  `BauxService`, `ImmeublesService` (legacy), `DocumentsService`,
  `PaiementsService`, `VersementsService`, `RemboursementsService`,
  `GarantsService`, `LocatairesService`, `ScisService`,
  `EquipementsService`, `BailLocatairesService`, `AlertesService`,
  `AlertesConfigService`. Seul `TachesService.findAll()` est corrigé à ce
  jour (`apps/backend/src/taches/taches.service.ts`) — sert de référence
  du correctif à répliquer : résoudre `organisationId` via
  `RequestContextService.getUtilisateurId()` (posé par le
  `JwtAuthGuard` global sur toute requête HTTP réelle, voir
  `apps/backend/src/auth/auth.module.ts`) → `UsersService.findById()`,
  filtrer dès que résolu, ne rien filtrer hors contexte HTTP (scripts,
  tests appelant le service directement — même tolérance que le reste des
  champs d'audit déjà dépendants de `getUtilisateurId()`, ex.
  `mettreAJourAvecAudit`). Test de référence : la description "findAll()
  ne renvoie que les tâches de l'organisation de l'utilisateur authentifié
  en contexte" dans `taches.integration.spec.ts` (deux organisations,
  `executerAvecContexte` pour simuler chaque utilisateur).
  **Point important pour le correctif futur** : contrairement à `tache`,
  la plupart des tables listées ci-dessus n'ont **pas** de colonne
  `organisation_id` directe — seules `bien`, `tache`, `revision_loyer` et
  `modele_courrier` en portent une aujourd'hui (voir
  docs/data-dictionary.md). Pour `BienService`, le correctif serait aussi
  direct que pour Tâches (colonne déjà présente, juste jamais filtrée).
  Pour tous les autres, il faudrait remonter la chaîne de clés étrangères
  jusqu'à `bien.organisation_id` (`appartements.bien_id` → 1 jointure ;
  `baux.appartement_id` → `appartements.bien_id` → 2 jointures ;
  `paiements`/`versements`/`remboursements`/`garants`/`equipements` via
  leur `bail_id`/`appartement_id` → 3 jointures ou plus), ou passer par
  `scis`/`organisation_sci` pour ce qui dépend d'une SCI plutôt que d'un
  bien direct. `DocumentsService` est un cas à part : `entite_id` est une
  référence polymorphe (6 cibles), donc pas une seule chaîne de jointure
  mais un branchement par `entite_type`. Pas de décision prise sur
  l'approche (jointures répétées vs. dénormaliser `organisation_id` sur
  davantage de tables, à la manière de `tache`/`bien`) — à trancher au
  moment de traiter cette dette, pas maintenant.

- **L'échéance d'ENTRÉE générée par `BauxService.activer()` ne renseignait
  pas `paiements.loyer_hors_charges`/`paiements.charges` — corrigé
  (2026-09-17).** Découvert le 2026-08-31 en implémentant la quittance
  mensuelle (Module Tâches, Étape 4, docs/data-dictionary.md section
  "Quittance mensuelle") : seul `AlertesJobService.genererEcheancesRecurrentes`
  (échéances des mois suivants) figeait ces deux colonnes ; l'échéance du
  premier mois (générée à l'activation, potentiellement proratisée si
  `dateDebut` ne tombe pas le 1er) ne les renseignait pas, bloquant
  systématiquement la quittance du tout premier mois d'un bail
  (`validerCompletudeGenerationQuittance`, comportement voulu — jamais un
  montant recalculé deviné sur ce document — mais un vrai manque
  fonctionnel, pas seulement une limite théorique).

  **Corrigé** via `calculerDecompositionEcheanceEntree`
  (packages/core/src/baux/echeances.ts), appelée depuis
  `BauxService.activer()` : `charges` proratisé normalement avec
  `calculerProrataOccupationPartielle` (troncature), `loyerHorsCharges`
  DÉRIVÉ par soustraction du montant total déjà proratisé
  (`montant - charges`) plutôt que proratisé indépendamment — même
  principe que `calculerLoyerNetRecuEcheance`, qui dérive sa seconde
  composante par soustraction précisément pour garantir cette exactitude.
  Règle de résolution actée avec l'utilisateur avant implémentation :
  `loyerHorsCharges + charges === montant` toujours exactement vérifié ;
  l'écart d'arrondi éventuel entre deux troncatures indépendantes (jusqu'à
  1 centime) est absorbé sur la composante loyer, jamais laissé divergent
  sur un document à valeur probante. Tests réels : `packages/core`
  (troncature normale, dérivation par soustraction, absence de provisions,
  invariant `loyerHorsCharges + charges === montant`) et intégration
  Postgres réelle (`quittance-document-docx.integration.spec.ts`,
  génération réussie de la quittance de l'échéance d'entrée).

- **Migration `0042_broad_revanche.sql` (contrainte `bien_sci_id_coherent`
  actualisée) a échoué une première fois sur Scaleway — résolu (2026-09-05).**
  L'audit préalable (2026-08-31) avait identifié le bon risque —
  `nom_proprietaire IS NOT NULL` requis pour `proprietaire_type =
  'personne_physique'`, deux biens fixtures de ce type déjà présents sur
  Scaleway (`01a04418-ab17-7a65-841e-0ed05c3abfff`,
  `01a04419-b239-723a-a4aa-b1612d3957f2`) — mais la requête de vérification
  avait été donnée à exécuter *avant* la migration, ce qui est impossible :
  `nom_proprietaire` n'existe pas tant que la migration qui l'ajoute n'a pas
  tourné. Résultat : la tentative de déploiement a échoué sur la validation
  de la contrainte (`ADD CONSTRAINT` valide toutes les lignes existantes par
  défaut), et comme `drizzle-kit migrate` regroupe **toutes** les migrations
  plus récentes que la dernière enregistrée dans **une seule transaction**
  (vérifié dans `node_modules/drizzle-kit/api.js`, `PgDialect.migrate` — la
  décision de rejouer une migration est basée uniquement sur la comparaison
  de `created_at`/`folderMillis`, jamais sur le hash du contenu), tout a été
  annulé — pas seulement 0042.
  **Découverte en cours de diagnostic** : la dernière migration réellement
  appliquée sur Scaleway n'était pas 0041 comme supposé initialement (erreur
  de raisonnement non vérifiée, corrigée après coup), mais **0037** —
  confirmé sans ambiguïté par comparaison du hash sha256 réel de
  `drizzle.__drizzle_migrations` avec le hash calculé du contenu commité de
  chaque migration candidate (`git show HEAD:<fichier> | sha256sum`), plutôt
  que par déduction depuis un timestamp. Six migrations (0038 à 0043 :
  `tache`, `modele_courrier`, `revision_loyer`, l'index unique titulaire sur
  `bail_locataires`, `bien.nom_proprietaire`, `connexion_gmail`) ont donc dû
  être validées et rejouées ensemble, pas seulement les deux liées au
  chantier Gmail — l'index unique titulaire (0041) valide aussi les données
  existantes à la création et aurait pu échouer de la même façon si un bail
  réel avait eu plusieurs titulaires actifs (vérifié négatif avant retry).
  **Corrigé** : migration `0042_broad_revanche.sql` amendée (contenu déjà
  commité, jamais appliqué ailleurs qu'en dev local où le backfill est un
  no-op sans effet, donc sans risque de désynchronisation — la décision de
  rejeu de `drizzle-kit` étant basée sur le timestamp, pas le hash) pour
  inclure le backfill `nom_proprietaire = 'TEST — <adresse>'` des deux
  fixtures, scopé par ID exact, entre l'`ADD COLUMN` et l'`ADD CONSTRAINT` —
  les deux statements s'exécutent dans la même transaction, donc le backfill
  voit la colonne fraîchement ajoutée et la contrainte voit les valeurs
  fraîchement backfillées. Rejouée avec succès sur Scaleway le 2026-09-05,
  les 6 migrations enregistrées, toutes les tables/objets confirmés présents.
  **Leçon pour toute future migration touchant une contrainte de données sur
  Scaleway** : jamais supposer quelle est la dernière migration réellement
  appliquée — toujours vérifier `drizzle.__drizzle_migrations` directement
  (et comparer par hash de contenu si le moindre doute), et se rappeler
  qu'un backfill de données ne peut jamais précéder la migration qui crée la
  colonne — il doit être *dans* la même migration, entre les deux DDL
  concernés.

- **`GoogleOAuthService.recupererEmailCompte` supposait que `users.getProfile`
  fonctionnait avec le seul scope `gmail.send` — tentative de correction
  abandonnée le 2026-09-16.** Constaté le 2026-09-01 en implémentant le
  flux OAuth2 Gmail (Module Tâches, Étape 3, docs/data-dictionary.md
  section Gmail) : `gmail.send` est un scope volontairement étroit (accès
  en écriture seule à l'envoi, aucun droit de lecture) qui ne couvre très
  probablement pas `users.getProfile`, même pour de simples métadonnées de
  compte. Le 2026-09-04, avant tout test réel, le code a été modifié pour
  décoder le claim `email` de l'`id_token` OpenID Connect à la place
  (scopes `openid`/`email` ajoutés à la demande de consentement). **Cette
  piste a été abandonnée le 2026-09-16** : en tentant d'ajouter ces scopes
  à l'écran de consentement OAuth (Google Cloud Console), Jimmy s'est
  heurté à une exigence de vidéo de démonstration bloquante pour la
  vérification de l'app — jugée disproportionnée, décision de revenir à
  `gmail.send` seul (déjà fonctionnel, déjà testé en conditions réelles
  pour l'envoi). Plus aucune action requise côté Google Cloud Console.
  `recupererEmailCompte`/`users.getProfile` n'ont pas été restaurés dans le
  code (le flux est resté dormant, voir docs/data-dictionary.md, section
  Gmail, pour le détail de l'incohérence code/configuration qui en
  résulte).

- **Scoping multi-organisation incomplet — chantier de mise en conformité
  démarré le 2026-09-18, clôturé le 2026-09-22.** Audit préalable en
  lecture seule (aucune modification) : la quasi-totalité des `findAll()`
  backend ne filtrait pas par organisation, tous les `findById()` étaient
  lisibles par id connu sans vérification d'appartenance, et la chaîne
  complète des écritures (update/archive/create) acceptait des id
  étrangers sans contrôle — risque nul en usage réel (une seule
  organisation), mais bloquant avant tout SaaS multi-utilisateur. Traité
  en commits successifs, chacun soumis à Jimmy avant le suivant :
  - **Commits 1-3** : `organisationId` dans le JWT, mécanisme centralisé
    d'accès (`RequestContextService.getOrganisationId()`, sans lookup DB),
    migration des services déjà partiellement scopés + garde-fou rejetant
    un JWT authentifié sans `organisationId` (voir docs/data-dictionary.md,
    section Authentification, pour le détail du Commit 1).
  - **Commit 4** : tous les `findAll()` non filtrés scopés (chaîne
    patrimoniale, finances — priorité à `rapprocherCsv` qui pouvait
    proposer une ligne de relevé contre l'échéance impayée d'une autre
    organisation —, `DocumentsService.findAll` polymorphe à 11
    `entiteType`, les 7 méthodes de `TableauDeBordService`).
  - **Catégorie A/B** : tous les `findById()` et toutes les divulgations
    de contenu sensible par id corrigés — cas le plus sévère,
    `ComptesBancairesSciService.findBySciIdDecrypted` déchiffrait IBAN/BIC
    réels pour n'importe quel `sciId` ; puis génération/téléchargement de
    documents (bail, quittance, pièce justificative) et l'ensemble des
    `findById()` restants (colonne directe, jointures vers `bien`,
    `DocumentsService` polymorphe).
  - **Catégorie C** : toutes les écritures par id (update/archive/effets
    de bord) protégées — `TachesService.appliquerRevision`/
    `envoyerNotification` en premier (réécriture de loyer avec historique
    falsifié, envoi d'email avec pièce jointe financière étrangère), puis
    l'ensemble des update/archive simples ou à jointure et
    `EtatsDesLieuxService` (updateHeader + 11 submitX, documents à valeur
    légale).
  - **Catégorie E** : toutes les vérifications d'existence à l'écriture
    corrigées pour les id étrangers optionnels ou obligatoires (13
    priorités E1-E6d) — deux risques distincts traités : injection d'une
    donnée directement dans le dossier d'une autre organisation
    (`GarantsService.create`, `BienService.create`, cinq autres `create()`,
    `VersementsService.ajouter`, `DocumentsService.verifierEntiteExiste`)
    et fuite nominative via un champ optionnel non vérifié bien que la
    donnée elle-même reste correctement scopée (Candidats, Messagerie,
    EvenementsCalendrier — aggravé par la republication via le flux ICS
    public —, Sinistres). Deux créations avaient été oubliées
    (`POST /bail-locataires`, `POST /etats-des-lieux`) : corrigées après
    coup le 2026-11-22 (`ce981f9`, voir « Petites suites »).

  `alertes` (aucune colonne ni FK vers organisation) : traité après coup
  (audit puis implémentation, 2026-10-03) — résolution polymorphe via
  `entiteId`/`type` (5 cas) extraite dans `OrganisationResolutionService`
  (partagé avec `DocumentsService`, qui l'exposait jusque-là en privé) ;
  `AlertesService.findAll` scopée en lecture, `traiter`/`ignorer` protégées
  en écriture (même principe que la Catégorie C), `AlertesJobService`
  non affecté (itération globale volontaire, déjà correct).

  Hors périmètre, explicitement : `parametres_alertes` (config globale
  volontaire, 4 lignes), `indices_irl` (donnée publique INSEE),
  `elements_inventaire_meuble` (catalogue partagé par design), les jobs
  `@Cron` (itération globale volontaire, déjà corrects).

  Un point restait ouvert, noté séparément, hors du périmètre de ce
  chantier : `RemboursementsService.create()` ne vérifiait pas que
  `dto.paiementId` appartient au même bail que `dto.bailId` — un paiement
  d'un autre bail de la **même** organisation restait accepté, faussant
  potentiellement le calcul du plafond de remboursement (signalé sans être
  corrigé à la Priorité E3, sujet distinct du scoping multi-organisation).
  **Corrigé le 2026-09-22** : `dto.paiementId`, quand fourni, doit
  désormais appartenir au bail désigné par `dto.bailId`, sous peine de
  `BadRequestException` (incohérence de saisie, distincte des 404
  "introuvable"/"autre organisation") — vérifié avant tout calcul de
  plafond. Revue `financial-logic-reviewer` passée sans point bloquant.

  Reste ouvert, hors du périmètre de ce chantier : l'absence de viewer
  Word intégré pour prévisualiser un `.docx` généré (bail/quittance/état
  des lieux) sans quitter l'application — fonctionnalité souhaitée, jamais
  dans le périmètre de ce chantier.

- **Deux tests `sinistre_stagnation` instables en intégration — résolu
  (commit `120e1a2`).** Constaté le 2026-10-12 : `alertes.integration.spec.ts`,
  "un sinistre archivé referme une alerte déjà active" et "un changement
  réel de statut (dateChangementStatut avancée) referme puis peut rouvrir
  l'alerte" échouaient de façon reproductible. Cause confirmée par requête
  directe sur le Postgres de dev : une ligne réelle `alertes`
  (`type='sinistre_stagnation'`, id `01a0f10e-5d5a-7ab2-98f3-33dc9aaed460`,
  créée le 2026-09-30, provenant d'un vrai sinistre de Jimmy) persiste dans
  la base de dev locale — celle que ces tests d'intégration utilisent
  directement. Les deux tests en échec appelaient `alertesService.findAll({
  type: "sinistre_stagnation" })` **sans filtrer par `entiteId`** et
  destructuraient directement le premier élément — hors contexte HTTP
  (sans filtrage par organisation), la ligne réelle de Jimmy était donc
  retournée au même titre que la ligne fraîchement créée par le test, sans
  garantie sur l'ordre de retour. **Correctif étendu à 16 assertions de
  même profil** (pas seulement les 2 en échec) : `alertes.integration.spec.ts`
  — `sinistre_stagnation` (2 tests) et `bail_fin_proche` (5 appels,
  lignes 461/487/509/545/553) ; `taches.integration.spec.ts` —
  `entretien_equipement` (2), `impaye` (2), `revision_loyer` (3),
  `regularisation_charges` (2). Chaque assertion filtre désormais par
  `entiteId`/`bailId`/`appartementId` de la fixture du test, jamais un
  `findAll()` non filtré. Aucune ligne de la base de dev modifiée.

- **Deadlock intermittent en intégration parallèle — mécanisme identifié
  et corrigé (2026-10-23).** 1 occurrence sur 7 lancements de la suite
  d'intégration sur base vide (2026-10-13, `pnpm test:integration:clean`,
  Postgres jetable port 5434) : `taches.integration.spec.ts`,
  "document_expire (cas bail) : titulaire résolu directement via bailId —
  notification générée" a échoué avec `PostgresError: deadlock detected`.
  Jamais reproduit depuis à cette date (6 lancements supplémentaires verts,
  dont 5 consécutifs). Jamais observé en CI (20 derniers runs vérifiés via
  `gh run list`/`gh run view --log-failed`, aucune mention de deadlock) ni
  sur la base de dev 5433 (3 exécutions complètes de la suite dans la même
  période, toutes vertes). Piste explorée à l'époque, jamais confirmée :
  `modele_courrier.code` (`packages/db/src/schema/modele-courrier.ts`),
  contrainte `UNIQUE` globale, écrit avec la même valeur
  `code: "revision_loyer"` par `taches.integration.spec.ts` (ligne 1113) et
  `taches-scoping.integration.spec.ts` (ligne 478) — mais aucun second
  verrou complétant un cycle n'avait été identifié pour le test qui avait
  effectivement échoué (qui n'écrit que `code: "document_expire"`, jamais
  `revision_loyer`).

  **Première capture réelle du DETAIL exact (2026-10-23)**, lors d'un
  nouveau lancement de `pnpm test:integration:clean` — cette fois sur
  `parametres_alertes`, log Postgres sauvegardé et conservé
  (`tmp/test-integration-postgres-2026-10-23T07-24-54-089Z.log`) :
  ```
  ERROR:  deadlock detected
  DETAIL:  Process 144 waits for ShareLock on transaction 1912; blocked by process 156.
      Process 156 waits for ShareLock on transaction 1910; blocked by process 144.
      Process 144: insert into "parametres_alertes" (...) values (...) on conflict do nothing returning ...
      Process 156: insert into "parametres_alertes" (...) values (...) on conflict do nothing returning ...
  ```

  **Mécanisme confirmé par lecture du code** (contrairement au cas du
  2026-10-13, jamais prouvé) : `AlertesConfigService.creerAvecDefaut()`
  (`apps/backend/src/alertes/alertes-config.service.ts:98-102`) peuple
  `parametres_alertes` à la volée au premier accès, une ligne à la fois,
  via `INSERT ... ON CONFLICT DO NOTHING`. 5 fichiers d'intégration
  déclenchent ce premier accès en instanciant directement
  `AlertesJobService` (`alertes.integration.spec.ts`,
  `alertes-scoping.integration.spec.ts`, `taches.integration.spec.ts`,
  `quittance-document-docx.integration.spec.ts`,
  `quittance-document-docx-scoping.integration.spec.ts`), tous exécutables
  en parallèle (`vitest.integration.config.ts` ne surcharge ni
  `fileParallelism` ni `pool`), chacun dans sa propre transaction ouverte
  pendant toute la durée du test (jamais commitée avant `rollback()`).

  Un simple conflit sur UNE clé n'aurait pas pu créer de cycle (la seconde
  transaction attend juste que la première committe ou annule — pas de
  cycle sans une seconde clé tenue en sens inverse). Le cycle réel vient de
  deux appels directs à `alertesConfigService.getSeuil(type)` sur UN type
  précis, dans `alertes.integration.spec.ts`, **avant** de lancer
  `alertesJobService.genererAlertes(...)` — qui retraverse ensuite les 5
  types dans l'ordre fixe habituel (`bail_fin_proche →
  document_expire_proche → entretien_equipement → impaye →
  sinistre_stagnation`) :
  - ligne 377 : `getSeuil("impaye")` (4e type), puis ligne 381 :
    `genererAlertes(...)` (repart du 1er type, `bail_fin_proche`) ;
  - ligne 582 : `getSeuil("sinistre_stagnation")` (5e et dernier type),
    puis ligne 602 : `genererAlertes(...)` (repart du 1er type).

  Une transaction qui exécute l'un de ces deux tests verrouille donc un
  type tardif avant un type précoce ; une autre transaction, dans un
  fichier différent exécuté en parallèle, verrouille les mêmes types dans
  l'ordre standard (précoce avant tardif) — les deux s'attendent
  mutuellement, cycle complet, deadlock.

  **Correction appliquée** : les 5 lignes par défaut sont désormais semées
  une seule fois, en série, hors de toute transaction de test, avant que
  Vitest ne démarre (`apps/backend/scripts/seed-parametres-alertes.ts`,
  réutilise `SEUILS_PAR_DEFAUT`, exporté par `AlertesConfigService` —
  jamais recopié). Branché dans `scripts/test-integration-clean.mjs` et
  `.github/workflows/ci.yml`, juste après le seed du catalogue inventaire
  meublé. Chaque test trouve désormais la ligne déjà présente : plus aucun
  `INSERT` ne s'y dispute, donc plus de deadlock possible sur cette table.
  Retry sur l'erreur Postgres `40P01` écarté : annulerait quand même la
  transaction du test en cours (le test échouerait malgré tout), et en
  production les 5 lignes existent déjà en pratique dès le premier accès
  réussi — rien à y retenter.

  **Lien avec le cas du 2026-10-13** : probable, non certain — son DETAIL
  exact n'avait jamais été capturé (voir ci-dessus), impossible de
  comparer les deux cycles de verrous précisément. `taches.integration.
  spec.ts` instancie bien `AlertesJobService`, donc le même mécanisme (seed
  concurrent non protégé) pouvait déjà être en cause à cette date — la
  correction ci-dessus s'applique dans tous les cas, qu'il s'agisse ou non
  du même scénario exact.

- **Tests d'intégration instables (timeouts non déterministes, plusieurs
  fichiers) — cause réelle identifiée le 2026-10-31 : conteneur
  `gotenberg-dev` tournant en arrière-plan.** Premier symptôme observé le
  2026-10-30 (voir ci-dessous, `auth-login-throttling`, initialement
  attribué à bcrypt) ; cause réelle confirmée le lendemain pendant la
  vérification du correctif d'erreurs typées (chantier PDF étape 4b) :
  plusieurs lancements consécutifs de `pnpm test:integration:clean`
  échouaient de façon non déterministe (12 à 13 tests en échec, répartis
  sur 3 à 5 fichiers différents selon le lancement — toujours des
  dépassements de délai purs, jamais une assertion fausse, jamais dans
  les fichiers réellement modifiés par ce chantier) — durée totale
  ~387-390s. Un conteneur `gotenberg-dev` (démarré plus tôt la veille
  pour un test visuel manuel, voir docs/error-log.md non applicable ici —
  jamais arrêté depuis, resté actif en arrière-plan ~16h) tournait en
  parallèle à chaque lancement.

  **Confirmé par test contrôlé** : `docker stop gotenberg-dev` puis
  relance de la suite → **1027/1027, 0 échec, ~344s** (deux lancements
  consécutifs, tous deux verts). `docker start gotenberg-dev` puis
  relance immédiate, sans aucun autre changement → **12 échecs, ~386s**,
  réparti différemment des lancements précédents mais même profil
  (timeouts purs). Cause confirmée, pas seulement une coïncidence :
  reproduit dans les deux sens, à l'identique.

  **Mécanisme** : la suite d'intégration backend n'appelle jamais le
  vrai Gotenberg (elle simule intégralement l'appel HTTP, voir
  `creerSimulateurGotenberg` dans `etat-des-lieux-pdf.integration.spec.ts`)
  — `gotenberg-dev` est donc une charge CPU/mémoire pure, sans aucun
  bénéfice pour ces tests, qui vient s'ajouter aux 3 autres conteneurs
  Docker déjà actifs en continu sur cette machine (Postgres de dev 5433,
  et deux conteneurs d'un autre projet, Redis + pgvector) plus le
  Postgres jetable 5434 que le script lui-même démarre. Pousse par-dessus
  bord des délais déjà marginaux (`hookTimeout` 10000ms jamais surchargé,
  `testTimeout` 5000ms par défaut dans les fichiers qui n'ont pas eu
  besoin jusqu'ici de l'étendre à 20000ms).

  **Complément le même jour (31/10, plus tard) : une seconde cause, plus
  précise, a été identifiée et corrigée.** `apps/backend/.env` contenait
  `GOTENBERG_URL=http://localhost:3050` (ajoutée pour le test visuel
  manuel ci-dessus). `@nestjs/config` n'applique une valeur de `.env` que
  pour les clés absentes de `process.env`
  (`node_modules/@nestjs/config/dist/config.module.js`,
  `!(key in process.env)`) — `scripts/test-integration-clean.mjs` ne
  définissait jusqu'alors jamais `GOTENBERG_URL` dans l'environnement
  transmis à `pnpm --filter backend test:integration`, donc chaque
  fichier de test qui ne simule pas lui-même Gotenberg (tous sauf
  `etat-des-lieux-pdf.integration.spec.ts`) appelait réellement
  `gotenberg-dev` à chaque signature déclenchant la chaîne de documents
  figés en arrière-plan — latence réseau réelle au lieu d'un échec
  « non configuré » quasi instantané. **Corrigé** : le script force
  désormais `GOTENBERG_URL: ""` dans l'environnement qu'il transmet
  (chaîne vide, pas absente — `"" in process.env` est vrai, ce qui
  suffit à faire ignorer la valeur du `.env` ; `resoudreConfigGotenberg`
  traite déjà une chaîne vide comme absente). Sans effet sur la CI
  (aucun fichier `.env` n'y existe, `GOTENBERG_URL` n'y est jamais
  définie).

  **Vérifié après correction, `gotenberg-dev` délibérément actif** : deux
  lancements complets consécutifs de `pnpm test:integration:clean` →
  1029/1031 à chaque fois, toujours les deux mêmes tests en échec
  (jamais un profil différent comme avant correction) :
  `etat-des-lieux-pdf.integration.spec.ts` (`attendreCondition`, délai
  3000ms) et `verrou-signature-etat-des-lieux.integration.spec.ts` (11
  `submitX()` séquentiels sous le délai par défaut 5000ms). Donc la fuite
  `GOTENBERG_URL` était bien la cause dominante (12-13 tests
  imprévisibles → 2 tests déterministes).

  **Cause 2, réelle (hypothèse initiale de contention CPU de
  `gotenberg-dev` réfutée) : le serveur backend de dev laissé en marche
  en parallèle.** `pnpm --filter backend dev` (`nest start --watch`)
  avait été démarré pour créer une fixture de test visuel et jamais
  arrêté. Preuve que `gotenberg-dev` lui-même n'était pas en cause :
  `docker logs gotenberg-dev --since <début de la suite>` → **vide,
  zéro requête de conversion** pendant tout le lancement (le correctif
  `GOTENBERG_URL` tient, aucune fuite résiduelle) ; un conteneur
  Gotenberg au repos ne consomme presque rien, contrairement à un
  process Node en compilation TypeScript incrémentale avec watcher de
  fichiers (`nest start --watch`), bien plus lourd. Confirmé par A/B,
  backend de dev arrêté : **65/65 fichiers, 1031/1031 tests, 0 échec**,
  à l'identique avec `gotenberg-dev` actif (360s) ET avec `gotenberg-dev`
  arrêté (357s) — plus aucune différence entre les deux.

  **À faire avant tout lancement de `pnpm test:integration:clean`** :
  vérifier qu'aucun backend de dev (`pnpm --filter backend dev` /
  `pnpm dev`) ne tourne en parallèle — c'est lui, pas `gotenberg-dev`,
  qui cause les dépassements de délai sous charge. `gotenberg-dev` peut
  rester actif sans arrêt ni précaution particulière (confirmé
  ci-dessus : 1031/1031 des deux côtés). Marges des deux tests ci-dessus
  élargies en complément (`attendreCondition` 3000→10000ms, délai du
  test à 11 appels 5000→15000ms) — robustesse générale, pas une
  correction de ce mécanisme précis.

  **Rétrospective sur l'entrée initiale (2026-10-30, ci-dessous)** :
  l'hypothèse "bcrypt + aucun testTimeout étendu" reste une explication
  plausible en soi, mais `gotenberg-dev` tournait déjà en arrière-plan au
  moment de cette toute première observation (démarré plus tôt dans la
  même session) — très probablement la même cause, non identifiée à
  l'époque. Entrée conservée ci-dessous pour l'historique, mais la cause
  probable est désormais celle-ci.

- **Délais d'intégration des tests qui signent un état des lieux — cause
  commune identifiée le 2026-11-05.** Chaque signature (entrée ou sortie)
  lance en arrière-plan la chaîne des documents figés (.docx puis PDF,
  `produireDocumentsFigesEnArrierePlan`). Dans les tests d'intégration,
  cette chaîne tourne sur la **même connexion** que le test
  (`createTransactionalTestHooks`, une transaction par test) : postgres.js
  sérialise les requêtes d'une connexion, donc la génération du document
  s'intercale avec les requêtes du test et l'allonge. Seul, un test qui
  signe les deux phases prend 4 à 7 s ; sous la charge de la suite
  complète, il dépassait le délai par défaut de 5 s. Elle laisse aussi,
  après le ROLLBACK de fin de test, des lignes « current transaction is
  aborted » dans la sortie (sans échec). Délais relevés à 20 s, au cas par
  cas : test docx « photos par phase », `verrou-signature-etat-des-lieux`,
  `abandon-etat-des-lieux` et les fichiers de l'entrée papier
  (`vi.setConfig({ testTimeout: 20000 })`).
  **Piste de fond** : désactiver cette chaîne, ou la remplacer par un
  simulacre, dans les tests qui ne portent pas sur le PDF (seuls
  `etat-des-lieux-pdf`, `etat-des-lieux-envoi` et
  `sortie-apres-entree-papier` en ont besoin), puis revenir aux délais par
  défaut.
  **Autre cause de lenteur constatée le 2026-11-06** : des processus
  restés actifs sur le poste (deux `grep` orphelins, CPU à 63 % au repos)
  ont fait passer la suite de ~445 s à ~625 s et dépasser des délais de
  5 s dans des fichiers sans lien. Avant un lancement complet, vérifier
  la charge du poste en plus du backend de dev (voir ci-dessus).

- **Test `auth-login-throttling` instable en intégration, dépassement de
  délai (5000ms) — observé le 2026-10-30.** Constaté pendant la
  vérification du chantier PDF étape 4 (relance) : sur plusieurs
  lancements consécutifs de `pnpm test:integration:clean` (Postgres
  jetable), « AuthController — limitation des tentatives de connexion >
  une connexion réussie remet à zéro le compteur IP (nouvel échec non
  bloquant juste après) »
  (`apps/backend/src/auth/auth-login-throttling.integration.spec.ts:107`)
  a échoué une fois sur trois avec `Test timed out in 5000ms` — jamais la
  même erreur aux deux autres lancements (tous verts). Aucune occurrence
  trouvée dans l'historique CI avant cette date.

  **Piste à l'époque, probable aujourd'hui (voir l'entrée ci-dessus)** :
  ce test enchaîne `SEUIL_ECHECS_IP + 1` tentatives de connexion
  séquentielles, chacune passant par un vrai hash bcrypt
  (`AuthService.validateUser`, volontairement coûteux en CPU) contre un
  Postgres réel — aucun `vi.setConfig({ testTimeout })` ne surcharge le
  délai par défaut de Vitest (5000ms) pour ce fichier. Sous charge
  système (voir l'entrée `gotenberg-dev` ci-dessus, très probablement déjà
  active à cette date), l'enchaînement de plusieurs hash bcrypt réels
  peut dépasser 5000ms. Jamais reproduit en CI à ce jour.

- **Chemin de stockage local doublé (`storage/documents/documents/...`)
  — constaté le 2026-10-31, sur tous les dossiers d'essai réels.**
  `DocumentStorageService` résout le dossier local en repli avec
  `DOCUMENTS_STORAGE_DIR ?? path.join(process.cwd(), "storage", "documents")`,
  puis joint `chemin_stockage` tel qu'enregistré en base — qui commence
  déjà lui-même par `documents/...` (ex.
  `documents/etat_des_lieux/<id>/<documentId>.enc`). Résultat observé sur
  disque pour deux dossiers d'essai distincts (chantier PDF étape 4b,
  "Immeuble Essai PDF Gotenberg" et "Immeuble Essai PDF Option B") :
  `apps/backend/storage/documents/documents/etat_des_lieux/<id>/...` — un
  niveau `documents/` répété, jamais corrigé jusqu'ici car sans effet
  fonctionnel (la même jonction est utilisée symétriquement à l'écriture
  et à la lecture, donc toujours cohérente avec elle-même). Juste le
  constat pour l'instant, aucune correction proposée dans ce chantier —
  un changement du chemin casserait la lecture des documents déjà
  enregistrés sur les bases existantes sans migration dédiée.

- **Limite acceptée : Word figé produit tardivement relit les données
  au moment de la génération, pas au moment de la signature** (chantier
  PDF étape 4, voir `apps/backend/src/etat-des-lieux-pdf/
  etat-des-lieux-pdf.service.ts:133-145`, commentaire `assurerDocxFige`).
  Si la tentative immédiate après signature échoue et que c'est la
  relance planifiée (`@Cron(EVERY_10_MINUTES)`,
  `etat-des-lieux-pdf-job.service.ts`) ou le bouton manuel qui produit
  le `.docx` figé plus tard, le document relit le bail/bien/bailleur
  tels qu'ils sont AU MOMENT de cette génération tardive, pas tels
  qu'ils étaient au moment de la signature. Seuls les champs verrouillés
  par la signature de cette phase
  (`classification-champs-etat-des-lieux.ts`) sont garantis inchangés
  entre les deux instants ; un nom de bailleur ou une adresse modifiée
  dans l'intervalle apparaîtrait mise à jour sur le document. Décision
  actée dès l'étape 4 : la fenêtre entre signature et génération réussie
  est censée rester courte (secondes à minutes), ce risque est jugé
  acceptable plutôt que de figer une copie complète de toutes les
  données au moment de la signature. Cohérent avec le seuil desktop
  "En préparation" (< 30 min) / "Échec de la conversion" (≥ 30 min) de
  ce même chantier — un dépassement notable de cette fenêtre est déjà
  signalé à l'utilisateur, pas silencieux.

- **Garant Visale/autre dans la génération du bail — résolu (2026-11-11,
  commits 954532f à c7df5ff) ; cause identifiée le 2026-10-13.** `packages/core/src/baux/valider-completude-
  generation-bail.ts:161-172` exige `dateNaissance`/`lieuNaissance`/
  `nationalite` pour **tout** garant du bail, sans filtrer par
  `typeGarantie`.
  `apps/backend/src/bail-document-docx/bail-document-docx.service.ts:215-219`
  alimente ce contrôle via `garantsDuBail.map(...)`, également sans filtre
  de type ; la ligne 325 (`const caution = garantsDuBail[0] ?? null`)
  imprime dans le document le premier garant du bail quel que soit son
  type, sans distinction. Conséquence concrète : un bail dont le seul
  garant est de type Visale ou `autre` bloque systématiquement la
  génération du document avec "Garant — date de naissance" (etc.) tant que
  ces champs ne sont pas renseignés — alors que l'UI ne les présente ni ne
  les exige différemment selon le type (décision actée le 2026-10-13 : les
  3 champs restent affichés pour tous les types de garant, aucun
  masquage). Question juridique ouverte : quelles mentions le bail et
  l'acte de cautionnement doivent contenir selon le type de garantie
  (personne physique, Visale, autre) — à établir sur Légifrance
  (notamment article 22-1 de la loi 89-462 et articles 2297 et suivants du
  Code civil dans leur rédaction issue de l'ordonnance 2021-1192) avant
  toute modification. Aucune modification de `validerCompletudeGenerationBail`
  ni de `bail-document-docx.service.ts` avant cette vérification.
  *Mis à jour le 2026-11-07 (chantier garants, commit 3) :* le document
  n'imprime plus seulement le premier garant. Tous les garants non
  archivés sont imprimés, dans l'ordre de saisie (`created_at`, puis
  `id` — `ordonnerGarantsDuBail`, packages/core), avec une ligne
  « Acte de caution solidaire. Nom de la caution : … » par garant dans
  les pièces annexées, et un paragraphe d'engagement unique accordé au
  singulier ou au pluriel. Toujours sans filtre par `typeGarantie` : le
  point ci-dessus (Visale/autre) reste entier.
  *Mis à jour le 2026-11-08 (chantier garants, commit 4) :* un garant peut
  être rattaché au locataire du bail dont il se porte caution
  (`garants.locataire_id`, migration 0077, champ « Caution de » du
  formulaire garant). Le bail imprime « , caution de [Prénom Nom] » après
  le nom de la caution et dans sa ligne d'annexe, sauf si ce locataire a
  quitté le bail. **Ordre de déploiement :**
  1. migration 0077 sur la base de production ;
  2. backend ;
  3. configuration PowerSync **complète** : le fichier
     `docs/powersync-sync-streams.yaml` entier collé dans le dashboard,
     puis « Deploy ». Le Deploy remplace toute la configuration : on ne
     redéploie jamais un stream seul, même si seul `garants` a changé
     (colonne `locataire_id`) ;
  4. installeur desktop (schéma local avec `garants.locataire_id`) ;
  5. vérifications : synchronisation de `garants` avec `locataire_id`
     dans la base locale, champ « Caution de » et mention dans la liste,
     bail généré avec « , caution de … ».
  *Résolu le 2026-11-11 (chantier garants complet, commits `954532f` à
  `c7df5ff`, arbitrages du 2026-11-08) :*
  - types proposés à la saisie : `personne_physique` et
    `garantie_visale`. `autre` reste dans l'enum (lignes existantes
    lisibles) mais l'API le refuse en création et en modification ;
  - champs exigés selon le type (`validerCompletudeGenerationBail`) :
    date et lieu de naissance et nationalité pour une caution personne
    physique seulement ; numéro de contrat (`garants.numero_contrat_visale`)
    pour Visale, jamais l'identité d'une personne. Le PDF du contrat Visale
    se joint en pièce du garant (catégorie `contrat_cautionnement_visale`) ;
  - règles d'acceptation (`verifierGarantiesBail`, packages/core, art.
    22-1 et 8-1) bloquantes à la génération du bail et de l'acte, de simples
    avertissements pendant la saisie : Visale seul garant et un seul
    locataire ; assurance loyers impayés (`baux.assurance_loyers_impayes`)
    sauf étudiant ou apprenti (`locataires.statut_etudes`) ; SCI non
    familiale sauf étudiant non boursier ; « caution de » obligatoire en
    colocation ;
  - bail : seules les cautions personne physique sont imprimées ; la
    section « GARANTS SOLIDAIRES » affiche « Néant » s'il n'y en a aucune.

- **Acte de cautionnement — résolu (2026-11-11, commits 954532f à
  c7df5ff ; textes lus sur Légifrance le 2026-11-08).** Le chantier garants s'arrête au commit 4
  (garant rattaché au locataire, mention « caution de » dans le bail) :
  l'acte de cautionnement lui-même n'est pas généré. Synthèse des textes
  lus, à relire à la source avant toute reprise :
  - **Loi n° 89-462, art. 22-1 :**
    - pas de caution si le bailleur a souscrit une assurance loyers
      impayés ou toute autre forme de garantie, sauf locataire étudiant
      ou apprenti ;
    - bailleur personne morale autre qu'une SCI familiale (entre parents
      et alliés jusqu'au 4e degré inclus) : caution seulement d'un
      organisme agréé, ou pour un étudiant non boursier ;
    - refus interdit d'une caution en raison de sa nationalité ou de sa
      résidence ;
    - engagement sans durée : la caution peut le résilier, avec effet au
      terme du bail en cours ;
    - à peine de nullité : acte signé, indiquant le montant
      du loyer et les conditions de sa révision, reproduisant l'avant-
      dernier alinéa de l'article, et portant la mention prévue à
      l'art. 2297 du Code civil ; un exemplaire du bail est remis à la
      caution.
  - **Loi n° 89-462, art. 8-1, VI :**
    - la solidarité du colocataire sortant et celle de sa caution
      prennent fin à la date d'effet du congé si un nouveau colocataire
      figure au bail, sinon au plus tard six mois après cette date ;
    - en colocation, l'acte de cautionnement identifie, sous peine de
      nullité, le colocataire garanti.
  - **Code civil, art. 2297 :**
    - mention apposée par la caution elle-même ;
    - plafond de l'engagement, en principal et accessoires, en lettres et
      en chiffres, les lettres prévalant en cas de différence ;
    - caution solidaire : la renonciation aux bénéfices de discussion et
      de division figure dans cette mention elle-même, sinon la caution
      les conserve. La clause du bail (« GARANTS SOLIDAIRES ») ne suffit
      pas.

  Pistes si le chantier reprend :
  - génération de l'acte : cadre réservé à la mention manuscrite, avec un
    modèle à recopier ;
  - trace de la remise d'un exemplaire du bail à la caution ;
  - contrôles d'acceptation d'une caution (art. 22-1) ;
  - date de fin d'engagement en colocation (art. 8-1, VI).

  **À rouvrir avant le premier bail réel avec garant.** Faire relire
  l'acte par l'ADIL avant tout usage. Voir aussi l'entrée « Garant
  Visale/autre » ci-dessus, dont la question juridique recoupe celle-ci.

  *Résolu le 2026-11-11 (commits `954532f` à `c7df5ff`) :* les pistes
  ci-dessus sont faites.
  - **Acte de cautionnement** (commit `cdccf01`) : généré pour une caution
    personne physique et ouvert dans Word comme le bail, non archivé
    (modèle `apps/backend/src/acte-cautionnement-docx/assets/`). Il
    contient : identité des parties ; loyer, charges et conditions de
    révision (IRL avec virgule décimale) ; plafond de 36 mois (loyer +
    provisions) en chiffres et en lettres ; durée déterminée jusqu'à la fin
    du bail initial plus 2 renouvellements (dernier jour inclus) ;
    reproduction de l'avant-dernier alinéa de l'art. 22-1 ; colocataire
    garanti en colocation (art. 8-1, VI) ; modèle de mention à recopier
    au-dessus d'un cadre vide (art. 2297). Génération bloquée si une
    mention manque (`validerCompletudeActeCautionnement`) et tracée dans
    `journal_audit`. Profession retirée, nationalité exigée mais non
    imprimée. L'acte signé se joint en pièce du garant (catégorie
    `acte_cautionnement_signe`).
  - **Remise du bail à la caution** (commit `c7df5ff`) : déclaration
    datée, corrigeable avec historique (`garant_remise_bail`) ;
    avertissement non bloquant « Remise du bail non déclarée » hors
    brouillon.
  - **Contrôles d'acceptation** : voir l'entrée « Garant Visale/autre »
    ci-dessus.
  - **Fin d'engagement** : « Engagement jusqu'au … » sous chaque caution
    personne physique ; en colocation, date d'effet du congé du colocataire
    (`bail_locataires.date_effet_conge`, saisissable aussi au retrait) et
    fin au plus tard 6 mois après.
  - **Toujours à faire avant le premier acte réel** : relecture par l'ADIL,
    questions dans `docs/questions-adil-acte-cautionnement.md`.

- **Bail et acte : deux conventions pour la date de fin — décision de
  Jimmy (ouvert, 2026-11-11).** Le bail imprime sa date de fin comme le
  lendemain du dernier jour (`ajouterMois`,
  `apps/backend/src/bail-document-docx/bail-document-docx.service.ts:491`,
  ex. 01/09/2028 pour un bail de 3 ans au 01/09/2025). L'acte de
  cautionnement compte le dernier jour inclus
  (`calculerDateFinEngagementCaution`, décision du 2026-11-09). Aligner le
  bail sur l'acte ou non : à trancher. L'acte garde sa convention.

- **IRL du bail avec un point décimal — décision de Jimmy (ouvert,
  2026-11-11).** Le bail imprime la valeur brute de l'indice (146.23,
  `bail-document-docx.service.ts:606-607`) ; l'acte imprime une virgule
  (146,23, décision du 2026-11-10). Passer le bail en virgule : à trancher.

- **`validerCompletudeGenerationBail` : nouveaux champs encore facultatifs
  (ouvert, 2026-11-11).** `typeGarantie`, `numeroContratVisale`
  (`DonneesCompletudeGarant`) et `garanties`
  (`DonneesCompletudeGenerationBail`) sont optionnels
  (`packages/core/src/baux/valider-completude-generation-bail.ts:78-102`),
  avec un commentaire « le temps que le backend les fournisse (commit 3) »
  devenu faux : le backend les fournit toujours. Absents, la fonction
  traite le garant en caution personne physique et ne vérifie aucune règle
  d'acceptation. Les rendre obligatoires : mettre à jour les tests de core
  et `apps/backend/scripts/completer-fixture-generation-bail.ts`, qui ne
  les fournit pas.

- **Adresse d'un bailleur personne physique non stockée (ouvert le
  2026-11-11) — corrigé le 2026-12-17** par la fiche propriétaire (C6) :
  bail et acte de cautionnement impriment son adresse, et leur génération
  est refusée si elle manque.

- **Information annuelle de la caution (Code civil, art. 2302) — non
  faite, décision de Jimmy (ouvert, 2026-11-11).** Aucun envoi ni rappel
  annuel à la caution. À revoir selon la réponse de l'ADIL (question 8 de
  `docs/questions-adil-acte-cautionnement.md` : une SCI familiale est-elle
  un « créancier professionnel » ?).

- **Commentaire du schéma `garants` : « sous peine de nullité absolue (loi
  ALUR) » non confirmé (ouvert, 2026-11-11).**
  `packages/db/src/schema/garants.ts:40-44` présente adresse, profession
  et revenus comme « mentions obligatoires de l'acte de cautionnement sous
  peine de nullité absolue (loi ALUR) », et les lignes 50-51 étendent ce
  principe à la date et au lieu de naissance et à la nationalité
  (« mentions manuscrites légales »). La lecture de Légifrance du
  2026-11-08 ne le confirme pas : art. 22-1 et 2297 n'exigent ni
  profession, ni revenus, ni date ou lieu de naissance, ni nationalité.
  Ce sont des choix du projet (identification de la caution), pas des
  conditions de validité. Fichier de code : à corriger au prochain commit
  qui touche ce fichier, pas avant.

- **Tests d'intégration instables en local : dépassement de 5 s dans la
  suite complète (ouvert, 2026-11-11, priorité juste après le chantier
  garants).** Pendant le chantier, `pnpm test:integration:clean` a échoué
  en local par `Error: Test timed out in 5000ms.`, sur des modules non
  touchés, chaque fois sur des fichiers différents :
  - génération docx de l'état des lieux
    (`etat-des-lieux-document-docx.integration.spec.ts`, génération avec
    photos et inventaire ; aussi `…-modele-embarque` au commit 3) ;
  - `bail-document-docx.integration.spec.ts` (1 test, au commit 3) ;
  - `auth-login-throttling.integration.spec.ts` (3 tests, dont « bloque
    avec un 429 après 5 échecs depuis la même IP… ») ;
  - `all-exceptions.filter.integration.spec.ts` (« 429 de /auth/login
    avec en-tête Retry-After… »).

  Chaque fichier lancé seul passe (1,7 à 3 s par test), et la CI est verte
  à chaque commit. Piste : charge de la suite complète sur le poste
  (délai par défaut de Vitest à 5 s) ; ne pas simplement allonger le
  délai sans comprendre.

- **Bail généré : au-delà de deux locataires, les suivants ne sont pas
  imprimés — non résolu (constaté le 2026-11-07, chantier garants).** Le
  modèle (`assets/modele-bail.docx` et la fixture) n'a que deux
  emplacements fixes : « LE(S) LOCATAIRE(S) » (titulaire) et
  « Colocataire ». `bail-document-docx.service.ts` remplit le premier avec
  le titulaire et le second avec le colocataire suivant dans l'ordre de
  saisie (`ordonnerLocatairesDuBail`, packages/core) : un 3e locataire
  rattaché au bail est absent du document, sans aucun message. La clause
  de colocation (art. 8-1) s'imprime pourtant bien, elle ne dépend que du
  nombre de liens. Piste : boucle sur les colocataires, même mécanisme que
  `{#cautions}` ; à défaut, au minimum bloquer ou signaler la génération
  au-delà de deux locataires.

- **`EditLocataireForm` ne peut pas vider un champ optionnel une fois
  rempli — résolu (commit `4faa41d`, 2026-10-14).**
  `apps/desktop/src/renderer/src/locataires/LocataireDetailView.tsx:456-466`
  (`EditLocataireForm.handleSubmit`) construisait le corps de la requête
  `PATCH /locataires/:id` avec `...(email && { email})`,
  `...(telephone && { telephone })`, etc. — si l'utilisateur vidait un champ
  optionnel dans le formulaire, la clé correspondante était **omise** du
  corps plutôt qu'envoyée comme `null` explicite. Comme `UpdateLocataireDto`
  traitait une clé absente comme "champ non modifié" (`@IsOptional()`,
  aucune écriture côté `mettreAJourAvecAudit`), l'ancienne valeur persistait
  silencieusement en base — aucune erreur, aucun message, le champ
  réapparaissait simplement tel qu'avant au rechargement suivant. Repéré en
  construisant `EditGarantForm` (point 6a), qui adoptait délibérément le
  comportement inverse (`valeurOuNull`, toujours `null` explicite pour un
  champ vidé — voir `UpdateGarantDto`/`UpdateGarantInput`, commit `f3513de`).
  **Corrigé le 2026-10-14** (point 6b, commit `4faa41d`) :
  `EditLocataireForm` réutilise désormais le même helper `valeurOuNull`
  (partagé avec `EditGarantForm`, tous deux dans ce fichier) ;
  `UpdateLocataireDto` accepte `null` sur email/telephone/adresse/
  codePostal/ville/dateNaissance (nom/prenom restent non vidables).

- **`scis.nom_gerant`/`prenom_gerant` — résolu (chantier bail —
  corrections juridiques, commit C, `b8829bc`, 2026-10-16).** `CreateSciDto`/
  `UpdateSciDto` exposent désormais les deux champs (mêmes règles que
  `telephone`/`estFamiliale` : optionnels, `| null` effaçable en
  modification), `ScisService.create()` les écrit, `NewSciForm`/
  `EditSciForm` (`ScisListView.tsx`/`SciDetailView.tsx`) les proposent. Le
  modèle de bail mentionne désormais le gérant dans l'en-tête LE BAILLEUR
  (« représentée par {prénom nom du gérant}, agissant en qualité de
  gérant, dûment habilité aux fins des présentes »), dans un paragraphe
  entièrement enveloppé par `{#representantSci}...{/representantSci}`
  (disparaît intégralement pour un bailleur personne physique — confirmé
  via `docxtemplater` + `paragraphLoop: true`, déjà actif côté service).
  Gérant non renseigné pour une SCI : mécanisme `[À COMPLÉTER]` (même
  principe que les mentions DPE), jamais de blocage de génération. Pas de
  capital/RCS/SIREN ajoutés (hors scope de ce commit).

- **`JwtAuthGuard` : catch-all qui confondait toutes les causes de 401,
  jamais journalisées — résolu (`8ab7f2b`, 2026-10-16).** Dette consignée
  lors de l'incident JWT du 2026-09-28 (expiration interprétée en
  millisecondes au lieu de secondes, voir `auth.module.ts`,
  `resoudreExpirationJwtSecondes`) : ce correctif-là avait traité la cause
  de la durée d'expiration mal interprétée, mais le `catch { throw new
  UnauthorizedException(); }` du garde restait un trou — aucune cause
  distinguée, et surtout aucune trace du tout en cas d'échec
  d'authentification. **Audit préalable (lecture seule, vérifié par test
  — pas seulement par lecture) :** un 401 levé par `JwtAuthGuard`
  n'apparaissait dans AUCUN journal, y compris celui de
  `HttpLoggingInterceptor` censé couvrir tout le trafic HTTP — dans le
  pipeline Nest, les **Guards s'exécutent avant les Interceptors** ;
  quand `canActivate()` rejette, `intercept()` n'est jamais appelé, donc
  le listener `response.on("finish")` de l'intercepteur n'est même jamais
  posé. Confirmé par un test end-to-end dédié
  (`jwt-guard-interceptor-order.spec.ts`, vraie instance Nest, vraie
  requête HTTP) plutôt que supposé depuis la documentation de Nest.
  Corrigé en journalisant **depuis le garde lui-même** (`Logger("Auth")`,
  `warn`), jamais en déplaçant l'intercepteur : une ligne par échec
  (méthode + `request.path` + cause parmi `jeton_absent`,
  `schema_invalide`, `jeton_expire`/`jeton_pas_encore_actif` (avec
  `expiredAt`/`date` en ISO), `signature_invalide`, `jeton_malforme`,
  `autre`). Réponse au client inchangée (`UnauthorizedException()`
  générique). Jamais journalisé : le jeton, une partie du jeton,
  l'en-tête `Authorization`, le secret, le payload.

- **PowerSync — suite : clos, abandonné (2026-12-12).** PowerSync est
  retiré de Briky (décisions de Jimmy du 2026-12-12, chantier « hors
  connexion » ; code retiré par `ccd7687` pour le desktop et `5c6a121`
  pour le backend ; trace et reprise : docs/integrations.md,
  « PowerSync — retiré »). Les points (a) et (b) ci-dessous sont
  **abandonnés**, pas reportés : le desktop reste en ligne, et le seul
  hors-ligne prévu est le brouillon local de l'état des lieux sur le
  téléphone (sans PowerSync). Le reste de cette entrée est historique ;
  le yaml cité est désormais `docs/archive/powersync-sync-streams.yaml`.
  **Nettoyage de production fait par Jimmy le 2026-12-12** : publication
  `powersync` supprimée, droits révoqués, `powersync_role` supprimé par
  la console Scaleway (après passage de sa permission de « Custom » à
  « None », astuce notée dans docs/integrations.md), IP PowerSync
  retirées des IP autorisées, variables `POWERSYNC_*` retirées du
  backend, instance PowerSync Cloud détruite, `wal_level` laissé à
  `logical` ; aucun slot n'existait plus. Puis suppression de
  `apps/backend/scripts/powersync-publication.ts` (dernier commit du
  retrait ; lisible au commit `c84f370`).

  Historique (2026-10-22) : chantier de déploiement terminé — config
  complète (32 streams) déployée dans le dashboard PowerSync, confirmée
  par connexion réelle depuis l'appli desktop packagée (voir
  `docs/powersync-sync-streams.yaml` pour le détail par stream). Restait
  à traiter :
  - (a) **Abandonné le 2026-12-12.** Faire lire la base locale par les
    écrans desktop. Ils lisaient systématiquement via le backend (API
    REST), jamais directement `powersync.db` — c'est ce constat qui a
    conduit au retrait.
  - (b) **Abandonné le 2026-12-12.** Écritures hors ligne,
    éventuellement — dépendait de (a), et d'un choix de stratégie de
    résolution de conflit jamais tranché.
  - Vérifier les streams déployés mais jamais testés avec des données
    réelles, faute de données en production à ce jour : `locataires`,
    `bail_locataires`, `garants`, `paiements`, `versements`,
    `remboursements`, `documents`, `diagnostics`, et les 12 tables du
    domaine État des lieux (`etats_des_lieux` et ses tables satellites) —
    dès qu'un locataire, un bail actif, un paiement ou un document réels
    existeront.
  - Les tables Drizzle sans Sync Stream (vérifié par grep sur
    `packages/db/src/schema/*.ts` comparé aux 32 streams de
    `docs/powersync-sync-streams.yaml` et à la liste de publication
    Postgres, `apps/backend/scripts/powersync-publication.ts`) :
    - Jamais synchronisées, décision permanente (voir plus haut dans ce
      fichier le détail de chaque décision) : `candidat`,
      `connexion_gmail`, `boite_mail_dediee`.
    - Sans stream mais publiées et utilisées uniquement pour le filtrage
      dans les requêtes d'autres streams (chacune apparaît en `FROM
      <table>` dans au moins une sous-requête de scoping, vérifié par
      grep sur `docs/powersync-sync-streams.yaml`) : `organisation_sci`,
      `utilisateurs`, `depense`, `sinistre` — à dire explicitement si (a)
      en a besoin un jour pour elles-mêmes, pas seulement comme table
      intermédiaire de filtrage.
    - À traiter avec (a), liste exacte, au fil de l'eau et pas en bloc :
      `calendrier_abonnement`, `bilan_regularisation_charges`, `contact`,
      `evenement_calendrier`, `message_communication`,
      `piece_jointe_message`, `annexe1_saisie_manuelle`,
      `modele_courrier`, `regle_categorisation`, `revision_loyer`,
      `organisations` (`organisations` est déjà dans la publication
      Postgres, conservée le 2026-10-18, mais utilisée par aucun stream —
      contrairement aux 4 tables de filtrage ci-dessus, aucune occurrence
      de `FROM organisations` ni même du mot `organisations` dans
      `docs/powersync-sync-streams.yaml`, vérifié par grep ; à retirer de
      la publication si (a) n'en a jamais besoin), `etat_des_lieux_signature`
      (ajoutée le 2026-10-24, chantier Signatures — décision explicite de
      ne pas la publier/synchroniser pour l'instant, pas un oubli : voir
      la section État des lieux ci-dessus pour le détail du modèle).
  - Plan gratuit PowerSync : désactivation du projet après ~1 semaine
    d'inactivité (aucune connexion client) — à surveiller, l'usage
    personnel actuel pouvant comporter des périodes sans connexion.
  - `[PowerSync]: Sync error TypeError: terminated` observé deux fois à la
    fermeture de l'appli lors du test du 2026-10-22 — probablement bénin
    (socket coupée avant d'être reconnue comme `AbortOperation` par le
    SDK, voir `AbstractStreamingSyncImplementation.js`), mais non confirmé
    à 100 % faute de stack trace complète. À surveiller.

- **`GET /diagnostic/gotenberg` ouverte à tout utilisateur authentifié
  (chantier PDF étape 4b, 2026-11-01).** Protégée uniquement par le
  `JwtAuthGuard` global habituel (voir `apps/backend/src/diagnostic/`) —
  comme toute autre route de ce backend, sans restriction de rôle
  supplémentaire (aucun système de rôles n'existe encore dans ce projet,
  usage personnel mono-utilisateur actuel). Elle ne renvoie aucun secret
  ni URL complète, mais révèle tout de même si Gotenberg est configuré,
  son état de santé, si l'authentification y est exigée, et le résultat
  d'une conversion test — des informations qu'un utilisateur non-
  administrateur n'a normalement pas à consulter. **À traiter avant toute
  commercialisation (évolution SaaS) : réserver cette route (et plus
  généralement toute route de diagnostic/infrastructure) à un rôle
  administrateur**, une fois qu'un tel rôle existera (voir
  docs/app-spec.md pour l'évolution SaaS envisagée).

- **Échanges backend → Gotenberg en HTTP, à l'intérieur du Réseau Privé
  Scaleway (chantier PDF étape 4, 2026-10-27).** `GOTENBERG_URL` est une
  URL `http://` (voir `.env.example`, `gotenberg.service.ts`) — jamais
  exposée publiquement (Réseau Privé, point d'accès public fermé, voir
  "Déploiement de l'étape 4" ci-dessous), mais le trafic entre le
  conteneur backend et le conteneur Gotenberg circule en clair sur ce
  réseau privé. Passage en HTTPS possible : Scaleway attribue un
  certificat TLS au point de terminaison privé de chaque Serverless
  Container ; côté backend, il faudrait alors `GOTENBERG_URL=https://...`
  et ajouter le certificat (CA) correspondant via `NODE_EXTRA_CA_CERTS` si
  ce certificat n'est pas signé par une autorité déjà reconnue par
  Node.js. Non fait à ce jour — accepté pour le MVP (réseau privé, trafic
  non routable publiquement), à revoir si un futur audit de sécurité ou
  l'évolution SaaS l'exige.

---

## Petites suites (2026-11-22 au 2026-12-01)

Suites de l'audit du 2026-11-22 (toutes les recommandations acceptées par
Jimmy), en quatorze commits, de `ce981f9` à `68997d2`. Les décisions de
Jimmy sont reprises dans les entrées ; les questions juridiques encore
ouvertes sont dans `docs/questions-adil-sortie-et-preavis.md`.

### Résolu

- **Cloisonnement (`ce981f9`, CI n° 193).** Deux créations sans contrôle
  d'appartenance, oubliées par la Catégorie E du chantier de septembre :
  `POST /bail-locataires` (bail et locataire non vérifiés ; un locataire
  étranger rattaché à son propre bail remontait par PowerSync ; bail ou
  locataire inexistant → 500 au lieu de 404) et `POST /etats-des-lieux`
  (création possible sur un bail étranger, 409 « existe déjà » révélant
  son existence). Même commit : quittance (400 avant le 404, entrée
  ci-dessus), `remplacerDocument` (409 « catégorie réservée » avant le
  404) et compteur `alertesActives` du tableau de bord (non cloisonné).
- **Bornes des montants saisis (`81fdd6c`, CI n° 194).** Règle commune
  `verifierMontantSaisi` (core) et décorateur `MontantSaisi` (backend) sur
  tous les DTO de montant : strictement > 0 pour versement, paiement,
  montant d'origine, loyer, nouveau loyer, dépense ; >= 0 pour montant
  remboursé, provisions, dépôt de garantie, honoraires, loyer de
  référence, énergie, valeurs du bien, montants de sinistre, lignes de
  l'annexe 1, montants des candidats (décision 3). Deux décimales au plus
  (refus, jamais d'arrondi) et plafond de la colonne. `activer()` refuse
  un loyer <= 0. Remboursement de trop-perçu à 0 € refusé (0 € réservé à
  la retenue totale sur dépôt de garantie). Les formulaires desktop
  affichent le message du serveur.
- **Fiches archivées (`fad604e`, CI n° 195).** 409 « Déjà archivé le
  JJ/MM/AAAA. » et 409 « Cette fiche est archivée : elle ne peut plus être
  modifiée. » sur 18 entités ; condition `archived_at IS NULL` dans
  l'UPDATE (`mettreAJourFicheNonArchiveeAvecAudit`, packages/db).
  Versement déjà annulé : « Déjà annulé le … ». Conversion d'un candidat
  archivé refusée. Remplacement d'un document : archivage de l'ancienne
  version conditionnel et en premier dans la transaction (jamais deux
  versions courantes).
- **Aucune écriture financière sur une échéance archivée (`dae6cc5`, CI
  n° 196).** Ni versement (rapprochement CSV compris) ni remboursement lié
  sur une échéance archivée (un remboursement sur un **bail** archivé reste
  permis) ; statut d'une échéance archivée jamais recalculé ; archivage et
  modification d'une échéance, ajout et annulation de versement, création
  de remboursement sous le verrou du bail ; plafond « total remboursé ≤
  reçu » recalculé sous ce verrou ; `activer()` sous `FOR UPDATE` (un bail
  archivé pendant son activation n'est plus réactivé) ; `archive()` d'un
  bail : statut repris dans la condition de l'UPDATE.
- **Bien et SCI non archivables (`2063880`, CI n° 197).** Voir l'entrée
  ci-dessus. Aucune création sous un parent archivé (appartement dans un
  bien archivé, bien dans une SCI archivée, bail sur un appartement
  archivé) ; course archivage d'un appartement / activation d'un bail
  fermée.
- **Archivage d'un bail brouillon et d'un remboursement (`a2aadb2`, CI
  n° 198 ; `1b49f31`, CI n° 199).** Annuler un versement est refusé (409)
  s'il ferait dépasser le total remboursé au-delà du reçu (« archivez
  d'abord le remboursement ») ; une échéance qui porte des remboursements
  actifs n'est pas archivable ; mention légale du loyer du précédent
  locataire : seul un bail réellement occupé (`date_activation` OU
  `date_resiliation`) est retenu. Remboursements visibles et archivables
  depuis la fiche du bail (tout statut) et « Historique des baux ».
- **Carte « Préavis à régulariser » (`9943769`, CI n° 200).** Voir les
  entrées « Aucune alerte… » ci-dessus. Test manuel non fait (décision de
  Jimmy, cas couverts par les tests) : à vérifier au premier préavis réel.
- **Régularisation des charges : jour frontière compté deux fois
  (`7ecbca9`, CI n° 201).** Voir `docs/error-log.md`. Période suivante au
  lendemain du dernier bilan ; déclenchement manuel refusé (409) s'il
  chevauche un bilan ou si la fin n'est pas au plus tard la veille (Paris).
- **Réparation des préavis incohérents (`a09d573`, CI n° 202 ; `271950d`,
  CI n° 203).** Bouton « Réparer le préavis » pour les trois formes, avec
  aperçu des échéances créées ; règles Q1 à Q11 (rattrapage plafonné à 12
  mois, refus en cas de révision de loyer pendant la période, refus Q10
  limité au cas à risque).
- **Désarchivage (`9f7a609`, CI n° 204).** SCI, bien, appartement,
  équipement, candidat, sinistre, événement, locataire, contact ; jamais
  bail, paiement, versement, remboursement, document, état des lieux,
  préavis. Parent relu en `FOR KEY SHARE` ; statut rétabli (locataire
  `actif` ou `ancien`, appartement `vacant`, refusé s'il a un bail actif
  ou en préavis).
- **Remise des clés et restitution du dépôt (`5fe49ba`, CI n° 205).** Voir
  l'entrée « Dépôt de garantie » ci-dessus et `docs/data-dictionary.md`,
  section `bail_sortie`.
- **Régularisation des charges de sortie (`68997d2`, CI n° 206).** Voir
  l'entrée « Régularisation des charges » ci-dessus.

### Ouvert

**Cloisonnement et montants**
- Routes `executer-job` (alertes, indices IRL, tâches, synchronisation de
  la messagerie) lançables par tout utilisateur connecté : traitements
  globaux sur toutes les organisations ; à réserver avant la
  commercialisation.
- **Contraintes CHECK sur les montants : faites** (lot 1b, décisions 3, 44
  et 45, migration 0087, voir docs/data-dictionary.md « Contraintes CHECK
  des montants »). 23 contraintes, lignes actives seulement, mêmes bornes
  que les contrôles de saisie ; loyer d'un bail > 0 sauf en brouillon
  (loyer prérempli à 0 € possible, refusé à l'activation) ;
  `depense.montant >= 0` car les deux
  dépenses à 0 € de la base de dev sont des dépenses sources de
  répartition entre lots (la répartition remet la source à 0,00 €,
  comportement voulu). Migration essayée sur une copie de la base de dev
  (base jetable, détruite ensuite) : appliquée sans erreur. Requête 26 de
  `tmp/verifier-production-petites-suites.sql` à lancer en production
  avant la migration (attendu 0 partout). Reste théorique : un prorata
  d'échéance arrondi à 0,00 € (loyer inférieur à 0,31 €) serait refusé
  par la base à la résiliation.
- **Corrigé** (`6509332`, décision 3 du 2026-12-14 ; étendu par la
  décision 16 du 2026-12-17, commit « plafond remboursé ≤ reçu au niveau
  du bail partout (décision 16) ») : plafond « total remboursé du bail ≤
  total reçu du bail », sous le verrou du bail, à la création de tout
  remboursement (lié ou non à une échéance), à l'annulation d'un versement
  et à l'archivage d'une échéance (409 qui nomme les remboursements à
  archiver d'abord). Reste : pas de plafond « ≤ montant d'origine » sans
  `paiementId`.
- Loyer + provisions pouvant dépasser `decimal(10,2)` alors que chaque
  champ est sous son plafond (théorique).

**Fiches archivées**
- Laissés tels quels (décision du 2026-11-22 soir) : date d'effet du congé
  modifiable sur un rattachement retiré ; désarchivage des messages
  (existant, hors liste).
- **Corrigé** (`f6d4612`, défaut D4 de l'audit du 2026-12-14) : création
  et modification d'une fiche enfant refusées (409) sous un parent archivé
  (équipement, candidat, sinistre, événement, garant, rattachement
  locataire–bail, compte bancaire). Ouverts **volontairement** (décision
  17 du 2026-12-17) : annexe 1 d'un bien archivé, dépenses sur
  SCI/bien/appartement archivé, documents d'une fiche archivée, état des
  lieux d'un bail archivé.
- `convertirEnLocataire` sans transaction ni condition dans l'UPDATE final :
  deux conversions simultanées, ou une conversion et un archivage
  simultanés, peuvent créer un locataire en trop.
- Désarchivage d'un garant, d'un rattachement locataire–bail, d'une règle
  de catégorisation : non demandés.
- `activer()` et `resilier()` se fient au statut de l'appartement, pas à
  `archived_at` : un appartement archivé resté `loue` (données d'avant la
  règle du 2026-11-12) deviendrait « archivé + vacant » à la résiliation.
- Mineurs du désarchivage : locataire seulement rattaché à un bail
  brouillon désarchivé en `ancien` ; désarchivage d'un locataire sans
  verrou (statut éventuellement périmé si un lien est retiré au même
  instant) ; pas de test de bout en bout « résilier puis désarchiver » ; le
  désarchivage d'un bien ou d'un appartement change les calculs de
  l'écran Fiscalité des années passées (dit dans la confirmation).

**Remboursements et échéances**
- Règle « reçu net ou non » non tranchée (un remboursement réellement
  versé compte-t-il en déduction du reçu d'une échéance ?). Tant qu'elle ne
  l'est pas : le préavis refuse de reculer la date de fin d'un mois dont un
  trop-perçu a été remboursé ; archiver un remboursement réellement versé
  pour lever un refus ferait réapparaître l'échéance comme payée.
- Messages 409 de `VersementsService.annuler` et `PaiementsService.archive`
  au niveau de l'échéance : « archivez d'abord le remboursement » sans dire
  lequel (le refus au niveau du bail, décision 16, les nomme).
- Retenue de dépôt à 0 € rattachée à une échéance de loyer d'un mois après
  la fin : `resilier()` et le réalignement du préavis archivent cette
  échéance sans regarder ses remboursements (quasi théorique).
- Paiements saisis par l'API sur un bail brouillon : restent actifs après
  son archivage ; `PaiementsService.create` ne vérifie pas le statut du
  bail.
- Bail précédent (mention art. 3 du bail généré) : baux activés avant la
  migration 0007 ET résiliés avant la 0013 ignorés ; document d'un bail
  ancien généré alors qu'un bail postérieur est déjà résilié ;
  `update()` permet de modifier `date_fin` d'un bail résilié non archivé ;
  « date de versement » imprimée = dernier versement de loyer actif, toutes
  échéances confondues.
- Aucun test du blocage de la création et des lignes « en attente » hors
  bail résilié (`RemboursementsSection`).

**Préavis et réparation**
- **Fait** (lot 5, défaut D2, décision 13 ; réponses de Jimmy du
  2026-12-18) : « Corriger les provisions » sur la fiche du bail, sur le
  modèle de « Corriger le loyer » : date d'effet saisie (début du bail ≤
  date ≤ aujourd'hui, pas avant la dernière correction), motif obligatoire,
  historique (table `correction_provisions`, migration 0088), verrou du
  bail, trace `journal_audit`. Provisions verrouillées dans « Modifier »
  hors brouillon (409, valeur inchangée acceptée). Échéances impayées au
  mois plein datées à partir de la date d'effet recalculées ; les autres
  listées à revoir (versement reçu, sans détail, mois d'entrée au
  prorata, mois de fin d'un préavis ou d'un bail résilié, charges ou
  montant différents). Relu par financial-logic-reviewer : deux défauts
  corrigés avant le commit (mois d'entrée au prorata d'un bail sans
  provisions ; deux corrections à la même date d'effet). « dont charges » d'un mois ancien
  prérempli avec les provisions en vigueur à sa date. Détail :
  docs/data-dictionary.md, `correction_provisions`. Tests : core
  (`corrections-provisions.test.ts`), intégration
  (`corriger-provisions.integration.spec.ts`), e2e
  (`changement-loyer.spec.ts`). Limites : changements de provisions
  antérieurs à 0088 non historisés ; une échéance recalculée dans une
  période déjà régularisée n'est pas signalée (aucun versement, donc aucun
  effet sur le bilan déjà calculé).
- **Fait** (décision 53 du 2026-12-18) : le réalignement du préavis
  (corriger, annuler, réparer, rattrapage compris) donne à chaque mois
  recalculé ou recréé les provisions en vigueur à la date de son échéance
  (`BailRealignement.correctionsProvisions`, `provisionsEnVigueur`) ; le
  loyer reste le loyer actuel (décision 49). Une échéance **payée** dont
  le statut ou le montant change (recul ou annulation, décision 9) donne
  un avertissement listant les mois (« Échéance déjà payée modifiée par
  cette action : 05/04/2027 (275,00 € → 550,00 €, payée → partielle)… »),
  renvoyé dans `avertissement` et affiché sur la fiche du bail, que des
  provisions aient été corrigées ou non. Tests : core
  (`realignement-provisions.test.ts`), intégration
  (`preavis-reparation.integration.spec.ts`, « décision 53 »).
- **Fait** (lot 5, défaut P1 de l'audit du 2026-12-14, réponse de Jimmy
  du 2026-12-18) : `corriger()` et `annuler()` passent par les contrôles
  de la réparation, avant toute écriture et sous le verrou du bail.
  Q10 (recul qui crée des mois alors qu'une échéance payée est datée
  après la nouvelle fin) : refus 409, « Correction refusée … » ; jamais
  pour l'annulation (aucune nouvelle fin). Q8/Q9 (indexation depuis le
  premier mois touché) : l'action est faite, avec un avertissement dans
  la réponse (`avertissement`), affiché sous le résultat sur la fiche du
  bail (« faire + avertir » : un refus serait sans issue, la révision
  restant en place). Pas de plafond de 12 créations (réparation
  seulement). Tests : core (`action-preavis-revision.test.ts`),
  intégration (`preavis-reparation.integration.spec.ts`, « lot 5, P1 »),
  e2e (`preavis.spec.ts`, annulation après une révision, échoue sans
  l'affichage).
- Relecture de l'outil de réparation (M-1 à M-4) : avance avec un mois de
  fin payé non contrôlée pour les révisions ; ordre réel des refus ;
  ancienne fin antérieure à l'entrée dans les lieux en 2b ou en clôture →
  500 au lieu de 409 ; tests Q10 limités au cas 2b.
- Autres points de la relecture : recul qui remonte un mois payé sans rien
  créer (non bloqué par Q10) ; Q5 ne contrôle que les mois créés ; révision
  appliquée en retard acceptée ; mois sautés pendant une période où
  `baux.date_fin` était vide puis remplie à une date divergente ; hausse du
  mois de fin sans contrôle des remboursements sur des données
  incohérentes ; répartition loyer/charges non comparée avec l'aperçu.

**Régularisation des charges**
- Rattrapage des jours non couverts avant un bilan manuel ou entre deux
  bilans (décision métier plus tard).
- Bail commencé un 29 février : régularisation automatique une année sur
  quatre seulement.
- Rattachement des provisions par date de versement et des dépenses par
  date de dépense : à relire avec l'art. 23 (question ADIL n° 12).
- `bilan_regularisation_charges.updated_by` jamais renseigné.
- Bilans existants qui se chevauchent, ou qui finissent après leur date de
  calcul : non corrigés (requêtes de contrôle passées en production avant
  le déploiement).
- **Fait** (lot 4, défaut D8, décision 12 du 2026-12-14) : saisie dans
  une période de charges déjà régularisée. Avertissement à
  l'enregistrement, jamais un refus (`avertissementSaisiePeriodeRegularisee`,
  `packages/core/src/charges/saisie-periode-regularisee.ts`) : versement
  sur une échéance qui entre dans le bilan (charges, ou loyer à
  décomposition figée), daté dans la période d'un bilan du bail
  (`POST /versements` rend `avertissement`, aussi sur une requête
  rejouée) ; dépense récupérable rattachée à un logement, datée dans la
  période d'un bilan de ce logement (`POST /depenses` rend
  `avertissement`) ; répartition entre lots, une ligne par logement
  concerné (`avertissements`). Affiché sous les versements de l'échéance,
  sous la ligne confirmée de l'import CSV et en tête de l'écran Dépenses
  après une répartition. Pas d'alerte au tableau de bord (elle demanderait
  une migration d'enum). Le formulaire « Nouvelle dépense » du desktop ne
  rattache jamais une dépense à un logement : l'avertissement n'y apparaît
  donc pas (seule la répartition crée des dépenses de logement).
  Tests : core, intégration
  (`saisie-periode-regularisee.integration.spec.ts`), e2e
  (`saisie-periode-regularisee.spec.ts` : versement, répartition, et
  import CSV, décision 48 ; ce dernier échoue sans l'affichage).
- Job quotidien des tâches daté en UTC, déclenchement manuel en heure de
  Paris ; risque théorique d'épuisement du pool de connexions (aucun
  `lock_timeout`).

**Sortie du locataire et dépôt de garantie**
- Mineurs de la relecture du commit 11 : préremplissage après une retenue
  partielle sans ligne « provision » ; seconde retenue « provision » non
  refusée (sans `paiementId`) ; reste à restituer non affiché après un
  versement partiel ; ordre 400 « motif et justificatif requis » avant 409
  « aucune provision » ; provision effacée sans avertissement si le bien
  est passé en « individuel ».
- **Fait** (lot 4, défaut T7 de l'audit du 2026-12-14) : formulaire
  « Restituer le dépôt » rouvert aussitôt après une restitution, avant la
  relecture de la sortie : il gardait l'ancien préremplissage (le serveur
  refusait ensuite en 409). Une `key` suit le préremplissage
  (`SortieLocataireSection`, et les montants dans `DepotGarantieSection`) :
  le formulaire est remonté dès que les données relues arrivent. Test :
  e2e `regularisation-faite.spec.ts` (relecture retenue le temps de
  rouvrir ; échoue sans la correction).
- Plusieurs échéances `depot_garantie` actives : versements additionnés,
  rattachement à la plus ancienne.
- Bail résilié sans remise des clés saisie : rien n'est signalé (décision
  Q7).
- Colocataire qui part seul (décision 11.4) ; mutation des locaux
  (art. 22, dernier alinéa, décision 11.17) ; art. 25-6 (meublé) à copier.
- Régularisation de sortie, points à surveiller de la relecture du commit
  8 : bail en préavis, clés remises, date de fin à venir (période affichée
  jusqu'à une date future ; mention « calculable à partir du … » à
  décider) ; seul le dernier bilan compte (un trou au milieu n'est pas vu ;
  bail ancien sans bilan dans Briky : période depuis le début du bail) ;
  sortie active sans date de fin (préavis incohérent) : aucun signalement ;
  situation incalculable : « définitive à faire » reste affichée ; tests
  manquants (provisions remises à 0 en intégration, tri d'une ligne sans
  restitution).
- Échéances de loyer anciennes sans décomposition (charges NULL) non
  comptées pour « bail ayant eu des provisions » (cohérent avec le bilan).
- Forfait de charges en meublé (art. 25-10, 2°) non géré : les meublés de
  Jimmy sont à provisions ; modèle de bail meublé « provisions ou
  forfait » à clarifier en « provisions » (question ADIL n° 15).

---

## Tests d'interface du desktop (2026-12-02 au 2026-12-04)

Le desktop a des tests d'interface Playwright depuis `c209519` :
`apps/desktop/e2e/`, lancés par `pnpm test:e2e:desktop:clean`, en local
et dans le job CI `e2e-desktop`. Ils s'ajoutent aux tests core,
d'intégration et mobile-web.

### Parcours couverts

| Parcours | Fichier | Ce qui est vérifié |
|---|---|---|
| 1. Connexion et navigation | `connexion.spec.ts` | identifiants faux, puis justes ; aucune demande de jeton PowerSync (retiré le 2026-12-12) ; navigation par la barre latérale depuis une fiche profonde |
| 2. Encaissement | `encaissement.spec.ts` | montant avec virgule ; 0 et négatif refusés ; impayé → partiel → payé |
| 3. Annulation et archivage | `annulation-archivage.spec.ts` | annulation d'un versement confirmée, statut recalculé ; refus quand un remboursement existe |
| 4. Résiliation | `resiliation.spec.ts` | « Annuler » sans effet, date future refusée, échéances archivées ou gardées, trop-perçu |
| 5. Sortie du locataire | `sortie.spec.ts`, `sortie-archive.spec.ts` | dates refusées, date limite et art. 22, restitution préremplie, délai de deux mois, provision plafonnée à 20 % ; bail archivé ouvert depuis la carte |
| 6. Carte → écran Charges | `carte-charges.spec.ts` | bail présélectionné, bail archivé proposé, bail sans provisions ni dépôt |
| 7. Régularisation de sortie | `regularisation.spec.ts` | fin après la fin du bail, chevauchement et trou refusés ; provisoire puis définitive à saisir comme solde |
| 8. Préavis | `preavis.spec.ts` | préavis reçu, corrigé, annulé, échéances au centime (mois à venir recréé) ; préavis finissant aujourd'hui ; préavis incohérent réparé |
| 9. Archivage du patrimoine | `archivage.spec.ts` | refus tant qu'un bail est actif ; archivage et désarchivage dans l'ordre |
| 10. Création d'un bail | `creation-bail.spec.ts` | montants avec virgule, loyer à 0 refusé, activation, échéances au centime, bail Word généré ; archivage d'un brouillon ; bail sans état des lieux sans fausse erreur |
| 11. Import CSV | `import-csv.spec.ts` | ligne exacte, solde d'une échéance partielle, ligne sans correspondance, débit ; double-clic ; deux avertissements du réimport et masquage |
| 12. Propriétaire en nom propre (C6) | `fiche-proprietaire.spec.ts` | bien créé avec un nouveau propriétaire ; bail refusé sans adresse (3 champs listés), généré une fois l'adresse saisie sur la fiche ; propriétaire existant choisi ; archivage refusé avec un bien actif, puis archivé et désarchivé |
| Erreurs simulées | `erreurs-simulees.spec.ts` | 500 à l'enregistrement d'un versement, 401 en cours de session, réseau coupé au chargement d'une fiche |
| Régularisation « faite » | `regularisation-faite.spec.ts` | Q5 (70,00 € remboursés + 30,00 € retenus, justificatif), Q1 (solde entièrement remboursé), Q2 (signalement affiché puis retiré) |
| Plafond du dépôt de garantie | `plafond-depot.spec.ts` | plafond indiqué sous le champ (vide, meublé, sans loyer), refus du serveur affiché à la création, égalité acceptée ; ancien bail actif au-delà du plafond signalé sur sa fiche, dépôt, type et date de début verrouillés, le reste modifiable |
| Révision de loyer (carte Tâches) | `revision-loyer.spec.ts` | tâche créée par le vrai job (rattrapage, indices publiés fournis en base) ; demande aujourd'hui par défaut, date d'effet à la demande ou à la date convenue, DPE inconnu signalé sans blocage, révision appliquée (loyer, notification) ; limite d'un an dépassée refusée, demande le jour de l'anniversaire suivant refusée et la veille (dernier jour, décision 19) acceptée ; révision hors Briky de la même date convenue : message « La tâche de révision du … a été annulée » sous « Loyer », tâche absente des tâches à faire et présente dans les annulées (R3, décision 21) ; logement classé G refusé ; loyer corrigé après la création de la tâche : loyer actuel et proposition recalculée affichés, puis appliqués (lot B4). Écritures directes en base (base-e2e.ts) : indices et vérification INSEE, modèle de courrier `revision_loyer` (posé seulement par un script), tâche dont la date convenue est reculée (le temps qui passe) |
| Loyer d'un bail actif (lot B4) | `changement-loyer.spec.ts`, `revision-loyer.spec.ts` | correction après une révision appliquée par erreur : message « courrier de révision en attente mis à jour » dans la section « Loyer » et courrier réécrit, puis avertissement « déjà envoyé » une fois la tâche faite ; loyer désactivé dans « Modifier » hors brouillon ; « Corriger le loyer » avec motif, loyer mis à jour, message des échéances à revoir, échéance inchangée ; « Révision faite hors Briky » (bornes de la date d'effet, loyer mis à jour) ; logement classé G refusé avec le message du serveur. Non couverts par l'e2e (intégration seulement) : rattachement à la période pour le job et les alertes, filtre `indexation` de la sortie et du préavis |

Toute erreur de console ou exception de page fait échouer un test
(`fixtures.ts`), sauf les erreurs attendues, déclarées par test.

### Commande et garde-fous

- `pnpm test:e2e:desktop:clean` (`scripts/test-e2e-desktop-clean.mjs`) :
  - le renderer est servi par Vite dans Chromium ; le backend réel est
    compilé ; le Postgres est jetable (`docker-compose.e2e.yml`, port
    5434, base `*_e2e`), détruit avant et après ;
  - les arguments sont transmis tels quels à Playwright, sans shell :
    `pnpm test:e2e:desktop:clean --grep "Remise des clés"` ne lance que
    les tests visés.
- **Cible** : le lanceur et `playwright.config.ts` refusent toute base
  autre que localhost:5434 `*_e2e` (`cible-e2e.mjs`). Le compte de test a
  un mot de passe aléatoire à chaque lancement, jamais écrit ni affiché.
- **Horaires** : refus de démarrer de 00:55 à 01:10, de 02:55 à 03:10 et
  de 03:55 à 04:10 (heure locale du poste, UTC en CI). Les jobs @Cron de
  1 h, 3 h et 4 h tournent dans le backend de test
  (`garde-fou-horaire-e2e.mjs`).
- Jamais en même temps que `pnpm test:integration:clean` : même port
  5434.
- **Données** : créées par l'API, avec des montants et des numéros
  d'appartement propres à chaque test. `base-e2e.ts` écrit directement
  dans la base jetable, **seulement** pour un état inatteignable par
  l'écran ou l'API (préavis incohérent, valeur de l'IRL).

### Limites connues

- **Electron n'est jamais lancé par les parcours** : `window.api` y est
  simulé (`api-electron-simulee.ts`). Le processus principal n'est couvert
  que par l'essai Electron ci-dessous, en fumée.
- **Minuit** : les dates relatives (« demain », date du jour) sont
  calculées par le test, à l'heure de Paris. Un calcul à 23:59:59 suivi
  d'une requête après minuit peut changer le résultat (parcours 4,
  premier avertissement du réimport). L'échec serait bruyant.
- **Garde-fou horaire** : une suite commencée avant 00:55 qui dépasserait
  01:00 reste possible ; une suite dure aujourd'hui quelques minutes. À
  revoir si la suite s'allonge.
- **Textes non importables** : `lib/textes-confirmation.ts` mène à
  `import.meta.env` (Vite). Les libellés des modales sont donc écrits en
  clair dans les specs.
- **Réponses simulées** (`page.route()`) : il faut servir l'en-tête CORS
  et la requête préalable OPTIONS, sinon Playwright signale « Route is
  already handled » ou une erreur CORS. Un 500 simulé ne prouve pas
  l'absence d'écriture côté backend, puisque la requête ne l'atteint pas.
  Il prouve seulement que l'écran ne relance pas l'envoi tout seul.
- **Double chargement** : en développement, le StrictMode de React charge
  certaines fiches deux fois. Une coupure réseau simulée doit donc être
  durable sur la ressource.
- **Comptes globaux** : `import-csv.spec.ts` compte les propositions de
  toute l'organisation de test. Ses montants (913,56 ; 413,56 ; 123,45) ne
  doivent être utilisés par aucun autre test.

### Essai Electron (2026-12-04)

`pnpm test:e2e:desktop:electron:clean`
(`scripts/test-e2e-desktop-electron-clean.mjs`, spec
`apps/desktop/e2e-electron/fumee.spec.ts`) lance la **vraie application
Electron** : processus principal, preload et renderer buildé chargé en
`file://`. Elle tourne contre le même backend réel et le même Postgres
jetable, avec les mêmes garde-fous (cible, horaires). **Local Windows
seulement, hors CI** (décision du 2026-12-04, 17 h 13). Environ 30 s, dont
moins de 3 s pour le test lui-même, avec les builds en cache.

- **Dossier userData de test** : `BRIKY_E2E_USER_DATA_DIR`. Le lanceur
  crée un dossier vide `briky-e2e-…` directement sous le dossier temporaire
  du système. `src/main/dossier-test.ts` le revérifie au démarrage
  (`dossierUserDataDeTest`). Electron refuse de démarrer
  (`app.exit(1)`, avant toute fenêtre) dans six cas : build packagé, chemin
  non absolu, chemin qui n'est pas directement sous le temp du système,
  préfixe absent, chemin qui touche le userData par défaut, dossier absent
  ou non vide. `userData` **et** `temp` sont redirigés : ni
  `%APPDATA%\Briky`, ni le dossier temporaire des `.docx` du vrai Briky ne
  sont touchés. Sans la variable, rien ne change.
- **Build** : dossier dédié `apps/desktop/build-e2e-electron` (jamais
  `out/`), en mode `e2e`, avec `VITE_API_URL` du backend de test. Le
  lanceur vérifie dans le renderer construit que l'URL du backend de test
  y est et que celle de la production (`.env.production`) n'y est pas ;
  sinon il refuse de lancer (détail ci-dessous).
- **Suppression** : à la fin, même en échec, le lanceur supprime le seul
  dossier de test créé, après revérification de son chemin
  (`e2e/dossier-test-electron.mjs`), du fait que c'est un vrai dossier, et
  de l'absence de tout lien ou jonction dans son arbre. C'est la seule
  suppression de l'essai. Chaque étape du nettoyage est isolée : un échec
  de l'arrêt du conteneur n'empêche pas cette suppression.
- **Contrôle du build** : CSP exacte `connect-src 'self'
  http://localhost:3100` dans `index.html`, URL du backend de test
  présente dans le code, ni repli `localhost:3000` ni URL de production.
  Pas de trace Playwright : elle enregistrerait le mot de passe saisi.
- **Le test vérifie** :
  - `userData` et `temp` dans le dossier de test, ainsi que `sessionData`,
    `logs` et `crashDumps` ;
  - le vrai preload (pas la simulation) ;
  - la connexion par l'écran, puis Finances (Comptabilité, puis
    Transactions) ;
  - la déconnexion, puis une fermeture propre (code 0) ;
  - depuis le retrait de PowerSync (2026-12-12) : le preload n'expose
    que `shell` et `documents`, aucun fichier `powersync*` n'est créé
    dans le dossier de test (à aucun niveau), aucune demande de jeton
    PowerSync ne part vers le backend ;
  - `%APPDATA%\Briky` identique avant et après, par un instantané en
    lecture seule (noms, tailles, dates de modification).

  Seules les requêtes vers `file://` et le backend de test sont permises.
  Les erreurs du processus principal et du renderer ne sont tolérées que
  si elles sont listées dans le test.

**Limites de l'essai** :
- **Ce qu'il ne prouve pas** : l'installeur (electron-builder, asar,
  `isPackaged`), l'ouverture d'un `.docx` dans Word, Linux.
- **Fichiers `powersync*` existants** : le dossier de test doit être vide
  au départ (garde-fou de `dossier-test.ts`), l'essai ne peut donc pas
  montrer qu'un ancien `powersync.db` est laissé intact. C'est garanti
  par l'absence de tout code qui y touche (plus aucune mention de
  PowerSync dans `apps/desktop/src` hors commentaires).
- **Échec PowerSync attendu** (jusqu'au 2026-12-12, historique) : le
  backend de test émettait un jeton vers `http://127.0.0.1:9`, port que
  `fetch` refuse ; trois lignes d'erreur étaient tolérées. Plus aucune
  ligne n'est tolérée hors la sonde du test.
- **Sortie du processus principal** : elle n'est lue qu'après le
  lancement. Ce qu'Electron écrit pendant le lancement n'arrive pas
  jusqu'au test : le démarrage est contrôlé par ses effets (chemins,
  fichiers). Une sonde écrite par le test prouve que la lecture fonctionne
  ensuite.
- **Snapshot de `%APPDATA%\Briky`** : si le vrai Briky tourne pendant
  l'essai, il modifie lui-même ce dossier et le test échoue. Fermer Briky
  avant de lancer l'essai.
- **CI Linux** : non tentée. `safeStorage` y est indisponible sans
  trousseau, et l'affichage demande `xvfb`.
- **Relecture du 2026-12-04, points mineurs non traités** :
  - les six refus ne sont testés que sur la fonction pure : aucun
    lancement réel d'Electron avec un dossier non vide (code 1, aucune
    fenêtre, `%APPDATA%\Briky` intact) ;
  - le contrôle du chemin est textuel, sans `realpath` : un `TMP` en noms
    courts (8.3) ou passant par une jonction n'est pas résolu ;
  - les erreurs écrites par le processus principal pendant le lancement
    (avant la sonde) ne sont pas lues : piste, un journal de démarrage
    écrit dans le dossier de test ;
  - l'instantané détecte les écritures dans `%APPDATA%\Briky`, pas les
    lectures ;
  - les requêtes émises au tout premier chargement de la fenêtre, avant la
    pose de la route, ne sont contrôlées que par la CSP, vérifiée au build.

### Règle de travail

Un test manuel à l'écran n'est demandé que si aucun test d'interface
automatique ne couvre le changement. Chaque rapport de travail indique
« couvert par l'e2e : oui/non ».

### Corrigé pendant le chantier

Les détails sont dans docs/error-log.md :
- clé React (`4a4fbcd`) ;
- sortie d'un bail archivé (`5a9e110`) ;
- montants nuls (`641be6d`) ;
- règle « pas de trou » (`29ba202`) ;
- argon2 0.45.2 (`1abb8cc`) ;
- défaut A, état des lieux (`548c8c8`) ;
- défaut B, mois à venir (`e9fb964`) ;
- auteur d'un versement (`e541124`) ;
- double confirmation (`b061529`) ;
- avertissements du réimport (`cb9f9e8`) ;
- signalement Q2 et texte Q4 (`ba69beb`).

### Ouvert

**Dates calculées en UTC** (décision 3 du 2026-12-02 : avec les
prochains petits correctifs). Entre 0 h et 1 h (hiver) ou 2 h (été),
heure de Paris, ces dates donnent la veille :
- `FinancesListView.tsx` : date de versement par défaut
  (`new Date().toISOString().slice(0, 10)`). Exemple : un versement saisi
  le 15/03 à 00:30 est proposé au 14/03 ;
- `BailTabs.tsx`, `NewRemboursementDepotForm` (« Restituer le dépôt ») :
  date du remboursement par défaut ;
- `alertes-job.service.ts` : date de référence du job de 1 h. En heure
  d'été, le run du 1er du mois prend encore le dernier jour du mois
  précédent : l'échéance du nouveau mois n'est générée que la nuit
  suivante.

**Rapprochement CSV**
- **Clé d'idempotence serveur sur `POST /versements` : faite** (lot 1b,
  2026-12-18, migration 0086, `versements.identifiant_client`, voir
  docs/data-dictionary.md). Le desktop envoie un identifiant par ouverture
  du formulaire « Ajouter un versement » et par ligne de relevé (par
  analyse) au rapprochement CSV : double clic, nouvel essai après une
  coupure réseau ou un délai dépassé rendent le versement déjà créé
  (200), jamais un second. Le mobile ne crée pas de versement. Tests :
  `apps/backend/src/versements/versements-idempotence.integration.spec.ts`,
  `apps/desktop/e2e/erreurs-simulees.spec.ts` (double clic, réponse
  perdue puis nouvel essai). Reste : un rapprochement réanalysé (nouvelle
  analyse du même fichier) reçoit de nouveaux identifiants ; c'est l'avis
  « ligne déjà rapprochée » qui protège ce cas, comme avant.
- **Doublon dans un même import** : deux lignes du même relevé peuvent
  correspondre au même solde. Après confirmation de la première, la
  seconde reste confirmable sans avertissement, car l'analyse est figée
  pendant la session : trop-perçu. Même cause : le solde affiché se
  périme si un versement est annulé ou ajouté ailleurs avant la
  confirmation.
- **Fait** (lot 4, défaut T4, décision 14 du 2026-12-14) : faux positif
  du second avertissement pour un loyer payé en deux parts égales
  (exemple : 400,00 € puis 400,00 € sur 800,00 €). Un versement dont la
  `reference_rapprochement` est une AUTRE ligne du même relevé (même
  libellé après suppression des espaces de début et de fin, même date,
  même montant au centime, ligne différente) n'est plus signalé
  (`vientDUneAutreLigneDuReleve`, `packages/core`). Même exception pour le
  message « autre échéance du même bail » (T5). Un versement saisi à la
  main (sans référence) reste signalé ; deux lignes identiques (même
  libellé, date et montant) restent indiscernables (« déjà rapprochée »
  sur les deux). Tests : core, intégration.
- **Fait** (lot 4, défaut T5 de l'audit du 2026-12-14) : versement saisi
  sur une autre échéance du même bail (exemple : septembre saisi par
  erreur sur octobre). La ligne, proposée pour l'échéance restée impayée,
  signale le versement actif d'une autre échéance active du même bail,
  même montant au centime, daté à 5 jours près de la ligne
  (`candidatsAvecVersementSurAutreEcheance`, `packages/core`) ; le
  candidat rend `versementAutreEcheance` (date de cette échéance, la plus
  ancienne s'il y en a plusieurs). Jamais un refus ; masqué quand la ligne
  est « déjà rapprochée ». Tests : core, intégration, e2e
  (`import-csv.spec.ts`).
- **Autres faux négatifs admis** : libellé modifié par la banque, date de
  valeur au lieu de la date d'opération, versement archivé puis recréé à
  la main, versement saisi à sa date de saisie (plus de 5 jours après le
  virement).
- **Fait** (lot 4, défaut T2 de l'audit du 2026-12-14) : séparateur de
  milliers à point. « 1.234,56 » est lu 1 234,56 € (`normaliserMontant` :
  le point des milliers n'est accepté que dans cette forme, groupes de
  trois chiffres puis une virgule décimale). Une ligne de relevé au
  montant ambigu (« 1.234.56 », « 12,345 », « 1,234.56 ») est refusée
  avec son numéro de ligne (`estMontantBienForme`, `parserReleveCsv`),
  comme une date invalide, au lieu d'être lue 1,23 € ou 12,34 € ;
  `montantEnCentimes` refuse plus d'un séparateur décimal. Effet sur les
  formulaires (même fonction partagée) : « 1.234,56 » y est désormais
  accepté (1 234,56 €) au lieu d'être refusé pour format ; « 12,345 »
  reste refusé. « 1234,56 » et « 1 234,56 » (espace, U+00A0, U+202F)
  inchangés. Tests : core.
- **Corrigé** (`e094157`, défaut T8, décision 4 du 2026-12-14) : date de
  calendrier impossible (30/02) refusée par `normaliserDateCsv` et par
  tous les DTO (400) ; versement daté après aujourd'hui (date de Paris)
  refusé.
- **Corrigé** (décision 18 du 2026-12-17, commit « dates futures
  refusées … (décision 18) ») : même refus (400, même message que le
  versement) pour la date de naissance (locataire, garant), la date de
  déclaration d'un sinistre, la date du dernier entretien d'un équipement
  et la date d'un remboursement ; borne « aujourd'hui » sur les champs du
  desktop. Laissées libres : date de dépense, date d'acquisition d'un
  bien, date de signature d'un bail.
- **Mineurs des relectures** :
  - le solde affiché reprend le texte brut de la ligne (« 413,5 »
    s'affiche « 413.5 ») ;
  - affichage du solde conditionné à `statut === "partiel"` ;
  - « Analyser le relevé » n'est pas désactivé pendant un envoi : une
    réponse tardive peut marquer « Rapproché » la ligne de même index du
    nouveau relevé ;
  - « Enregistrement… » s'affiche sur tous les candidats de la ligne :
    verrou par ligne voulu, à confirmer ;
  - tests manquants : 500 puis nouvel essai (un seul versement), comptage
    des `POST /versements` au double-clic, double-clic sur « Créer cette
    dépense » ;
  - premier avertissement affiché même sans proposition ;
  - `options.toleranceJours` de `proposerRapprochements` ignorée par
    `candidatsAvecVersementSimilaire` (aucun écart aujourd'hui) ;
  - pas d'index sur `reference_rapprochement` (SaaS : filtrer aussi par
    les dates du relevé).

**Sortie du locataire et dépôt**
- **Approbation saisie après le règlement** : un solde réglé le 20/04
  avec une date d'approbation saisie au 10/05 ne déclenche plus aucun
  signalement. Le solde a pourtant été réglé sans comptes approuvés. Q2
  visait « avant la saisie » : cas à décider.
- **Régularisation définitive en faveur du locataire** (trop-perçu de
  provisions) : le formulaire du solde plafonne au montant d'origine. Le
  trop-perçu passe a priori par un remboursement `trop_percu` : à
  confirmer. Le texte d'aide Q4 ne dit rien de ce cas.
- **Ligne de la carte gardée indéfiniment** tant que la date
  d'approbation n'est pas saisie : voulu ?
- **Complément dû au-delà de la provision** (Q3) : Briky ne l'enregistre
  pas ; le bailleur doit le saisir à part, et rien ne le lui rappelle.
  L'avertissement est à concevoir.
- **Formulaire « Restituer le dépôt » périmé** : juste après une
  restitution, un clic rapide peut ouvrir le formulaire avec l'ancien
  préremplissage. Il n'y a pas de `key` sur `NewRemboursementDepotForm`,
  dont l'état n'est initialisé qu'une fois. Le backend refuse alors en
  409 (plafond « total ≤ reçu ») : rien n'est faussé en silence.
- **Plafond d'un remboursement de trop-perçu** = total reçu sur l'échéance
  (décision 4 du 2026-12-02, inchangé). Il est nécessaire après une
  résiliation : sur un mois après la fin, tout le reçu est un trop-perçu.
  Question ouverte : faut-il un contrôle plus fin selon que le mois est dû
  ou non ?
- **Mineurs** :
  - « Régularisation des charges de sortie faite. » s'affiche juste
    au-dessus du signalement, ce qui se lit un peu comme une
    contradiction ;
  - l'affichage du texte Q4 pour le solde seulement n'a pas de test
    unitaire (il est couvert par l'e2e) ;
  - à vérifier par l'e2e : la majoration du solde n'est ni calculée ni
    affichée sans date d'approbation (`majoration: null`).

**Régularisation des charges**
- **Prescription** (loi n° 89-462, art. 7-1) : le job peut produire une
  période de plus d'un an, voire de plusieurs années, quand le dernier
  bilan est ancien. Rien n'est plafonné ni signalé tant que le texte exact
  de l'art. 7-1 n'a pas été copié depuis Légifrance. Il faudra ensuite
  décider s'il faut plafonner, ou seulement signaler, une période de plus
  d'un an (ou de plus de 3 ans).
- **Écran Charges** : verrouiller le champ « Début » dès qu'un bilan
  existe. Il n'accepte plus qu'une valeur, le lendemain du dernier bilan ;
  un 409 serait évité.
- **Mineurs** :
  - `StatutBailRegularisation` est identique à `StatutBail` : en faire un
    alias ;
  - test serveur manquant : un bail en préavis à date de fin passée
    accepte une fin égale à sa date de fin ;
  - pour un préavis à date de fin future, la fiche Sortie et la carte
    annoncent une période calculable seulement le lendemain de cette date.
- **À surveiller** :
  - une résiliation datée avant la fin du dernier bilan n'est pas
    refusée : les provisions seraient-elles comptées dans le bilan ET dans
    le trop-perçu de résiliation ?
  - l'annulation d'un préavis laisse une sortie active ;
  - l'écran Charges ne relit pas le statut des baux, mais le serveur
    refuse alors proprement.

**Préavis**
- **Révision de loyer après la recréation d'un mois à venir** : le mois
  recréé garde l'ancien loyer, car une révision ne touche jamais les
  échéances existantes. Options à décider : refus, avertissement, ou mise
  à jour des échéances à venir impayées.
- **Fin avancée sur un mois archivé à la main pendant le préavis** : le
  nouveau mois de fin reste sans échéance, car le job ne génère pas son
  prorata. C'est l'inverse de D3.
- **Texte de la réparation 1a** (« à recréer depuis Finances s'il est
  dû ») : formulation à trancher.
- Le test « horloge qui avance » est partagé entre les réparations 1a et
  2b. Le code passe bien le même instant (vérifié à la lecture).

**Audit et sécurité**
- **Fait** (lot 6, défauts O3 et R6 de l'audit du 2026-12-14) : **image
  Docker du backend plus rapide à construire, contexte assaini**.
  - `.dockerignore` : un motif sans `**/` ne vise que la racine. Avant,
    `apps/backend/.env` et `apps/backend/storage/` (2,5 Go de documents
    chiffrés du poste) entraient dans l'étape `pruner` (vérifié dans
    l'image de cette étape), donc dans le cache de construction local ;
    `turbo prune` les écartait ensuite : l'image finale n'en a jamais
    contenu. Exclus désormais : `**/.env`, `**/.env.*`,
    `apps/backend/storage/` (jamais `**/storage/`, qui viserait aussi le
    code `apps/backend/src/storage/`), `apps/desktop/build-e2e-electron/`,
    `**/test-results/`, `**/playwright-report/`, `**/coverage/`, `docs/`,
    `.claude/`, `.github/`.
  - `Dockerfile` : turbo 2.10.6 (version du lockfile) installé une fois
    avant `COPY . .`, au lieu de `pnpm dlx turbo@^2.3.0` à chaque
    construction (qui prenait la dernière 2.x, 2.11.17 le 2026-12-18).
  - Mesure (construction sans cache, même poste) : 143 s avant (dont
    66,6 s pour `COPY . .`), 84 s après (`COPY . .` < 1 s).
  - Cache BuildKit du magasin pnpm essayé puis retiré : aucun paquet
    réutilisé d'une construction à l'autre (« reused 0 »), gain non
    prouvé.
  - Contenu de l'image comparé fichier par fichier (sha256 des 17 305
    fichiers de `/app`) : identique, sauf deux horodatages écrits par
    pnpm à l'installation (`node_modules/.modules.yaml`, `prunedAt` ;
    `.pnpm-workspace-state-v1.json`). 4 modèles Word, appli mobile et
    `dist/` présents ; 545 Mo avant comme après.
- **Historique** — `updated_by` à la création : 59 insertions sur 64 dans
  apps/backend ne l'écrivent pas (relevé heuristique du 2026-12-03, à
  relire ligne par ligne avant tout traitement). Priorité proposée :
  1. tables financières : `paiements` (création manuelle, activation ×3,
     préavis), `remboursements`, `depense` ×2, `revision_loyer`,
     `bilan_regularisation_charges` ;
  2. tables métier saisies par l'utilisateur : baux, bien, appartements,
     scis, locataires, garants, `bail_locataires`, documents ×5, états des
     lieux, etc. ;
  3. le reste.

  Sans objet : `journal_audit` et `indices_irl`, qui n'ont pas les
  colonnes d'audit standard. `null` est attendu pour ce qu'écrit un job
  (tâches, alertes, échéances du job mensuel). Question à trancher :
  auteur à la création pour toutes les tables métier (règle CLAUDE.md), ou
  trace de création par `journal_audit` là où elle existe ? Tranché par
  la décision 1 (auteur à la création), voir ci-dessous.
- **Fait** (lot 1c, défauts T1 et D5 de l'audit du 2026-12-14, décision
  1) : **`updated_by` à la création**. Recompte du 2026-12-18 : 71
  `.insert(` hors tests dans apps/backend/src ; 6 l'écrivaient déjà, 6
  visent des tables sans la colonne (`journal_audit` ×5, `indices_irl`),
  les 59 autres l'écrivent désormais :
  - saisie à l'écran : `RequestContextService.getUtilisateurId()`, qui
    vaut `null` hors requête. Une même méthode appelée par un job (envoi
    ou PDF de l'état des lieux, génération des tâches et des bilans de
    régularisation) écrit donc `null`, et l'utilisateur quand il la
    déclenche lui-même à l'écran (déclenchement manuel de la
    régularisation, par exemple) ;
  - `null` explicite pour ce qui n'est jamais une saisie : échéances et
    alertes du job quotidien, messages reçus par la relève IMAP ;
  - connexion Gmail : l'utilisateur voyage dans le `state` signé, le
    retour de Google arrivant sans JWT applicatif.
  Anciennes lignes laissées vides, aucune migration. Garde-fou :
  `apps/backend/src/common/auteur-insertions.spec.ts` lit le code et
  échoue si une instruction `.insert(table)` n'écrit pas `updatedBy`
  (contrôle textuel : la valeur n'est pas vérifiée, et les insertions
  hors apps/backend/src ne sont pas lues). Valeurs vérifiées en
  intégration (`auteur-saisies.integration.spec.ts`) : bail, échéances
  d'activation, dépense, correction du loyer, bilan manuel →
  l'utilisateur ; bilan et tâche du job → `null`.
- **Fait** (lot 4, défaut X1 de l'audit du 2026-12-14) :
  **`GET /etats-des-lieux?bailId=`** avec un `bailId` qui n'est pas un
  UUID (ou absent) : 400 au lieu de 500 (erreur Postgres), `ParseUUIDPipe`
  comme sur `/etats-des-lieux/abandonnes`. Tous les appelants (desktop,
  téléphone) passent un UUID. Test : requêtes HTTP réelles sur le
  contrôleur (`etats-des-lieux-bail-id.spec.ts`, service simulé).
- **argon2** : si un autre outil qu'argon2 pour Node doit un jour lire
  les empreintes (vérificateur PHC strict), réécrire à la connexion celles
  qui sont à l'ancien ordre (option (b), non retenue).

**Tests d'interface**
- **Fait** (lot 6, défaut O2 de l'audit du 2026-12-14) :
  **`encaissement.spec.ts` instable** (la nouvelle échéance manquait
  parfois dans Finances). Cause prouvée : `FinancesListView.refresh`
  n'ignorait pas une réponse périmée ; le chargement de l'ouverture
  (rejoué par StrictMode en dev), fini après celui de la création,
  remettait l'ancienne liste. Correction : numéro de chargement, seul le
  dernier lancé met l'écran à jour (même méthode que `0b2968d` pour le
  formulaire « Nouveau paiement »). Test : `finances-reponse-perimee.spec.ts`
  retient la liste de l'ouverture (réponse lue au backend avant la
  création, rendue après) ; il échoue sans la correction. Rejoué 20 fois
  avec `encaissement.spec.ts` (40 sur 40).
- **Parcours à compléter** :
  - parcours 8 : préavis incohérent à `date_fin` vide (rattrapage des
    mois sautés) et choix « date du bail » ;
  - parcours 9 : refus « Archivez d'abord l'appartement de ce bien. » et
    refus avec un bail en préavis ;
  - écrans de l'état des lieux.
- **Divers** :
  - libellé lisible du statut d'un appartement dans la liste du bien
    (« vacant », « loue » bruts), puis adapter `archivage.spec.ts` ;
  - uuidv7 au lieu de `gen_random_uuid()` pour l'IRL inséré par
    `base-e2e.ts` ;
  - revenir à `/#/patrimoine` par l'adresse après `?sciId=` garde la
    fiche de la SCI ouverte (sans gravité, à vérifier).
- **Essai Electron** : CI Linux (`xvfb`, `safeStorage`) à décider ; un
  parcours métier complet dans Electron, au-delà de la fumée, à décider.

---

## Textes légaux 7-1 et 25-6 (2026-12-11)

Art. 7-1 et 25-6 de la loi n° 89-462 copiés par Jimmy depuis Légifrance
(tmp/textes-legaux-art22-23.md). Audit en lecture seule, puis décisions
de Jimmy du 2026-12-11 : lot A, puis lot B, puis lot C après l'ADIL.
Questions à l'ADIL : docs/questions-adil-sortie-et-preavis.md, section E
(29 à 35).

- **Lot A, plafond du dépôt de garantie : fait.** Règle dans packages/core
  (`verifierPlafondDepotGarantie`) ; détail dans docs/data-dictionary.md,
  champ `baux.depot_garantie`. Refus à la création, à la modification
  d'un brouillon, à l'activation et au bail Word ; dépôt et type
  verrouillés hors brouillon ; ancien bail au-delà du plafond signalé sur
  sa fiche, jamais bloqué ni réécrit. Corrigé au passage : le formulaire
  « Modifier » du desktop envoyait toujours la date de début, que le
  serveur refuse hors brouillon (409) ; aucun bail actif n'était
  modifiable depuis l'écran.
  Points mineurs de la relecture financial-logic-reviewer, laissés ouverts :
  - un ancien brouillon au-delà du plafond ne s'enregistre plus depuis
    l'écran (le formulaire renvoie toujours type, loyer et dépôt) tant que
    le dépôt n'est pas corrigé ; l'API accepte un champ sans rapport ;
  - le loyer reste modifiable hors brouillon : une baisse (correction ou
    révision IRL) peut faire apparaître l'avertissement et refuser le bail
    Word alors que le dépôt était conforme à la signature (lot B et
    question 29) ;
  - le verrou compare un dépôt absent à 0 € : `depotGarantie: "0"` envoyé
    par l'API sur un bail actif sans dépôt est accepté et écrit `0.00` au
    lieu de `null` (sans effet financier ; le desktop ne l'envoie pas) ;
  - les messages du verrou citent « art. 22 » sans préciser « al. 6 ».
- **Lot B, révisions IRL : en cours.** Décisions de Jimmy de 10 h 31 puis
  de 10 h 47, après la copie de l'art. 17-1. Date convenue supposée =
  anniversaire de `date_debut` (question 32). Questions ADIL 36 à 38.
  - **B1+B2, historique des indices et rattrapage : fait.** Les 12
    derniers trimestres INSEE, avec leur date au JO (migration 0081) ;
    tâche sur la dernière date anniversaire passée ; dernier indice du
    trimestre publié à cette date (art. 17-1 I) ; aucune tâche pour un
    logement classé F ou G (art. 17-1 III). Détail : docs/data-dictionary.md,
    « Révision de loyer ».
    Points mineurs de la relecture financial-logic-reviewer, laissés
    ouverts :
    - attente silencieuse : **journalisation corrigée** (défaut R4 de
      l'audit du 2026-12-14, commit « job de révision : baux en attente des
      indices journalisés (R4) ») : un `logger.warn` par bail en attente,
      avec la raison en clair (`DATE_JO` absente, vérification INSEE
      antérieure, aucun indice publié, indice précédent absent), et le
      nombre de baux en attente dans le message final du job. Reste
      ouvert : un avertissement dans les journaux seulement, aucune alerte
      à l'écran ; l'alerte de B3 ne dépend pas des indices ;
    - « publié » lu comme la date au JO (`DATE_JO`), qui peut suivre de
      quelques jours la parution INSEE (question 36) ;
    - `dateReference` du job calculée en UTC alors que la vérification
      INSEE est en date de Paris : sans effet à 4 h, faux pour un appel
      manuel entre minuit et 2 h ;
    - baux en préavis exclus du job (défaut antérieur) : un bail passé en
      préavis après son anniversaire n'a jamais de proposition.
  - **B3, limite d'un an, date de la demande, alertes : fait.** Date de la
    demande au locataire (aujourd'hui par défaut), date d'effet = la plus
    tardive de l'anniversaire et de la demande (art. 17-1 I al. 4) ; refus
    d'une demande postérieure à la limite d'un an, d'une révision quand une
    plus récente est appliquée, d'un logement classé F ou G ; avertissement
    « DPE non renseigné » ; alertes « limite proche » (60 jours) et
    « révision prescrite » (migration 0082). Détail : docs/data-dictionary.md,
    « Révision de loyer ». Le contrôle de doublon du job par
    `date_effet = anniversaire` reste sûr : une révision appliquée a sa
    tâche (vérifiée quel que soit son statut) ; il ne sert qu'aux
    révisions enregistrées sans tâche.
    Constat : appliquer une révision exige le modèle de courrier
    `revision_loyer`, posé seulement par
    `apps/backend/scripts/seed-modele-revision-loyer.ts` (404 sinon). À
    vérifier en production avant d'utiliser la révision.
    Décisions de 11 h 42 (après la relecture) : « prescrite » seulement
    pour une date convenue postérieure ou égale à la saisie du bail dans
    Briky (`baux.created_at`) ; demande antérieure au début du bail
    refusée ; `{"dateDemande": null}` vaut aujourd'hui.
    Points mineurs de la relecture B3, non corrigés :
    - l'alerte « prescrite » s'éteint le jour exact de l'anniversaire pour
      séparer deux années : si le job ne passe pas ce jour-là, l'alerte
      active garde le message de l'année précédente, et une alerte
      traitée ou ignorée ne réapparaît pas pour la nouvelle année (piste :
      un changement de `date_reference` = nouvelle occurrence). Sans
      effet financier, le serveur refuse de toute façon ;
    - date du job d'alertes calculée en UTC (`toISOString`, code
      antérieur) : « limite proche » peut durer un jour de trop,
      « prescrite » arriver un jour tard ;
    - révision N-1 appliquée le jour de sa limite (= date convenue N) : la
      tâche N, créée avant, propose un loyer calculé sur l'ancien loyer et
      affiche l'ancien « loyer actuel » (fenêtre d'un jour, montant
      modifiable) ;
    - pas de test d'intégration de l'égalité stricte de la règle « révision
      plus récente » (date d'effet = date convenue : non bloquante).
  - **B4, « Corriger le loyer » et « Révision faite hors Briky » : fait**
    (décisions de Jimmy du 2026-12-11 16 h 04, migration 0083). Colonnes
    d'indices de `revision_loyer` facultatives, `nature` + `motif`, trois
    CHECK ; `POST /baux/:id/corriger-loyer` et
    `POST /baux/:id/revisions-hors-briky` ; `loyerMensuel` refusé (409) dans
    `PATCH /baux/:id` hors brouillon sauf valeur inchangée ; filtre
    `nature = 'indexation'` dans la sortie, le préavis, la règle « révision
    plus récente », le job de tâches et les dates traitées des alertes ;
    révision hors Briky rattachée à la période `[date convenue, limite[`.
    Aucune échéance modifiée par une correction : liste des échéances à
    revoir (packages/core). Détail : docs/data-dictionary.md, « Révision de
    loyer ».
    Suite de la relecture (décisions de 16 h 40) : maximum recalculé sur
    le loyer actuel à l'application d'une tâche (carte : loyer actuel et
    proposition recalculée), `appliquerRevision` en transaction avec
    verrou ; une seule indexation par période ; échéances à revoir après
    une révision hors Briky ; refus sans trimestre de référence et avant
    le premier anniversaire ; `null` hors brouillon → 400.
    Limites connues : une échéance au prorata (premier ou dernier mois) a
    un loyer différent du loyer corrigé et apparaît donc dans la liste
    même si son montant est juste ; une tâche de révision `a_faire` d'une
    période déjà traitée hors Briky restait ouverte — corrigé (R3, voir
    mineur 1 ci-dessous).
    Mineur reporté (relecture B4), jour de la limite : **corrigé** (défaut
    R5, décision 19 du 2026-12-17, commit « dernier jour de révision la
    veille de l'anniversaire suivant (R5) »). Le dernier jour accepté pour
    la période P (date convenue D) est la veille de D + 1 an, précisément
    la veille de l'anniversaire suivant du bail depuis la décision 22
    (`dateLimiteRevision`, fonction unique : refus, carte Tâches, alertes
    « limite proche » et « prescrite ») ; le jour D + 1 an, l'application
    de la tâche P est refusée et seule P+1 est possible. Une révision hors
    Briky datée de D + 1 an est rattachée à P+1 (inchangé, comme le veut
    la décision). Le contrôle de doublon du job raisonne par période
    (`traitementPeriodeRevision`) : la tâche P+1 est créée le jour D + 1 an,
    même si une ancienne indexation de la tâche P y a son effet. Une tâche
    P encore « à faire » ce jour-là suit le traitement existant d'une
    révision prescrite : application refusée (bouton désactivé, message
    donnant la veille comme dernier jour), alerte « prescrite » dès le
    lendemain ; la tâche reste à annuler à la main. Cas du 29/02 :
    **corrigé** (décision 22 du 2026-12-17, commit « dernier jour de
    révision : veille de l'anniversaire suivant du bail (29/02) ») : le
    dernier jour est la veille de l'anniversaire suivant **du bail**,
    calculé depuis la date de début (`dateLimiteRevision(dateDebutBail,
    dateConvenue)`). Bail commencé un 29/02, date convenue le 28/02/2027 :
    dernier jour le 28/02/2028 (et non plus le 27/02), aucun jour sans
    période révisable ; tests de core jour par jour sur 10 ans.
    Courrier de révision après « Corriger le loyer » (décisions du
    2026-12-11 17 h 40) : fait (régénération du courrier en attente,
    avertissement si déjà envoyé).
    Mineurs reportés (seconde relecture B4, décision 4 de 17 h 40) :
    1. **corrigé** (défaut R3, décision 6 du 2026-12-14, commit « tâche de
       révision annulée par une révision hors Briky (R3) ») : la révision
       hors Briky annule, dans la même transaction, la tâche `a_faire` de
       la même date convenue (motif dans `metadata.motifAnnulation`,
       message dans la réponse et sous « Loyer ») ; affichage couvert par
       l'e2e (décision 21 du 2026-12-17, `revision-loyer.spec.ts`) ;
    2. carte de révision : une saisie faite avant le chargement du contexte
       est remplacée par la proposition recalculée (bouton désactivé
       jusque-là) ;
    3. `contexteRevision` lit les indices de la tâche : une tâche ancienne
       aux métadonnées incomplètes n'affiche plus la date limite ;
    4. une échéance au prorata apparaît à tort dans « échéances à revoir »
       (message seulement) ;
    5. **corrigé** (même commit, R3) : filtres d'archivage ajoutés,
       `periode-revision.ts` sur `tache.archived_at`, « révision plus
       récente » de `appliquerRevision` sur `revision_loyer.archived_at`.

    **Corrigé** (défaut R2 de l'audit du 2026-12-14, commit « verrou de la
    tâche pendant l'envoi du courrier (R2) ») : `envoyerNotification`
    verrouille la tâche (FOR UPDATE), relit statut et courrier sous ce
    verrou, envoie, puis passe la tâche à « fait » dans la même
    transaction ; « Corriger le loyer » prend le même verrou. Deux envois
    simultanés → un seul e-mail ; une correction pendant un envoi voit la
    tâche « fait » et avertit ; un envoi pendant une correction part avec
    le courrier corrigé.
    **Envoi du courrier puis échec de la transaction** : **corrigé**
    (décision 20 du 2026-12-17, commit « courrier envoyé puis transaction
    échouée : second envoi refusé (décision 20) », sans migration). Si
    l'e-mail est parti et que la transaction échoue ensuite,
    `envoyerNotification` écrit `metadata.envoyeLe` (instant ISO, fusion
    JSONB) HORS de la transaction et journalise l'erreur ; tout nouvel envoi
    de la tâche est refusé (409 `messageCourrierDejaEnvoyeVerifierBoite` :
    « Courrier déjà envoyé le … à … : vérifiez votre boîte d'envoi avant de
    le marquer fait. ») ; « marquer fait » reste possible. Si l'écriture de
    `envoyeLe` échoue aussi, les deux erreurs sont journalisées. Le catch
    attend l'issue réelle de l'envoi SMTP (une connexion perdue pendant
    l'envoi rejette la transaction avant la fin de l'appel) et le
    traitement en cours ne touche plus la base ensuite. Tests :
    `envoi-courrier-revision-concurrence.integration.spec.ts`, panne
    simulée par un déclencheur de la base dédiée (passage à « fait » en
    échec, puis toute écriture en échec).
    **Connexion à la base coupée en pleine transaction** (ouvert, relevé
    en codant la décision 20) : avec `postgres` 3.4.9, tuer la connexion
    d'une transaction en cours (`pg_terminate_backend`) provoque une
    `TypeError: Cannot read properties of null (reading 'write')` NON
    interceptée (`connection.js`, `nextWrite`, écriture sur une socket
    nulle, sans doute le ROLLBACK). Dans le backend, une exception non
    interceptée arrête le processus Node. À vérifier : comportement d'une
    version plus récente de `postgres`, ou garde `process.on("uncaughtException")`
    ciblée ; pas de test de coupure réelle tant que ce n'est pas tranché.
    La liste des tâches n'a ni aperçu du courrier ni historique de la tâche
    dans le desktop.
    Mineurs de la troisième relecture B4 : **corrigé** (défaut R1,
    décision 5 du 2026-12-14, commit « avertissement du courrier de
    révision après correction (R1) ») — le courrier régénéré qui annonce
    un loyer égal à celui d'avant la révision, plus bas, ou au-delà du
    maximum IRL renvoie un avertissement non bloquant
    (`avertissementCourrier`, affiché sous « Loyer » dans la fiche du
    bail). Reste : ordre des locataires du courrier, ajouter
    `bail_locataires.id` au tri pour un ordre strictement déterministe.
- **Lot C, prescription de trois ans : après l'ADIL.** Signaux seulement,
  jamais de refus ni d'effacement : régularisation des charges sur une
  période ancienne (voir « Régularisation des charges », Prescription),
  impayés anciens, trop-perçus et restitution du dépôt.

---

## Textes légaux, réponses aux questions ADIL (2026-12-19)

Décisions de Jimmy du 2026-12-19 (tmp/decisions-reponses-ia.md), textes
copiés depuis Légifrance (tmp/textes-legaux-art22-23.md : loi n° 89-462,
art. 7-1, 8-1, 15, 17-1, 21, 22, 22-1, 23, 25-3, 25-6, 25-10 ; Code civil,
art. 2297, 2302, 2303). Les modèles Word ne changent que par
`scripts/modifier-modeles-word.mjs` (extrait exact, une seule occurrence,
texte avant / après affiché), modèle réel et fixture ensemble.

- **Point 25, bail meublé : fait.** « provisions ou forfait mensuelles »
  devient « provisions mensuelles … Ces provisions font l’objet d’une
  régularisation annuelle. » (art. 23 ; art. 25-10 1°). Phrase commune au
  vide et au meublé (un seul modèle) ; Briky ne gère que des provisions
  (art. 23). Tests : texte des deux modèles
  (`textes-legaux-2026-12-19.spec.ts`), rendu vide et meublé
  (`bail-document-docx.integration.spec.ts`).
- **Point 6, acte de cautionnement : fait.** « Signature précédée de la
  mention « Lu et approuvé, bon pour caution solidaire ». » devient
  « Signature : » (mention non exigée par l'art. 2297), comme le bailleur et
  le locataire ; bloc de signature inchangé (après les articles 9 et 10).
  Mention manuscrite de l'article 8 inchangée (comparaison mot à mot avec
  l'art. 2297 : tmp/reponse.md du 2026-12-19). Tests : texte du modèle
  (`modele-acte-textes-legaux.spec.ts`), rendu
  (`acte-cautionnement-docx.integration.spec.ts`).
- **Point 9, Visale dans le bail : fait.** Sans caution, la rubrique des
  garants imprime « Garantie Visale – n° {numéro} » au lieu de « Néant »
  (nouvelles balises `garantieVisale`, `numéro contrat Visale`) ; sans aucun
  garant, toujours « Néant ». Toujours aucune ligne d'annexe ni acte de
  caution pour Visale. Tests : texte des deux modèles, rendu (Visale seul,
  aucun garant, contrat Visale joint).
- **Point 10, nationalité de la caution : fait.** Plus de champ
  « Nationalité » dans le formulaire du garant (desktop ; rien sur le
  téléphone), plus exigée par la complétude du bail ni de l'acte, plus
  imprimée dans le bail (libellé et balise retirés des deux modèles). Aucune
  donnée effacée : la colonne `garants.nationalite` reste, le formulaire ne
  renvoie plus la valeur (inchangée en base), l'API l'accepte toujours. Base
  de dev au 2026-12-19 : 4 garants sur 6 en ont une (sort des valeurs :
  question à Jimmy). Tests : core (complétudes), formulaire desktop, texte
  des modèles, rendu (valeur en base jamais imprimée).
- **Point 39, plafond du dépôt sur le loyer à la signature : fait.** Base du
  plafond légal (art. 22, al. 1 ; art. 25-6) : le loyer hors charges à la
  signature, avant toute révision ou correction (`loyerALaSignature`,
  packages/core) = « loyer avant » de la première ligne de
  `revision_loyer` (ordre d'enregistrement), sinon le loyer actuel. Hors
  brouillon, le loyer ne change que par ces lignes (décision 4 du lot B).
  Appliqué à la génération du bail Word et au signal « Dépôt supérieur au
  plafond légal » de la fiche (nouveau champ `loyerSignature` des baux
  renvoyés par l'API). Création, modification et activation : inchangées,
  elles ne portent que sur un brouillon, jamais révisé (loyer actuel = loyer
  à la signature) ; hors brouillon, le dépôt est verrouillé. Tests : core,
  intégration (loyer baissé : génération possible ; relevé : toujours
  refusé), e2e (signal de la fiche).
- **Point 32, annulation du préavis avec l'accord de l'autre partie : fait.**
  « Annuler le préavis » ouvre d'abord un formulaire : case obligatoire
  « Accord de l'autre partie obtenu » et date de l'accord (pas avant la
  réception du congé, pas après aujourd'hui), puis la confirmation. Les
  deux sont gardées sur la ligne archivée (migration additive 0089,
  `accord_annulation_autre_partie`, `date_accord_annulation`, CHECK) et dans
  le journal d'audit, affichées dans l'historique du préavis. Refusée (400)
  sans elles : un ancien desktop ne peut plus annuler. La clôture par
  « Réparer le préavis » (préavis incohérent) n'est pas une annulation de
  congé : inchangée. Migration testée sur la base jetable seulement, à
  appliquer avant le backend au déploiement. Tests : DTO, intégration
  (accord gardé ; refus : case, date invalide, future, avant la réception ;
  CHECK), e2e (formulaire, refus de l'API, historique).

Suite (décisions 7 à 16 du 2026-12-19) :

- **Décision 10, mention de l'article 8 de l'acte : fait.** Reprise au plus
  près de l'art. 2297 : « En me portant caution solidaire de {locataire},
  je m'engage, en qualité de caution, à payer au Bailleur ce que lui doit
  le Locataire au titre du contrat de location désigné dans le présent
  acte, en cas de défaillance de celui-ci, dans la limite d'un montant en
  principal et accessoires de {lettres}, soit {chiffres} €. Je reconnais ne
  pouvoir exiger du Bailleur qu'il poursuive d'abord le Locataire ou qu'il
  divise ses poursuites entre les cautions. » ; consigne « ci-dessous ».
  Modèle changé par le script (point `acte-mention`) ; la mention n'est
  reproduite nulle part ailleurs (ni service, ni desktop). L'article sur
  la solidarité (« les différentes cautions éventuelles ») n'est pas la
  mention : inchangé. Tests : texte du modèle, rendu (dont centimes).
- **Décision 7 (Q31), justificatif du motif de préavis réduit : fait.** Dans
  « Préavis reçu », case « Justificatif joint au congé » sous le motif
  (bail vide, congé du locataire) : motif et case cochée → 1 mois proposé ;
  motif sans case → 3 mois (art. 15 I : « A défaut, le délai de préavis
  applicable à ce congé est de trois mois »). Meublé inchangé. Aide à la
  saisie seulement : rien en base, durée toujours modifiable
  (`dureePreavisProposee`, 4e paramètre). Tests : core, e2e.
- **Décision 8 (Q26), date de fin proposée : fait.** Phrase « selon
  l'interprétation, le préavis peut s'achever la veille » retirée
  (`texteDateFinProposee`) : « Date de fin proposée : JJ/MM/AAAA (réception +
  durée), à confirmer. » Tests : desktop (texte), e2e (le parcours du
  préavis compare le texte affiché).
- **Décision 13, loyer à la signature et corrections : fait.** Dans
  `loyerALaSignature`, les corrections (erreur de saisie) qui ouvrent
  l'historique de `revision_loyer`, avant toute indexation, remplacent le
  loyer à la signature (« loyer après » de la dernière) ; dès la première
  indexation, plus aucune correction ne le change. Le backend lit aussi
  `nature` et `loyer_apres`. Tests : core (correction seule, correction puis
  indexation, indexation puis correction, deux corrections), intégration
  (génération du bail Word), e2e (signal de la fiche). Décisions 9, 11,
  12, 14, 15 et 16 : rien à faire (voir tmp/decisions-reponses-ia.md).

---

## Déploiement de l'étape 4

Checklist de déploiement du chantier PDF étape 4/4b (génération et
production des documents figés de l'état des lieux — docx + PDF via
Gotenberg). **Déployée en production le 2026-11-01** — voir "État de la
production" ci-dessous pour le détail confirmé de chaque point.

1. **Migration Drizzle `0069_bored_legion.sql`** — catégories dédiées
   `etat_des_lieux_docx`/`etat_des_lieux_pdf`, colonne
   `est_etat_des_lieux_fige`, index unique partiel
   (`documents_etat_des_lieux_fige_unique`), contrainte de cohérence
   `documents_est_etat_des_lieux_fige_coherent`. À appliquer sur la base
   de production avant le déploiement de la nouvelle image backend (le
   code de ce chantier dépend de ces colonnes dès le démarrage).
2. **Image Gotenberg à copier vers le Container Registry Scaleway** —
   `gotenberg/gotenberg:8.39.0`, digest relevé le 2026-10-31 :
   `sha256:13672f317b443c793e972b1bd2155ec62a3e7b6891b411e8196442cc053ee5f5`.
   Copier ce digest précis (pas seulement le tag `8.39.0`, qui peut être
   réécrit côté Docker Hub) pour garantir que l'image déployée est
   exactement celle testée.
3. **Conteneur Gotenberg (Serverless Container Scaleway)** — sur le
   Réseau Privé du backend, **point d'accès public fermé** (jamais
   exposé à Internet — seul le backend, sur le même Réseau Privé, y
   accède) ; ressources : **1 Go** de mémoire ; scaling **min 0 / max 1**
   (scale-to-zero accepté — `GOTENBERG_TIMEOUT_MS` côté backend, défaut
   60000ms, couvre déjà le réveil d'un conteneur à 0 instance). Port à
   déclarer : **3000** (`--api-port`/`API_PORT`, défaut Gotenberg,
   confirmé contre l'image pinnée via
   `docker run --rm gotenberg/gotenberg:8.39.0 gotenberg --help`).
   **Basic Auth** activée **sur le conteneur Gotenberg lui-même** (noms
   exacts, vérifiés contre la documentation officielle — gotenberg.dev/docs/
   configuration — et contre `--help` de l'image pinnée, aucun écart) :
   - `API_ENABLE_BASIC_AUTH=true` — variable d'environnement du
     conteneur Gotenberg (pas de préfixe `GOTENBERG_` sur celle-ci,
     contrairement aux deux suivantes — asymétrie documentée telle
     quelle).
   - `GOTENBERG_API_BASIC_AUTH_USERNAME` — **Secret**.
   - `GOTENBERG_API_BASIC_AUTH_PASSWORD` — **Secret**.
4. **Variables à ajouter au backend** (noms exacts, voir `.env.example`,
   section "Conversion PDF de l'état des lieux" — DISTINCTES des
   variables du conteneur Gotenberg ci-dessus, même si les deux paires
   d'identifiants doivent correspondre aux mêmes valeurs username/
   password) :
   - `GOTENBERG_URL` — variable d'environnement (pas un secret) : URL du
     point de terminaison privé du conteneur ci-dessus (Réseau Privé,
     port 3000), sans `/` final, sans le chemin
     `/forms/libreoffice/convert` (ajouté par le client, voir
     `.env.example`).
   - `GOTENBERG_BASIC_AUTH_USERNAME` — **Secret** (même valeur que
     `GOTENBERG_API_BASIC_AUTH_USERNAME` côté conteneur ; nom de
     variable différent côté backend, voir
     `src/gotenberg/gotenberg-config.ts`).
   - `GOTENBERG_BASIC_AUTH_PASSWORD` — **Secret** (même valeur que
     `GOTENBERG_API_BASIC_AUTH_PASSWORD` côté conteneur).
   - `GOTENBERG_TIMEOUT_MS` — variable d'environnement, **optionnelle**
     (défaut 60000, déjà adapté au scale-to-zero ci-dessus — à ne
     renseigner que pour l'augmenter explicitement).
   Aucune autre variable backend introduite par ce chantier (`.env.example`
   vérifié à jour le 2026-10-31 — ces 4 variables existaient déjà depuis
   l'étape 2).
5. **Nouvelle image backend** — construite sur le HEAD de `main` au
   moment du déploiement (tag = hash complet de ce commit), build et
   push vers le Container Registry Scaleway (inclut le client Gotenberg,
   la génération/stockage découplés des documents figés, la relance
   planifiée, les erreurs typées et `AllExceptionsFilter`).
6. **Nouvel installeur desktop** — reconstruit sur le même HEAD de `main`
   au moment du déploiement (carte Documents PDF par phase dans la
   section État des lieux).

## Maintenance

- **Clé API Object Storage (application `appli-immo-backend`) — expire le
  2027-08-08.** À renouveler avant cette date : en cas d'expiration non
  anticipée, le stockage des documents (pièces d'identité, RIB, photos
  d'état des lieux) tombe en panne.
- **Ancien volume Postgres 16 de dev (`appli-immo_appli_immo_pg_data`)
  conservé après la bascule du 2026-11-08** : à supprimer sur décision de
  Jimmy après quelques jours d'usage
  (`docker volume rm appli-immo_appli_immo_pg_data`). Dumps dans
  `backups/`.

---

## État de la production

**Dernière mise à jour confirmée : 2026-12-04 (correctifs du chantier
des tests d'interface, image et installeur `d45720c`, voir en fin de
section). Dernière migration en production : `0080_soft_gargoyle.sql`
(81 migrations, contrôle du 2026-12-04).** Source : runbook de
déploiement (hors dépôt), qui fait foi.

- Migrations Drizzle `0058` à `0065` appliquées en base de production
  (confirmé par Jimmy après test manuel réel).
- Image backend déployée : tag `f6a0980` (commit `f6a0980`, chantier
  nettoyage de la mise en forme du bail — voir "Édition d'un bail"
  ci-dessus), construite et poussée vers le Container Registry Scaleway.
- Installeur desktop reconstruit sur le commit `d13d2e3` (affichage de la
  liste des champs manquants à la génération du bail) et testé en
  conditions réelles contre la production — confirmé par Jimmy, le bail
  se génère correctement.
- Notice d'information annexée au bail (arrêté du 29 mai 2015) vérifiée
  conforme à la version en vigueur sur Légifrance — rien à mettre à jour
  côté application (fichier statique, voir "Édition d'un bail" ci-dessus,
  section notice d'information).
- Runbook de déploiement (commande exacte des migrations, build/push de
  l'image, reconstruction de l'installeur) : conservé dans le projet
  Claude (claude.ai), pas dans ce dépôt.

**Chantier PDF étape 4/4b (voir "Déploiement de l'étape 4" ci-dessus) —
déployé le 2026-11-01 :**

- Image backend déployée : tag `e8a7402` (commit `e8a7402`, hash complet
  = tag), construite et poussée vers le Container Registry Scaleway.
- Migration Drizzle `0069_bored_legion.sql` appliquée en base de
  production.
- Conteneur Gotenberg `8.39.0` créé sur le Réseau Privé du backend, accès
  public désactivé, Basic Auth activée.
- Variables `GOTENBERG_*` posées sur le backend de production.
- Nouvel installeur desktop reconstruit sur le même HEAD de `main`.
- Diagnostic de production (`GET /diagnostic/gotenberg`) entièrement
  vert juste après déploiement : `configure` ok, santé 200,
  `authExigee` true, conversion `pdfValide` true (14,5 s à froid, réveil
  du conteneur à 0 instance). **À vérifier au premier état des lieux réel
  signé** — le diagnostic confirme que le circuit Gotenberg fonctionne,
  pas que la génération du PDF figé d'état des lieux en conditions
  réelles (signatures, vraies données) produit un résultat correct de
  bout en bout.

**Étape 5 (remise de l'état des lieux par mail, observations et réserves,
pièces ajoutées après l'entrée, photos par phase) — déployée le
2026-11-05 :**

- Image backend déployée : tag `28598fd` (hash complet
  `28598fdf2a9d8612e34e7ba6482ce411b1441bbc`).
- Migrations Drizzle `0070` à `0073` appliquées en base de production :
  **dernière migration en production, `0073_tricky_songbird.sql`**.
- Configuration PowerSync redéployée avec les 11 streams modifiés.
- Installeur desktop reconstruit sur `28598fd`.
- Mail de test réel envoyé avec succès.
- Reste à vérifier au premier état des lieux réel signé : PDF, taille,
  délai de préparation, réception par le locataire (`envoye` = accepté par
  le serveur d'envoi ; un rebond arrive ensuite dans la Messagerie).

**Chantier « entrée papier, confirmation, abandon » — code terminé le
2026-11-06 (commits `0970ffa` à `1f02f18`, sur `main`), déployé le
2026-11-07 :**

- Contrôle préalable de la `0074` fait : 1 état des lieux, 0 archivé,
  verdict « OK pour la 0074 ».
- Migrations `0074`, `0075` et `0076` appliquées en base de production.
- Image backend déployée : tag `64d5bed`.
- Pas de redéploiement PowerSync (voir l'étape 4 ci-dessous).

Ordre impératif suivi :

1. **Contrôle préalable, en lecture seule, sur la production** : lancer
   `verifier-archives-etats-des-lieux-avant-0074.ts`
   (`docs/powersync-deploiement-local/`, local, non versionné ; commande et
   garde-fous en tête du fichier : cible exacte, transaction en lecture
   seule). Il compte les lignes `etats_des_lieux` déjà archivées. **Ne
   migrer que sur le verdict « OK pour la 0074 »** (0 ligne archivée) : la
   0074 ajoute une CHECK qui échouerait sur une telle ligne, et
   `drizzle-kit migrate` annulerait alors tout le lot.
2. **Migrations `0074`, `0075` et `0076`, dans cet ordre, toutes AVANT le
   nouveau backend** :
   - `0074_quiet_famine.sql` (abandon d'un brouillon) : **pas purement
     additive**, elle remplace la contrainte `unique(bail_id)` par un index
     unique partiel et ajoute `motif_abandon` avec sa CHECK — d'où le
     contrôle de l'étape 1 ;
   - `0075_conscious_cyclops.sql` (entrée papier) : additive (une valeur
     d'enum, la table `etat_des_lieux_entree_papier`, des triggers, dont un
     sur `etat_des_lieux_signature`, à vérifier avec le rôle de
     production) ;
   - `0076_shocking_tattoo.sql` (preuve du scan joint) : additive (deux
     colonnes facultatives sur `etat_des_lieux_envoi`, une clé étrangère,
     une CHECK vraie pour toutes les lignes existantes).

   Le nouveau backend lit `etat_des_lieux_entree_papier` à **chaque**
   lecture d'un état des lieux et écrit `scan_document_id`/`scan_sha256` :
   déployé avant ces migrations, il ferait échouer toutes les lectures.
3. **Image backend**, qui embarque aussi le mobile.
4. **Aucun redéploiement PowerSync.** Depuis `28598fd` (configuration
   déployée le 2026-11-05), `docs/powersync-sync-streams.yaml` n'a changé
   que dans un commentaire (`motif_abandon` exclu du stream
   `etats_des_lieux`, absent de sa liste de colonnes explicite) ;
   `etat_des_lieux_entree_papier` et `etat_des_lieux_envoi` ne sont ni
   publiées ni synchronisées ; le scan
   (`documents.categorie = 'etat_des_lieux_entree_papier'`) arrive sur le
   desktop par le stream `documents` existant, qui ne filtre pas par
   catégorie.
5. **Installeur desktop** reconstruit.
6. **Vérifications** : première reprise papier réelle (par exemple le
   brouillon du 2026-10-27) — déclaration depuis le desktop, carte « Entrée
   signée sur papier », ouverture du scan ; puis sortie signée sur le
   téléphone, document de sortie avec la mention papier, et envoi de la
   sortie avec le scan joint (empreinte visible dans l'historique des
   envois du desktop).

Limites connues de l'étape 5 :

- **Date autour de minuit.** Le desktop affiche la date de signature à partir
  de son horodatage, en heure locale (« Fait le », badge « Figé par la
  signature… »). Le document imprime `date_entree` / `date_sortie`. Pour une
  signature autour de minuit, les deux peuvent différer d'un jour.
- **Écrans de l'état des lieux sans test d'interface.** Le desktop a des
  tests d'interface depuis le 2026-12-02 (voir « Tests d'interface du
  desktop » ci-dessous), mais aucun parcours ne couvre encore l'état des
  lieux (observations, commentaires de sortie, cartes figées, en-tête). Ces
  écrans n'ont été vérifiés que par un harnais navigateur local, non
  versionné ; seules leurs fonctions pures (`figement-carte.ts`, helpers de
  `core`) et le typecheck sont dans la CI.
- **Photos d'origine stockées avec leurs métadonnées, dont le GPS.** Voir
  l'entrée du même nom dans la dette technique : à traiter au chantier RGPD.
- **Documents déjà figés non régénérés.** Un `.docx` ou un PDF figé produit
  avant le déploiement garde sa présentation d'origine (photos non séparées
  par phase, pas d'observations ni de réserves). C'est voulu : un document
  signé ne change plus. Seuls les documents produits ensuite ont la nouvelle
  présentation.

Limites connues du chantier entrée papier, confirmation, abandon :

- **Fidélité des états saisis : déclarative.** La case « Les états saisis
  reproduisent fidèlement l'original » engage l'utilisateur ; rien ne
  compare le scan aux états saisis (pas de lecture du PDF). Un
  avertissement non bloquant liste seulement les champs d'entrée vides.
- **Scan : un PDF unique, 10 Mo au plus**, vérifié sur son en-tête. Le
  contenu (lisibilité, nombre de pages, signatures présentes) n'est pas
  contrôlé.
- **Plus aucune correction après la signature de sortie.** Une erreur sur
  la date, le lieu ou les signataires découverte ensuite n'a pas de
  recours dans l'application (la ligne est figée par trigger).
- **Photos d'entrée à archiver avant la déclaration.** Les photos prises
  dans l'application pour l'entrée ne correspondent pas au papier : la
  déclaration est refusée tant qu'il en reste. Elles s'archivent depuis
  l'état des lieux, sous les miniatures de chaque pièce (carte « Photos
  sans pièce affichée » pour celles qu'aucune pièce ne montre), après
  confirmation (correctif du 2026-11-07).
- **Déclaration et abandon : desktop seulement.** Le téléphone n'a que la
  confirmation à la création et la sortie.
- **Vue « Documents » générale du desktop.** Elle liste tous les documents,
  donc aussi le scan papier, comme déjà les images de signature et les
  documents figés, sans libellé de catégorie dédié ; l'archivage y est
  refusé par le backend (catégorie réservée). Comportement préexistant pour
  les signatures et les documents figés, à revoir avec la vue Documents.
- **Dates saisies à la main avant la décision 11.** Le PATCH ne pose plus
  `date_entree` ni `date_sortie`, mais des lignes plus anciennes peuvent
  en porter une sans signature ; le statut dérivé (`entree_terminee`) en
  tient toujours compte.
- **Concurrence réelle testée sur serveur jetable seulement.** Le test qui
  met deux connexions en concurrence (déclaration contre signature
  d'entrée) crée sa propre base : il tourne en CI et avec
  `pnpm test:integration:clean`, il est ignoré contre la base de dev.
- **Écrans desktop vérifiés par harnais.** Comme pour l'étape 5, sans
  Playwright desktop : captures et assertions dans un harnais local non
  versionné ; seules les fonctions pures et le typecheck sont en CI. Le
  mobile, lui, a ses tests Playwright (CI).

**Chantier garants, commit 4 (garant rattaché à un locataire du bail,
« caution de ») — déployé le 2026-11-08 :**

- Migration `0077_cuddly_squadron_sinister.sql` appliquée en base de
  production.
- Image backend déployée : tag `b5b4f3b` (hash complet
  `b5b4f3b9d58fdaed845abd4297ade6952cfdf9a8`).
- Configuration PowerSync complète redéployée (stream `garants`,
  colonne `locataire_id`).
- Installeur desktop reconstruit sur `b5b4f3b`.

**Chantier garants complet (Visale, acte de cautionnement, remise du bail)
— code terminé le 2026-11-11 (commits `954532f` à `c7df5ff`, sur
`main`), déployé le 2026-11-11 :**

- Sauvegarde de la base de production `avant-deploiement-garants-complet`.
- Migration `0078_lively_eddie_brock.sql` appliquée en base de production.
- Image backend déployée : tag `94c0e2c` (hash complet
  `94c0e2c0c048c02993d0f31353cf51c6bad8ead5`), révision Scaleway 00035,
  `/health` 200.
- Configuration PowerSync complète redéployée (streams `baux`, `garants`,
  `bail_locataires`, `locataires`) ; configuration précédente sauvegardée
  dans `docs/powersync-deploiement-local/config-avant-garants-complet.yaml`.
- Installeur desktop reconstruit sur `94c0e2c`.
- Vérifications faites : connexion, fiches, bail généré sans caution
  (« Néant » et signatures à deux colonnes), aucun ERROR dans les logs.

Ordre suivi (avant déploiement, la production était à `0077` : seule la
`0078` a été appliquée) :

1. **Sauvegarde** de la base de production avant la migration.
2. **Migration `0078_lively_eddie_brock.sql` AVANT le nouveau backend.**
   Elle n'est pas réversible simplement : deux valeurs ajoutées à l'enum
   `document_categorie` (`contrat_cautionnement_visale`,
   `acte_cautionnement_signe`) ne se retirent pas d'un enum Postgres. Elle
   crée aussi les enums `locataire_statut_etudes` et
   `garant_remise_bail_mode`, la table `garant_remise_bail` et ses
   triggers, quatre colonnes (`locataires.statut_etudes`,
   `baux.assurance_loyers_impayes`, `garants.numero_contrat_visale`,
   `bail_locataires.date_effet_conge`), rend `garants.prenom` facultatif
   et ajoute la CHECK `garants_prenom_personne_physique` (vraie pour les
   lignes existantes, dont le prénom était obligatoire). Le nouveau backend
   lit et écrit ces colonnes : déployé avant, il échouerait.
3. **Image backend.** Le modèle d'acte
   (`apps/backend/src/acte-cautionnement-docx/assets/modele-acte-cautionnement.docx`)
   est copié dans `dist/` au build (`nest-cli.json`, `compilerOptions.assets`,
   vérifié : présent dans `apps/backend/dist/acte-cautionnement-docx/assets/`
   après le build local) ; le Dockerfile copie `apps/backend/dist` dans
   l'image, le modèle y est donc.
4. **Configuration PowerSync COMPLÈTE** : le fichier
   `docs/powersync-sync-streams.yaml` entier collé dans le dashboard, puis
   « Deploy ». Quatre streams modifiés : `garants`
   (`numero_contrat_visale`), `baux` (`assurance_loyers_impayes`),
   `locataires` (`statut_etudes`), `bail_locataires`
   (`date_effet_conge`). Jamais ces seuls streams : le Deploy remplace
   toute la configuration.
5. **Installeur desktop** reconstruit.

**Retour arrière : image `b5b4f3b`** (installeur `b5b4f3b`), sans toucher à
la base. La `0078` est additive et l'ancien backend reste compatible,
vérifié dans le code de `b5b4f3b` le 2026-11-11 :

- les nouvelles colonnes ont une valeur par défaut ou sont facultatives, et
  les requêtes Drizzle de l'ancien code nomment leurs colonnes : il les
  ignore ;
- `garants.prenom` facultatif : l'ancien code exige toujours un prénom à la
  création (`CreateGarantDto`), donc il n'écrit jamais de ligne qui viole
  la CHECK ;
- `garant_remise_bail` n'est pas lue par l'ancien code. La configuration
  PowerSync complète reste valable : elle ne lit que des colonnes qui
  existent.

Limites, seulement pour les données créées par le nouveau backend avant le
retour arrière :

- **garant Visale sans prénom (`prenom` null)** : l'ancien code affiche
  « null Action Logement Services (Visale) » dans le bail généré
  (`bail-document-docx.service.ts:364` à `b5b4f3b`), dans le libellé de ses
  documents et dans la checklist documentaire. L'ancien desktop ne peut
  pas le modifier sans saisir un prénom : il envoie `prenom: null`, que
  l'ancien `UpdateGarantDto` refuse (400) ;
- **règles perdues** : assurance loyers impayés, SCI non familiale, Visale
  seul garant ne sont plus vérifiées à la génération du bail ; aucun acte
  de cautionnement, aucune remise du bail ;
- **documents des catégories `contrat_cautionnement_visale` et
  `acte_cautionnement_signe`** : conservés, mais l'ancien desktop n'a pas
  de libellé pour elles.

À confirmer, vérifié dans le code le 2026-11-11 :

- **Aucune nouvelle variable d'environnement à définir.**
  `ACTE_CAUTIONNEMENT_DOCX_TEMPLATE_PATH` existe, mais seulement comme
  surcharge facultative du chemin du modèle (même mécanisme que
  `BAIL_DOCUMENT_DOCX_TEMPLATE_PATH`), à ne pas définir en production.
- **Aucune nouvelle table publiée, aucun GRANT.** La `0078` ne touche ni
  à la publication `powersync` (liste explicite de tables) ni aux droits ;
  `garant_remise_bail` est hors publication et hors Sync Streams, lue par
  l'API seulement.
- **Vérifications après déploiement** : synchronisation des quatre
  colonnes dans la base locale ; création d'un garant Visale (numéro de
  contrat) ; génération d'un bail avec caution personne physique ;
  génération d'un acte de cautionnement ; déclaration de la remise du bail.
  Relecture de l'acte par l'ADIL avant le premier usage réel
  (`docs/questions-adil-acte-cautionnement.md`).

**Chantier « archivage sans confirmation ni message d'erreur » — code
terminé le 2026-11-14 (commits `927013a` à `9ac1234`, sur `main`),
déployé le 2026-11-14 :** image backend et installeur desktop
`1d66f93897bc84567fddad50111cc3e8e417e40a`, sans migration. Le chantier
n'ajoute ni migration ni changement de `docs/powersync-sync-streams.yaml` :
aucune migration ni redéploiement PowerSync à faire (production à `0078`).

Vérifications après déploiement :
- une confirmation s'affiche avant chaque archivage et avant la
  résiliation ; Annuler ne change rien ;
- les refus du backend s'affichent dans la confirmation : appartement loué,
  locataire rattaché à un bail en cours, dernier locataire d'un bail en
  cours, date de fin de résiliation future ;
- sinistres, contacts et candidats archivés masqués par défaut.

**Retour arrière** : image `94c0e2c` et installeur `94c0e2c`, sans toucher à
la base (aucune migration dans ce chantier).

**Chantier financier de la résiliation, conception 1 — code terminé le
2026-11-14 (commits `8b6fb9f` et `55708ef`, sur `main`), déployé le
2026-11-15 (après-midi) :** image backend et installeur desktop
`bd01a3755b62cbea01fa8c72d538ccc1aa1e8fe8`, **sans migration ni
redéploiement PowerSync** (aucune colonne, aucune table, aucun stream
modifié). Vérification préalable de la production en lecture seule
(`tmp/verifier-production-resiliation.sh`, lancé par Jimmy) : 0 échéance
après une date de fin, 0 bail résilié sans date, 0 décomposition fausse,
0 mois manquant, aucune reprise ; aucun bail actif en production.
Consigne provisoire retirée.

Ordre :
1. **Vérification de la production en lecture seule, AVANT le
   déploiement** (script préparé dans `tmp/`, non versionné, lancé par
   Jimmy) : échéances de loyer d'un mois après la date de fin des baux
   résiliés ou archivés, baux résiliés sans date de fin, échéances du mois
   de fin dont la décomposition ne correspond pas au montant, mois
   manquants des baux actifs (contrôle du job). La nouvelle résiliation ne
   traite que les baux résiliés ensuite : une éventuelle reprise des baux
   déjà résiliés se décide sur ce résultat, par ids exacts et avec l'accord
   de Jimmy (règle CLAUDE.md sur les écritures ciblées).
2. Image backend, puis installeur.
3. Retirer la consigne provisoire (voir l'entrée « Chantier financier de
   la résiliation, conception 1 » dans la dette technique).

Vérifications après déploiement (sans résilier de bail réel) :
- fiche d'un bail actif : bouton « Résilier le bail » grisé sans date,
  texte de confirmation à jour, Annuler sans effet ;
- carte « Remboursements en attente » du tableau de bord : inchangée pour
  les trop-perçus existants ;
- logs du conteneur : aucun ERROR, job de 1 h passé normalement la nuit
  suivante.

**Retour arrière** : image et installeur précédents, sans toucher à la
base. Les données écrites entre-temps restent valides pour l'ancien code :
échéances archivées (ignorées partout), décomposition renseignée (déjà
lue par la quittance et la régularisation).

**Chantier « résiliation, conception 2 : vrai préavis » — code terminé le
2026-11-15 (commits `92e52a3`, `763ad2d`, `02478d0`, `9c6f8ed`,
`4a6bb29`, sur `main`), déployé le 2026-11-15 (soir) :**
- Sauvegarde Scaleway « avant-deploiement-preavis » (Ready).
- Migration `0079_left_raza.sql` appliquée en base de production, avant
  l'image.
- Image backend déployée : `ea4a6a8cd5d3aba97c716017003bed287349f38b`,
  conteneur Ready, `/health` 200, aucun ERROR dans les logs.
- Pas de redéploiement PowerSync.
- Installeur desktop reconstruit sur `ea4a6a8` et installé.
- Vérifié : bail résilié affiché « Résilié », sans bouton « Préavis
  reçu ».

Ordre :
1. **Vérification de la production en lecture seule** (script de la
   conception 1, lancé par Jimmy), dont **0 bail au statut `preavis`**
   (point (e)) : la `0079` ne crée aucune ligne `bail_preavis` pour un bail
   déjà en préavis, et le nouveau code refuserait de corriger, d'annuler
   ou de résilier un tel bail (préavis incohérent).
2. **Sauvegarde Scaleway** de la base de production.
3. **Migration `0079_left_raza.sql` AVANT l'image.** Additive : quatre
   enums, la table `bail_preavis`, ses clés étrangères, deux index, deux
   fonctions et trois triggers. Aucune colonne modifiée, aucune
   publication ni GRANT. Le nouveau backend lit `bail_preavis` à la
   résiliation d'un bail en préavis et à chaque action de préavis :
   déployé avant, ces appels échoueraient.
4. **Image backend** (embarque aussi le mobile).
5. **Pas de PowerSync** : `bail_preavis` n'est pas synchronisée (lue par
   l'API), aucun stream modifié (`docs/powersync-sync-streams.yaml` n'a
   changé que dans un commentaire) ; le desktop voit le préavis par
   `baux.statut` et `baux.date_fin`, déjà dans le stream `baux`.
6. **Installeur desktop.**

**Aucune nouvelle variable d'environnement**, aucune dépendance ajoutée,
Dockerfile et `nest-cli.json` inchangés.

Vérifications après déploiement, **sans créer de préavis réel** (aucun
bail actif en production) : `/health` 200 ; migration `0079` présente
dans `drizzle.__drizzle_migrations` ; table `bail_preavis` vide, droits
du rôle de l'application dessus ; fiche d'un bail résilié : statut en
clair (« Résilié »), aucun bouton « Préavis reçu » ; logs du conteneur
sans ERROR, job de 1 h passé normalement la nuit suivante. Le premier
préavis réel sera le vrai test (après les questions ADIL ci-dessus).

**Retour arrière actuel : image `bd01a37` et installeur `bd01a37`**
(déployés le 2026-11-15 après-midi, conception 1), sans toucher à la base
(la `0079` reste : l'ancien backend ignore `bail_preavis`).
**Aucun bail en préavis ne doit exister au moment d'un retour arrière.**
Sinon, avec l'ancien code :
- **le job** ignore `date_fin` : il génère chaque mois en entier tant que
  le bail reste `preavis`, y compris le mois de fin s'il n'existe pas
  encore et les mois **après** la fin (fausses échéances impayées,
  alertes, tâches « Quittance mensuelle ») ;
- **plus d'action de préavis** : ni correction ni annulation (routes
  absentes) ; l'ancien desktop n'a ni la carte ni le libellé (« preavis »
  brut) ;
- **la résiliation** accepte une date après la fin du préavis et n'archive
  pas la ligne active de `bail_preavis` (de retour sur le nouveau code, un
  bail résilié garde une ligne active : depuis `9943769`, ce bail apparaît
  sur la carte « Préavis à régulariser », forme 3, et se répare avec
  « Réparer le préavis », `a09d573`). Résilié à la fin du préavis ou avant, la
  conception 1 archive bien les mois générés en trop sans versement ;
- **« Modifier »** envoie de nouveau `dateFin` : une date changée
  désaligne `baux.date_fin` de `bail_preavis`, et le nouveau code refuse
  ensuite correction, annulation et résiliation (409) jusqu'à une
  réparation à la main.

**Petites suites (commits `ce981f9` à `68997d2`, plus la documentation
`b9e5262`) — déployées le 2026-12-01 :**
- Sauvegarde de la base de production `avant-deploiement-petites-suites`.
- Contrôle de production en lecture seule (script de contrôle, lancé par
  Jimmy) : requêtes 1 à 11 à 0 ligne.
- Migration `0080_soft_gargoyle.sql` seule, appliquée avant l'image :
  - table `bail_sortie`, additive, avec ses triggers qui interdisent la
    suppression et le vidage ; non synchronisée (hors PowerSync) ;
  - valeur d'enum `provision_immeuble_collectif` (motif de retenue d'un
    remboursement), **irréversible** : Postgres ne retire pas une valeur
    d'enum.
- Image backend et installeur desktop :
  `b9e526269dc33c1306b2e1c270b7e53fcd9900b4`.

**Retour arrière** : image et installeur `ea4a6a8`, sans toucher à la
base. L'ancien code est compatible avec la `0080` : il ignore la table
`bail_sortie` et la nouvelle valeur d'enum.

**Correctifs du chantier des tests d'interface — déployés le
2026-12-04 :**

- **Image backend** : tag `d45720c`, hash complet
  `d45720c6f695508db5212380427627a59948fe3e`. Elle contient aussi
  mobile-web. Image précédente : `b9e5262`.
- **Installeur desktop** reconstruit sur le même commit.
- **Aucune migration** : `packages/db` est inchangé depuis `b9e5262` ; la
  dernière migration reste `0080_soft_gargoyle.sql`. Aucune nouvelle
  variable d'environnement. PowerSync, Dockerfile et modèles Word sont
  inchangés.
- **Seule dépendance d'exécution modifiée** : argon2 0.45.2 (`1abb8cc`).
  Le binaire précompilé linux-x64 glibc est présent dans l'image, vérifié
  par un build local sans démarrage. Les empreintes existantes (ordre
  0.45.1) restent acceptées et ne sont jamais réécrites. Un retour arrière
  à 0.45.1 reste sûr.
- **Contrôle de production avant le déploiement**, lancé par Jimmy en
  lecture seule : requêtes 1 à 15 du script de contrôle à 0 ligne, 81
  migrations appliquées.
- **Contenu** :
  - backend : `29ba202`, `1abb8cc`, `548c8c8`, `e9fb964`, `e541124`,
    `cb9f9e8`, `ba69beb` ;
  - desktop : `4a4fbcd`, `5a9e110`, `641be6d`, `29ba202`, `548c8c8`,
    `e9fb964`, `b061529`, `cb9f9e8`, `ba69beb`.

  Détail : section « Tests d'interface du desktop » et docs/error-log.md.

**Contrôle de production avant chaque déploiement.** Le script de
contrôle (hors dépôt, lecture seule) est lancé par Jimmy avant **chaque**
déploiement, pas une seule fois.
- **Requêtes 14 et 15** : préavis déclarés avant le correctif B, et mois
  dus restés sans échéance, mois à venir compris. Elles restent dans le
  script et se relancent à chaque fois.
- **Requêtes 12 et 13** : continuité et bornes des bilans de
  régularisation.
- **Attendu** : 0 ligne partout, et le nombre de migrations attendu par
  l'image à déployer.

**Compatibilité desktop / backend** (audit du 2026-12-04, en lecture
seule) :
- **Desktop récent face à l'ancien backend** : aucun plantage. Les
  nouveaux champs (`dejaRapprocheeLe`, `versementSimilaireExistant`,
  `signalementApprobation`) ne sont lus que derrière une garde. Mais les
  textes de confirmation du préavis décrivent la recréation des mois à
  venir, que l'ancien backend ne fait pas : **backend d'abord**.
- **Ancien desktop (`b9e5262`) face au nouveau backend** : aucun
  plantage, les réponses ne font qu'ajouter des champs. Une ligne de la
  carte « Sorties à régulariser » gardée seulement pour le signalement Q2
  s'affiche sans texte. Les défauts corrigés côté écran (fausse erreur
  sur l'état des lieux, double confirmation au rapprochement) restent
  présents jusqu'au nouvel installeur.
- **Ordre** : contrôle de production, backend, puis installeur peu après.

**Retour arrière** : image `b9e5262` et installeur `b9e5262`, sans
toucher à la base, puisqu'il n'y a pas de migration. Les empreintes
argon2 écrites entre-temps restent lisibles par 0.45.1. Les écrans
retrouvent leurs défauts d'avant : fausse erreur sur l'état des lieux,
double confirmation possible, mois à venir non recréés.

---

## Hors backlog MVP (rappel, voir docs/app-spec.md section 5)

Charges, Révision INSEE, Travaux, IA, envoi automatique d'emails,
connexion bancaire automatique — feront l'objet de backlogs dédiés au
moment de leur développement, une fois le MVP livré.

---

## Modules futurs (post-MVP)

**Ordre de priorité confirmé par l'utilisateur** (décision prise hors
session Claude Code, consignée ici a posteriori) :
1. Édition d'un bail (génération du document légal lui-même)
2. État des lieux
3. Charges et fiscalité (détaillé ci-dessous)
4. Intervention (détaillé ci-dessous)

### Édition d'un bail (en cours, priorité 1)

État des lieux du schéma réalisé (audit + recherche des modèles-types
officiels, vérifiés directement sur le texte de l'annexe du décret
n° 2015-587 — pas une synthèse générale) avant tout code. Sources :
décret n° 2015-587 du 29 mai 2015 (contrats types vide/meublé, annexes 1
et 2) et décret n° 2015-981 du 31 juillet 2015 (liste des 11 éléments de
mobilier obligatoires en location meublée).

**Principe directeur retenu** : les nouveaux champs identifiés ci-dessous
sont **nullables**, renseignables progressivement (même convention que
`jour_echeance`/`surface`/`loyer_reference` déjà en base) — **jamais
obligatoires à la création** de l'entité. C'est la **génération du bail
elle-même** qui doit refuser explicitement de produire le document si un
champ requis manque (message clair du type "Renseignez l'année de
construction de l'immeuble avant de générer ce bail"), jamais une valeur
par défaut inventée ni un champ vide laissé silencieusement dans un vrai
document légal généré.

**Schéma — déjà en base, vérifié directement dans les fichiers Drizzle
(2026-08-21) : le paragraphe précédent listant ces champs comme "à
ajouter" était périmé, corrigé.** Tous les champs suivants existent déjà :
`organisations.adresse/code_postal/ville`, `scis.adresse/code_postal/
ville/nom_gerant/prenom_gerant` (+ colonnes bonus non prévues initialement
ici : `scis.telephone`, `scis.forme_juridique`, `scis.siret`,
`scis.est_familiale`), `immeubles.type_habitat/regime_juridique/
annee_construction`, `appartements.identifiant_fiscal/
nombre_pieces_principales/mode_chauffage/mode_eau_chaude`,
`baux.travaux_realises`, `garants.adresse/code_postal/ville/profession/
revenus`. Cohérent avec le fait que `BailDocumentDocxService` (voir plus
bas) consomme déjà ces colonnes pour générer un document réel.

Table `diagnostics`, en 1:1 avec `documents` (FK `document_id`,
  réutilise le lien polymorphe déjà existant de `documents` plutôt que
  d'en recréer un) : `type` (`dpe` | `crep_plomb` | `erp`) + champs
  optionnels selon le type — `classe_dpe` (enum A-G) et
  `depenses_theoriques_chauffage` (le DPE porte les deux) pour `dpe` ;
  `risque_present` (boolean) pour `crep_plomb`/`erp`. Rattachement déjà
  possible au bon niveau : `documents.entite_type` supporte déjà
  `"immeuble"` (ERP, souvent tout le bâtiment) et `"appartement"` (DPE,
  CREP, élec/gaz, par lot) — vérifié dans le schéma existant, aucun
  changement nécessaire sur `documents` pour ça. **Pas de ligne
  `diagnostics` pour l'élec/gaz** : vérifié sur le texte exact du
  contrat-type, le DPE cite une valeur de résultat en toutes lettres
  ("niveau de performance du logement : [classe...]") alors que l'élec/gaz
  ne fait que renvoyer à l'annexe sans citer de résultat — `documents.
  date_expiration` (déjà existant) suffit pour cette seule mention.

  **Écart réel découvert à l'implémentation de la section XI (annexes) du
  document généré** : `documents.categorie` ne porte aucune valeur dédiée à
  l'élec/gaz — seulement `diagnostic` (générique) et `dpe` (spécifique). Un
  document `categorie=diagnostic` sans ligne `diagnostics` associée est
  aujourd'hui indiscernable entre "c'est l'élec/gaz" et "c'est un autre
  diagnostic générique pas encore structuré". `BailDocumentService` ne
  peut donc pas détecter la présence réelle de ce diagnostic — la section
  XI l'affiche toujours "absent" par défaut (voir le commentaire dans
  `apps/backend/src/bail-document/bail-document.service.ts`). Deux
  solutions possibles, à trancher au moment de construire l'UI de saisie
  des diagnostics, pas maintenant : (a) une valeur d'enum dédiée sur
  `documents.categorie` (ex. `elec_gaz`), ou (b) élargir `diagnostics.type`
  (actuellement `dpe` \| `crep_plomb` \| `erp`) avec une quatrième valeur,
  même sans champ de résultat associé — juste pour permettre la
  détection de présence.

Décisions actées à l'époque sur les champs restants, toujours valables :
- `garants` : adresse, code_postal, ville, profession, revenus — tous
  confirmés mentions obligatoires de l'acte de cautionnement sous peine de
  nullité absolue (loi ALUR) [NON CONFIRMÉ par la lecture de Légifrance du
  2026-11-08 : art. 22-1 et 2297 n'exigent ni profession ni revenus ;
  profession retirée de l'acte], pas seulement l'adresse initialement
  demandée. Sans risque à ajouter directement sur `garants` : contrairement
  à `locataires`, cette table est déjà une ligne par bail (pas une entité
  partagée), ces champs sont donc naturellement figés au moment de la
  création du cautionnement, jamais à faire évoluer après coup.
- **`locataires` : rien à ajouter.** Vérifié sur le texte exact du
  contrat-type (préambule d'identification des parties) : ni date ni lieu
  de naissance ne sont exigés, contrairement à une première affirmation
  erronée de ma part avant vérification — seulement nom/prénom (+ email
  facultatif).
- **Loyer du précédent locataire (mention obligatoire si départ < 18
  mois) : aucun champ à ajouter.** Calculable à la génération depuis
  l'historique des baux déjà en base (loyer du bail précédent sur le même
  appartement + sa `date_resiliation`).
- **Destination des locaux (habitation seule/mixte) : non retenue.**
  Non retrouvée explicitement dans le texte vérifié, et l'app ne gère que
  du locatif résidentiel pur — à revoir seulement si un usage mixte
  devient un besoin réel.
- **"Autres parties du logement" et "éléments d'équipements" (mentions à
  vocabulaire non fermé, seulement des exemples dans le texte officiel) :
  non modélisées** — texte libre saisi une fois par bail au moment de la
  génération, aucune réutilisation ailleurs dans l'app ne le justifie.

**Inventaire de mobilier (bail meublé, liste légale fermée de 11 postes,
décret n° 2015-981) : différé au module État des lieux** (priorité 2,
ci-dessous) plutôt que modélisé ici — décision explicite de l'utilisateur.
Pour ce module-ci, le bail meublé se contente de mentionner "un inventaire
de mobilier est annexé au présent bail" sans le détailler lui-même ; le
document réel (et sa structure de données) viendra du futur module État
des lieux, rattaché comme document lié au bail (Module 4, `documents`).
Voir l'entrée "État des lieux" ci-dessous pour le lien explicite entre les
deux.

**Deux parties distinctes du document généré, découvertes après coup en
comparant à un vrai bail concurrent (Rentila, fourni par l'utilisateur
comme repère — jamais copié tel quel, uniquement utilisé pour savoir quoi
vérifier sur les sources officielles)** :
1. **"Conditions particulières"** — sections I à XI déjà codées et
   vérifiées contre le décret n° 2015-587 (voir ci-dessus).
2. **"Conditions générales"** — texte plus long, en grande partie
   standardisé, qui **ne vient pas du décret 2015-587** contrairement à
   une hypothèse initiale : vérifié directement sur la version en vigueur
   de l'annexe 1 ("Ce modèle-type ne fournit que des cadres... Les
   dispositions d'ordre public applicables figurent dans la notice
   d'information annexée... non reproduites ici"). Deux sources
   distinctes, **statuts différents** :
   - **Notice d'information** (arrêté du 29 mai 2015, modifié 2023) :
     document **fixe**, identique pour tous les baux (6 rubriques :
     établissement du bail, droits/obligations, fin de contrat, départ
     conjoint victime de violences, règlement des litiges, contacts
     utiles) — **à joindre tel quel** (fichier statique stocké une fois
     pour toutes), **jamais généré** par bail, aucun champ variable.
   - **Loi n° 89-462 du 6 juillet 1989** elle-même (articles 3 à 24
     environ) : substance juridique **à générer** depuis les données du
     bail — obligations bailleur (art. 6) / locataire (art. 7), révision
     du loyer (art. 17-1, formule IRL), charges/régularisation (art. 23),
     dépôt de garantie (art. 22, vérifié stable depuis 2014 : plafond 1
     mois, restitution 1 ou 2 mois selon conformité état des lieux,
     majoration retard 10 %/mois), résiliation locataire (art. 15, préavis
     3 mois / 1 mois dans 5 cas exhaustifs) et bailleur (art. 15, préavis 6
     mois, motifs limitatifs), état des lieux contradictoire (art. 3-2).
     **Pas encore implémenté** (uniquement sections VII et VIII mises à
     jour pour l'instant, voir ci-dessous) — reste à faire section par
     section, une fois le reste validé.
   - **Clause pénale — jamais de section dédiée, confirmé avec
     l'utilisateur.** Art. 4 i) de la loi 1989 interdit purement et
     simplement toute pénalité/amende contractuelle, sans exception :
     une section "Clause pénale" serait vide par construction. Fusionnée
     dans la seule section "Clause résolutoire" (VIII), jamais nommée
     séparément, pour ne pas laisser croire qu'une pénalité financière
     existerait légalement.
   - **Tolérances, élection de domicile** : aucun fondement légal
     spécifique trouvé — entièrement rédactionnel, pas une exigence de la
     loi 1989.

**Clause résolutoire (section VIII) — logique conditionnelle sur la date,
implémentée** (`packages/core`, `calculerClauseResolutoire`) : découverte
d'un décret n° 2026-596 du 6 juillet 2026 (JO), modifiant le décret
2015-587, **applicable aux contrats conclus ou renouvelés à compter du 1er
octobre 2026** (article 3 du décret, vérifié texte exact) — jamais codé
comme "un seul régime pour l'instant", les deux existent en parallèle
selon la date :
- **Avant le 1er octobre 2026** : clause facultative, délai d'un mois,
  4 motifs regroupés (loyer/charges/dépôt de garantie/assurance) — texte
  déjà vérifié et inchangé.
- **À partir du 1er octobre 2026** : clause **obligatoire** pour
  loyer/charges/dépôt de garantie, délai réduit à **six semaines** ;
  assurance et troubles de voisinage traités séparément (délai d'un mois,
  motifs facultatifs) ; motif supplémentaire si le logement est soumis à
  une "servitude de résidence principale" (nouvelle mention, article L.
  151-14-1 du code de l'urbanisme).
- **Limite assumée** : la loi parle de contrats "conclus" à telle date ;
  notre schéma n'a pas de date de signature distincte de `baux.date_debut`
  — utilisée comme approximation, la plus proche disponible, pas une
  certitude absolue.
- **Servitude de résidence principale** : aucun champ en base pour
  savoir si un logement y est soumis (désignation d'urbanisme rare,
  propre à certaines communes) — paramètre de génération explicite
  (`servitudeResidencePrincipale` du DTO), jamais déduit silencieusement,
  uniquement à partir du 1er octobre 2026. À modéliser en base si le
  besoin se confirme.
  - **Section II.B (DESTINATION EXCLUSIVE DES LOCAUX)** : nouvelle
    mention — présente depuis l'implémentation initiale de ce module.
  - **Section VIII (motif de résiliation supplémentaire) — trou réel,
    corrigé le 2026-08-24.** Cette section affirmait déjà cette double
    présence, mais seule II.B était réellement câblée dans le vrai
    template (`{#clauseResolutoireApres}` n'avait jamais reçu le motif
    correspondant) — écart constaté en vérifiant le code, pas supposé.
    Fondement légal vérifié Légifrance (deux fetches indépendants
    concordants) : le décret n° 2026-596 lui-même modifie l'annexe 1 du
    décret 2015-587 pour ajouter ce motif à la clause résolutoire, avec
    un délai de mise en demeure propre fixé par le maire — art. L. 481-4,
    II du code de l'urbanisme (jamais les six semaines/un mois des autres
    motifs). Texte inséré verbatim, gardé par le flag `servitude`
    existant (aucun nouveau flag). `construireTexteClauseResolutoire`
    (packages/core, jusqu'ici orpheline et non appelée) mise à jour avec
    la même formulation verbatim + référence L. 481-4, mais reste non
    appelée par le service — le texte réellement généré vient du
    `.docx`, pas de cette fonction (même écart que documenté ailleurs
    dans ce fichier pour le reste de son texte).

**Section VII (solidarité/indivisibilité) — complétée** : règle
d'extinction de la solidarité à 6 mois après le congé (article 8-1 de la
loi 1989) ajoutée, mais **uniquement affichée en cas de colocation
effective** (plusieurs `bail_locataires` actifs sur le bail) — jamais sur
un bail à un seul locataire, cette règle ne concernant que la colocation à
bail unique.

**Indice IRL (révision du loyer, art. 17-1) — infrastructure construite et
en service.** Point d'accès officiel confirmé par test direct (pas
supposé) : `GET https://api.insee.fr/series/BDM/V1/data/SERIES_BDM/001515333`
(série BDM 001515333 = "Indice de référence des loyers (IRL)"), réponse
XML SDMX-ML, aucune authentification requise en pratique — à surveiller si
INSEE ferme un jour cet ancien endpoint au profit du nouveau portail à clé
(`portail-api.insee.fr`, décrit comme accès restreint pour la version
actuelle du catalogue). Paramètre `lastNObservations=1` utilisé à
l'origine pour ne récupérer que la dernière valeur trimestrielle ;
`lastNObservations=12` (trois ans d'historique) depuis le lot B1 du
2026-12-11, chaque passage complétant les trimestres manquants.

Architecture livrée (`apps/backend/src/indices-irl/`) :
- Table `indices_irl` (annee, trimestre, valeur, date_recuperation),
  contrainte d'unicité (annee, trimestre) — pas de colonnes d'audit
  standard, même principe que `journal_audit` (référence, jamais modifiée
  après coup).
- `IndicesIrlService.synchroniser()` : appelle l'INSEE, insère la nouvelle
  observation si elle n'est pas déjà connue (idempotent via
  `onConflictDoNothing`) — jamais d'appel à chaque génération de bail.
- `IndicesIrlJobService` (`@Cron(CronExpression.EVERY_DAY_AT_3AM)`) :
  vérification quotidienne (coût réel nul, un seul appel HTTP léger),
  chaque échec explicitement journalisé (`Logger.error`) — jamais un
  silence qui ne se remarque qu'au blocage 4 mois plus tard. Déclenchement
  manuel disponible (`POST /indices-irl/executer-job`, même principe que
  le job d'alertes du Module 6).
- `packages/core`, `irlEstPerime(dateRecuperation, dateReference)` :
  règle pure, testée — plus de 4 mois d'écart (l'IRL étant trimestriel, un
  tel écart signale un problème de rafraîchissement, pas une absence
  légitime de nouvelle publication).
- `BailDocumentDocxService` lit uniquement la dernière valeur déjà
  stockée ; absente ou périmée, `irlIndisponible` rejoint la liste des
  champs manquants de `validerCompletudeGenerationBail` — la génération
  bloque avec un message clair, **plus aucun marqueur "non disponible"
  inséré dans le document** (l'exception temporaire posée en urgence
  avant que cette infrastructure existe est levée).

Cette infrastructure (table + job + endpoint) est directement réutilisable
par le futur module "Révision annuelle" du cahier des charges initial
(`docs/app-spec.md`) — pas seulement pour l'édition du bail.

**Ce qui reste réellement à faire sur ce module (état vérifié le
2026-08-21)** :
- Substance de la loi n° 89-462 (articles 3 à 24 environ) au-delà des
  sections VII (solidarité/indivisibilité) et VIII (clause résolutoire),
  déjà codées et vérifiées — le reste (obligations bailleur/locataire,
  révision du loyer, charges/régularisation, dépôt de garantie,
  résiliation, état des lieux contradictoire) reste à générer section par
  section.
- **Structuration élec/gaz et détection des diagnostics en pièce annexée
  — tranchée et implémentée (2026-08-23).** Décision : valeurs dédiées
  sur `documents.categorie` (`elec_gaz`, `crep_plomb`, `erp` — `dpe`
  existait déjà), pas d'élargissement de `diagnostics.type` — cette
  dernière table reste réservée aux diagnostics à résultat structuré cité
  dans le corps du bail (aucun à ce jour) et n'est encore reliée à aucun
  module/UI (schéma seul, migration 0027). `BailDocumentDocxService`
  détecte la présence de chacun des 4 diagnostics (`documents.categorie`,
  non archivé, rattaché à l'appartement OU à l'immeuble du bail — rien
  n'impose l'un ou l'autre) et affiche la ligne correspondante en section
  PIECES ANNEXEES (formulation reprise du décret n° 2015-587, annexe 1,
  section XI.B). Formulaire d'upload et filtre Documents (desktop) mis à
  jour avec les 3 nouvelles valeurs.
  **Revu le 2026-09-22** (audit en lecture seule, table `diagnostics`) :
  décision reconfirmée sans changement — toujours 0 ligne en base de dev,
  toujours aucun module/UI branché, table réservée en attente d'un premier
  diagnostic dont le résultat est réellement cité dans le corps du bail.
  Le Sync Stream PowerSync `diagnostics` (`docs/powersync-sync-streams.yaml`)
  reste actif malgré la table vide — choix délibéré, pas un oubli :
  cohérent avec le reste du domaine Documents déjà synchronisé, coût nul
  tant que la table est vide, et évite d'avoir à rebrancher un Sync Stream
  le jour où la table sera enfin utilisée.
- **Attachement effectif de la notice d'information — tranché et
  implémenté (2026-08-24).** Décision : (A) mention textuelle
  inconditionnelle en section PIECES ANNEXEES ("Une notice d'information
  relative aux droits et obligations des locataires et des bailleurs.",
  item 3 de la liste officielle) — jamais de fusion de fichiers, incohérent
  avec le pattern déjà établi dans toute l'app (l'utilisateur assemble
  lui-même le dossier final) ; (B) le PDF lui-même (arrêté du 29 mai 2015,
  modifié par l'arrêté du 16 février 2023 — seule source officielle
  identifiée : aucun PDF distinct de l'export Légifrance n'existe, ni sur
  service-public.gouv.fr ni sur les sites préfectoraux, qui renvoient tous
  vers le même texte Légifrance) est hébergé comme fichier fixe, public,
  non rattaché à une entité — `references/notice-information-bail.pdf`
  dans le même bucket Object Storage que les documents, jamais chiffré
  (aucune donnée utilisateur), aucune ligne `documents` (nouveau module
  `apps/backend/src/references`, réutilise `DocumentStorageService` en
  instance séparée — jamais `DocumentsModule` en entier, qui dépend de
  Postgres sans rapport avec ce cas). Script réutilisable
  `pnpm upload:notice-information` pour les futures mises à jour de
  l'arrêté. Boutons desktop ("Générer le document" du bail — jusqu'ici
  totalement absent de l'UI, seul l'endpoint existait — et "Télécharger la
  notice d'information") ajoutés ensemble dans `BailActuelDetail`
  (BailTabs.tsx), même zone que Activer/Résilier le bail.

**Modèle `.docx` versionné dans le dépôt (commit `1547bc5`, 2026-10-11).**
Le modèle était lu depuis `tmp/`, exclu de l'image Docker
(`.dockerignore`) — la génération du bail était cassée en production,
`BAIL_DOCUMENT_DOCX_TEMPLATE_PATH` n'ayant jamais été défini dans la
console Scaleway. Déplacé vers
`apps/backend/src/bail-document-docx/assets/modele-bail.docx` (contenu
strictement identique, vérifié par hash SHA-256 avant/après), copié dans
`dist/` au build (`nest-cli.json`, `compilerOptions.assets`), chemin par
défaut résolu via `__dirname` (fonctionne en dev, test et conteneur sans
configuration supplémentaire) — `BAIL_DOCUMENT_DOCX_TEMPLATE_PATH` reste
une surcharge optionnelle. Erreur explicite et journalisée côté serveur
si le modèle est introuvable, message exploitable côté client (plus de
"Internal Server Error" muet).

**Nettoyage de la mise en forme du bail généré (commit `f6a0980`,
2026-10-12).** Certaines balises conditionnelles tenant dans un seul
paragraphe (puces des pièces annexées, mentions du loyer précédent,
servitude, colocation) laissaient un paragraphe ou une puce vide quand la
condition était fausse ; deux sauts de page manuels du modèle (avant
"LES CHARGES" et avant "Fait à") créaient en plus des pages quasi vides.
`nettoyerMiseEnFormeBail` (`apps/backend/src/bail-document-docx/
nettoyer-mise-en-forme-bail.ts`, appliquée après le rendu Docxtemplater)
supprime ces résidus, retire les deux sauts de page, et ajoute
`keepNext`/`keepLines` pour que "LES CHARGES" et le bloc signatures ne
soient plus jamais coupés par un saut de page — aucun mot du texte
juridique modifié (prouvé par tests). Constat empirique important
découvert à cette occasion : avec `paragraphLoop: true`, Docxtemplater
supprime déjà correctement, de lui-même, les blocs conditionnels qui
s'étendent sur plusieurs paragraphes entiers (bloc caution détaillé, bloc
résiliation vide/meublé) — seuls les blocs tenant dans un seul paragraphe
laissent un résidu. 83 nouveaux tests (15 unitaires + 68 sur le vrai
modèle, couvrant les 64 combinaisons vide/meublé × garant × diagnostics ×
colocation × servitude × clause résolutoire).

**Affichage de la liste des champs manquants à la génération (commit
`d13d2e3`, 2026-10-12).** Le backend renvoyait déjà `champsManquants`
dans le corps de la réponse 400 (`BailDocumentDocxService`,
`validerCompletudeGenerationBail`), mais `authenticated-fetch.ts` ne
lisait que le champ `message` — l'utilisateur ne voyait que "Génération
impossible : champs obligatoires manquants", sans savoir lequel ni où le
renseigner. `ApiError` porte désormais `champsManquants` (optionnel), lu
par `extraireCorpsErreur`. `BailTabs.tsx` affiche la liste sous le
message, avec un libellé lisible et l'écran où renseigner chaque champ
(`apps/desktop/src/renderer/src/patrimoine/libelles-champs-manquants.ts`)
— fiche SCI, fiche du bien, fiche de l'appartement, fiche du locataire,
ou section Garants de la fiche locataire pour les champs du garant
(jamais le formulaire d'ajout de garant de l'onglet "Bail actuel", qui ne
les demande pas — point découvert lors de l'audit ayant motivé ce
correctif). Aucune règle métier, DTO ni route backend modifiés.
**Mis à jour le 2026-11-07** : les deux écrans partagent désormais le même
formulaire garant (`locataires/GarantForms.tsx`), qui demande aussi la
naissance et la nationalité ; le lieu indiqué est donc « Section Garants
(fiche du locataire ou onglet « Bail actuel ») ».

**Mention d'information RGPD dans le bail — fait (2026-12-12).** Décisions
de Jimmy du 2026-12-12 (16 h 36). Nouvel article « PROTECTION DES DONNEES
PERSONNELLES », entre « ELECTION DE DOMICILE » et « PIECES ANNEXEES AU
CONTRAT, CLES », au style des autres titres d'article (cadre, gras), hors
de toute section vide/meublé : présent dans les deux. Texte validé par
Jimmy, mot pour mot, dans le modèle réel ET la fixture de test
(`mention-rgpd.spec.ts` vérifie les deux). Début selon le bailleur
(section `representantSci`) :
- SCI : « La {libellé}, {siège}, représentée par son gérant, traite… ».
  Libellé calculé par `libelleSciMentionRgpd` (packages/core) : « SCI »
  ajouté devant le nom seulement s'il n'y figure pas déjà, en mot entier
  en tête, sans tenir compte de la casse (« GME » → « SCI GME »).
  L'en-tête LE BAILLEUR garde le nom tel que saisi ;
- nom propre : « {nom du propriétaire}, {domicile}, traite… », nom et
  domicile de la fiche propriétaire depuis C6 (2026-12-17 ; avant :
  adresse de l'organisation). Sans adresse, la génération du bail est
  refusée.

L'adresse est imprimée telle que saisie sur la fiche SCI (même rendu que
l'en-tête). Limites, laissées ouvertes :
- **adresse e-mail fixe `gestion.gemora@gmail.com` dans le modèle**
  (décision 1 : commune à toutes les SCI de Jimmy). Fausse pour toute
  autre organisation : à remplacer avant tout usage SaaS ;
- **champ e-mail de contact par SCI ou par organisation (SaaS)** : à
  créer (saisie, contrôle à la génération du bail) pour remplacer
  l'adresse fixe. `organisations.email_contact` existe mais n'est lu ni
  écrit par aucun code (vide partout en dev) ; `scis` n'a aucune colonne
  e-mail.

Points de la relecture du 2026-12-12, acceptés et laissés ouverts
(décisions 6 et 8 de 17 h 06 ; Jimmy n'a que des SCI) :
- **bailleur en nom propre : adresse absente, ou de l'organisation et non
  du propriétaire nommé** (relecture, importants 1 et 2) — **corrigé**
  avec la fiche propriétaire (C6, décision 29 du 2026-12-17) : nom et
  adresse viennent de la même fiche ;
- mineur 1 : « SCI » ajouté devant des formes non prévues (« S.C.I.
  GME » → « La SCI S.C.I. GME », « Société civile immobilière GME » →
  « La SCI Société civile immobilière GME ») — conforme à la règle
  écrite (mot entier « SCI » en tête) ;
- mineur 2 : nom de SCI fait seulement d'espaces → « La SCI , … »
  (théorique : `resoudreNomBailleur` ne refuse que le nom vide) ;
- mineur 3 : apostrophes — **traité** (décision 7 : ’ typographiques
  dans la mention, comme le reste du bail) ;
- mineur 4 : `nettoyer-mise-en-forme-bail-matrice.spec.ts` ne rend pas
  la branche nom propre de la mention (couverte seulement par les tests
  d'intégration) ;
- mineur 5 : `organisations.adresse/code_postal/ville` ne sont pas
  décrites dans docs/data-dictionary.md (manque antérieur). Plus lues par
  la mention RGPD depuis C6 (2026-12-17).

### État des lieux (en cours, priorité 2)

Porte, en plus de son objet propre (constat d'entrée/sortie par pièce),
l'inventaire de mobilier à liste légale fermée (décret n° 2015-981)
volontairement différé depuis le module "Édition d'un bail" ci-dessus —
les deux modules partagent ce même concept de données.

**Brouillon local sur le téléphone (décidé le 2026-12-12, en cours).**
Décisions de Jimmy : la saisie de l'état des lieux continue sans réseau,
est gardée dans le téléphone, puis envoyée au retour du réseau ; les
vérifications restent faites par le serveur ; avec du réseau, rien ne
change ; signatures et envoi au locataire exigent du réseau, seule la
SAISIE se fait hors connexion. Version complète (6 commits, service
worker compris), sur tout téléphone, iPhone compris. Réponses de détail
(2026-12-12) : création d'un état des lieux sans réseau interdite (l'ouvrir
une fois avec du réseau avant la visite) ; pas de chiffrement applicatif
du brouillon, effacé dès que tout est envoyé et confirmé, rattaché au
compte, jamais purgé en silence à la déconnexion ; photos en taille
originale, avertissement si l'espace manque ; identifiant client sur
`POST /documents` contre les doublons ; conflits détectés sur le
téléphone seulement ; service worker et manifeste dans ce chantier.
- Commit 1 (fait) : brouillon dans IndexedDB (`apps/mobile-web/src/brouillon/`,
  base `briky-mobile`, une fiche par compte et par état des lieux). La
  saisie de chaque écran (pièces, compteurs, clés, équipements divers,
  inventaire) y est recopiée à chaque changement et retirée quand le
  serveur accepte l'étape (depuis le commit 2 : au rechargement qui
  suit) ; le parcours reprend à l'étape en cours après
  une fermeture ou un rechargement. Changement visible même avec du
  réseau : une saisie non envoyée survit à « Précédent ». Une fiche dont la phase a changé entre-temps
  (entrée signée sur le desktop) n'est pas restituée mais reste gardée
  (signalée depuis le commit 5, abandon au choix de l'utilisateur). Une étape acceptée par le
  serveur n'est JAMAIS renvoyée depuis sa saisie, même modifiée pendant
  l'envoi : le serveur insérait à chaque envoi une ligne de clé ou
  d'équipement divers envoyée sans id (`upsertEtArchiverParId`), un
  second envoi aurait créé des doublons dans le document (corrigé
  depuis par l'option A, ci-dessous).
- Commit 2 (fait) : file d'envoi (`file-envoi.ts`, `use-file-envoi.ts`).
  Avec un brouillon, une étape qui ne peut pas partir faute de réseau
  (pas de réseau, délai de 20 s dépassé, 5xx, 408, 429) est gardée dans
  le téléphone et le parcours avance ; une étape suivante se range
  derrière les étapes en attente, pour que le serveur les reçoive dans
  l'ordre du parcours. La file part, une étape à la fois, à l'ouverture,
  au retour du réseau, au retour au premier plan et toutes les 30 s ;
  seule la dernière version d'une étape part. Bandeau sous la barre de
  progression : « Enregistré sur le téléphone, en attente d'envoi :
  N étape(s) », « Envoi en cours… », « Tout est envoyé. », ou le refus du
  serveur (la file s'arrête sur l'étape refusée, la saisie reste ;
  corriger l'étape ou « Réessayer l'envoi »). Un refus à l'envoi direct
  (validation) reste affiché sur l'étape, comme avant, jamais mis en
  file. Un 401 ne perd rien (reconnexion, puis envoi à l'ouverture) ;
  l'écran de connexion signale les étapes en attente sur le téléphone,
  tous comptes confondus. Signature impossible tant qu'une étape attend.
  Une saisie acceptée reste restituée jusqu'au prochain rechargement
  réussi des données du serveur : sinon, revenir sur l'étape hors réseau
  montrerait l'ancien état du serveur, renvoyé ensuite par-dessus.
  Format du brouillon passé à 3 (les fiches des formats 1 et 2, jamais
  déployés, sont ignorées).
- Commit 3 (fait) : photos hors connexion. Chaque photo est d'abord
  écrite dans le téléphone (IndexedDB version 2, magasin `photos`, un
  enregistrement complet par photo, fichier en taille d'origine), avec un
  identifiant client UUID v7, puis envoyée ; sans réseau ou derrière
  d'autres éléments en attente, elle part avec la file d'envoi, après les
  étapes. Serveur : colonne `documents.identifiant_client` (migration
  0084, additive), un rejeu rend le document déjà créé (détail :
  docs/data-dictionary.md, section `documents`). Une photo refusée à
  l'envoi direct (état des lieux signé…) est signalée et n'est pas
  gardée, comme avant ; refusée à l'envoi différé, elle arrête la file
  (bandeau, « Réessayer l'envoi ») : abandon possible seulement avec le
  traitement des conflits (commit 4). Avertissement « Espace du
  téléphone presque plein » quand il reste moins de 50 Mo (ou trois fois
  la taille de la photo) après la photo (`navigator.storage.estimate`) ;
  `navigator.storage.persist()` demandé à l'ouverture d'un état des lieux
  (effet réel sur iPhone : à vérifier à l'essai). L'écran de connexion et
  le bandeau comptent étapes et photos à part.
- Commit 4 (fait) : conflits (décision 13), détectés sur le téléphone
  seulement. Chaque saisie et chaque envoi en file gardent l'empreinte
  des données du serveur dont ils sont partis (`empreinte-etape.ts` :
  lignes complètes de l'étape, colonne version comprise, forme
  canonique). Les données relues (ouverture, rechargement après un envoi,
  et AVANT chaque vidage de la file) sont rapprochées du brouillon :
  empreinte différente = l'étape a été modifiée ailleurs, conflit. Rien
  ne part et « Suivant » est bloqué sur cette étape tant que
  l'utilisateur n'a pas choisi : « Garder ma saisie du téléphone » (elle
  remplacera la version du serveur) ou « Reprendre la version
  enregistrée » (la saisie du téléphone est abandonnée, l'écran repart du
  serveur). La base d'une saisie est l'empreinte des données affichées
  quand l'écran de l'étape a été monté (il ne relit pas les données
  ensuite) ; avant un envoi direct, elle est comparée aux dernières
  données connues du serveur, sans réseau. Signature impossible tant
  qu'un conflit attend. Un élément
  refusé à l'envoi différé (étape ou photo) peut maintenant être
  abandonné depuis le bandeau. Limites connues : (1) une saisie reprise
  après son propre envoi accepté, données pas encore relues, prend la
  base du rapprochement suivant : une modification faite ailleurs dans
  cet intervalle n'est pas vue ; (2) l'envoi direct avec réseau ne relit
  pas le serveur avant d'écrire : une modification faite ailleurs depuis
  la dernière lecture n'est pas vue (comme avant le chantier) ; les deux
  relèvent du contrôle « version attendue » côté serveur, ci-dessous.
  Format du brouillon passé à 4. Cas relevé par la CI (run 241,
  2026-12-12) : un envoi accepté par le serveur dont la réponse n'arrive
  jamais (réseau coupé, appli fermée pendant l'envoi) laisse l'étape en
  file alors que le serveur l'a ; à la relecture, l'étape a changé depuis
  la saisie : le choix est demandé (« Garder ma saisie » la renvoie à
  l'identique). Le message ne prétend plus que c'est forcément
  l'ordinateur : les deux causes sont indiscernables pour le téléphone.
- Commit 5 (fait) : sans réseau. Copie locale des données d'ouverture
  (`contexte-local.ts`, IndexedDB version 3, magasin `contextes`, une
  fiche par compte et par bail : bail et logement réduits aux champs du
  parcours, état des lieux, catalogue d'inventaire), écrite à chaque
  lecture réussie, effacée quand l'état des lieux est complet. Sans
  réseau, un état des lieux déjà ouvert sur ce téléphone par ce compte
  s'ouvre depuis cette copie (mention « Sans réseau : données gardées sur
  ce téléphone (lues le …) ») ; jamais ouvert : message « ouvrez-le une
  fois avec du réseau avant la visite ». Création sans réseau refusée
  (décision 9). Données de la copie jamais rapprochées du brouillon
  (elles peuvent être plus anciennes qu'un envoi accepté) ; relecture du
  serveur au retour du réseau, au retour au premier plan et toutes les
  30 s. Signature impossible sans réseau ou sur la copie ; envoi au
  locataire impossible sans réseau. Observations et réserves de la
  signature gardées dans le brouillon (un rechargement, l'appareil photo
  sur iPhone, ne les perd plus) ; brouillon effacé une fois la signature
  acquise. Saisie d'une phase dépassée (entrée signée ailleurs avant
  qu'elle parte, jamais mise en file) : signalée sur l'écran de choix,
  « Abandonner cette saisie ». La copie n'est pas effacée à la
  déconnexion automatique (jeton expiré ; rattachée au compte, comme le
  brouillon, décision 10). Le bouton « Se déconnecter » (décision 58,
  ci-dessous) l'efface.
- Commit 6 (fait) : service worker et manifeste (décision 14).
  `service-worker/sw-modele.js`, complété au build (version = empreinte
  des fichiers, liste des fichiers du build) et émis en `sw.js` à la
  racine de `/mobile/`. Cache = l'appli seulement (page de l'installation
  et fichiers du build, recherche sans tenir compte de `Vary: Origin`),
  jamais une réponse de l'API. Page demandée au réseau d'abord ; la copie
  de l'installation ne sert que sans réseau ou après 4 s. Le backend sert
  `sw.js`, `manifest.webmanifest` et `index.html` en `no-cache` (noms
  fixes), le reste en cache long. Manifeste lié avec
  `crossorigin="use-credentials"` (verrou Basic Auth). Icône provisoire
  en SVG ; icône PNG de l'iPhone (apple-touch-icon) ajoutée le
  2026-12-18 (lot 6, O1, voir plus bas). Tests navigateur sur l'appli construite (`vite
  preview`, `dist-e2e`) en Chromium et en WebKit, et tests du brouillon
  rejoués sous WebKit (projet `harnais-webkit`, CI : Chromium et WebKit
  installés, clé de cache propre au mobile). WebKit a révélé trois
  défauts, corrigés dans ce commit : (1) WebKit refuse d'écrire un Blob
  dans IndexedDB dans certaines sessions (navigation privée) : photos
  gardées en ArrayBuffer ; (2) des données lues AVANT l'acceptation d'un
  envoi, appliquées après, faisaient oublier la saisie acceptée (l'écran
  remontrait l'ancien état) : chaque acceptation est datée
  (`accepteeLe`), chaque lecture aussi (`debutDeLecture`), une étape
  acceptée depuis le début d'une lecture n'est pas jugée sur celle-ci ;
  (3) le retour du réseau pendant un essai d'envoi encore en cours était
  ignoré (envoi repoussé à l'essai suivant, 30 s) : un nouvel essai suit
  désormais ; (4) une coupure du réseau entre l'affichage et la pose de
  l'écoute (`useEnLigne`) était perdue (bouton d'envoi au locataire resté
  actif) : l'état est relu une fois l'écoute posée. WebKit sert aussi les
  fichiers gardés malgré `Vary` (la recherche sans `Vary` n'est donc
  vérifiée que sous Chromium). Limites de Playwright sous WebKit : la taille des photos
  reçues n'y est pas vérifiable (vérifiée sous Chromium), et le « réseau
  d'abord » de la page n'y est vérifié que sans réseau. Reste à l'essai
  réel de Jimmy (décision 15) : effacement par iOS, verrou depuis l'écran
  d'accueil, rechargement par l'appareil photo, quota, `persist()`.
- Essai réel sur la base de DEV (décision 20, 2026-12-13) : jamais en
  production (aucune donnée fictive), par un tunnel rapide Cloudflare
  fermé juste après l'essai. `bash scripts/essai-mobile-tunnel.sh`
  (Git Bash, racine du dépôt) refuse sans `cloudflared` (installé par
  Jimmy), si `DATABASE_URL` vise autre chose que la base de dev, si le
  verrou Basic de `/mobile/` n'a pas identifiant et mot de passe
  (12 caractères au moins, dans `apps/backend/.env`), sans Postgres de dev
  ni Gotenberg, si la base de dev n'a pas toutes les migrations du dépôt
  (ajouté le 2026-12-13 après l'essai : sans la 0084, les photos
  échouaient en 500 ; nombre de lignes et date de la dernière de
  `drizzle.__drizzle_migrations`, lues en transaction READ ONLY, contre
  `packages/db/migrations/meta/_journal.json` ; message « Base de dev en
  retard : lancez pnpm --filter db db:migrate (DATABASE_URL non
  défini) »), ou si le port 3000 est pris. Il construit backend et
  mobile-web comme le Dockerfile, contrôle le build (base `/mobile/`, CSP
  `connect-src 'self'`, `sw.js`, manifeste) — **piège constaté le
  2026-12-13** : hors Docker, Vite lit le `.env.production` versionné de la
  racine (URL du backend de PRODUCTION, pour l'installeur desktop) ; un
  `vite build` local de mobile-web visait donc l'API de production. Le
  script construit mobile-web avec `VITE_API_URL` vide dans
  l'environnement (prioritaire sur les fichiers `.env`), et le contrôle du
  build refuse toute autre origine dans `connect-src`. Il lance le backend compilé
  avec un `JWT_SECRET` aléatoire (sans lui, le backend de dev signe avec le
  secret de repli écrit dans le code : inacceptable derrière une adresse
  publique), ouvre le tunnel, contrôle `/mobile/` derrière l'adresse https
  (verrou, CSP, no-cache, service worker, manifeste, API même origine) et
  ferme tunnel et backend à Ctrl+C. Contrôles :
  `apps/backend/scripts/essai-mobile-tunnel.ts` (tests unitaires à côté).
  Le backend lancé est le backend de dev ordinaire (tâches planifiées
  comprises, dont la relève des boîtes mail toutes les 10 min).
  **Nom du tunnel introuvable (2026-12-17, « getaddrinfo ENOTFOUND »)** :
  depuis le 2026-12-15, Cloudflare publie les noms des tunnels rapides très
  tard, défaut reconnu et correction annoncée sans date
  (github.com/cloudflare/cloudflared/issues/1835). Mesuré ce soir-là sur ses
  propres serveurs DNS, tunnel connecté : 66 s une fois, toujours rien
  après 4 min puis après 9 min (trois tunnels), environ 12 min pour l'essai
  du script corrigé, allé jusqu'à « Prêt ». Tant que ce défaut dure, lancer
  avec `--attente 30`. Ni la box ni Windows n'en sont la
  cause, et joindre Cloudflare par son adresse ne contourne rien (530,
  erreur 1016 tant que le nom n'est pas publié). Le contrôle attend donc
  d'abord la publication (serveurs faisant autorité, ou DNS sur HTTPS si le
  port 53 est bloqué ; 90 s, réglable par `--attente <minutes>`), puis
  contrôle `/mobile/` sur l'adresse obtenue (90 s au plus). Il n'interroge
  ni la box ni Windows : un nom demandé trop tôt y resterait « inconnu » un
  moment, téléphone en Wi-Fi compris. N'ouvrir l'adresse qu'après « Prêt ».
- Essai complet de Jimmy en dev par le tunnel (2026-12-13, 22 h 05 à
  22 h 55, Android et iPhone) : installation, réouverture sans réseau,
  saisie et photos sans réseau, rechargement par l'appareil photo, envoi au
  retour du réseau sans doublon, conflit, signature et envoi au locataire :
  tout a fonctionné, sauf le **défaut 1, corrigé le 2026-12-13** : sans
  réseau, la liste affichait « Impossible de charger les baux » sans accès
  aux états des lieux déjà ouverts sur le téléphone (on ne pouvait en
  rouvrir un sans réseau qu'en laissant l'appli ouverte). Désormais, si la
  liste du serveur échoue faute de réseau (`classerEchec` = réseau), la
  liste dit « Sans réseau » et propose les états des lieux gardés sur ce
  téléphone pour le compte connecté (`src/brouillon/etats-des-lieux-gardes.ts`) :
  copie d'ouverture (magasin `contextes`) et/ou brouillon en attente
  (magasins `brouillons`, `photos`), avec logement, phase, « lu le … » et
  « N étapes et M photos en attente d'envoi » ; un toucher rouvre le
  parcours depuis la copie. Une saisie en attente sans copie (copie
  effacée) est listée sans être ouvrable. La copie garde désormais le nom
  du bien (`bienLibelle`, lu par `GET /biens/:id` à l'ouverture,
  facultatif : les copies plus anciennes n'affichent que le numéro du
  logement). Avec du réseau, la liste est inchangée, sauf la mention
  « … en attente d'envoi sur ce téléphone » sous un bail qui a des
  éléments en attente ; au retour du réseau (événement `online`), la
  liste est relue. Tests : appli construite en Chromium et WebKit
  (`test-harness/appli-construite/liste-hors-reseau.spec.ts`). Ces tests
  utilisent un **faux backend servi par le `vite preview` de test à la
  même origine** (`vite.config.e2e.ts`, `faux-backend.ts`) et non
  `page.route()` : sous WebKit, une fois la page contrôlée par le service
  worker, Playwright ne voit plus ses appels à l'API (vérifié le
  2026-12-13). **Build e2e corrigé le même jour** : il lisait lui aussi le
  `.env.production` (CSP et API vers la production) ; `VITE_API_URL` est
  vidé pour ce build (`playwright.config.ts`) et un test vérifie
  `connect-src 'self'`. Faux défaut de l'essai : photos refusées (500,
  colonne `identifiant_client` absente) parce que la base de dev n'avait
  pas la migration 0084 ; reparties seules et sans doublon une fois la
  migration appliquée.
- **À observer en production** (non faisables par le tunnel, nouvelle
  adresse à chaque lancement) : effacement des données par iOS après
  plusieurs jours sans ouvrir l'appli, et mise à jour de l'appli installée
  au prochain déploiement.
- **Fait** (lot 6, défaut O1 de l'audit du 2026-12-14) : **icône PNG
  180×180 pour l'iPhone** (`apple-touch-icon`), opaque (iOS arrondit
  lui-même les coins), générée depuis `icone.svg` par
  `node scripts/generer-icone-iphone.mjs` (Chromium de Playwright, aucune
  dépendance ajoutée) ; balise `<link rel="apple-touch-icon">` dans
  `index.html`, fichier mis en cache par le service worker. Test :
  `service-worker.spec.ts` (lien, PNG 180 × 180 sans transparence). Reste
  le dessin provisoire (maison sur fond indigo) : remplacé le 2026-12-18,
  ci-dessous. À vérifier par Jimmy sur l'iPhone après le déploiement (« Sur
  l'écran d'accueil »).
  **Logo Briky (2026-12-18, décision 57 de Jimmy, aperçus validés)** : les icônes du mobile
  reprennent le logo du desktop, `apps/desktop/build/icon.ico` (icône de
  l'installeur et de la fenêtre ; plus grande image 256 × 256, PNG). Le même
  script lit l'`.ico` et écrit `apple-touch-icon.png` (180 × 180, opaque,
  fond blanc, logo sur 160 px pour éviter les coins arrondis) et
  `icone-192.png` (192 × 192, fond transparent), désormais l'icône du
  manifeste et de l'onglet. Le logo n'existe qu'en raster, donc les icônes
  sont en PNG, pas en SVG. `icone.svg` (dessin provisoire) ne sert plus ;
  il est gardé dans le dépôt. Nouveau logo : remplacer `icon.ico`, puis
  relancer le script. Pas d'icône 512 (source de 256 px, pas de logo plus
  grand pour l'instant). Couleur de la barre du téléphone (`theme_color`,
  indigo `#4338ca`) inchangée ; une couleur du logo pourra être choisie
  plus tard.
- **Fait** (2026-12-18, décision 58) : **bouton « Se déconnecter »** de
  l'appli mobile, en haut de la liste des baux, avec confirmation.
  - **Refusé** tant que des saisies du compte attendent d'être envoyées
    (étapes en file ou photos), avec ou sans réseau : « Des saisies d'état
    des lieux attendent d'être envoyées. Reconnectez le téléphone au réseau
    et attendez l'envoi avant de vous déconnecter. » Rien n'est effacé.
  - Sinon : brouillons, photos et copies d'ouverture du compte (liste
    « Gardés sur ce téléphone ») effacés, puis jeton oublié et retour à
    l'écran de connexion. Contrôle et effacement dans **une seule
    transaction** IndexedDB (`brouillon/deconnexion.ts`,
    `stockage-indexeddb.ts`) : aucune mise en file ne peut s'y glisser.
    Données d'un autre compte jamais touchées. Stockage illisible : refus,
    rien d'effacé.
  - Cache du service worker non vidé : il ne contient que l'appli, jamais
    une réponse de l'API (vérifié par le test).
  - **Côté serveur, rien** : le jeton (JWT sans état, pas de route de
    déconnexion ni de révocation) est seulement oublié par le téléphone ;
    il reste valable jusqu'à son expiration (`JWT_EXPIRES_IN_SECONDS`,
    1 h par défaut).
  - Inchangé : la déconnexion automatique sur un 401 n'efface rien (les
    saisies partent après reconnexion avec le même compte). Le verrou
    Basic du navigateur n'est pas concerné.
  - Tests : unitaires (`deconnexion.test.ts`, 7) ; appli construite,
    Chromium et WebKit (`deconnexion.spec.ts` : déconnexion, données
    effacées, cache de l'appli gardé, reconnexion ; refus avec une étape en
    attente, rien d'effacé, puis acceptée après l'envoi). Le faux backend
    accepte désormais `POST /auth/login`.
- **Verrou Basic redemandé à chaque ouverture depuis l'icône** (Android et
  iPhone, essais du 2026-12-13) : laissé tel quel ; à revoir si c'est
  gênant sur le terrain.
- **Doublons au rejeu (clés, équipements divers), constaté le
  2026-12-12** : une ligne envoyée sans id est toujours insérée, rien
  n'archive les lignes absentes de l'envoi. Les pièces, compteurs et
  l'inventaire (rangé par élément du catalogue) se rejouent sans risque.
  Conséquences : (1) défaut ANTÉRIEUR au brouillon, rare : si le
  rechargement qui suit un envoi réussi des clés échoue, « Réessayer »
  renvoie les mêmes lignes sans id et les double ; (2) la file d'envoi
  (commit 2) ne peut pas rejouer ces deux étapes après une réponse
  perdue sans créer de doublons. **Résolu (option A de Jimmy,
  2026-12-12)** : le téléphone donne un UUID v7 à chaque nouvelle ligne,
  le serveur crée la ligne sous cet id et la met à jour au rejeu (détail :
  docs/data-dictionary.md, « Id d'une ligne neuve fourni par le
  téléphone »). Corrige aussi le défaut (1) sur le téléphone. Le desktop
  n'est pas modifié : il envoie toujours ses lignes neuves sans id (son
  comportement en cas de rejeu n'a pas été revu ici).
- **À faire au backlog (SaaS)** : contrôle « version attendue » côté
  serveur sur les soumissions d'étape (409 si la ligne a changé depuis la
  lecture), pour fermer la fenêtre de course que la comparaison côté
  téléphone laisse ouverte (décision 13).

**Schéma validé (2026-08-03), voir docs/data-dictionary.md pour le
détail complet des tables.** Contenu vérifié contre le texte exact du
décret n° 2016-382 (art. 2 et 3 — pas de modèle officiel annexé,
contrairement au contrat-type de bail) et contre le modèle Word réel du
propriétaire (`tmp/Modèle état des lieux.docx`), pas une synthèse
générale. Trois approches de schéma comparées (catalogue de
types/éléments en base, modélisation littérale, hybride avec règle
métier en TypeScript) — **modélisation littérale retenue** (une table
par groupe de pièce), le décret et le modèle du propriétaire étant
fixes, la flexibilité des deux autres approches ne serait jamais
exploitée.

**Backend validé (2026-08-06) : `EtatsDesLieuxModule` (`apps/backend/src/etats-des-lieux`).**
Un endpoint de soumission par pièce (`PATCH /etats-des-lieux/:id/piece-*`,
upsert sur `etat_des_lieux_id` seul pour entrée/séjour/cuisine/compteurs,
sur `(etat_des_lieux_id, numero)` pour chambres/salles de bain/wc/autres
pièces) — cohérent avec la résilience réseau décidée ci-dessous. Clés,
équipements divers et inventaire meublé en `PATCH` d'**upsert par id
explicite** (pas un remplacement en bloc — revu le 2026-08-06 après
relecture critique, voir docs/data-dictionary.md pour le raisonnement
complet : un simple delete-puis-réinsertion de la liste à chaque
soumission aurait pu silencieusement effacer les valeurs d'entrée si une
soumission de sortie, des mois plus tard, ne renvoyait pas toutes les
lignes déjà connues — et contournait de plus le timbrage d'audit,
`mettreAJourAvecAudit`, en faisant un `DELETE` brut sur une table métier).
DTOs en objets imbriqués par élément (`{ mur: { description, etatEntree,
etatSortie } }`) alors que le schéma reste plat en base — le service fait
le pont. Photos réutilisent le module Documents existant
(`document_entite_type = 'etat_des_lieux'`), aucun nouveau mécanisme de
stockage. Catalogue `elements_inventaire_meuble` seedé (88 lignes, voir
docs/data-dictionary.md). Vérifié par un test d'intégration Postgres réel
(15 tests, `etats-des-lieux.integration.spec.ts`), y compris le scénario
de régression exact (entrée préservée après une soumission de sortie qui
ne la mentionne pas). Endpoint `GET /etats-des-lieux/catalogue-inventaire`
ajouté au passage (route littérale déclarée avant `:id`), nécessaire à la
fois à la vue de relecture desktop et au futur parcours mobile.

**Desktop validé (2026-08-06) : `EtatDesLieuxSection` (`apps/desktop/src/renderer/src/etats-des-lieux`),
intégrée dans `BailActuelDetail` (`patrimoine/BailTabs.tsx`).** Tableaux
denses par pièce (entrée/séjour/cuisine en 1:1, chambres/salles de
bain/wc/autres pièces en multi-instance avec bouton d'ajout jusqu'au
maximum du modèle réel), compteurs, clés, équipements divers, inventaire
meublé (si bail meublé). Les lignes archivées de clés/équipements/
inventaire passent par le même `ArchiveToggle`/`ArchiveBadge` partagé que
le reste de l'app (`components/ArchiveFilter.tsx`) — ce qui a exigé
d'ajouter un paramètre `avecArchives` sur `findById`/`findByBailId`
côté backend (masquées par défaut, sinon invisibles pour de bon).

Bug trouvé en test manuel réel (2026-08-06) : cliquer sur "Ajouter" (une
pièce, une clé "autre", un équipement) faisait remonter la page tout en
haut malgré un ajout fonctionnel. Cause réelle diagnostiquée dans le code
(pas devinée) : chaque "Ajouter"/"Enregistrer" appelle `refresh()`, qui
posait `setIsLoading(true)` à **chaque** appel — pas seulement au premier
montage — démontant tout le contenu dense de la section au profit d'un
`<p>Chargement…</p>` d'une ligne, ce qui fait perdre au navigateur sa
hauteur de défilement et ramène le scroll en haut sans jamais le
restaurer. Corrigé en distinguant le premier chargement (seul cas
démontant l'arbre) des rafraîchissements silencieux ultérieurs (`useRef`
`premierChargementEffectue`) — plus de démontage, donc plus de perte de
position de défilement, re-testé et confirmé à l'écran.

**Saisie numérique uniquement (téléphone/desktop), jamais sur papier —
chantier d'interface à part entière, conçu après le schéma.** Parcours
mobile en pas-à-pas pièce par pièce, M/P/B/TB en boutons tactiles larges
(jamais un menu déroulant), une seule colonne d'état affichée à la fois
(la valeur d'entrée en lecture seule sert de référence à la sortie),
commentaire replié par défaut, indicateur de progression, bouton photo
par pièce (pas par élément, réutilise l'attachement polymorphe du
Module 4). Vues distinctes sur la même donnée : mobile en pas-à-pas
(l'outil de capture réel sur place), desktop en tableau dense (relecture
et correction après coup).

Accès mobile : page web légère sur l'API REST d'`apps/backend`, décision
et raisonnement complets dans `docs/app-spec.md` (section 3). Résilience
réseau : soumission indépendante par pièce (et par photo), blocage
explicite avec message clair et bouton "Réessayer" en cas d'échec —
aucune file d'attente de synchronisation ni colonne de statut à
maintenir, le problème réseau reste visible et actionnable sur place
pendant la visite plutôt que découvert après coup.

**Package créé (2026-08-03) : `apps/mobile-web`, structure et routes de
base seulement — pas encore les écrans réels de saisie.** Stack
Vite + React + TypeScript comme `apps/desktop`, dépendance à
`packages/core`. `VITE_API_URL` câblé dès la structure initiale, même
mécanisme que `apps/desktop` (`vite.config.ts` échoue bruyamment à la
construction si absent en build de production, jamais de repli
silencieux vers `localhost` — voir docs/error-log.md). `BrowserRouter`
(URLs propres) plutôt que `HashRouter` (utilisé côté desktop pour une
raison propre à Electron, sans objet ici).

**Composition de l'appartement — nouvelle source de vérité (2026-08-07) :**
`appartements.nombre_chambres` / `nombre_salles_de_bain` / `nombre_wc`
(integer, nullable) et `autre_piece_1` / `autre_piece_2` (texte, nullable),
migration additive standard, même famille que `type_energie`/`chauffage`.
Modifiables uniquement depuis la fiche appartement existante (Module 2,
pas de champ à la création — même logique que `equipementCuisine`/
`dependancesAnnexes`). Le parcours mobile lit cette configuration au
démarrage et en déduit automatiquement le nombre et l'ordre des étapes
("Entrée 1/N") — jamais redemandée, jamais devinée. Les deux "autres
pièces" sont des emplacements fixes (numéro 1/2 sourcés depuis
l'appartement), pas une liste libre : si l'agencement réel change (mur
abattu, pièce ajoutée), le propriétaire corrige la fiche appartement,
aucun mécanisme spécial construit pour ce cas rare.

Verrou de complétude avant de démarrer un état des lieux : même principe
que `validerCompletudeGenerationBail`, nouvelle fonction pure dédiée
`validerCompletudeEtatDesLieux` (`packages/core`) plutôt qu'une logique
parallèle — si chambres/salles de bain/WC ne sont pas renseignés,
`EtatsDesLieuxService.create()` bloque avec un message explicite listant
les champs manquants (`BadRequestException` + `champsManquants`) plutôt
que de lancer un parcours à zéro étape. `autre_piece_1`/`autre_piece_2`
volontairement hors du contrôle de complétude (légitimement vides).

Alignement rétroactif du desktop sur cette même source (demandé
explicitement avant de coder le mobile, pour éviter une double vérité) :
les tableaux multi-instance de la vue de relecture (chambres/salles de
bain/WC) utilisaient un maximum codé en dur — remplacé par
`appartement.nombreChambres ?? 3` etc. La section "autres pièces", qui
était un ajout libre en texte, a été entièrement remplacée par un flux à
deux emplacements fixes pilotés par `autrePiece1`/`autrePiece2` (un
bouton "+ Ajouter {libellé}" par emplacement non encore utilisé) — chaque
ligne déjà créée continue de renvoyer son propre libellé capturé, jamais
la valeur courante de la fiche appartement, pour ne pas relabelliser
rétroactivement un état des lieux déjà rempli si la fiche change plus
tard.

**Mobile validé (2026-08-07) : parcours pas-à-pas complet
(`EtatDesLieuxStepper`, `apps/mobile-web/src/etat-des-lieux`), le vrai
outil de capture terrain.** Une étape à la fois (jamais un long
formulaire qui scrolle), en-tête sticky "Titre N/Total" avec barre de
progression, pied sticky Précédent/Suivant. M/P/B/TB en 4 gros boutons
tactiles (`BoutonsEtatPiece`), bon/d'usage/mauvais en 3 boutons
(`BoutonsEtatInventaire`) — jamais de menu déroulant. Une seule colonne
d'état éditable à la fois selon `mode` (entrée tant que
`statut !== "entree_terminee"`, sinon sortie) ; à la sortie, la valeur
d'entrée s'affiche à côté en lecture seule (`ReferenceLectureSeule`).
Commentaire replié par défaut, un tap pour l'ouvrir (`ChampReplie`).
Bouton "+ Photo" par pièce (pas par élément), `input type="file"
capture="environment"`, upload immédiat et indépendant du flux de
soumission de l'étape, réutilise le module Documents existant
(`entiteType: "etat_des_lieux"`).

Résilience réseau : chaque étape expose un contrat `EtapeHandle.submit()`
(`forwardRef`/`useImperativeHandle`) déclenché uniquement par "Suivant" ;
en cas d'échec, blocage explicite avec message d'erreur et le bouton
devient "Réessayer" — jamais d'avancée à l'étape suivante sur un état non
confirmé enregistré côté serveur. Les champs description/nombre des
pièces sont partagés entre entrée et sortie dans le schéma (toujours
pré-remplis et renvoyés quel que soit `mode`) ; seul `etat` est
spécifique au côté actif — les compteurs, à l'inverse, ont des champs
entièrement dédiés par côté.

Vérifié par un test de bout en bout au niveau HTTP réel (pas simulé) :
connexion, appartement sans composition → verrou bloque avec le message
exact, composition renseignée → état des lieux créé, parcours d'entrée
complet (pièces, chambres, autre pièce, clés, compteurs, récap → statut
`entree_terminee`), puis une resoumission de sortie ne touchant qu'une
chambre et une clé → vérifié par relecture que les valeurs d'entrée des
lignes touchées sont préservées et qu'une ligne de clé non mentionnée
reste totalement intacte — le scénario exact qui avait motivé la
correction `upsertEtArchiverParId` de l'étape 2, revérifié à travers le
nouveau chemin de soumission mobile. `pnpm typecheck`/`lint`/`test`/
`test:integration` complets et propres sur tout le monorepo.

Hors de portée de cette vérification automatisée (nécessite un vrai
téléphone/navigateur, non pilotable depuis cet environnement) : rendu
visuel réel du parcours, taille effective des zones tactiles M/P/B/TB et
bon/d'usage/mauvais, comportement d'ouverture du commentaire replié,
comportement réel de `capture="environment"` sur un appareil physique,
disposition visuelle colonne unique + référence lecture seule à la
sortie, comportement visible du cycle Suivant/Précédent/Réessayer sous
coupure réseau simulée — vérification manuelle demandée au propriétaire,
comme pour le desktop.

**Correctif (2026-08-07) : photos non rattachées à leur pièce en
relecture desktop.** Trouvé par le propriétaire en testant l'écran réel
(photos visibles dans Documents mais isolées, sans lien avec la pièce
concernée dans `EtatDesLieuxSection`). Cause confirmée dans le code
réel avant correction : `PhotoButton` envoyait toujours `entiteId` =
l'en-tête `etats_des_lieux` (jamais une ligne de pièce précise), pour
une raison structurelle et pas un oubli — les lignes de pièce
n'existent qu'après soumission de l'étape mobile ("Suivant"), alors que
la photo part immédiatement à la sélection, potentiellement avant. Deux
colonnes nullables ajoutées sur `documents`
(`etat_des_lieux_piece_type`/`_numero`, voir data-dictionary.md) portées
par le parcours mobile dès l'étape courante (déterministe, indépendant
de l'existence de la ligne), avec garde-fou applicatif rejetant ces
champs pour tout `entiteType` autre que `etat_des_lieux`. La vue de
relecture desktop (`PieceGrid.tsx`, `EtatDesLieuxSection.tsx`) regroupe
les photos par `(type, numero)` et les affiche en liens directement dans
la `PieceCard` de la pièce concernée. Vérifié par un test HTTP réel :
photo envoyée pour "chambre 1" AVANT que la ligne existe en base →
upload accepté → soumission tardive de la ligne chambre 1 → la photo
s'associe correctement par correspondance de numéro, pas de clé
étrangère ; deuxième photo "chambre 2" et une photo "entrée" (sans
numéro) confirmées non mélangées ; garde-fou testé (pieceType refusé sur
`entiteType: "bail"`, 400). Pipeline complet propre.

**Génération du document légal état des lieux — construite et testée,
absente de cette section jusqu'ici (ajouté 2026-08-21).**
`EtatDesLieuxDocumentService` (`apps/backend/src/etat-des-lieux-document-docx/`)
génère le document réel (docxtemplater + pizzip, même pipeline que
`BailDocumentDocxService`), photos intégrées via `sharp` (retraitement
EXIF/PNG, voir la section "Insertion de photos dans le document généré"
ci-dessus — la dépendance est bien installée et utilisée, contrairement à
ce que cette section affirmait avant correction). Endpoint authentifié +
journalisation `journal_audit`, bouton "Générer" sur la vue de relecture
desktop, testé par un test d'intégration Postgres réel. Génération d'un
document complet réel (dossier `tmp/`) encore en cours de vérification au
moment de cette mise à jour — pas encore confirmée terminée.

**Hébergement mobile-web — tranché et implémenté (2026-10-23).** Décision
retenue après audit comparatif (conteneur Serverless dédié vs sous-chemin
du backend) : **sous-chemin du backend, sous `/mobile/`** — même
conteneur, même déploiement que l'API, pas de ressource Scaleway
supplémentaire. Choisi sur trois critères concrets vérifiés par un vrai
build plutôt que supposés : CORS entièrement éliminé (même origine que
l'API, aucune liste d'origines à maintenir) ; `VITE_API_URL` devient
inutile en production (URL relative par défaut, voir plus bas) ; coût de
taille d'image négligeable (258 Ko mesurés, voir plus bas). Seul vrai coût
accepté : déploiements couplés (un redéploiement backend coupe aussi
brièvement `/mobile`) — jugé acceptable pour un usage personnel à faible
fréquence de déploiement.

- **Middleware** (`apps/backend/src/mobile-web/`) : Express brut monté via
  `INestApplication.use()`, jamais un contrôleur ni `@nestjs/serve-static`
  — un contrôleur passerait par le routeur Nest et donc par
  `JwtAuthGuard` (APP_GUARD global), qu'on veut justement ne jamais
  déclencher sur `/mobile`. **Piège vérifié empiriquement, pas supposé** :
  ce montage doit impérativement avoir lieu AVANT `app.listen()` (et avant
  tout `app.init()` explicite) — une fois le routeur Nest initialisé,
  toute route non mappée par un contrôleur produit directement un 404 JSON
  interne à Nest (son propre `NotFoundException`), qui ne "retombe" jamais
  sur un middleware ajouté après coup, contrairement au comportement
  attendu d'Express seul. Reproduit et confirmé par un script jetable
  avant correction de l'ordre dans `main.ts`.
- **Verrou HTTP Basic** devant `/mobile` uniquement, jamais l'API
  (`mobile-web-basic-auth.middleware.ts`) : `MOBILE_WEB_BASIC_AUTH_USER`/
  `_PASSWORD` (voir `.env.example`), comparaison à temps constant (hash
  SHA-256 puis `timingSafeEqual`, jamais une comparaison directe sur des
  chaînes de longueurs potentiellement différentes), identifiants tentés
  jamais journalisés (seul un `WARN [Auth]` avec l'IP sur refus).
  `MOBILE_WEB_BASIC_AUTH_ENABLED=false` désactive totalement le verrou —
  prévu pour le jour où `/mobile` sera ouvert à des clients authentifiés
  par leur propre compte (voir Réversibilité plus bas), pas pour
  aujourd'hui. Si actif mais mal configuré (USER/PASSWORD absents) :
  `/mobile` répond 503 avec un message clair — **le backend ne refuse
  jamais de démarrer pour ça**, l'API continue de fonctionner normalement
  (vérifié par test d'intégration réel, config manquante + `/api-test`
  simultanément testés).
- **En-têtes de sécurité** (`mobile-web-security-headers.middleware.ts`),
  posés en PREMIER dans la chaîne, avant le verrou : CSP +
  `X-Content-Type-Options: nosniff` présents même sur les 401/503 du
  verrou lui-même (un en-tête de réponse HTTP s'applique uniformément,
  contrairement à la balise `<meta>` d'`index.html` qui ne protège que ce
  document). La CSP est **extraite du vrai `index.html` construit**, pas
  dupliquée en dur — une seule source de vérité (le `cspPlugin` de
  `apps/mobile-web/vite.config.ts`). Confirmé dans le code (`auth`
  controller/guard) qu'un 401 de l'API elle-même ne pose jamais
  `WWW-Authenticate` — sinon le navigateur afficherait la fenêtre native
  Basic Auth sur une simple erreur d'API, vérifié par test explicite.
- **Cache** : `index.html` toujours `Cache-Control: no-cache` (nouvelle
  version prise immédiatement) ; les assets à nom d'empreinte (ex.
  `assets/index-DA4rMtP-.js`) en `public, max-age=31536000, immutable`.
- **Repli SPA** (`mobile-web-static.middleware.ts`) : une route de l'appli
  React (ex. `/mobile/baux/123`) renvoie `index.html` avec 200, comme
  `try_files $uri /index.html` en nginx — mais limité à GET/HEAD (405
  sinon) et jamais sur un chemin dont le dernier segment ressemble à un
  fichier (ex. `/mobile/assets/ancien.js` absent du disque → 404, jamais
  le contenu de l'appli).
- **Build de mobile-web dans l'image backend** (`Dockerfile`) : `turbo
  prune backend mobile-web --docker` (deux cibles, un squelette pnpm
  cohérent), build des deux, `apps/mobile-web/dist` copié à côté de
  `main.js` compilé sous `mobile-web-dist/`. Construit avec les défauts de
  production de mobile-web (voir plus bas) — aucune variable à fournir à
  ce build précis. **Piège trouvé et corrigé par un vrai build, pas
  supposé** : l'étape `prod-deps` installait par défaut les dépendances de
  production de TOUT le sous-ensemble pruné, y compris `react-dom`/
  `react-router-dom` (dépendances de mobile-web, jamais utilisées côté
  serveur) — ~4,5 Mo embarqués pour rien. Corrigé par
  `pnpm install --prod --frozen-lockfile --filter=backend...` (backend et
  ses propres dépendances seulement) ; vérifié après coup que l'image
  finale a un `node_modules` strictement identique à une image backend
  seul, jusqu'au magasin pnpm racine (259/259 entrées). Coût réel mesuré
  de l'intégration mobile-web : **258 Ko** (la seule couche
  `mobile-web-dist`), pas les ~11 Mo du premier essai non corrigé.
  Vérifié par un conteneur réel contre la base de dev : login (argon2),
  lecture base, génération docx (docxtemplater), sharp natif isolément,
  démarrage sans erreur (y compris les 5 modules portant un job `@Cron`).
- **Build de mobile-web — défauts de production** (`apps/mobile-web/vite.config.ts`) :
  `base` réglable par `MOBILE_WEB_BASE_PATH` (variable d'outillage de
  build, lue directement sur `process.env`, **jamais via un fichier
  `.env`** — voir `.env.example`), défaut `"/mobile/"` si absente.
  **Toujours terminer cette valeur par une barre `/`** — Vite s'en sert
  telle quelle comme préfixe d'URL des assets générés, et le routeur
  (`resoudreBasename`, `src/lib/base-path.ts`) attend ce format en retour
  (`import.meta.env.BASE_URL`, qui a toujours cette barre finale) pour en
  dériver le `basename` react-router. `VITE_API_URL` absente du contexte
  Docker (`.dockerignore` exclut tout `.env*`) → `API_BASE_URL` retombe
  sur son défaut de production, une chaîne vide (URL relative, même
  origine) — voir `src/lib/api-config.ts`.
- **Fragilité connue, surveillée mais non corrigée (CSP dev vs préambule
  react-refresh)** : en dev, le script inline que `@vitejs/plugin-react`
  (v6.0.4) injecte pour le rechargement à chaud (`import { injectIntoGlobalHook }
  from "/@react-refresh"...`) s'exécute AVANT la balise `<meta
  http-equiv="Content-Security-Policy">` dans le HTML servi — une CSP par
  balise `<meta>` ne s'applique qu'au contenu rencontré après elle dans le
  document, donc ce script n'est aujourd'hui jamais soumis à `script-src
  'self'`, quel que soit son contenu. Vérifié en conditions réelles (vrai
  Chrome headless, protocole DevTools) : 0 violation CSP, rechargement à
  chaud confirmé fonctionnel. **Ce n'est garanti que par l'ordre
  d'injection actuel de Vite/`@vitejs/plugin-react`**, pas par construction
  — une future mise à jour qui le changerait casserait le HMR
  silencieusement jusqu'au prochain test manuel. Pas de hash/nonce ajouté
  préventivement (rien n'est bloqué aujourd'hui) ; à revérifier après
  toute mise à jour de `@vitejs/plugin-react`.
- **Session JWT allongée à 4h en production** (`JWT_EXPIRES_IN_SECONDS=14400`,
  réglée directement sur le conteneur Scaleway, aucun code changé —
  `resoudreExpirationJwtSecondes` le supportait déjà) : couvre une visite
  longue avec signatures sans déconnexion forcée en cours de route. Pas de
  refresh token ni de renouvellement glissant pour l'instant — réservé à
  la phase SaaS (plusieurs utilisateurs réels), où le vol de jeton devient
  un enjeu sérieux plutôt que théorique pour un usage personnel.
- **Réversibilité vers un hébergement séparé (conteneur dédié)**, chemin de
  migration si besoin un jour : (1) construire et déployer
  `apps/mobile-web` comme conteneur Serverless Scaleway indépendant
  (Dockerfile nginx, exemple officiel Scaleway pour ce cas) ; (2) au build
  de ce conteneur, définir `VITE_API_URL` avec l'URL complète du backend
  (déjà supportée telle quelle par `api-config.ts`, sans changement de
  code) et `MOBILE_WEB_BASE_PATH=/` (racine, vérifié par un vrai build) ;
  (3) côté backend, ajouter une vraie restriction CORS (aujourd'hui
  permissif, `app.enableCors({ exposedHeaders: [...] })` sans `origin`) —
  une nouvelle variable `CORS_ALLOWED_ORIGINS` (liste d'origines,
  séparées par virgules) à whitelister en production, en conservant le
  repli permissif en dev et la tolérance à une `Origin` absente/`"null"`
  (desktop packagé, `file://`) ; (4) retirer le montage
  `monterMobileWeb()` de `main.ts` et le dossier
  `apps/backend/src/mobile-web/` entier — isolé dès l'origine pour cette
  raison, rien d'autre à toucher. Aucun changement de code mobile-web
  attendu dans tous les cas : confirmé par un vrai build avec
  `MOBILE_WEB_BASE_PATH=/`.

**Modèle du document généré — migré de `tmp/` (hors dépôt) vers
`apps/backend/src/etat-des-lieux-document-docx/assets/modele-etat-des-lieux.docx`
(committé, 2026-10-23).** Jusqu'ici résolu via `process.cwd()` vers
`tmp/Modèle état des lieux.docx`, un fichier local au poste de
développement, jamais présent dans une image déployée — la génération du
document était donc impossible en production (confirmé par un conteneur
réel : `ENOENT`, 500 brut). Vérifié avant de committer : aucune donnée
personnelle dans le contenu du modèle (texte légal générique, 195 balises
toutes génériques, 4 petites images décoratives sans contenu
identifiable) ; seules les propriétés du document (`docProps/core.xml`,
`dc:creator`/`cp:lastModifiedBy`) portaient un nom — vidées avant commit,
`docProps/custom.xml` (métadonnées d'outils de fabrication, sans utilité)
retiré avec sa déclaration `[Content_Types].xml` et sa relation
`_rels/.rels`. `word/document.xml` prouvé byte-identique avant/après par
empreinte SHA-256 ; fichier réouvert dans Word sans message de réparation.
Même mécanisme que `BailDocumentDocxService` : résolution par `__dirname`
(jamais `process.cwd()`, qui diffère entre dev et conteneur), copié dans
`dist/` au build via `nest-cli.json`, garde `existsSync` +
`InternalServerErrorException` au message propre (absente jusqu'ici,
d'où le 500 brut) aux deux lectures du modèle.

**Signatures de l'état des lieux — modèle de données tranché et migré
(commit 1/7, 2026-10-24).** Chantier suivant l'hébergement mobile-web :
signature tactile du bailleur et de chaque locataire, en deux temps
(entrée puis sortie), sur le document unique déjà en place (voir
"Génération du document légal état des lieux" plus haut). Décisions
actées après audit de conception en lecture seule :

- **Table dédiée** `etat_des_lieux_signature`, pas une simple catégorie de
  `documents` (voir docs/data-dictionary.md, section du même nom, pour le
  détail des colonnes/contraintes) — nécessaire pour interroger
  directement "la phase X est-elle signée par tout le monde ?" (jointure
  avec les `bail_locataires` actifs), ce qu'une catégorie polymorphe
  rendrait pénible. L'image elle-même reste stockée comme les photos :
  une ligne `documents` (nouvelle valeur `signature` sur
  `document_categorie`), chiffrée via `DocumentStorageService`,
  référencée par `etat_des_lieux_signature.document_id` — même
  mécanisme, même journal d'accès, aucun second chemin de stockage.
- **`nom_affiche` éditable, jamais relu dynamiquement** : saisi au moment
  de signer (cas du mandataire côté bailleur), indépendant de
  `scis.nom_gerant`/`bien.nom_proprietaire` ou de la fiche locataire —
  le nom imprimé reste celui effectivement présenté à la signature même
  si la fiche change ensuite.
- **Trou corrigé dans `documents`** : `etat_des_lieux_piece_type`/
  `_numero` identifient la pièce d'une photo mais ne distinguaient
  jusqu'ici jamais si elle a été prise à l'entrée ou à la sortie — toutes
  les photos d'une pièce étaient mélangées dans la même balise
  `{#photos}` du document généré (`EtatDesLieuxDocumentDocxService
  .idsPhotos`), sans notion de phase. Nouvelle colonne nullable
  `etat_des_lieux_phase` (même enum `etat_des_lieux_phase` que la table
  signatures), posée automatiquement à l'upload selon la phase en cours —
  condition nécessaire pour que le verrou de signature (commit à venir)
  puisse bloquer l'ajout/la suppression des photos de la partie entrée
  sans bloquer celles de la sortie. Lignes historiques déjà en base :
  `etat_des_lieux_phase` reste `NULL`, aucune migration de données
  rétroactive décidée.
- **Verrou (commit à venir)** : champs sans suffixe `Entree`/`Sortie`
  (description, libellé, commentaire) figés dès la signature d'entrée —
  décision explicite, pas par défaut technique. Couverture prévue : un
  test qui énumère toutes les colonnes Drizzle des tables du domaine État
  des lieux et échoue si une colonne n'est explicitement classée ni
  entrée, ni sortie, ni commune — un champ ajouté plus tard ne doit
  jamais échapper au verrou silencieusement.
- **Colocataire ajouté après la signature d'entrée mais avant la sortie**
  (son `bail_locataires` n'existait pas encore à l'entrée, donc jamais
  signée) : limite connue, assumée, aucun garde-fou bloquant prévu — rien
  dans le schéma actuel (un seul état des lieux par bail, une seule
  signature d'entrée) ne permet de documenter une signature d'entrée
  rétroactive proprement.
- **Taille maximale d'une image de signature : 512 Ko (524 288 octets)**,
  appliquée côté serveur à l'endpoint de signature (commit à venir) —
  bien plus restrictif que la limite générique de `/documents`
  (`TAILLE_MAX_OCTETS`, 20 Mo, pensée pour des photos/scans) : un PNG de
  signature tactile (`signature_pad`, trait fin sur fond uni) pèse
  normalement quelques dizaines de Ko ; une limite basse empêche qu'un
  fichier sans rapport (photo, scan) soit soumis comme signature et
  gonfle inutilement le document généré.
- **PowerSync** : `etat_des_lieux_signature` n'est **pas** publiée ni
  synchronisée pour l'instant — décision explicite, pas un oubli (voir
  plus bas, section "PowerSync — suite", liste "à traiter avec (a)").
- Migration Drizzle `0066` : `CREATE TYPE etat_des_lieux_phase`,
  `CREATE TYPE etat_des_lieux_signature_role`, `ALTER TYPE
  document_categorie ADD VALUE 'signature'`, `CREATE TABLE
  etat_des_lieux_signature`, `ALTER TABLE documents ADD COLUMN
  etat_des_lieux_phase` — appliquée en dev, pas encore en production.
- **Piège trouvé et corrigé, pas supposé (commit `c1d9d99`)** : le cache
  Turborepo de `desktop:test` ne tenait aucun compte de
  `packages/db/src/schema/**` ni de `docs/powersync-sync-streams.yaml` —
  deux emplacements hors du périmètre par défaut du package, pourtant lus
  en texte brut par `sync-streams-alignment.test.ts`. Conséquence
  concrète, pas théorique : `documents.etat_des_lieux_phase` ajoutée au
  schéma sans être exposée côté PowerSync, et le test censé le détecter a
  été rejoué depuis un cache périmé, sans jamais s'exécuter contre le
  nouveau schéma — découvert seulement en relançant sans cache, pas par
  un échec visible dans le pipeline normal. Corrigé par une Package
  Configuration dédiée (`apps/desktop/turbo.json`, `extends: ["//"]`,
  inputs `$TURBO_ROOT$/packages/db/src/schema/**` et
  `$TURBO_ROOT$/docs/powersync-sync-streams.yaml`) plutôt qu'un
  changement au niveau racine, pour ne pas élargir cette sensibilité aux
  packages qui n'en ont pas besoin. Preuve par aller-retour du hash
  `desktop#test` (fichier hors package modifié puis restauré à
  l'identique, hash qui change puis revient pile à sa valeur de départ),
  pas seulement un dry-run.
- **Incident et correctif de robustesse (commit `ed09d48`)** : en
  annulant un ajout de preuve temporaire pendant la vérification
  ci-dessus, `git checkout -- docs/powersync-sync-streams.yaml` a
  réécrit le fichier en CRLF (`core.autocrlf=true` sur cette machine
  Windows, fichier resté en LF depuis sa création jusque-là) —
  `sync-streams-alignment.test.ts` parse ce yaml via une regex exigeant
  des `\n` littéraux, qui tombe alors à zéro bloc trouvé, silencieusement
  (33 tests en échec d'une façon qui n'évoquait d'abord en rien le trou
  de cache ci-dessus). Fragilité réelle, pas un accident isolé : n'importe
  quelle opération git qui « touche » ce fichier (checkout, reset --hard,
  stash pop) peut reproduire l'incident. Corrigé par `\r?` devant chaque
  `\n` de `regexBloc`, avec deux tests dédiés comparant explicitement le
  même contenu en LF et en CRLF — `parserStreamsYaml` et
  `diviserEntreesSommet` (parsing des fichiers `packages/db/src/schema/
  *.ts`, déjà protégé par un retrait explicite de `\r` mais seulement
  documenté en commentaire jusqu'ici, jamais vérifié par un test).

**Signatures de l'état des lieux — chantier terminé (2026-10-26).** Fait
suite à l'entrée ci-dessus (modèle de données, commit 1/7). Livré :
signature tactile du bailleur et de chaque locataire actif, en deux temps
(entrée puis sortie), avec verrou d'écriture serveur, relecture figée
desktop, et retrait encadré des lignes/pièces ajoutées après l'entrée.

- **Verrou en deux temps, décision centrale.** Un champ est classé
  `entree` (figé dès l'entrée signée), `sortie` (figé seulement à la
  sortie) ou `commune` (sans notion d'entrée/sortie propre — description,
  libellé, commentaire — figé dès l'ENTRÉE, pas seulement à la sortie :
  ces champs décrivent le logement tel que constaté à l'entrée, ils n'ont
  plus de raison de bouger même si la sortie reste loin dans le temps).
  Classification source unique dans `packages/core/src/etat-des-lieux/
  classification-champs-etat-des-lieux.ts` (`champModifiable`/
  `champFigeParSignature`), réexportée à l'identique côté backend
  (`classification-colonnes-etat-des-lieux.ts`, qui y ajoute uniquement
  l'association à une table Drizzle concrète, un concept Postgres-only) et
  consommée directement côté desktop (`ClesSection`/
  `EquipementsDiversSection`/`InventaireSection`/`PieceGrid`) et côté
  mobile (`ClesStepScreen`/`EquipementsDiversStepScreen`/
  `InventaireStepScreen`, bascule du 2026-10-26) — jamais recopiée à la
  main. Garde-fou fermé par défaut côté backend
  (`verifierChampsAutorises`) : une colonne Drizzle ni classée ni listée
  comme structurelle fait échouer l'appel (erreur de configuration), pas
  un passage silencieux.
- **Lignes neuves (clés, équipements divers, inventaire) et pièces neuves
  ajoutées APRÈS la signature d'entrée** (ex. une clé remise en cours de
  bail, une pièce omise à l'entrée) **restent créables avec leurs seuls
  champs de sortie** — leurs champs `entree`/`commune` (description,
  identité hors `typeCle`/`libelleAutre`/`libelle`) restent vides et non
  éditables. Décision symétrique à la précédente : ces lignes/pièces ne
  décrivent rien qui ait été constaté à l'entrée, leur figer les champs
  déjà vides ne protège rien.
- **Retrait d'une ligne (clés/équipements divers/inventaire) possible
  jusqu'à la signature de sortie, mais UNIQUEMENT pour une ligne ajoutée
  après l'entrée** — une ligne qui existait déjà à l'entrée signée ne
  l'est plus. Distingué par un booléen posé par le serveur à l'écriture
  (`ajoutee_apres_signature_entree`, migration `0068`), jamais déduit
  après coup : deux approches par comparaison ont été tentées et rejetées
  en cours de route — horodatage (`now()` Postgres renvoie l'heure de
  **début de transaction**, pas celle de l'instruction : inopérant sous le
  harnais de test, une transaction unique par test) puis id UUID v7
  (deux id générés à quelques microsecondes d'écart peuvent tomber dans la
  même milliseconde, ordre lexicographique alors non significatif) — d'où
  le choix d'un drapeau explicite, immun aux deux. Pas de retrait pour les
  pièces (pas de notion de ligne à archiver, un seul enregistrement par
  pièce/numéro).
- **GET `/etats-des-lieux/:id/signatures`** : relit les signatures déjà
  posées (phase, rôle, nom affiché, `lu_et_approuve`, `signe_le`), affichées
  côté desktop (`SignaturesCard`) — l'image de chacune reste récupérée
  séparément via `/documents/:id/contenu` (point d'accès générique), jamais
  renvoyée en bloc ici.
- **Bug réel corrigé en cours de route** : `valeursEquivalentes` (détection
  de "resoumission à l'identique", condition pour ne pas bloquer à tort un
  champ figé) ne traitait que `null`/`undefined` comme équivalents entre
  eux — une description `NULL` en base, renvoyée `""` par un champ
  contrôlé jamais touché, était à tort vue comme une tentative de
  modification d'un champ figé par la signature d'entrée (remonté en test
  manuel desktop). `""`/espaces seuls désormais traités comme la même
  absence de valeur.

**Limites connues, assumées :**
- **Colocataire ajouté après la signature d'entrée mais avant la sortie**
  (déjà noté dans l'entrée ci-dessus) : son `bail_locataires` n'existait
  pas encore à l'entrée, donc jamais signée — aucun garde-fou bloquant,
  rien dans le schéma actuel ne permet de documenter une signature
  d'entrée rétroactive proprement.
- **Playwright (`apps/mobile-web`, test-harness/) en CI depuis `ca31e57`**
  (premier run vert : 41350486925) : 61 tests au 2026-11-05 (signature
  tactile, verrou des champs, remise de l'état des lieux), lancés par
  `pnpm --filter mobile-web test:e2e` dans GitHub Actions. Chaque test échoue
  aussi sur toute erreur console ou exception de page
  (`test-harness/fixtures.ts`, imposé aux specs par une règle ESLint).
- **Harnais de test mobile (`test-harness/verrou-champs-main.tsx`)** :
  monte directement les 3 écrans avec des fixtures en dur (pas d'appel
  réseau, ces écrans sont de purs composants contrôlés par props) — toute
  évolution de leurs props (ex. nouveau champ classifié) doit être
  répercutée à la main dans ce fichier, rien ne le detecte automatiquement.

**Déployé en production le 2026-10-27** (image `d0de4e1`, migrations
`0066`-`0068` appliquées, config PowerSync redéployée, installeur
`d0de4e1`) :
- Migrations Drizzle `0066` (table `etat_des_lieux_signature`,
  `documents.etat_des_lieux_phase`), `0067` (`etats_des_lieux.lieu_entree`/
  `lieu_sortie`), `0068` (`ajoutee_apres_signature_entree` sur
  `etat_des_lieux_cles`/`equipements_divers`/`inventaire`) — appliquées
  dans cet ordre.
- Streams PowerSync redéployés dans le dashboard (voir
  `docs/powersync-sync-streams.yaml`, en-tête "État du déploiement") :
  **5** streams — `documents` (colonne `etat_des_lieux_phase`,
  2026-10-24), `etats_des_lieux` (colonnes `lieu_entree`/`lieu_sortie`,
  2026-10-25) et `etat_des_lieux_cles`/`etat_des_lieux_equipements_divers`/
  `etat_des_lieux_inventaire` (colonne `ajoutee_apres_signature_entree`,
  2026-10-26).
- Nouvel installeur desktop installé le 2026-10-27. Comportements signés
  (lecture seule, badges, champs figés, retrait des lignes) validés en
  dev sur le scénario TEST VISUEL, non vérifiés en production faute
  d'état des lieux réel signé : à vérifier lors du premier vrai état des
  lieux.

**Fait — Confirmation et abandon d'un état des lieux (2026-11-05,
commits `93e5570` et `81f576b`, migration 0074).** Constat d'origine
(2026-10-27) : la création se faisait sans confirmation, et rien ne
permettait d'abandonner un brouillon, à cause de la contrainte
`unique(bail_id)` d'`etats_des_lieux`. **Correction** de l'entrée
initiale, qui affirmait à tort que la table n'avait pas de colonne
`archived_at` : comme toute table métier, elle la portait déjà
(`auditColumns`), mais rien ne l'utilisait. Réalisé : confirmation
avant création (desktop et mobile), abandon d'un brouillon non signé
avec motif obligatoire (`motif_abandon`, desktop seulement), index
unique partiel `WHERE archived_at IS NULL` à la place de
`unique(bail_id)`, brouillons abandonnés listés via « Afficher les
archivés ». Le brouillon vide créé par erreur en production le
2026-10-27 peut désormais servir de point de départ à une reprise papier
ou être abandonné, sans manipulation en base.

**Fait — Reprise d'une entrée papier (2026-11-06, commits `52fc011` à
`1f02f18`, migrations 0075 et 0076).** Déclaration depuis le desktop
d'une entrée établie et signée sur papier (date, lieu, signataires, scan
PDF, case de fidélité), correction tant que la sortie n'est pas signée,
mention sur le document de sortie, scan joint à l'envoi de la sortie
avec preuve de remise, sortie signée ensuite normalement sur le
téléphone. Le bailleur ne signe jamais à la place du locataire : aucune
signature numérique n'est créée pour l'entrée. Voir
docs/data-dictionary.md, section `etat_des_lieux_entree_papier`, et les
limites connues ci-dessous (déploiement).

**Insertion de photos dans le document généré — module choisi et
vérifié avant conception du schéma (2026-08-02).** Le besoin ("photos
intégrées dans le document imprimé") implique un module d'insertion
d'image pour docxtemplater, qui n'a rien de gratuit par défaut : le
module officiel (`docxtemplater.com/modules/image/`) est payant, 500 €/an
à l'unité ou 1250 €/an pour le plan PRO (4 modules au choix).

Alternative retenue : **`docxtemplater-image-module-free`** (npm, licence
MIT, fork communautaire maintenu de l'ancien module officiel devenu
payant, compatible `docxtemplater ^3.0.0` — notre version installée est
`3.69.3`). Décision prise seulement après un test d'intégration réel
contre notre pipeline exact (pizzip + docxtemplater), pas une simple
vérification de compatibilité déclarée :
- Template minimal construit à la main (balise `{%photo}` dans son propre
  paragraphe), rendu via `PizZip` + `Docxtemplater` + le module, sur une
  vraie photo JPEG (239×178, domaine public).
- Document `.docx` résultant converti en PDF **et** en PNG via LibreOffice
  headless (`soffice --headless --convert-to`) — pas seulement "le zip
  ne plante pas à la génération" : l'image est bien présente dans le PDF
  (filtre `/DCTDecode`, XObject Image) et visuellement correcte dans le
  rendu PNG, à la position et à la taille demandées (`getSize`).

**Deux gaps réels confirmés pendant ce test, tous les deux à traiter côté
notre code avant la conception du schéma État des lieux :**

1. **L'orientation EXIF n'est jamais appliquée — ni par le module, ni par
   le rendu.** Vérifié concrètement : une photo test réencodée avec un
   tag EXIF `Orientation=6` (rotation 90° — cas réel d'une photo de
   téléphone prise à la verticale) ressort et s'affiche **dans son
   orientation brute**, sans la rotation attendue. Ce n'est pas
   documenté dans le module (aucune mention d'EXIF dans son code ni sa
   doc) : il transmet les octets tels quels (confirmé — le fichier média
   intégré est strictement identique octet pour octet à la photo
   source). Jamais compter sur Word ou un autre lecteur pour corriger
   l'affichage automatiquement, le comportement est documenté comme non
   standardisé et incohérent d'un logiciel à l'autre.
2. **Bug confirmé du module : tout fichier média généré est nommé
   `image_generated_N.png` en dur** (`js/index.js`, `name = "image_generated_"
   + this.imageNumber + ".png"`), y compris quand les octets réels sont
   un JPEG — le paquet OOXML déclare alors `image/png` pour un contenu
   qui n'en est pas un. Constaté dans notre test (photo JPEG intégrée
   sous ce nom `.png`). LibreOffice l'a toléré (rendu correct, probable
   détection du format par les octets plutôt que par l'extension
   déclarée) — **non vérifié dans Microsoft Word réel**, seul rendu
   disponible dans cet environnement.

**Décision d'origine, jamais implémentée telle quelle (constat du
2026-11-01).** Les photos ne sont pas réencodées à l'upload : elles le sont à
la génération du document, en JPEG 1600 px qualité 80, orientation appliquée et
sans métadonnées (`medias-photo-document.ts`). Le texte ci-dessous reste comme
trace de la décision initiale.

**Décision : redressement + réencodage fait une seule fois, à l'upload
de la photo (Module 4, Documents), pas à chaque génération/régénération
du document.** Chaque photo est stockée déjà propre (PNG véritable,
orientation EXIF déjà appliquée aux pixels, tag remis à 1/normal) — le
service de génération État des lieux ne fait alors que lire un fichier
déjà correct, sans jamais retraiter l'image. Réutilise le point de
passage déjà existant pour tout document uploadé (`EncryptionService`,
Module 4) : le pré-traitement image s'insère avant le chiffrement, une
seule fois par photo, jamais recalculé à la génération. Règle les deux
gaps ci-dessus d'un coup : orientation correcte + vrai PNG conforme à
son extension déclarée.

**Outil retenu pour ce pré-traitement : `sharp`, vérifié avant
d'ajouter la dépendance (même réflexe que pour
`docxtemplater-image-module-free`) :**
- **Licence Apache-2.0**, confirmé via le registre npm (`sharp@0.35.3`).
- Dépendance native `libvips`, licence **LGPL-2.1-or-later** — distribuée
  par `sharp` sous forme de binaires précompilés séparés
  (`node_modules/sharp/vendor`, liaison dynamique), le schéma standard qui
  permet un usage depuis du code propriétaire fermé sans obligation de
  publier ce code sous LGPL, tant que `libvips` lui-même n'est pas modifié.
  Sans incidence supplémentaire dans notre cas : `sharp` vivrait dans
  `apps/backend` (service cloud qu'on exploite nous-mêmes), jamais
  redistribué à un tiers comme bibliothèque ou binaire — le déclenchement
  des obligations de la LGPL suppose une distribution, absente ici.
- Binaires précompilés disponibles pour **Windows x64** (poste de dev) et
  **Linux x64** (déploiement Scaleway visé) — aucune compilation native
  requise à l'installation.
- Exige Node.js `>=20.9.0` ; le monorepo impose déjà Node `>=24`
  (`package.json` racine) — largement compatible.
- API exacte pour ce besoin : `sharp(buffer).rotate()` sans argument
  appelle `autoOrient()` — applique la rotation/le miroir selon le tag
  EXIF `Orientation` **puis supprime ce tag**, empêchant toute
  double-correction en aval. Suivi de `.png()` pour forcer un vrai PNG
  en sortie.
- **Ajouté en dépendance et effectivement utilisé — corrigé (2026-08-21,
  cette mention affirmait le contraire).** `sharp` figure dans
  `apps/backend/package.json` et est importé dans
  `etat-des-lieux-document-docx.service.ts` (ainsi que son test
  d'intégration) — voir plus haut, `EtatDesLieuxDocumentService`.

**Risque du fork non maintenu par l'auteur officiel de docxtemplater —
chemin de repli explicite.** `docxtemplater-image-module-free` est un
fork communautaire, pas le module officiel : si une future version de
docxtemplater casse la compatibilité, ou si le module se révèle
insuffisant à l'usage réel (au-delà des deux gaps déjà identifiés
ci-dessus), **la version payante officielle (500 €/an, module seul)
reste l'option de secours** — remplacement direct au niveau de
l'intégration (même famille de configuration `getImage`/`getSize`,
changement d'import), pas une réécriture depuis zéro. Ne pas
retarder cette bascule si le fork montre des signes d'abandon
(pas de commit depuis longtemps, incompatibilité avec une montée de
version de docxtemplater) — le coût annuel est faible comparé au risque
de bloquer la génération de documents légaux.

### Suivi des charges et fiscalité (futur module)

Objectif : suivi des dépenses par SCI, pour exploiter le régime fiscal
(IS/IR) déjà en base (Module 1) — actuellement décoratif sans ce module.

Portée envisagée :
- Import CSV des dépenses, réutilisant le moteur de rapprochement du
  Module 5 (`parserReleveCsv`, `proposerRapprochements`) plutôt qu'une
  nouvelle intégration bancaire — la synchronisation automatique via
  agrégateur DSP2 (Powens/Bridge) a été écartée en Phase 4 pour coût et
  complexité ; à reconsidérer consciemment si besoin, pas par défaut.
- Catégorisation : suggestion par règles simples (mots-clés sur libellé)
  avec confirmation manuelle obligatoire — même principe que le
  rapprochement des loyers, jamais d'application automatique silencieuse.
- Pièce jointe par dépense, via le lien polymorphe déjà existant du
  Module 4 (Documents).
- Objectif final : dashboard recettes vs dépenses, rentabilité nette par
  bien (actuellement affichés en revenu brut uniquement, Module 7).
- Les remboursements (dépôt de garantie, trop-perçu) ne sont visibles que
  dans l'onglet Bail, jamais agrégés dans une vue financière transversale
  (constaté lors du chantier motif de retenue dépôt de garantie,
  2026-08-24). Le futur module Charges et fiscalité devra inclure les
  remboursements comme flux financier sortant, au même titre que les
  futures charges/achats, pas seulement les loyers comme flux entrant —
  objectif : vue complète recettes (loyers) vs dépenses (remboursements,
  futures charges).

**Étape 4 (export 2072) — précision importante, ne pas modéliser
maintenant (2026-09-06)** : Jimmy a identifié, en consultant la
documentation Pennylane sur le formulaire 2072 (annexe 1, revenus
fonciers), que plusieurs cases du formulaire correspondent à des valeurs
saisies manuellement une fois par déclaration, pas dérivées d'une somme
de lignes `depense` — certaines sont même des **recettes**, pas des
dépenses (ex. ligne 3 : subventions ANAH, indemnités d'assurance
perçues). Les mélanger dans la table `depense` (Étape 1) serait une
erreur de modélisation — `depense` reste un flux de dépenses ponctuelles
réelles, jamais un fourre-tout pour toute case du formulaire.

Champs à saisie manuelle identifiés à ce jour (liste non exhaustive,
à vérifier/compléter au moment de construire l'Étape 4, pas maintenant) :
- Recettes diverses / subventions perçues (ANAH, indemnités d'assurance)
  — une recette, pas une dépense.
- Indemnités d'éviction versées.
- Régularisation de provisions pour charges des années antérieures.
- Montant de déduction spécifique (dispositifs Cosse/Loc'Avantages,
  Périssol, etc. selon le régime applicable).
- Dépenses spécifiques aux immeubles classés/inscrits (monuments
  historiques) ou assimilés.
- Amortissement — **probablement calculable** depuis `bien.date_acquisition`
  et `bien.valeur_acquisition` (colonnes déjà en base, `packages/db/src/
  schema/bien.ts`), à vérifier précisément le moment venu (règles
  d'amortissement variant selon le régime IS/IR et le type de bien —
  pas une simple division linéaire à supposer sans vérification du texte
  applicable, même discipline que le reste des règles fiscales/légales
  de ce projet).

**Décision de modélisation anticipée, à concevoir réellement à l'Étape 4
seulement** : ces valeurs nécessiteront très probablement une entité
séparée de `depense` — une sorte de "déclaration fiscale" ou "exercice
fiscal", une ligne par SCI et par année, portant les champs à saisie
manuelle ci-dessus (recettes comme dépenses). Ne pas anticiper le schéma
de cette entité maintenant — le formulaire 2072 réel et ses cases exactes
n'ont pas encore été vérifiés ligne par ligne (même exigence que pour le
contrat de bail à l'Étape "Édition d'un bail" : vérifier le texte/
formulaire officiel exact, pas une synthèse tierce, avant d'écrire le
schéma).

Ce module mérite sa propre phase de conception dédiée (comme les Phases
1-12 initiales) avant d'être développé — pas à traiter comme un ticket
parmi d'autres du backlog MVP.

**Étape 1 (socle dépenses) réalisée (2026-09-06)** — schéma (`depense` +
enum `depense_categorie`, 7 catégories mappées au Plan Comptable Général
pour le tableau VII du formulaire 2072), `DepensesModule` backend
(create/findAll uniquement, pas d'update — cohérent avec le flux manuel
décrit ci-dessus), extension de `parserReleveCsv` (packages/core) au
format bancaire réel de Jimmy à deux colonnes Débit/Crédit, endpoint
d'analyse CSV dédié (`POST /depenses/parser-csv`, aucun rapprochement
automatique — juste les lignes brutes), écran desktop (3ᵉ onglet "Charges
& fiscalité" de `FinancesPage.tsx`, liste + création manuelle + import CSV
avec catégorisation et rattachement bien/SCI ligne par ligne). Dashboard
recettes/dépenses (Étape 3) et export 2072 (Étape 4, voir note ci-dessus)
restent hors périmètre — non commencés.

**Étape 2 (catégorisation par mots-clés) réalisée (2026-09-11)** — table
`regle_categorisation` (mot-clé -> catégorie, scopée par organisation),
`ReglesCategorisationModule` backend (create/findAll/archive, pas
d'update), `suggererCategorie` (packages/core) : présélection de catégorie
sur une ligne d'import CSV **seulement si exactement une règle
correspond** — zéro ou plusieurs correspondances ne suggèrent rien, jamais
de choix arbitraire. Extraction de `libelleContient`/
`normaliserPourCorrespondance` depuis `proposerRapprochements` (Module 5)
vers un fichier partagé (`packages/core/src/texte/normaliser-texte.ts`),
réutilisées pour cette suggestion — comportement du rapprochement de
paiements inchangé (tests toujours verts après extraction). Écran de
gestion des règles géré par l'utilisateur lui-même (3ᵉ onglet de
`ChargesFiscaliteView`, aux côtés de Dépenses/Import CSV — pas un script
de seed, Jimmy en ajoute au fil de l'usage réel). Dashboard (Étape 3) et
export 2072 (Étape 4) restent hors périmètre.

**Étape 3 (restructuration de Finances) réalisée (2026-09-15)** —
`ChargesFiscaliteView` (référencée ci-dessus) n'existe plus : `FinancesPage`
a 3 onglets de premier niveau désormais :
- **Comptabilité** (`ComptabiliteView`, ex-"Vue d'ensemble") : cockpit
  revenus/dépenses/résultat net + anneau de répartition des dépenses par
  catégorie (SVG pur, pas de bibliothèque de graphiques — `recharts` était
  disponible mais explicitement écarté pour rester cohérent avec le choix
  déjà fait pour `RevenusLocatifsView`, barres CSS). Revenus = même
  définition que le Tableau de bord (`getRevenusLocatifs` — loyer NET
  réellement encaissé via les versements, jamais les loyers dus, jamais
  une deuxième définition inventée).
- **Transactions** (`TransactionsView`) : regroupe en sous-onglets ce qui
  était trois onglets de premier niveau séparés — Revenus, Dépenses,
  Import CSV, Règles de catégorisation. **Aucune fusion de données** :
  Revenus et Dépenses restent deux listes distinctes (sources différentes
  en base, `paiements`/`versements` vs `depense`), simplement rangées sous
  le même onglet par navigation.
- **Fiscalité** (`FiscaliteView`) : onglet réservé, message "à venir" —
  contenu réel à l'Étape 4 (export 2072/2033).

Les deux imports CSV séparés (loyers sous "Paiements", dépenses sous
"Charges & fiscalité") obligeaient à importer le même relevé bancaire deux
fois — remplacés par `ImportCsvFusionneView` : un seul upload, les deux
endpoints existants (`rapprocherCsv`, `parserCsvDepenses`) appelés en
parallèle côté frontend sur le même contenu (aucune fusion côté backend,
hors périmètre), puis les lignes routées par signe vers deux sections
indépendantes. `RapprochementCsvView`/`ImportCsvDepensesView` supprimés
(logique intégralement récupérée, pas de perte). `PeriodeFilter`
(`components/`) extrait du motif inline dupliqué dans `TableauDeBordPage` —
deuxième usage, le bon moment pour factoriser.

**Étape 4 (calcul de l'Annexe 1, 2072-S-A1-SD) réalisée (2026-09-12)** —
périmètre volontairement réduit après consultation d'un expert-comptable :
uniquement le cadre VII de l'Annexe 1 (revenus par immeuble), pour les SCI
à l'IR, par bien et par année civile — le formulaire principal et
l'Annexe 2 (associés) restent hors périmètre. Calcule et affiche les 23
lignes pour recopie manuelle dans la téléprocédure impots.gouv.fr,
**aucun PDF généré** (la déclaration réelle doit obligatoirement être
télédéclarée). Voir `docs/data-dictionary.md`, section
`annexe1_saisie_manuelle`, pour le détail complet : mapping des lignes
automatiques (`getRevenusLocatifs`, `depense` par catégorie, forfait 20€/
lot), les 11 lignes manuelles (`annexe1_saisie_manuelle`, upsert par
bien+année), le prorata des dépenses de niveau SCI
(`repartirCentimesEgalement`, sans perte d'arrondi), et les deux limites
actées avec Jimmy et documentées explicitement (comptage des lots et
prorata au moment du calcul, sans reconstitution historique ni pondération
temporelle). Écran `FiscaliteView` (onglet Fiscalité de `FinancesPage`).

Revue financial-logic-reviewer avant commit : a détecté qu'un bien
archivé en cours d'année civile disparaissait entièrement du calcul (même
bug déjà rencontré et corrigé une fois sur `getSynthese`, Module 7) —
corrigé avant commit (`biensActifsPourProrata` scopé aux seuls biens
actifs pour le prorata uniquement, tous les biens de la SCI inclus pour
leurs propres lignes), test de non-régression dédié ajouté. Voir
`docs/data-dictionary.md`, section `annexe1_saisie_manuelle`, pour le
détail.

### Carnet de contacts (module réalisé le 2026-09-13)

Écran transversal agrégeant locataires + garants (déjà gérés ailleurs,
lecture seule ici) et une nouvelle catégorie de contacts professionnels
(artisans, diagnostiqueurs, syndic, assureurs) qui n'existait pas encore
— périmètre volontairement réduit, aucune pièce jointe, aucun lien vers
un bien pour un contact pro. Voir `docs/data-dictionary.md`, section
`contact`, pour le détail complet, y compris :
- Le mapping de navigation par type (locataire -> deep-link existant,
  garant -> onglet Bail de l'appartement via son bail, contact pro ->
  fiche propre en édition).
- La correction de scoping organisationId trouvée pendant l'audit
  préalable : `LocatairesService.findAll()`/`GarantsService.findAll()`
  ne filtraient aucune organisation jusqu'ici — corrigée à la racine
  (colonne directe, résolue à la création, jamais déduite par jointure)
  plutôt que contournée dans l'agrégation, avec un backfill dédié
  (`scripts/backfill-organisation-locataires-garants.ts`).
- `update()` ajouté au module Contacts au-delà du périmètre backend
  initialement proposé (create/findAll/archive), pour rester cohérent
  avec l'exigence frontend d'éditer la fiche d'un contact pro.

Nouvelle entrée de sidebar "Carnet de contacts" — la contrainte des 6
entrées avait déjà été levée le 2026-09-05 (voir `nav-items.ts`).

### Calendrier d'interventions / Candidats (module réalisé le 2026-09-15)

Anciennement envisagé ci-dessus sous le nom "Intervention" — réalisé sous
la forme d'un calendrier d'événements (intervention artisan, visite
candidat, état des lieux, autre) **sans aucun volet financier** (pas de
devis, pas de facture, pas de suivi de rentabilité, conforme à l'objectif
initial), plus une synchronisation à sens unique (app → téléphone) via un
flux iCalendar (ICS) par abonnement. **Distinct du Module Travaux** du
cahier des charges initial (`docs/app-spec.md`, Module 9 —
devis/factures/rentabilité, "Hors backlog MVP"), qui reste hors backlog,
non priorisé. Voir `docs/data-dictionary.md`, section "candidat,
evenement_calendrier, calendrier_abonnement", pour le détail complet, y
compris :
- Décisions actées avant tout code : pas de CalDAV, pas d'API Google/Apple
  Calendar, pas de synchronisation retour — le jeton d'abonnement ICS,
  long et aléatoire, est la seule barrière de sécurité du flux public
  (`GET /calendrier/ics/:jeton`, `@Public()`, 404 générique sur jeton
  invalide ou inexistant).
- **`candidat` devient son propre module de navigation** (sidebar
  "Candidats"), décision révisée en cours de conception (le prompt initial
  le rattachait au Calendrier) — anticipation, à l'époque, d'un futur
  portail externe de dépôt de dossier qui aurait eu besoin d'une base
  candidat déjà solide. Ce portail a depuis été écarté (voir "Portail
  externe" ci-dessous, décision du 2026-09-16) ; la séparation candidat/
  calendrier reste pertinente indépendamment de ce motif d'origine — le
  Calendrier référence un candidat sans posséder son cycle de vie.
- `calculerTauxEffort` (packages/core) : purement informatif, aucun seuil
  "acceptable" codé en dur.
- Générateur ICS (`genererIcs`, packages/core) fait main, RFC 5545, avec
  un piège découvert en cours de route : `Buffer.byteLength` (mesure
  UTF-8) compile mais viole la convention `packages/core` (aucune
  dépendance Node/navigateur) et casse le build `apps/desktop` — remplacé
  par un calcul arithmétique pur sur le code point.
- État des lieux : pas de date de rendez-vous stockée aujourd'hui,
  décision actée (question posée à l'utilisateur) de garder une saisie
  manuelle indépendante dans le Calendrier pour la v1.

Nouvelles entrées de sidebar "Candidats" et "Calendrier".

**Extension 2026-09-15, suite au retour de Jimmy après test manuel** :
checklist documentaire du candidat (et de son garant) + conversion en
locataire, vue grille mensuelle du Calendrier en complément de la vue
liste, clic sur un jour de la grille mensuelle pour créer un événement
avec la date pré-remplie. Voir `docs/data-dictionary.md`, sections
"Extension checklist candidat + conversion" et "Vue grille mensuelle",
pour le détail complet — notamment `documents.candidat_role` (distingue
les documents du candidat de ceux de son garant, le garant n'étant pas
une entité réelle à ce stade), le choix de ne pas compter les fiches de
paie (présence simple, catégories non bloquantes), la conversion qui ne
génère jamais de bail et copie nom/prénom directement sans ressaisie, et
le rattachement des documents du candidat au nouveau locataire.

### Suivi sinistre et assurance (module réalisé le 2026-09-16)

Objectif central : **pas un simple journal de sinistres**, mais la
détection automatique de la stagnation d'un dossier pour générer une tâche
de relance vers l'assureur — même mécanique qu'`entretien_equipement`
(Module 6), généralisée à un domaine différent. Voir
`docs/data-dictionary.md`, section "sinistre", pour le détail complet, y
compris :

- **Audit préalable en 4 points, avant tout code** (extensibilité de
  `ParametresAlertesView`, capacité d'`AlertesJobService` à porter une
  condition basée sur une durée écoulée, 5e lien polymorphe sur
  `evenement_calendrier`, nouvelle valeur sur `documentEntiteType`) : les
  quatre mécanismes existants ont pu être étendus par simple répétition
  d'un pattern déjà établi, aucune nouvelle infrastructure nécessaire.
- **Trou de conception identifié et résolu avant d'écrire le schéma** : la
  spécification initiale ne prévoyait aucune référence vers un
  interlocuteur, alors que l'objectif est une relance *vers l'assureur* —
  ajout explicite de `sinistre.contactAssureurId` (FK nullable vers
  `contact`, rôle `assureur` déjà existant), avec dégradation explicite
  (`notificationIndisponible`) plutôt qu'un blocage si absent.
- Délai de stagnation **fixe et identique quel que soit le statut** du
  sinistre, configurable via Paramètres (défaut 15 jours) — décision actée
  avec Jimmy, pas de seuil différencié par statut.
- **Deux non-objectifs explicites, tranchés avant tout code** : jamais de
  lien automatique vers Charges et fiscalité (le traitement fiscal d'une
  indemnisation est incertain, ne doit jamais être deviné) ; aucune
  messagerie réelle nouvelle, la relance passe par le mécanisme Gmail déjà
  en place (Module Tâches, Étape 3).
- Résolution de la notification de relance **séparée** du mécanisme
  tenant-centric existant (bail → titulaire → locataire) : le destinataire
  est un contact, jamais un locataire — chemin parallèle dédié dans
  `TachesJobService`/`TachesService`, pas une extension forcée de
  l'existant.

Nouvelle entrée de sidebar "Sinistres" (icône `ShieldAlert`).

### Messagerie (module réalisé le 2026-09-16)

Décision initiale (2026-08-24, point 3 ci-dessus) explicitement révisée
après recherche sur le coût réel de l'API Gmail OAuth restreinte pour ce
cas d'usage — voir le point 3 révisé ci-dessus et `docs/data-dictionary.md`,
section "Messagerie", pour le détail complet, y compris :

- **Boîte mail dédiée** (Gmail séparé du compte personnel), authentifiée
  par un mot de passe d'application, jamais par OAuth — synchronisée en
  lecture par IMAP (`imapflow`, avancée par UID strictement croissant,
  jamais par fenêtre de dates) et envoyée par SMTP (`nodemailer`).
- **Unification des envois automatiques de Tâches** (quittances, relances,
  révisions de loyer) vers cette boîte dédiée : `TachesService` dépend
  désormais de `SmtpEnvoiService`, plus de `GoogleOAuthService`.
  `GoogleOAuthService`/`connexion_gmail` restent en place mais
  **désactivés depuis le 2026-09-22** (dormants avant cette date, jamais
  retirés du graphe de modules jusque-là) : `GoogleOAuthModule` retiré
  des imports d'`AppModule` (routes `/gmail/*` jamais enregistrées,
  callback `@Public()` inclus), bouton `ConnexionGmailView` démonté de
  l'écran Paramètres — code, schéma et variables d'environnement Google
  intacts. Suppression définitive laissée à une décision future
  distincte, pas avant.
- **Classification automatique par correspondance exacte d'adresse email**
  (contact/locataire/candidat) — jamais un choix arbitraire en cas
  d'ambiguïté (plusieurs entités sur la même adresse) ou d'absence de
  correspondance : le message reste "non classé".
- **Pièces jointes reçues** capturées et stockées (Object Storage,
  chiffrées, via `DocumentStorageService` — extrait en `StorageModule`
  partagé à cette occasion) avec un visualiseur intégré, mais **pas de
  classement automatique** dans le système `documents` polymorphe : action
  manuelle "Classer dans Documents", disponible seulement pour les
  messages classifiés locataire/candidat (aucun type d'entité `documents`
  correspondant à `contact` à ce stade).
- Chaque envoi et chaque réception est journalisé symétriquement dans
  `message_communication` (`direction` envoyé/reçu), donnant un fil unifié
  par correspondant ou par entité classifiée dans l'écran desktop.

Nouvelle entrée de sidebar "Messagerie" (icône `Mail`).

### Génération PDF signé + archivage des documents générés (futur module)

Constat (2026-09-05) : les trois générateurs de documents existants (bail,
état des lieux, quittance — `BailDocumentDocxService`,
`EtatDesLieuxDocumentDocxService`, `QuittanceDocumentDocxService`)
streament tous un `.docx` à la demande, jamais persisté — décision actée
dès l'Étape 4 (retrait de `pdfmake`, docs/backlog.md) et restée cohérente
entre les trois. Deux besoins identifiés pour une itération future,
distincts l'un de l'autre :

1. **Conversion docx→PDF réelle**, préalable nécessaire à toute signature
   électronique. Nécessite une brique de conversion (LibreOffice headless
   ou équivalent) — hors périmètre du module Tâches, et plus largement de
   tout module actuel : aucune dépendance de ce type dans le projet
   aujourd'hui.
2. **Archivage des documents générés** : chaque quittance/bail/état des
   lieux effectivement envoyé devrait pouvoir être retrouvé plus tard.
   Piste à explorer plutôt qu'à trancher maintenant : une ligne
   `documents` avec le fichier en Object Storage, à la manière des
   documents uploadés manuellement — et rattacher cet archivage au module
   Documents plutôt qu'au module qui génère le document (Tâches pour la
   quittance, Bail pour le contrat) pour centraliser tous les documents
   de l'application au même endroit. Cohérent avec le rôle transversal
   que Documents joue déjà (lien polymorphe `entite_type`/`entite_id`
   couvrant déjà bien/appartement/bail/locataire/garant).

Aucune des deux pistes n'est urgente ni bloquante — les trois générateurs
fonctionnent tels quels pour l'usage actuel (téléchargement à la demande).
Ce module mérite sa propre phase de conception avant d'être développé,
même principe que les autres modules futurs ci-dessus.

## Modules futurs — feuille de route (2026-08-24)

Ordre de priorité convenu avec l'utilisateur :

1. **Tâches** — relances automatiques : impayés, entretien équipement,
   documents expirés (assurance/diagnostics), génération/envoi de
   quittances mensuelles, révision de loyer (lié à `indices_irl`). Doit
   s'articuler avec `alertes` existant sans dupliquer la notion de "chose
   à faire" — `alertes` détecte une condition, Tâches organise l'action
   qui en découle (assignation, échéance, statut fait/à faire).

   **Étape 1 terminée (2026-08-28)** : socle (table `tache`, cycle de vie
   `a_faire`/`en_cours`/`fait`/`annulee`, distinct de celui d'`alertes`) +
   dérivation automatique depuis les 3 types d'alerte en périmètre
   (`impaye`, `entretien_equipement`, `document_expire`) via
   `TachesJobService` (cron quotidien 4h, après le job Alertes à 1h).
   `bail_fin_proche` et `document_expire_proche` sont explicitement exclus
   de la génération à ce stade (voir docs/data-dictionary.md, section
   tache, pour le détail des exclusions et de la résolution
   bail/appartement/bien par type d'alerte). Backend (`TachesModule` :
   findAll/findById/marquerFait/marquerAnnulee, pas de `create()` manuel),
   Sync Stream PowerSync, écran desktop minimal (liste + actions, monté sur
   le Tableau de bord à côté d'Alertes).

   **Étapes 2 à 5 terminées (2026-08-29 → 2026-08-31)** : `modele_courrier`
   (infrastructure de modèle de message + substitution de variables),
   révision de loyer (`revision_loyer`, `IndicesIrlService`,
   `TachesService.appliquerRevision`), résolution de titulaire/notification
   pour les 3 types d'alerte, quittance mensuelle (génération `.docx` à la
   volée, `QuittanceDocumentDocxService`). Voir docs/data-dictionary.md,
   sections correspondantes, pour le détail de chaque étape.

   **Étape 3 (Gmail OAuth2) terminée (2026-09-01)** — dernière brique du
   module à l'époque : `TachesService.envoyerNotification` envoyait
   réellement l'email (compte Gmail de l'utilisateur, jamais un compte
   technique partagé) et clôturait la tâche, jamais l'inverse. `locataireId`
   — non peuplé automatiquement jusqu'ici pour 4 des 5 types de tâche
   (seule la quittance mensuelle le renseignait) — a été résolu et persisté
   pour les 5 types, corrigeant un trou bloquant découvert en préparant
   cette étape (ce point reste acquis). `emailCompte` était censé être
   résolu par décodage de l'`id_token` OpenID Connect (scopes `openid`/
   `email` ajoutés côté code) plutôt que par `users.getProfile`, jugé
   probablement bloqué avec le seul scope `gmail.send` — mais l'ajout de
   ces scopes côté Google Cloud Console a été abandonné le 2026-09-16
   (exigence de vidéo de démonstration bloquante, voir Dette technique
   ci-dessus et docs/data-dictionary.md section Gmail) : retour à
   `gmail.send` seul, aucune action Console restante. Cette étape 3 est de
   toute façon devenue dormante peu après : l'envoi des notifications passe
   depuis par la boîte mail dédiée (voir "Messagerie" plus haut), pas par
   ce flux OAuth Gmail personnel.

   **Étape 4 (2026-09-05) : page dédiée dans la sidebar.** Jimmy a levé
   explicitement la limite de 6 entrées de la sidebar (docs/app-spec.md,
   section 3bis, historique conservé là-bas) après avoir constaté sur une
   capture réelle que l'espace visuel disponible ne justifiait plus cette
   contrainte. Tâches devient une 7e entrée avec sa propre page (même
   pattern que Documents — liste plate, pas d'onglets). `TachesListView`
   (filtre statut + toutes les actions, y compris "Envoyer") déplacée du
   tableau de bord vers cette page ; remplacée sur le tableau de bord par
   `TachesSyntheseView` (compteur de tâches actives + aperçu des 5
   prochaines échéances, lecture seule, sur le modèle de taille de
   `CartesSyntheseView`).

   **Piste explorée puis écartée, conservée pour référence** : avant la
   levée de la limite, un audit avait été mené pour absorber Tâches (et,
   plus tard, Charges/fiscalité et Messagerie) par regroupement en
   catégories à onglets au niveau sidebar, sur le modèle de `BailTabs.tsx`
   (`AppartementDetailView.tsx`). Constat de l'audit, toujours valable si
   le besoin ressurgit un jour : `BailTabs.tsx` n'est pas un composant
   d'onglets réutilisable — seulement deux composants de contenu
   (`BailActuelTab`, `HistoriqueBauxTab`) insérés dans une barre d'onglets
   codée à la main dans `AppartementDetailView.tsx` ; le même motif est
   déjà dupliqué indépendamment dans `FinancesPage.tsx` (2 onglets).
   Aucun composant `<TabBar>` partagé n'existe. Sans objet dans l'immédiat
   (plus besoin de fusionner Documents ou Locataires sous des onglets),
   mais si un vrai besoin d'onglets au niveau sidebar réapparaît, extraire
   ce `<TabBar>` avant d'écrire un 3e copier-coller du motif.

   **Module Tâches clos (2026-09-05)** — chaîne complète vérifiée en
   conditions réelles par Jimmy, pas seulement en tests automatisés :
   génération du document de quittance, envoi réel via Gmail, réception
   confirmée en boîte de réception. Alerte → tâche → résolution →
   génération → envoi → clôture, de bout en bout, sur les 5 étapes
   (socle + alertes, modèles de courrier, Gmail OAuth2, quittance
   mensuelle, révision de loyer) et l'extension notification (impayé,
   entretien équipement, document expiré).

2. **Charges et fiscalité** — sync ou import de relevés bancaires,
   catégorisation automatique ou rapprochement manuel des dépenses, pièce
   jointe par dépense, objectif : gérer la fiscalité des sociétés (SCI à
   l'IR/IS). Vise une sortie concrète (déclaration fiscale type 2072 ou
   équivalent), pas seulement un tableau de bord de suivi.

   **Étapes 1 (socle dépenses, 2026-09-06), 2 (catégorisation par
   mots-clés, 2026-09-11), 3 (restructuration de Finances, 2026-09-15) et
   4 (calcul de l'Annexe 1, 2072-S-A1-SD, 2026-09-12) réalisées** — voir
   section "Suivi des charges et fiscalité" ci-dessus pour le détail.
   Étape 4 volontairement réduite au cadre VII de l'Annexe 1 seul (pas de
   PDF généré, recopie manuelle dans la téléprocédure) ; le formulaire
   principal et l'Annexe 2 (associés) restent non traités.

3. **Messagerie** — décision initiale (ci-dessus, 2026-08-24) : messagerie
   interne à l'application, pas de synchronisation boîte mail externe,
   jugée alors disproportionnée. **Décision explicitement révisée le
   2026-09-16**, après recherche sur le coût réel de l'API Gmail OAuth
   pour ce cas d'usage (scope `gmail.readonly` classé "restreint" par
   Google, audit de sécurité CASA payant et annuel, 500-4500 $/an,
   disproportionné) : implémentée finalement comme une **boîte mail
   dédiée** (Gmail séparé du compte personnel), synchronisée en lecture
   par IMAP et envoyée par SMTP via un mot de passe d'application — pas
   une simple omission de la décision initiale, une inversion actée en
   connaissance de cause. Messages horodatés liés à locataire/candidat/
   contact par classification automatique sur l'adresse email. Point
   d'intégration avec Tâches réalisé : les envois automatiques
   (quittances, relances) passent désormais par cette boîte dédiée,
   plus par le compte Gmail OAuth personnel (`GoogleOAuthService`, laissé
   dormant). Voir `docs/data-dictionary.md`, section "Messagerie", pour
   le détail complet.

4. **Suivi sinistre et assurance** — anciennement envisagé comme
   "Intervention" (calendrier RDV/visites, voir ci-dessus), reformulé
   vers un cycle de vie sinistre : déclaration → expertise →
   indemnisation.

5. **Carnet de contacts** — vue transversale de tous les contacts :
   locataires/garants (déjà en base) mais aussi artisans, diagnostiqueurs,
   syndic de copropriété, assureurs — personnes physiques et entreprises.

6. **Modèles de courriers/lettres** — pas un module autonome, une brique
   technique transverse (système de templates réutilisables) à construire
   en même temps que Tâches et Messagerie, pas ajoutée après coup.

7. **Portail externe (locataires/candidats) — écarté, décision prise le
   2026-09-16.** D'abord noté "différé volontairement" le 2026-09-15, puis
   réévalué avec Jimmy sur le coût réel plutôt que laissé en attente
   indéfinie : authentification distincte pour des utilisateurs externes
   (non-gestionnaires), interface web dédiée (pas Electron), modèle de
   sécurité à concevoir spécifiquement (scoping strict par
   locataire/candidat, jamais d'accès croisé) — jugé trop lourd pour la
   valeur apportée. **Ne sera pas fait, du moins pas dans un avenir
   proche.** Ce n'est pas un report tacite : si le besoin resurgit, il
   faudra une nouvelle décision explicite, pas une reprise de ce ticket.
   Regroupait deux besoins de même nature technique, tous deux restés des
   outils internes pour Jimmy, sans accès externe : accès locataire à la
   Messagerie (point 3 ci-dessus, module réalisé le 2026-09-16) et dépôt
   de dossier en ligne par un candidat locataire (module
   Candidat/Calendrier).
