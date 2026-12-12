# Intégrations

Référence opérationnelle des services externes. Le raisonnement et la
comparaison des alternatives sont dans l'historique de conception ; ce
document consigne uniquement ce qui est nécessaire pour configurer et
déboguer chaque intégration au fil du développement.

## Scaleway — infrastructure

| | |
|---|---|
| Usage | Base PostgreSQL managée, Object Storage, hébergement backend |
| Région | Paris (fr-par) |
| Documentation | https://www.scaleway.com/en/docs/ |
| Variables d'environnement | `DATABASE_URL`, `OBJECT_STORAGE_ACCESS_KEY`, `OBJECT_STORAGE_SECRET_KEY`, `OBJECT_STORAGE_BUCKET_NAME` (nommage sans préfixe `SCW_`, réservé par la plateforme — voir docs/error-log.md, [2026-08-11]) |
| Version PostgreSQL | Production : PostgreSQL 17. Version majeure gérée par Scaleway, indiquée « Up to date » dans la console ; la version mineure n'y est pas affichée. Fin de support annoncée : 2029-11-08. CI, dev et test figés en `postgres:17.11` depuis le 2026-11-08 (commits `231ad53` pour la CI, `1b08a10` pour le dev et le test ; voir CLAUDE.md, section Commandes) |
| Réplication logique | `wal_level=logical` reste activé en production (décision de Jimmy du 2026-12-12) : inutile depuis le retrait de PowerSync, inoffensif sans slot de réplication, et nécessaire à une éventuelle reprise. Sur une nouvelle instance, il faut l'activer explicitement dans les paramètres avancés ; il n'est pas actif par défaut |
| Secrets | Stockés via Scaleway Secret Manager, jamais en `.env` versionné |

## Mobile web — hébergement

| | |
|---|---|
| Usage | `apps/mobile-web` — parcours de capture de l'état des lieux depuis un téléphone |
| Hébergement | Servi par le backend lui-même, sous `/mobile/` (sous-chemin, pas un conteneur Scaleway séparé) — décision et raisonnement complets dans docs/backlog.md, "Hébergement mobile-web" |
| Build | Intégré au `Dockerfile` du backend (`turbo prune backend mobile-web`, build des deux, `apps/mobile-web/dist` copié à côté de `main.js` sous `mobile-web-dist/`) |
| Accès | Verrou HTTP Basic devant `/mobile` uniquement, jamais l'API (`apps/backend/src/mobile-web/`) |
| Variables d'environnement | `MOBILE_WEB_BASIC_AUTH_ENABLED`/`_USER`/`_PASSWORD` (backend, voir `.env.example`) ; `MOBILE_WEB_BASE_PATH` (build mobile-web uniquement, lue sur `process.env` au build, jamais via un fichier `.env`) |
| Réversibilité | Chemin de migration vers un conteneur Serverless dédié documenté dans docs/backlog.md, "Hébergement mobile-web" — aucun changement de code mobile-web attendu, vérifié par un vrai build |

## PowerSync — retiré

**PowerSync retiré le 2026-12-12** (décisions de Jimmy, chantier « hors
connexion »). Briky a utilisé PowerSync Cloud d'août à décembre 2026 :
SDK Node dans le processus principal Electron, base SQLite locale
chiffrée par SQLite3MultipleCiphers (clé protégée par `safeStorage`),
32 Sync Streams. Aucun écran ne lisait la base locale : le desktop
lisait déjà tout par l'API REST. Retiré pour réduire la surface : copie
locale de données personnelles, rôle de réplication et IP ouvertes en
production, démarrage bloqué quand `safeStorage` manquait. Retrait du
code : commits `ccd7687` (desktop) et `5c6a121` (backend).

**Pour le reprendre** (par exemple pour une version commercialisée) :

