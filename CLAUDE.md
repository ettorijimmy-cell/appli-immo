# CLAUDE.md

Ce fichier donne à Claude Code le contexte nécessaire pour travailler sur ce projet.
Il est volontairement synthétique — le détail complet est dans /docs.

## Vue d'ensemble

Logiciel desktop de gestion locative (SCI, immeubles, appartements, locataires,
baux, paiements, documents). Usage personnel actuel (~20 logements, plusieurs
SCI), conçu dès le départ pour une évolution SaaS future (particuliers et
syndics). Le desktop travaille en ligne, directement contre le backend
(la synchronisation PowerSync a été retirée le 2026-12-12). Hors
connexion : seule la saisie de l'état des lieux sur le téléphone est
prévue (brouillon local, chantier en cours, docs/backlog.md).

- Spécification complète : docs/app-spec.md
- Modèle de données détaillé : docs/data-dictionary.md
- Identité produit : docs/brand-brief.md
- Configuration des services externes : docs/integrations.md

## Stack technique

- Desktop : Electron + React + TypeScript + Tailwind CSS + shadcn/ui
- Backend : NestJS (Node.js/TypeScript), organisé en monolithe modulaire
- Base locale : aucune. Le desktop lit et écrit tout par l'API REST du
  backend. PowerSync (SQLite locale chiffrée) a été retiré le 2026-12-12,
  aucun écran ne s'en servait ; reprise possible : docs/integrations.md,
  « PowerSync — retiré »
