# Spécification de l'application

Document de référence unique, synthétisant les décisions validées au fil du
projet. En cas de doute sur une décision, ce document fait foi ; les détails
complets restent consultables dans l'historique de conception.

## 1. Contexte et objectif

Logiciel desktop de gestion locative pour un patrimoine d'environ 20
logements répartis dans plusieurs SCI. Conçu pour un usage personnel
immédiat, mais architecturé dès le départ pour une évolution possible vers
un produit SaaS commercialisable, destiné à des particuliers multi-lots et à
des syndics.

Contraintes fondatrices :
- Fonctionnement hors ligne garanti (pas un besoin terrain, une garantie de
  continuité en cas de panne)
- Synchronisation cloud automatique
- Windows en priorité, autres OS envisageables plus tard
- Développement solo, assisté par Claude Code
- Budget MVP cible : 25 à 35 €/mois

## 2. Organisation des données

Hiérarchie : SCI → Immeuble → Appartement → Locataire → Historique.
Une SCI est rattachée à une Organisation (particulier ou syndic) via une
table de liaison, pour ne jamais supposer un seul propriétaire par bien.

Principe non négociable : aucune suppression définitive. Toute donnée
"supprimée" passe par un statut d'archivage (`statut = archive`,
`archived_at` renseigné). Le détail des tables est dans
docs/data-dictionary.md.

## 3. Architecture technique

**Pattern retenu (depuis le 2026-12-12) : client en ligne, API REST.**

- Poste de travail (Windows, Electron) : aucune base locale, tout passe
  par l'API REST du backend
- Backend cloud (NestJS, monolithe modulaire) : PostgreSQL managé
  (Scaleway), seule source de vérité
- Documents stockés sur Scaleway Object Storage, chiffrés
- Toute la logique métier vit dans un package partagé (packages/core),
  utilisé identiquement en local et côté cloud — pas de duplication de
  règles

Le détail du raisonnement (comparatif Electron/Tauri, choix de PowerSync,
choix de Scaleway) reste disponible dans l'historique de conception du
projet si besoin de le retracer.

**PowerSync retiré (2026-12-12).** Le pattern initial était local-first :
base SQLite chiffrée sur le poste, synchronisée par PowerSync avec
Postgres. La synchronisation a fonctionné (32 streams), mais aucun
écran n'a jamais lu la base locale : tout passait déjà par l'API REST.
Retirée pour réduire la surface (copie locale de données personnelles,
rôle de réplication en production, démarrage bloqué si `safeStorage`
manquait). Le hors-ligne se limite désormais au brouillon local de
l'état des lieux sur le téléphone (décisions de Jimmy du 2026-12-12,
docs/backlog.md). Reprise : docs/integrations.md, « PowerSync —
retiré ».

**Accès mobile (module État des lieux, 2026-08-03) : page web légère,
API REST directe sur `apps/backend`, pas de SDK PowerSync web.**
(Historique : raisonnement tenu quand PowerSync était encore en place ;
le brouillon local décidé le 2026-12-12 le complète sans PowerSync.) Le
besoin d'une saisie sur téléphone pendant la visite d'un logement a
posé la question d'étendre l'architecture locale-first au mobile.
Deux options existaient : (A) une page web mobile simple, sans base
locale, appelant directement l'API backend ; (B) intégrer le SDK web
de PowerSync (existe réellement — SQLite compilé en WASM, stockage
IndexedDB/OPFS, support PWA), pour offrir le même hors-ligne complet
qu'Electron.

Option A retenue. Raison : cohérente avec la décision initiale déjà
actée pour ce projet — `docs/integrations.md` documente explicitement
que le SDK PowerSync utilisé est "le SDK Node.js (processus principal
Electron) — pas le SDK web, pas le SDK Tauri", un choix déjà tranché en
comparant Electron et Tauri au début du projet. Engager une intégration
PowerSync jamais éprouvée ici (le SDK web est un client distinct du
SDK Node déjà en place, pas une simple option de configuration) pour un
module secondaire irait à l'encontre de cette prudence délibérée,
alors qu'une alternative plus simple couvre le vrai risque identifié
(une coupure réseau pendant la visite) : chaque pièce se soumet
indépendamment à la validation ("Suivant"), avec blocage explicite et
message clair en cas d'échec réseau — le problème est visible et
actionnable sur place, sans file d'attente de synchronisation à
construire ni colonne de statut à ajouter au schéma.

## 3bis. Navigation

Sidebar, dans cet ordre (mis à jour le 2026-10-05, Module Régularisation
des charges, Sous-commit F) :
`Tableau de bord` · `Patrimoine` (SCI/Immeubles/Appartements réunis) ·
`Locataires` · `Candidats` · `Finances` · `Charges` · `Documents` ·
`Carnet de contacts` · `Calendrier` · `Tâches` · `Messagerie` ·
`Sinistres` · `Paramètres`.