- Dernier commit avec PowerSync en place : `c84f370`. Le code y est
  complet : `apps/desktop/src/main/powersync/` (client, worker, schéma
  local, clé de chiffrement — dont le contournement non officiel du
  chiffrement dans le worker, voir docs/backlog.md, « Chiffrement local
  de la base SQLite PowerSync »), `apps/backend/src/powersync/` (jeton
  `GET /powersync/token`, HS256 signé avec `jose`), dépendances
  `@powersync/node` et `better-sqlite3-multiple-ciphers`, réglages de
  build (`asarUnpack`, entrée `powersync-worker` d'electron-vite).
- Streams : `docs/archive/powersync-sync-streams.yaml` (figé au
  retrait ; le schéma Postgres a pu évoluer depuis, le schéma local et
  les streams sont à réaligner, ce n'est pas un simple revert).
- Côté base : `wal_level=logical` (laissé actif), publication
  `powersync` (liste des tables dans
  `apps/backend/scripts/powersync-publication.ts` au commit `c84f370`),
  rôle de réplication avec `SELECT` table par table et `REVOKE` sur
  `journal_audit` (docs/data-dictionary.md), IP de PowerSync Cloud
  région EU dans les IP autorisées de Scaleway (`79.125.70.43`,
  `18.200.209.88`, `18.234.18.91`, `18.233.128.219`, `34.202.251.156`,
  plus `2602:817::/44` en IPv6, liste relevée en 2026, à revérifier).
- Variables du backend : `POWERSYNC_JWT_SECRET`, `POWERSYNC_JWT_KID`,
  `POWERSYNC_URL`.
- Palier gratuit de PowerSync Cloud à l'époque : moins de 2 Go de
  données synchronisées par mois.

**Nettoyage de production fait par Jimmy le 2026-12-12** (19 h 36 à
20 h 01), après déploiement du backend `98b2e73` et installation du
desktop sans PowerSync :

- aucun slot de réplication ni connexion à supprimer (instance
  PowerSync « Development » déjà arrêtée depuis le 2026-11-22) ;
- publication `powersync` supprimée (`DROP PUBLICATION`) ;
- droits de `powersync_role` sur les tables et séquences révoqués ;
  l'`USAGE` sur le schéma `public` n'était pas révocable par
  `appli_immo_app` (accordé par `pg_database_owner`) ;
- rôle `powersync_role` supprimé par la console Scaleway. **Astuce pour
  une reprise ou un futur retrait** : la console refusait d'abord la
  suppression (409, objets dépendants : droits par défaut posés par
  `_rdb_superadmin`) ; passer la permission de l'utilisateur de
  « Custom » à « None » dans la console, puis le supprimer, a
  fonctionné ;
- IP autorisées : les 5 IP PowerSync retirées, ainsi qu'une ancienne IP
  personnelle ; il ne reste que l'IP d'administration de Jimmy ;
- variables `POWERSYNC_*` retirées du conteneur backend (redéployé) ;
- instance PowerSync Cloud détruite (« all sync bucket data will be
  deleted ») ; projet à supprimer ;
- `wal_level` laissé à `logical` ;
- contrôle final en lecture seule : aucune publication, aucun slot,
  aucun rôle, aucun droit, aucune session PowerSync.

Script `apps/backend/scripts/powersync-publication.ts` supprimé ensuite
(il reste lisible au commit `c84f370`).

## API Claude (Anthropic) — IA

| | |
|---|---|
| Usage | Module IA (post-MVP) — lecture de documents, rédaction, analyse |
| SDK | SDK TypeScript officiel Anthropic |
| Règle absolue | Appelé exclusivement depuis apps/backend, jamais depuis apps/desktop |
| Variables d'environnement | `ANTHROPIC_API_KEY` (backend uniquement, jamais exposée au client) |
| Point de vigilance | Vérifier les conditions contractuelles applicables au traitement de données personnelles avant mise en production de ce module (voir docs/app-spec.md, Phase 8 sécurité) |

## Gmail API — emails (post-MVP)

| | |
|---|---|
| Usage | Envoi de quittances et relances, module post-MVP |
| Authentification | OAuth2, compte Gmail de l'utilisateur (pas un service transactionnel tiers) |
| Documentation | https://developers.google.com/gmail/api |
| Point de vigilance | Gestion du rafraîchissement de jeton à prévoir dès la conception du module — historiquement une source de bugs silencieux |

---

## Journal des incidents d'intégration

(À compléter au fil du développement — un incident lié à une intégration
externe spécifiquement, distinct du journal d'erreur général.)

| Date | Service | Symptôme | Résolution |
|---|---|---|---|
| — | — | — | — |