- Base cloud : PostgreSQL managé (Scaleway, région Paris) — source de vérité
- ORM : Drizzle — utilisé UNIQUEMENT côté Postgres/backend
- Stockage documents : Scaleway Object Storage (S3-compatible), chiffré
- IA : SDK TypeScript Anthropic, appelé UNIQUEMENT depuis apps/backend
- Emails : Gmail API (OAuth2, compte de l'utilisateur)
- Monorepo : pnpm workspaces + Turborepo
- Tests : Vitest partout (pas de Jest, même pour NestJS — un seul runner)
- Transform Vitest côté apps/backend : unplugin-swc (pas esbuild) — esbuild
  n'émet pas `emitDecoratorMetadata`, requis par l'injection de dépendances
  NestJS (voir docs/error-log.md, [2026-07-24] Injection de dépendances
  NestJS cassée sous Vitest)

## Structure du monorepo

```
apps/desktop     → application Electron (interface utilisateur)
apps/backend     → API NestJS (cloud)
packages/core    → logique métier partagée (calculs, règles de gestion)
                   TypeScript pur, sans dépendance Node ni navigateur —
                   consommé aussi bien par apps/backend que apps/desktop
                   (confirmé Module 5 : premier import direct côté renderer,
                   apps/desktop/src/renderer/src/finances/RapprochementCsvView.tsx)
packages/db      → schéma Drizzle + migrations (Postgres uniquement)
packages/ui      → composants React partagés
```

## Conventions

- TypeScript strict partout. Pas de `any` sans commentaire justifiant pourquoi.
- Tables métier : UUID v7 (jamais d'auto-incrément), colonnes
  `created_at / updated_at / updated_by / version` obligatoires.
- Jamais de DELETE sur une table métier. Toujours `statut` + `archived_at`.
  Voir docs/data-dictionary.md pour les valeurs de statut valides par table.
- La logique métier (calculs financiers, révision de loyer, règles de gestion)
  vit exclusivement dans packages/core — jamais dupliquée dans apps/desktop
  ou apps/backend. Importable directement depuis les deux (apps/desktop en
  dépend réellement depuis le Module 5).
- Toute modification du schéma doit être répercutée dans
  docs/data-dictionary.md dans le même commit.
- Commits au format conventionnel : feat:, fix:, refactor:, docs:, test:

## Commandes

```
pnpm install         installer les dépendances
docker compose up -d  démarrer le Postgres de dev local (persistant, port 5433)
pnpm dev              lancer backend + desktop en parallèle
pnpm seed:user        créer/mettre à jour son utilisateur de connexion (email + mot de passe)
pnpm test             exécuter les tests (Vitest) sur tous les packages
pnpm --filter mobile-web test:e2e  tests navigateur réel mobile-web (Playwright, aussi lancés en CI)
pnpm lint             linter tout le monorepo
pnpm build            build de production
pnpm backup:local     pg_dump du Postgres de dev vers backups/ (horodaté, ignoré par git)
pnpm test:integration:clean  suite d'intégration backend sur un Postgres jetable (port 5434, recréé à chaque lancement)
pnpm test:e2e:desktop:clean  tests d'interface du desktop (Playwright, renderer seul, backend réel, Postgres jetable 5434 base *_e2e)
pnpm test:e2e:desktop:electron:clean  essai Electron (vraie application, userData de test ; local Windows seulement, hors CI)
bash scripts/essai-mobile-tunnel.sh  essai réel du téléphone en https (base de dev, tunnel Cloudflare temporaire, Git Bash ; docs/backlog.md)
```

`pnpm test:e2e:desktop:clean` (`scripts/test-e2e-desktop-clean.mjs`,
`apps/desktop/e2e/`) sert le renderer par Vite dans Chromium, contre le
backend réel compilé et un Postgres jetable (`docker-compose.e2e.yml`,
détruit avant et après). Electron n'est jamais lancé (`window.api` est
simulé), donc `%APPDATA%\Briky` n'est jamais ouvert. Le lanceur et
`playwright.config.ts` refusent toute base autre que localhost:5434, base
`*_e2e` (`apps/desktop/e2e/cible-e2e.mjs`). Le compte de test a un mot de
passe aléatoire à chaque lancement, jamais écrit ni affiché. À lancer seul,
jamais en même temps que `test:integration:clean` : même port 5434. Le
lanceur refuse aussi de démarrer de 00:55 à 01:10, de 02:55 à 03:10 et
de 03:55 à 04:10 (heure locale du poste, UTC en CI) : les jobs @Cron de
1 h (échéances), 3 h (IRL) et 4 h (tâches, bilans de régularisation) du
backend, actifs dans le backend de test, modifieraient les données des
tests (`apps/desktop/e2e/garde-fou-horaire-e2e.mjs`).

Les arguments du lanceur passent tels quels à Playwright, sans shell :
`pnpm test:e2e:desktop:clean --grep "Remise des clés"` ne lance que les
tests visés. Les données de test sont créées par l'écran ou l'API ;
`apps/desktop/e2e/base-e2e.ts` écrit directement dans la base jetable,
**seulement** pour un état inatteignable autrement (préavis incohérent,
valeur de l'IRL). Parcours couverts et limites connues : docs/backlog.md,
« Tests d'interface du desktop ».

`pnpm test:e2e:desktop:electron:clean` lance la vraie application Electron
(build dédié `apps/desktop/build-e2e-electron`, jamais `out/`), avec les
mêmes garde-fous. Electron y reçoit `BRIKY_E2E_USER_DATA_DIR`, un dossier
vide `briky-e2e-…` sous le temp du système : `userData` et `temp` y sont
redirigés (`src/main/dossier-test.ts`, démarrage refusé au moindre doute,
toujours refusé dans un build packagé). `%APPDATA%\Briky` n'est jamais
ouvert ; le test vérifie qu'il est intact. Le lanceur supprime ce seul
dossier à la fin. Fermer le vrai Briky avant l'essai. Local Windows
seulement, hors CI. Détail et limites : docs/backlog.md, « Essai
Electron ».

**Règle de travail** : un test manuel à l'écran n'est demandé que si
aucun test d'interface automatique ne couvre le changement. Chaque
rapport de travail indique « couvert par l'e2e : oui/non ».

Hachage des mots de passe : argon2 **0.45.2** depuis `1abb8cc` (0.45.1
écrivait les paramètres de l'empreinte dans le mauvais ordre). Les
empreintes écrites avant restent acceptées et ne sont pas réécrites
(docs/error-log.md, [2026-12-03] argon2 0.45.1).

Le Postgres de dev (`docker-compose.yml`) tourne sur le port 5433, pas 5432,
pour ne jamais entrer en conflit avec un autre Postgres déjà présent sur la
machine. La chaîne de connexion de repli (`DEFAULT_DEV_DATABASE_URL`,
packages/db/src/client.ts) pointe dessus — aucune variable d'environnement
à définir pour un usage local.

Version de Postgres : `postgres:17.11` en dev (port 5433, volume
`appli_immo_pg17_data`), en test (port 5434, `docker-compose.test.yml`)
et en CI (`.github/workflows/ci.yml`), alignée sur la production
(PostgreSQL 17, voir docs/integrations.md). L'image est volontairement
figée sur une version mineure : un tag flottant dérive sans prévenir (en
`postgres:16`, le poste tournait en 16.14 et la CI en 16.15). Une montée
de mineure se fait dans un commit dédié, sur les trois fichiers à la fois.
Un changement de version majeure exige un nouveau volume de dev et un
dump/restauration de la base (bascule 16 → 17 du 2026-11-08).
Procédure : docs/procedure-montee-version-postgres-dev.md.

`pnpm test:integration:clean` (`scripts/test-integration-clean.mjs`) lance
la suite d'intégration backend contre un second Postgres, entièrement
jetable (`docker-compose.test.yml`, port 5434), jamais contre la base de
dev — utile avant un commit pour vérifier qu'un test ne dépend pas
silencieusement de données déjà présentes en base de dev (voir
docs/backlog.md, Dette technique, tests `sinistre_stagnation` instables).
Le conteneur est détruit (`down -v`) avant ET après chaque lancement, même
si les tests échouent — toujours reparti d'une base vide. N'affecte jamais
le Postgres de dev (port 5433) : ports et bases de données distincts.

## Règles importantes — à ne jamais enfreindre

- Ne jamais appeler l'API Claude ou l'API Gmail directement depuis
  apps/desktop. Toujours passer par apps/backend (voir docs/app-spec.md,
  section Sécurité).
- Ne jamais déchiffrer un champ chiffré applicativement (IBAN, BIC, pièce
  d'identité...) côté apps/desktop. Seul apps/backend détient la clé
  (Secret Manager) et peut déchiffrer. L'affichage en clair passe
  toujours par un endpoint backend authentifié dédié (ex.
  `GET /scis/:id/comptes-bancaires`), jamais par une copie locale des
  données. Même principe que la règle Claude/Gmail ci-dessus.
- Ne jamais stocker de secret (clé API, clé de chiffrement, mot de passe) en
  clair dans le code ou dans un fichier de config versionné.
- Avant de corriger un bug, vérifier s'il est déjà documenté dans
  docs/error-log.md.
- En cas d'ambiguïté sur une règle métier (calcul de charges, révision de
  loyer, régularisation) : demander plutôt que supposer. Ce sont des règles
  à valeur légale, pas des détails d'implémentation.
- Aucune fonctionnalité ne doit permettre la suppression définitive de
  données locataires, baux ou documents.
- Tout `DELETE` de nettoyage de données de test (scripts, vérifications
  manuelles, fixtures jetables) doit être scopé exclusivement sur des IDs
  exacts capturés au moment de la création — jamais sur un nom, un
  attribut, ou toute clause susceptible de matcher une donnée réelle.
  Jamais exécuté comme bloc transactionnel unique sans relecture préalable
  de la clause `WHERE` de chaque instruction. Voir docs/error-log.md,
  [2026-08-27] pour l'incident qui a motivé cette règle : une clause
  `OR nom = '...' AND prenom = '...'` a failli supprimer un locataire réel,
  bloquée uniquement par une contrainte de clé étrangère côté base — pas
  par une vérification faite avant exécution.