**Limite de 6 entrées levée explicitement par Jimmy (2026-09-05)**, après
consultation d'une capture réelle de l'application : la sidebar a
largement la place visuelle jusqu'au bouton "Se déconnecter" en bas, la
limite fixée en Phase 6 anticipait une contrainte d'espace qui ne s'est
pas vérifiée à l'usage. Ce n'est pas un oubli si un lecteur futur trouve
plus de 6 entrées ci-dessus — la règle a été retirée en connaissance de
cause, pas contournée. **Aucun nouveau plafond numérique n'a été fixé à
la place** : à juger au cas par cas si la sidebar devient visuellement
surchargée. Le principe de sobriété reste valide en esprit (pas d'ajout
pour la démonstration de fonctionnalités), simplement plus borné par un
chiffre fixe — voir aussi docs/brand-brief.md.

Historique : de la Phase 6 jusqu'au 2026-09-05, la règle était "ajouter
une 7e entrée nécessite d'en fusionner deux" (6 entrées maximum, sans
exception). Un audit de regroupement par onglets (sur le modèle de
`BailTabs.tsx`) avait été mené pour absorber Tâches sous cette contrainte
avant qu'elle ne soit levée — conservé pour référence dans
docs/backlog.md si un besoin de regroupement par onglets au niveau
sidebar réapparaît un jour (ce n'est plus nécessaire dans l'immédiat).

Navigation secondaire : palette de commandes (Ctrl+K), développée en
dernier (Module 8) — voir docs/backlog.md.

## 4. Modules du MVP (3 mois)

Périmètre fonctionnel du MVP :
- Gestion des SCI (informations, régime fiscal IS/IR, comptes bancaires)
- Gestion des immeubles, appartements, équipements
- Gestion des locataires, garants, baux (avec colocation)
- Documents : stockage et catégorisation (sans checklist automatique avancée)
- Finances : paiements, impayés, import CSV pour rapprochement bancaire
  semi-automatique
- Moteur de détection d'échéances (alertes) : fin de bail, document expiré,
  entretien équipement, impayé — affichées au tableau de bord, sans envoi
  automatique
- Tableau de bord, navigation à 6 entrées + palette de commandes (Ctrl+K)

### 4bis. Compléments des petites suites (2026-11-22 au 2026-12-01)

Écrans et comportements ajoutés après l'audit du 2026-11-22 (règles et
messages : `docs/data-dictionary.md`, « Règles transverses des petites
suites » ; suivi : `docs/backlog.md`, « Petites suites ») :

- **Archivage et désarchivage** : une fiche archivée est en lecture seule
  (mention « Fiche archivée » à la place de Modifier). Neuf fiches ont un
  bouton « Désarchiver » avec confirmation (SCI, bien, appartement,
  équipement, candidat, sinistre, événement, locataire, contact) ; bail,
  paiement, versement, remboursement, document, état des lieux et préavis
  ne se désarchivent jamais. Un bien ou une SCI ne s'archive pas tant
  qu'il reste un bail en cours ou des fiches enfants actives.
- **Tableau de bord** : deux cartes calculées, masquées si vides, sans
  type d'alerte ni tâche :
  - « Préavis à régulariser » : préavis échus non résiliés et préavis
    incohérents, lien vers le bail concerné ;
  - « Sorties à régulariser » : dépôt de garantie à restituer (date
    limite, majoration indicative) et régularisation des charges de sortie
    à faire, avec les liens « Ouvrir » (fiche du bail) et « Ouvrir l'écran
    Charges ».
- **Fiche du bail** :
  - « Réparer le préavis » pour un préavis incohérent (confirmation qui
    décrit ce qui sera écrit, échéances créées listées) ;
  - section « Sortie du locataire » (bail en préavis ou résilié) : remise
    des clés (mode, date — « date de réception » pour une lettre
    recommandée, avec l'aide « en cas de doute, retenez la plus
    ancienne » —, état des lieux de sortie déclaré, nouvelle adresse
    préremplie depuis l'état des lieux, provision et approbation des
    comptes en immeuble collectif) ; résumé avec la date limite de
    restitution et la phrase de l'art. 22 ; majoration « indicatif »,
    jamais enregistrée ; bouton « Restituer le dépôt » qui préremplit le
    formulaire de remboursement ; signalement « Régularisation des charges
    de sortie à faire (période du … au …) » ;
  - section « Sortie du locataire » aussi pour un **bail archivé** dont la
    sortie est active, ouverte par le lien « Ouvrir » de la carte : la
    date d'approbation des comptes se saisit souvent après l'archivage ;
  - montants nuls masqués (bail sans dépôt : aucune obligation à 0,00 €) ;
  - immeuble collectif avec provision : la régularisation des charges de
    sortie passe à « faite » dès que le **solde du dépôt** est réglé,
    entièrement remboursé ou en partie retenu. « Faite » ne concerne que
    le dépôt ; un complément dû au-delà de la provision n'est pas
    enregistré par Briky : le bailleur doit le saisir à part, sans
    avertissement automatique. Un solde réglé sans date d'approbation des comptes est accepté,
    avec un signalement non bloquant dans la section et sur la carte
    (« Solde du dépôt réglé le … avant la saisie de la date d'approbation
    des comptes de l'immeuble : saisissez cette date pour vérifier la
    régularisation définitive. »). Pour le solde seulement, le formulaire
    « Restituer le dépôt » affiche une aide : retenue possible au motif
    existant « Charges impayées », justificatif attendu = décompte établi
    d'après les comptes approuvés. Texte exact et règles :
    docs/data-dictionary.md, `bail_sortie` ;
  - remboursements visibles et archivables quel que soit le statut du
    bail, et depuis « Historique des baux ».
- **Écran Charges** : période proposée du lendemain du dernier bilan à la
  date de fin du bail (au plus tard hier) ; bail présélectionné par le lien
  « Ouvrir l'écran Charges » ; baux archivés proposés s'ils ont une sortie
  du locataire active. Le calcul est refusé, dans cet ordre, si :
  - une date est invalide (400) ;
  - la fin précède le début ;
  - la fin dépasse la date de fin d'un bail en préavis, résilié ou
    archivé (jamais pour un bail actif, dont la date de fin est celle du
    contrat reconduit) ;
  - la fin est aujourd'hui ou plus tard ;
  - la période chevauche un bilan ;
  - la période ne commence pas exactement le lendemain du dernier bilan
    (règle « pas de trou » : trou, ou bilan placé avant le dernier) ;
  - sans bilan, elle commence avant le début du bail.

  Messages exacts : docs/data-dictionary.md, Écran Charges. Le job
  anniversaire reprend lui aussi au lendemain du dernier bilan.
- **Import CSV (Finances)** : un candidat n'est proposé que si le **solde
  restant** de l'échéance est égal au montant de la ligne, à 5 jours près
  de sa date d'échéance ; le solde restant d'une échéance partielle est
  affiché. Une confirmation est verrouillée pendant l'envoi : un
  double-clic ne crée qu'un versement. Au réimport, deux avertissements,
  jamais un refus : « Ligne déjà rapprochée le … » (même libellé, même
  date, même montant) et, sur un candidat, « Un versement actif du même
  montant, daté à quelques jours près, existe déjà sur cette échéance… »
  (masqué si la ligne est déjà rapprochée). Détail :
  docs/data-dictionary.md, rapprochement CSV.
- **Préavis annulé ou reculé** : les mois à venir redevenus dus dont
  l'échéance avait été archivée depuis la déclaration du préavis en cours
  sont recréés (le dernier au prorata pour un recul). Détail :
  docs/data-dictionary.md, `baux`, réalignement.
- **Montants** : toute saisie de montant est contrôlée par le serveur
  (deux décimales au plus, bornes par champ), dont le message s'affiche
  dans le formulaire.

Questions juridiques encore ouvertes : `docs/questions-adil-sortie-et-preavis.md`.

## 5. Explicitement hors périmètre MVP

- Calcul et régularisation de charges (Module 6)
- Révision annuelle automatique indice INSEE (Module 7)
- Gestion des travaux (Module 9)
- Assistant IA intégré (Module 10)
- Envoi automatique d'emails (quittances, relances) — nécessite l'intégration
  Gmail OAuth2, prévue en première itération post-MVP
- Connexion bancaire automatique (agrégateur DSP2) — import CSV en attendant

Ordre de la feuille de route post-MVP : génération de quittance PDF →
connexion Gmail OAuth2 → envoi automatique de quittances → relances impayés
→ révision INSEE → module travaux.

## 6. Sécurité (résumé — détail dans docs/integrations.md pour la config)

- Chiffrement au repos : base cloud (Postgres géré Scaleway) + chiffrement
  applicatif sur les champs sensibles (IBAN, pièce d'identité), documents
  chiffrés côté stockage. Plus de base locale sur le poste depuis le
  retrait de PowerSync (2026-12-12) ; l'ancienne base SQLite était
  chiffrée, avec une clé protégée par `safeStorage` d'Electron
- Chiffrement en transit : TLS systématique sur tous les échanges
- Authentification : JWT + Argon2, construits dans NestJS, pas de service
  d'auth tiers en MVP
- Electron durci : `contextIsolation: true`, `nodeIntegration: false`,
  aucune interaction avec du contenu web distant
- RGPD : mécanisme d'archivage en place (`statut`/`archivedAt`, jamais de
  suppression physique). Anonymisation en attente d'un avis juridique sur
  ce que le droit à l'effacement exige concrètement ici (délai de
  conservation, déclencheur) — aucun engagement de calendrier, voir
  docs/data-dictionary.md (`locataires.anonymise_le`) et docs/backlog.md

## 7. Décisions volontairement différées

- Résolution de conflits multi-appareils (CRDT) : non nécessaire tant qu'un
  seul utilisateur actif ; les colonnes d'audit sont prêtes pour l'ajouter
  sans migration lourde
- RBAC complet (permissions fines multi-utilisateur) : la table de liaison
  organisation/SCI porte déjà un rôle, mais le système de permissions
  détaillé attend un vrai besoin multi-utilisateur
- Clé de chiffrement applicative par organisation cliente (plutôt qu'une
  clé unique) : à mettre en place avant toute ouverture SaaS multi-client
