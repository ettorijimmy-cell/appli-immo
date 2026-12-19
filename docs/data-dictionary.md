# Dictionnaire de données

Complète le schéma technique (packages/db) en donnant le sens métier de
chaque champ et les valeurs valides. À tenir à jour à chaque modification de
schéma — voir la règle correspondante dans CLAUDE.md.

Règles communes à toutes les tables métier : `id` (UUID v7), `created_at`,
`updated_at`, `updated_by`, `version`, `archived_at` (nullable). Aucune ligne
n'est jamais supprimée physiquement.

`updated_by` est renseigné **dès la création** (décision 1 du 2026-12-14,
lot 1c) : l'utilisateur qui saisit à l'écran, `null` pour ce qu'écrit un
job (hors requête). Les lignes créées avant le 2026-12-18 peuvent l'avoir
vide (aucune reprise). Il n'existe pas de colonne `created_by`.

**PowerSync retiré le 2026-12-12.** Les mentions qui suivent de PowerSync,
des Sync Streams, de la publication `powersync`, du rôle `powersync_role`
ou de la base locale `powersync.db` sont historiques : elles décrivent
l'état d'avant le retrait. Une table « hors publication et hors
PowerSync » est aujourd'hui simplement lue par l'API, comme toutes les
autres. Les streams sont figés dans `docs/archive/powersync-sync-streams.yaml` ;
reprise : docs/integrations.md, « PowerSync — retiré ».

## Règles transverses des petites suites (2026-11-22 au 2026-12-01)

Commits `ce981f9` à `68997d2` ; détail dans `docs/backlog.md`, section
« Petites suites ».

**Montants saisis** (`81fdd6c`, décision 3) : chaque champ de montant d'un
DTO passe par le décorateur `MontantSaisi` (backend), qui applique la
règle pure `verifierMontantSaisi` (packages/core) : virgule ou point,
deux décimales au plus (refus, jamais d'arrondi), plafond de la colonne
(99 999 999,99 € ; 9 999 999 999,99 € pour `bien.valeur_acquisition`),
message en français qui nomme le champ. Strictement > 0 : versement,
échéance (création et modification), montant d'origine d'un
remboursement, loyer mensuel, nouveau loyer d'une révision, dépense. >= 0 :
montant remboursé (0 € seulement pour une retenue totale sur dépôt de
garantie ; un remboursement de trop-perçu est > 0), provisions, dépôt de
garantie, honoraires, loyer de référence, énergie, valeurs du bien,
montants de sinistre, lignes de l'annexe 1, montants des candidats,
provision conservée de `bail_sortie`. Aucune contrainte CHECK en base pour
l'instant (chantier séparé).

**Fiches archivées** (`fad604e`) : une fiche archivée est en lecture
seule. Archiver une fiche déjà archivée → 409 « Déjà archivé le
JJ/MM/AAAA. » (« Déjà annulé le … » pour un versement) ; la modifier → 409
« Cette fiche est archivée : elle ne peut plus être modifiée. » ; aucune
écriture dans les deux cas. La condition `archived_at IS NULL` est dans
l'UPDATE lui-même (`mettreAJourFicheNonArchiveeAvecAudit`, packages/db).
Le contrôle d'appartenance (404) passe toujours avant. Exceptions laissées
telles quelles : date d'effet du congé d'un rattachement retiré ; fiches
enfants d'une fiche archivée.

**Aucune création sous un parent archivé** (`2063880`) : appartement
dans un bien archivé, bien dans une SCI archivée, bail (même brouillon)
sur un appartement archivé → 409, message qui invite à désarchiver
d'abord. Archivage d'un bien refusé (409) s'il a un bail actif ou en
préavis ou des appartements non archivés ; d'une SCI, s'il reste un bail
actif ou en préavis sur ses biens ou des biens non archivés.

**Désarchivage** (`9f7a609`) : `POST /<ressource>/:id/desarchiver` pour
SCI, propriétaire, bien, appartement, équipement, candidat, sinistre,
événement du calendrier, locataire, contact — jamais bail, paiement,
versement, remboursement, document, état des lieux, préavis. Ordre : 404
d'appartenance → 409 « Cette fiche n'est pas archivée. » → 409 si le parent
est archivé (parent relu en `FOR KEY SHARE`, message qui le nomme ;
parents : bien ← SCI ou propriétaire, appartement ← bien, équipement ← appartement,
candidat ← appartement visé, sinistre et événement ← bien ou appartement ;
un lien vers un contact, un candidat ou un sinistre archivé ne bloque pas)
→ UPDATE conditionnel. Jamais de cascade. Statut rétabli : SCI `active`,
bien `actif`, appartement `vacant` (409 « Cet appartement a un bail actif
ou en préavis : il ne peut pas être désarchivé au statut « vacant ».
Résiliez d'abord ce bail, puis désarchivez l'appartement. » s'il en a un),
locataire `actif` s'il a un lien `bail_locataires` non retiré vers un bail
actif ou en préavis, sinon `ancien` s'il a déjà eu un lien (retiré
compris), sinon `actif` ; autres fiches : statut inchangé. Trace
`journal_audit` (action `modification`, `donnees_apres.action` =
`desarchivage`).

**Ordre des verrous** (`dae6cc5`, `2063880`) : toutes les écritures
financières sur une échéance (ajout et annulation de versement, création
de remboursement lié, modification et archivage d'échéance, résiliation,
préavis et sa réparation, job des échéances, activation, sortie du
locataire) prennent d'abord le verrou de la ligne du bail
(`SELECT … FOR UPDATE`), puis l'appartement (activation, résiliation) ou
l'échéance. L'archivage d'un appartement, d'un bien ou d'une SCI ne
verrouille que sa propre ligne (`FOR UPDATE`) ; les créations et les
désarchivages lisent leur parent en `FOR KEY SHARE` (même verrou que la
clé étrangère).

## organisations
| Champ | Type | Description |
|---|---|---|
| type | enum | `particulier` \| `syndic` |
| nom | text | Raison sociale ou nom |
| email_contact | text | Lu et écrit par aucun code au 2026-12-12 (vide en dev). La mention RGPD du bail utilise une adresse fixe (`gestion.gemora@gmail.com`, décision de Jimmy du 2026-12-12) ; champ e-mail de contact par SCI ou organisation : docs/backlog.md, « Mention d'information RGPD dans le bail » |
| statut | enum | `actif` \| `archive` |

## organisation_sci
Table de liaison — une SCI peut avoir plusieurs organisations rattachées
dans le temps (propriétaire actuel + mandataire éventuel). Créée au
Module 0, avant la table `scis` (Module 1) ; la FK sur `sci_id` a été
ajoutée dans la migration du Module 1 une fois `scis` créée (migration
`0001_minor_gideon`). Le rattachement `proprietaire` est créé
automatiquement à la création d'une SCI — voir
`creerRattachementProprietaire` dans packages/core.
| Champ | Type | Description |
|---|---|---|
| role | enum | `proprietaire` \| `mandataire` |
| date_debut / date_fin | date | Période de validité du rattachement |

## scis
| Champ | Type | Description |
|---|---|---|
| regime_fiscal | enum | `IS` \| `IR` — jamais supposé, toujours explicite |
| forme_juridique | text | |
| siret | text | |
| adresse, code_postal, ville | text, nullable | Siège social de la SCI. **Obligatoire à la création** (`CreateSciDto`) depuis l'introduction de cette règle — le propriétaire connaît ces informations dès la constitution de la SCI, contrairement à `telephone`/`est_familiale`. Le schéma reste nullable pour ne pas casser les fiches déjà créées sans ces champs (ex. GME) : celles-ci restent modifiables normalement via `UpdateSciDto` (champs optionnels), et `validerCompletudeGenerationBail` (packages/core) bloque proprement la génération du bail tant qu'un des trois est `null`, même principe que `est_familiale` ci-dessous |
| telephone | text, nullable | Mention "LE BAILLEUR" du modèle de bail, renseignable progressivement |
| est_familiale | boolean, nullable | Détermine la durée légale du bail vide (3 ans si vraie, 6 ans sinon — art. 10 loi n° 89-462). **Jamais de valeur par défaut**, y compris pour une nouvelle SCI créée après l'ajout de ce champ : rester `null` tant que non renseigné explicitement. La génération du bail doit bloquer avec un message clair si ce champ est `null` sur la SCI concernée, plutôt que de deviner une valeur (docs/backlog.md, section "Édition d'un bail") |
| statut | enum | `active` \| `archive` |

## comptes_bancaires_sci
| Champ | Type | Description |
|---|---|---|
| iban_chiffre | text | Chiffré au niveau applicatif (AES-256-GCM), jamais en clair |
| bic_chiffre | text | Idem |

## immeubles
| Champ | Type | Description |
|---|---|---|
| statut | enum | `actif` \| `archive` |
| annee_construction | integer, nullable | Détermine la tranche de construction du modèle de bail (packages/core, `calculerTrancheConstruction`). Colonne présente depuis la migration 0014 mais restée sans formulaire jusqu'ici — un oubli d'exposition, pas une question de conception : sans elle, le contrôle de complétude de la génération du bail bloquait systématiquement tout bail réel. Exposée via `UpdateImmeubleDto` et le formulaire immeuble (Module 2) |
| type_habitat | enum, nullable | `collectif` \| `individuel` — mention du contrat-type (décret n° 2015-587), pilote aussi les blocs conditionnels `{#collectif}`/`{#individuel}` du modèle Word. **Obligatoire à la création** (`CreateImmeubleDto`) : fait connu immédiatement par le propriétaire, contrairement à `annee_construction` qui reste facultatif. Schéma nullable pour ne pas casser les immeubles déjà créés ; modifiable ensuite via `UpdateImmeubleDto` (optionnel). Bloque la génération du bail si `null` (`validerCompletudeGenerationBail`) |
| regime_juridique | enum, nullable | `mono_propriete` \| `copropriete` — idem (obligatoire à la création, nullable en schéma, bloque la génération si `null`, pilote `{#copropriete}`/`{#monopropriete}`) |

## proprietaire (fiche propriétaire, C6, migration 0085, 2026-12-17)
Personne physique qui détient un ou plusieurs biens en nom propre
(décisions 10 et 26 à 29 de Jimmy). Un bien a un seul propriétaire, jamais
d'indivision ni de couple (décision 27) : `bien.proprietaire_id`. Colonnes
communes habituelles (`id`, `created_at`, `updated_at`, `updated_by`,
`version`, `archived_at`). Route `/proprietaires` (`ProprietairesService`).
| Champ | Type | Description |
|---|---|---|
| organisation_id | uuid | Scoping multi-organisation (404 pour une fiche d'une autre organisation) ; toujours celle du bien rattaché, vérifié par `BienService.create` |
| prenom | text, nullable | Vide sur les fiches reprises par la migration (décision 28) |
| nom | text | Sur une fiche reprise : le nom complet. Nom imprimé : « Prénom Nom », ou le nom seul (`nomCompletProprietaire`, packages/core) |
| adresse, code_postal, ville | text, nullable | Domicile du propriétaire, imprimé dans les documents. Facultatifs à la création ; nécessaires pour générer le bail et l'acte de cautionnement |
| email, telephone | text, nullable | Coordonnées ; le téléphone est imprimé dans l'en-tête « LE BAILLEUR » du bail |
| statut | enum | `actif` \| `archive`. Archivage refusé (409) tant qu'un bien non archivé est rattaché ; désarchivage d'un bien refusé si son propriétaire est archivé |

**Reprise (migration 0085)** : une fiche par couple (`organisation_id`,
`nom_proprietaire`) distinct, biens archivés compris, nom complet dans
`nom`, prénom et coordonnées vides. Changer le propriétaire d'un bien
existant : hors périmètre (décision 26).

## bien (migration bien, 2026-08-26)
Niveau générique introduit au-dessus d'appartement, remplaçant à terme
`immeubles` comme source de vérité pour la création/gestion du patrimoine
(`BienService`, route `/biens`) — voir docs/backlog.md. Un immeuble a N
appartements ; tout autre type (`maison`, `appartement_isole`, `parking`,
`bureau`, `local_commercial`) en a exactement 1 (règle applicative, pas une
contrainte de schéma). `immeubles` **n'est pas retiré** : conservé tel quel
tant que `documents.entite_type = 'immeuble'` en dépend pour les documents
déjà rattachés à une ligne existante — voir sort différé, section
"Modules à venir"/dette technique.
| Champ | Type | Description |
|---|---|---|
| type | enum | `immeuble` \| `maison` \| `appartement_isole` \| `parking` \| `bureau` \| `local_commercial` |
| proprietaire_type | enum | `sci` \| `personne_physique` — détermine la cohérence de `sci_id` (contrainte `bien_sci_id_coherent`) |
| sci_id | uuid, nullable | Informationnel/légal uniquement (fiscalité, futur module Charges et fiscalité — déclaration 2072) — **jamais** le mécanisme de scoping multi-tenant. `NULL` si `proprietaire_type = 'personne_physique'`, requis sinon |
| proprietaire_id | uuid, nullable | Fiche du propriétaire en nom propre (C6, migration 0085). Requis si `proprietaire_type = 'personne_physique'`, `NULL` sinon (contrainte `bien_proprietaire_coherent`). Non modifiable après la création |
| nom_proprietaire | text, nullable | **Depuis la migration 0085 : simple repli**, écrit à la création avec le nom de la fiche, jamais mis à jour ensuite ; l'API renvoie le nom actuel de la fiche. `POST /biens` accepte encore `nomProprietaire` à la place de `proprietaireId` (anciennes versions du desktop) : fiche active de même nom reprise, sinon créée sans adresse. Colonne et repli à retirer après la transition. Historique : nom du bailleur en nom propre (Module Tâches, Étape 4 — quittance mensuelle, 2026-08-31). Symétrique de `sci_id` : requis si `proprietaire_type = 'personne_physique'`, `NULL` sinon (contrainte `bien_sci_id_coherent` actualisée pour couvrir les deux colonnes). Résolu vers un affichage unique par `BienService.resoudreNomBailleur(bienId)` — service partagé entre `bail-document-docx` et `quittance-document-docx`, aucun des deux ne doit résoudre cette logique lui-même. Corrige un bug latent découvert en auditant `bail-document-docx.service.ts` : avant ce correctif, la génération du document de bail levait `NotFoundException("SCI introuvable")` dès que `sci_id` était `NULL`, cas réel et valide depuis la migration Bien, pas seulement théorique. `calculerDureeBail` (packages/core) gagne à cette occasion un 3e régime `personne_physique` (bail vide, 3 ans automatique, aucun choix humain — contrairement au cas SCI où `sci_familiale`/`sci_non_familiale` reste toujours un choix humain, `estFamiliale` n'étant jamais déductible du schéma) |
| organisation_id | uuid | Clé de scoping multi-tenant réelle pour `bien`/`appartements` (Sync Streams PowerSync) — peuplée depuis l'organisation de l'utilisateur courant à la création (`BienService.create`, même mécanisme que `ScisService.create` pour `organisation_sci`), indépendamment du mode de détention. Un bien en nom propre (`proprietaire_type='personne_physique'`, `sci_id` NULL) n'aurait sinon aucun chemin de scoping : le chemin historique `organisation_sci -> sci_id -> immeuble` ne couvre que les biens en SCI |
| nom | text, nullable | Requis uniquement si `type = 'immeuble'` (contrainte `bien_nom_requis_si_immeuble`, vérifiée aussi côté `BienService.create` pour un message d'erreur clair). Repli d'affichage partout ailleurs (desktop, mobile-web) : `bien.nom ?? bien.adresse` |
| annee_construction | integer, nullable | Commun à tout type de bien vis-à-vis du contrat-type de bail — pas réservé aux immeubles (décision de l'audit du 2026-08-25, place ce champ sur `bien` plutôt que `bien_immeuble_detail`) |
| type_habitat | enum, nullable | `collectif` \| `individuel` — mention du contrat-type de bail (décret n° 2015-587). **Déplacé depuis `bien_immeuble_detail` le 2026-08-26** : caractérisation légale du LOGEMENT, jamais une donnée de gestion de copropriété (contrairement à `syndic`/`nb_lots`/`charges_copro_annuelles`, qui restent eux sur `bien_immeuble_detail`). Pour `type = 'maison'` : **dérivé automatiquement à `individuel`** par `BienService.create` (vrai par définition d'une maison individuelle), aucune saisie possible, jamais `NULL`, immuable ensuite (`BienService.update` rejette toute tentative de modification pour ce type). Pour tout autre type (`immeuble`, `appartement_isole`, `parking`, `bureau`, `local_commercial`) : saisie explicite requise à la création — ambigu par nature (un `appartement_isole` ou un `parking` peuvent être dans un ensemble collectif en copropriété, contrairement à une maison), `validerCompletudeGenerationBail` bloque la génération du bail si absent |
| regime_juridique | enum, nullable | `mono_propriete` \| `copropriete` — idem `type_habitat` ci-dessus en tout point (déplacement, dérivation automatique `mono_propriete` pour `maison`, obligation de saisie sinon) |
| date_acquisition, valeur_acquisition | date/decimal, nullable | Données d'acquisition — hors périmètre de la migration bien : assurance PNO explicitement exclue, différée au futur module "Suivi sinistre et assurance" |
| statut | enum | `actif` \| `archive` |

## bien_immeuble_detail (migration bien, 2026-08-26)
Extension 1:1 de `bien` pour le seul `type = 'immeuble'` — même pattern que
`diagnostics` (extension 1:1 de `documents`) : `id`/`auditColumns` propres,
pas `bien_id` en clé primaire. Justification : `syndic`/
`charges_copro_annuelles` changent dans le temps indépendamment du reste de
`bien` (changement de syndic, révision annuelle des charges) — sans audit
propre sur cette table, cette traçabilité serait perdue. `bien_id` est
`UNIQUE NOT NULL` (vraie relation 1:1, contrairement à `diagnostics.
document_id` qui n'a pas cette contrainte).
**`type_habitat`/`regime_juridique` déplacés vers `bien` le 2026-08-26**
(voir section `bien` ci-dessus) : ce sont des mentions légales du LOGEMENT,
pas des données de gestion de copropriété — cette table ne porte donc plus
que les champs réellement administratifs, sans équivalent pour un bien
non-immeuble.
| Champ | Type | Description |
|---|---|---|
| bien_id | uuid, unique | FK vers `bien.id`, `ON DELETE CASCADE` |
| syndic | text, nullable | Pas de mention contrat-type associée, informatif |
| nb_lots | integer, nullable | Idem |
| charges_copro_annuelles | decimal, nullable | Idem |

## appartements
| Champ | Type | Description |
|---|---|---|
| bien_id | uuid, nullable | FK vers `bien.id` — seule FK peuplée par `AppartementsService` depuis le 2026-08-26 (migration bien, Étape 4), y compris pour un appartement sous un bien de type `immeuble`. Nullable en schéma le temps de la transition (passage en `NOT NULL` différé, soumis à validation explicite une fois le frontend adapté) |
| immeuble_id | uuid, nullable | FK vers `immeubles.id` — **legacy**, rendue nullable le 2026-08-26 : un appartement sous un bien non-immeuble n'a et n'aura jamais de ligne `immeubles` correspondante. Plus jamais peuplée par `AppartementsService` sur une création postérieure à cette date (y compris pour un immeuble) ; conservée sur les lignes déjà existantes (backfillées depuis `immeubles`) — retrait de la colonne différé à une étape ultérieure explicitement validée |
| type | enum | `T1` \| `T2` \| `T3` \| `T4` \| `T5` \| `T6` — catégorie commerciale du lot, valeurs précises depuis le remplacement de `T5+` (aucun appartement réel en base n'utilisait cette valeur au moment du changement). **Distinct** de `nombre_pieces_principales` : le premier est une catégorie commerciale, le second le décompte légal de pièces — non redondants par conception, voir `packages/db/src/schema/appartements.ts` |
| statut | enum | `vacant` \| `loue` \| `travaux` \| `archive` |
| tantieme | decimal(8,2), nullable | **Module Régularisation des charges, Sous-commit B (2026-10-01).** Clé de répartition des charges communes d'un immeuble à plusieurs lots (tantièmes/millièmes de copropriété) — `surface` (voir `packages/db/src/schema/appartements.ts`, non documentée séparément ici) sert de repli automatique si absent, le tantième restant le document juridique de référence quand il est renseigné (décision actée avec Jimmy). Décimale plutôt qu'entier : les tantièmes sont le plus souvent des nombres entiers, mais un règlement de copropriété peut en attribuer avec une décimale issue d'un calcul précis de géomètre-expert — un entier tronquerait silencieusement cette valeur. Pure saisie à ce stade (`CreateAppartementDto`/`UpdateAppartementDto`, `AppartementDetailView.tsx`) — **aucun calcul de répartition** construit à cette étape, prévu dans un sous-commit séparé |
| loyer_reference | decimal | Loyer de référence hors charges, utilisé pour pré-remplir un nouveau bail |
| equipement_cuisine | text, nullable | Mention du modèle de bail (cuisine équipée, bail meublé notamment) — texte libre |
| dependances_annexes | text, nullable | Mention du modèle de bail (cave, parking, balcon...) — texte libre |
| nombre_pieces_principales | integer, nullable | Décompte légal de pièces principales du modèle de bail — distinct de `type` (voir ci-dessus). **Obligatoire à la création** (`CreateAppartementDto`) : fait connu immédiatement par le propriétaire. Schéma nullable pour ne pas casser les lots déjà créés ; modifiable ensuite via `UpdateAppartementDto` (optionnel). Bloque la génération du bail si `null` (`validerCompletudeGenerationBail`). `deduireNombrePiecesDepuisType` (packages/core) pré-remplit ce champ dans le formulaire de création à partir du `type` choisi — une suggestion que le propriétaire confirme ou corrige, resynchronisée si `type` change tant que le champ n'a pas été modifié manuellement, jamais un repli silencieux côté validation/génération : la distinction type/décompte légal reste entière, seule la saisie initiale est facilitée |
| mode_chauffage | enum, nullable | `individuel` \| `collectif` — mention du contrat-type, pilote `{#chauffageIndividuel}`/`{#chauffageCollectif}`. Obligatoire à la création, même raisonnement que `nombre_pieces_principales`, bloque la génération si `null` |
| mode_eau_chaude | enum, nullable | `individuel` \| `collectif` — idem, pilote `{#eauChaudeIndividuelle}`/`{#eauChaudeCollective}` |
| type_energie | enum, nullable | `electrique` \| `gaz` \| `les_deux` — énergie du chauffage/eau chaude (module État des lieux, 2026-08-03). Confirmé au niveau du **lot**, pas de l'immeuble : peut varier d'un logement à l'autre même dans un immeuble à chauffage individuel — distinct de `mode_chauffage`/`mode_eau_chaude` ci-dessus, qui répond à une question différente (individuel/collectif) |
| nombre_chambres | integer, nullable | 0 à 3 (0 valide, ex. studio). Composition réelle du logement (module État des lieux, parcours mobile, 2026-08-07) — source de vérité unique pour générer le nombre d'étapes "Chambre N" du parcours mobile ET pour plafonner le nombre d'instances ajoutables dans la vue de relecture desktop, qui utilisait jusqu'alors le maximum du modèle réel codé en dur. Modifiable via `UpdateAppartementDto` uniquement (pas à la création). Bloque le **démarrage** d'un état des lieux si `null` (`validerCompletudeEtatDesLieux`, packages/core), même principe que `validerCompletudeGenerationBail` pour la génération du bail |
| nombre_salles_de_bain | integer, nullable | 0 à 2, même principe que `nombre_chambres` |
| nombre_wc | integer, nullable | 0 à 2, même principe que `nombre_chambres` |
| autre_piece_1, autre_piece_2 | text, nullable | Libellés fixes des 2 emplacements libres du modèle réel ("Autres pièces : ……") — **jamais saisis à la volée** depuis l'état des lieux (desktop ou mobile), contrairement aux chambres/SdB/WC : la vue de relecture et le parcours mobile lisent ces deux champs pour proposer les "autres pièces" à capturer. Si la disposition réelle change (mur abattu, pièce ajoutée), le propriétaire corrige la fiche appartement — aucun mécanisme de renommage rétroactif : chaque `etat_des_lieux_pieces_autre.libelle` garde la valeur telle que capturée au moment de la visite. Nullable, légitimement absents (0, 1 ou 2 autres pièces) — jamais requis par `validerCompletudeEtatDesLieux` |
| classe_dpe | enum, nullable | `A` à `G` — mentions de performance énergétique du contrat-type (décret n° 2015-587, annexes 1/2). **Saisie manuelle sur la fiche appartement** (`CreateAppartementDto`/`UpdateAppartementDto`, `AppartementDetailView.tsx`/`BienDetailView.tsx`), décision actée avec Jimmy le 2026-10-04 — **jamais déduite de la table `diagnostics`**, qui reste inutilisée à ce jour (voir note ci-dessous) |
| depenses_energie_min, depenses_energie_max | decimal(10,2), nullable (les deux) | Dépenses énergétiques annuelles estimées inscrites au DPE, pour la mention "dépenses énergétiques (pour information)" du contrat-type. Un montant unique (plutôt qu'une fourchette) se saisit en renseignant la **même valeur dans les deux champs** — il n'existe volontairement pas de champ "montant unique" séparé. `depenses_energie_min` doit être `<=` `depenses_energie_max` (vérifié dans `AppartementsService`, jamais au niveau du DTO — même principe que `dateFin >= dateDebut` sur les baux) |
| annee_reference_prix_energie | integer, nullable | Année de référence des prix de l'énergie utilisée pour l'estimation ci-dessus — mention exigée par le contrat-type aux côtés du montant/de la fourchette |

**`diagnostics` reste une table inutilisée** (voir plus haut, section
`bien_immeuble_detail`, pour sa structure 1:1 avec `documents`) : les
mentions de performance énergétique du bail (`classe_dpe`,
`depenses_energie_min/max`, `annee_reference_prix_energie` ci-dessus) sont
saisies directement sur `appartements`, en champs simples, jamais via cette
table ni reliées à un quelconque résultat de diagnostic structuré. Aucun
module/UI ne lit ni n'écrit `diagnostics` à ce jour.

## equipements
| Champ | Type | Description |
|---|---|---|
| type | enum | `chaudiere` \| `ballon_eau_chaude` \| `autre` (extensible) |
| date_dernier_entretien | date, nullable | Sert de base au calcul de l'alerte entretien_equipement (Module 6) |
| intervalle_entretien_mois | integer, nullable | Périodicité attendue en mois, saisie librement (pas de valeur par défaut par type d'équipement) — l'alerte entretien_equipement ne se déclenche **jamais** tant que ce champ ou `date_dernier_entretien` est absent |

## locataires
| Champ | Type | Description |
|---|---|---|
| statut | enum | `actif` \| `ancien` \| `archive` |
| statut_etudes | enum `locataire_statut_etudes`, NOT NULL, défaut `non_renseigne` | `non_renseigne` \| `aucun` \| `etudiant_boursier` \| `etudiant_non_boursier` \| `apprenti`. Ajouté le 2026-11-08 (migration 0078, chantier garants) pour les règles d'acceptation d'une caution personne physique (loi n° 89-462, art. 22-1) : `non_renseigne` compte comme `aucun`, avec un message invitant à le renseigner. Synchronisé par le stream PowerSync `locataires` |
| anonymise_le | timestamp, nullable | Colonne présente depuis la création de la table (2026-07-27) mais **non reliée à aucune logique** — aucun endpoint, job planifié ou code ne la lit ni ne l'écrit. Anonymisation RGPD en attente d'un avis juridique sur ce qu'exige concrètement le droit à l'effacement (délai de conservation, déclencheur) ; aucun engagement de calendrier. Colonne conservée en base dans cette attente — voir docs/backlog.md pour le suivi de cette décision |
| adresse, code_postal, ville | text, nullable | Identité du LOCATAIRE dans le modèle de bail, renseignables progressivement |
| date_naissance | date, nullable | Mention du modèle de bail |

## garants
| Champ | Type | Description |
|---|---|---|
| type_garantie | enum | `personne_physique` \| `garantie_visale` \| `autre` |
| prenom | text, **nullable depuis la migration 0078** | Obligatoire pour une caution personne physique : CHECK `garants_prenom_personne_physique` (`type_garantie <> 'personne_physique' OR prenom IS NOT NULL`). Vide pour un garant Visale (nom = « Action Logement Services (Visale) ») |
| numero_contrat_visale | text, nullable | Numéro du contrat de cautionnement Visale (type `garantie_visale`), ajouté le 2026-11-08 (migration 0078). Le PDF du contrat est une pièce du garant (`documents.categorie = 'contrat_cautionnement_visale'`). Synchronisé par le stream PowerSync `garants` |
| adresse, code_postal, ville | text, nullable | Adresse du garant, imprimée dans le bail (section « Garants solidaires ») si renseignée. Colonnes présentes depuis la création de la table mais **saisissables seulement depuis le 2026-11-07** (`CreateGarantDto`/`UpdateGarantDto`, formulaire garant partagé `locataires/GarantForms.tsx`) — avant, absentes des DTO, donc supprimées par `whitelist: true` et toujours `null`. **Jamais exigées** par `validerCompletudeGenerationBail` (décision du 2026-11-07, option A, en attendant la lecture du texte sur les mentions de l'acte de cautionnement). Déjà synchronisées par le stream PowerSync `garants` |
| profession, revenus | text / decimal, nullable | Ni saisissables, ni renvoyés par l'API, ni synchronisés (donnée financière précise, décision du 2026-08-15) |
| date_naissance, lieu_naissance, nationalite | text/date, nullable | Mentions manuscrites de l'acte de cautionnement, sous peine de nullité absolue (loi ALUR) [NON CONFIRMÉ par la lecture de Légifrance du 2026-11-08 : art. 22-1 et 2297 ne les exigent pas ; exigées pour une caution personne physique par choix du projet, nationalité non imprimée dans l'acte]. `nationalite` : plus saisie, exigée ni imprimée depuis le point 10 du 2026-12-19 (décision 2) ; colonne gardée, valeurs existantes conservées, toujours acceptée par l'API (anciens desktops) — figées à la création, même principe que adresse/profession/revenus |
| locataire_id | uuid, nullable, FK → locataires | Locataire du bail dont ce garant se porte caution (« Caution de »), ajouté le 2026-11-08 (migration 0077, sans backfill : `null` = « non précisé »). Le backend n'accepte qu'un locataire **rattaché au même bail** (lien `bail_locataires` non archivé) au moment où il est choisi, sinon 400 ; `null` efface le lien ; la valeur déjà enregistrée reste acceptée telle quelle en modification (`GarantsService`). Si le locataire quitte ensuite le bail, la valeur est conservée : le bail généré omet alors la mention « , caution de [Prénom Nom] » (le garant reste listé) et l'écran affiche « (n'est plus au bail) » (`situationLocataireCautionne`, packages/core). Synchronisée par le stream PowerSync `garants` (configuration PowerSync complète à redéployer après la migration et le backend, voir docs/backlog.md) |

## garant_remise_bail
Remise d'un exemplaire du bail à la caution (2026-11-08, migration 0078,
chantier garants) : déclaration datée par le bailleur, gardée comme trace.
Même modèle que `etat_des_lieux_entree_papier` : une correction écrit une
nouvelle ligne et archive la précédente. **Hors publication et hors
PowerSync**, lue par l'API uniquement.
| Champ | Type | Description |
|---|---|---|
| garant_id | uuid, FK `garants` | |
| organisation_id | uuid, FK `organisations` | Dénormalisé depuis `garants.organisation_id` |
| date_remise | date | Date de remise déclarée |
| mode | enum `garant_remise_bail_mode` | `main_propre` \| `lettre_recommandee` \| `courrier_simple` \| `email` |
| declaree_le | timestamptz | |
| declaree_par | uuid, FK `utilisateurs` | Auteur de la déclaration |
| archived_at | timestamptz, nullable | Posé quand une correction remplace la ligne |

Garanties portées par la base (triggers posés à la main dans la migration
0078) : aucune suppression (`garant_remise_bail_sans_suppression`) ni vidage
(`garant_remise_bail_sans_vidage`) ; une ligne n'est jamais modifiée, sauf
pour être archivée une seule fois (`garant_remise_bail_sans_modification`),
erreur `restrict_violation` sinon. Index unique partiel
`garant_remise_bail_active_unique` : une seule déclaration active par garant.

API (commit `c7df5ff`, module `suivi-caution`) : `POST /garants/:id/remise-bail`
déclare ou corrige (caution personne physique seulement, 400 pour Visale ;
404 hors organisation ou garant archivé ; date future refusée).
`declaree_le` et `declaree_par` sont posés par le serveur. Une correction
archive la ligne active puis insère la nouvelle dans une même transaction,
avec une ligne `journal_audit` (action `creation`, voir cette table) ; une
déclaration concurrente (index unique) renvoie 409. `GET
/garants/:id/remise-bail` renvoie la déclaration active et l'historique.

## baux
Le passage du statut à `actif` (activation) et `resilie` (résiliation)
déclenche la transition automatique du statut de l'appartement associé
(`vacant` ↔ `loue`) — voir packages/core, `peutActiverBail` et
`calculerStatutAppartementApresResiliation`. Ces deux transitions sont les
seules voies pour changer `statut` : jamais via une mise à jour générique du
bail (`apps/backend/src/baux/baux.service.ts`, `UpdateBailDto` ne porte pas
ce champ).

Depuis le 2026-11-14 (commit `9ac1234`), `resilier()` refuse (409, « Résiliez
le bail à la date de départ ou après. ») une `date_fin` postérieure à la date
du jour à Paris (`refusDateFinResiliation`, packages/core ;
`dateDuJourParis`), avant toute écriture : le bail passerait sinon aussitôt
en `resilie` et les mois restants ne seraient jamais facturés. Depuis le
commit `55708ef` (même jour), `date_fin` est en outre **obligatoire** (400,
`ResilierBailDto` et revérifié par le service) : voir « Décision produit
(clôture financière à la résiliation) » ci-dessous. Les archivages qui casseraient un bail en
cours sont refusés de la même façon (409) : appartement au bail `actif` ou
`preavis`, locataire encore rattaché (lien `bail_locataires` non archivé) à
un tel bail, retrait du dernier locataire non retiré d'un tel bail.

**Concurrence (docs/backlog.md, dette technique Module 3, résolue)** :
index unique partiel Postgres `baux_appartement_id_actif_unique` sur
`(appartement_id) WHERE statut IN ('actif', 'preavis')` — garantit au
niveau base qu'un appartement n'a jamais plus d'un bail `actif`/`preavis`
simultané, même si deux appels concurrents à `activer()` passaient tous
les deux la pré-vérification applicative avant qu'aucun ne committe.
`activer()` traduit une violation de cet index en `ConflictException`
propre (`estViolationIndexBauxActifUnique`) plutôt que de laisser remonter
l'erreur SQL brute. `AppartementsService.update()` applique la même
logique côté appartement : `statut: 'loue'` est rejeté (`ConflictException`)
si aucun bail `actif`/`preavis` n'existe réellement — la correction
légitime d'une désynchronisation existante reste possible, seule
l'existence du bail compte, jamais le chemin par lequel il y est arrivé.
| Champ | Type | Description |
|---|---|---|
| type_bail | enum | `vide` \| `meuble`. Fixe le plafond du dépôt de garantie (voir `depot_garantie`). **Modifiable seulement en brouillon** : hors brouillon, `BauxService.update()` refuse toute nouvelle valeur (409, « Le type de bail (vide ou meublé) ne se modifie que sur un bail en brouillon (statut actuel : …). » ; la même valeur renvoyée est acceptée) — lot A du 2026-12-11 |
| statut | enum | `brouillon` \| `actif` \| `preavis` \| `resilie` \| `archive` |
| loyer_mensuel | decimal, nullable | Loyer **hors charges** (HC) — pré-rempli depuis `appartements.loyer_reference` à la création si non saisi explicitement (packages/core, `preremplirLoyerBail`) ; modifiable en brouillon, sous réserve du plafond du dépôt ; hors brouillon, change seulement par une révision ou « Corriger le loyer », tracées dans `revision_loyer` (lot B4) |
| depot_garantie | decimal, nullable | Montant du dépôt de garantie prévu au bail. `null` ou `0` : pas de dépôt (aucune échéance `depot_garantie` à l'activation). **Plafond légal** (loi n° 89-462 ; packages/core, `verifierPlafondDepotGarantie`, `plafondDepotGarantie` ; lot A du 2026-12-11) : bail `vide`, un mois de loyer en principal (art. 22, al. 1) ; bail `meuble`, deux mois de loyer en principal (art. 25-6). Loyer en principal = `loyer_mensuel`, hors `provisions_charges` ; calcul en centimes ; **égalité acceptée** ; loyer absent, nul ou négatif : plafond inconnu, rien n'est vérifié (le loyer est exigé ailleurs). Contrôlé : à la création (400) et à la modification d'un brouillon qui envoie `type_bail`, `loyer_mensuel` ou `depot_garantie` (400, valeurs fusionnées avec celles déjà enregistrées), à l'activation (409, « Impossible d'activer ce bail. » suivi du message) et à la génération du bail Word (400, « Génération impossible. » suivi du message). Message : « Le dépôt de garantie (X €) dépasse le plafond légal pour un bail vide : un mois de loyer en principal, soit Y € au plus (loi n° 89-462, art. 22). » (meublé : « deux mois… art. 25-6 »). **Verrouillé hors brouillon** (actif, préavis, résilié ; l'archivé est déjà refusé) : il « ne doit faire l'objet d'aucune révision durant l'exécution du contrat de location » (art. 22, al. 6) — 409 sur toute nouvelle valeur, la même valeur au centime près est acceptée ; l'échéance `depot_garantie` créée à l'activation reste donc toujours alignée. **Bail existant au-delà du plafond** (saisi avant ce contrôle) : jamais bloqué ni réécrit ; avertissement « Dépôt supérieur au plafond légal » sur la fiche du bail (desktop) ; seuls l'activation (d'un brouillon) et le bail Word sont refusés. **Loyer de référence** (point 39, décision 2 de Jimmy du 2026-12-19) : le loyer hors charges à la signature, avant toute révision (packages/core, `loyerALaSignature` : « loyer avant » de la première ligne de `revision_loyer`, sinon `loyer_mensuel` ; décision 13 du 2026-12-19 : si l'historique commence par des corrections (`nature = correction`, erreur de saisie), le « loyer après » de la dernière d'entre elles avant la première indexation ; une correction après une indexation ne le change plus), pour la fiche (champ `loyerSignature` des baux renvoyés par l'API) et le bail Word ; un brouillon n'a jamais de révision. Limite : un loyer changé hors brouillon avant le lot B4 (2026-12-11), sans ligne de trace, passe pour le loyer à la signature |
| provisions_charges | decimal, nullable | Provisions mensuelles pour charges, en plus du loyer HC. `null` traité comme `0` dans tout calcul (jamais de distinction "pas de charges" vs "charges non renseignées" au niveau calcul, seulement au niveau saisie). **Verrouillé hors brouillon** (lot 5, D2, décision 13) : `PATCH /baux/:id` refuse toute nouvelle valeur (409), la même valeur au centime près est acceptée ; la valeur change par « Corriger les provisions » (table `correction_provisions`, date d'effet, motif) |
| jour_echeance | integer, nullable, 1-28 | Jour du mois auquel une échéance de loyer **récurrente** (2e mois et suivants) tombera, une fois le job du Module 6 construit. **N'a aucun effet sur la première échéance** (ni son montant, ni sa date d'exigibilité — voir décision ci-dessous) : c'est précisément la confusion qui causait le bug d'origine (échéance d'entrée calculée sur le jour d'activation au lieu de `date_debut`). Borné à 28 pour rester valide sur tous les mois. Renseignable progressivement comme `loyer_mensuel`/`depot_garantie`, mais **obligatoire pour activer** un bail (`BauxService.activer()` refuse si `null`) — uniquement pour ne jamais activer un bail qui ne pourrait plus jamais être facturé une fois le Module 6 construit, pas pour la première échéance elle-même |
| date_signature | date, nullable | Date de signature du bail, distincte de `date_debut` (un bail est souvent signé plusieurs semaines avant sa prise d'effet). Modifiable via `CreateBailDto`/`UpdateBailDto`, contrairement à `date_activation`/`date_resiliation`. Sert de référence pour déterminer le régime de clause résolutoire applicable (décret n° 2026-596, la loi parle de contrats "conclus" à telle date) et pour la mention "Fait à..., le" du document généré — **repli documenté sur `date_debut`** tant qu'elle n'est pas renseignée (baux créés avant l'introduction de ce champ, migration 0018, ou simplement pas encore saisie) |
| date_activation | date, nullable | Posée une seule fois par `BauxService.activer()`, jamais modifiée ensuite (absente d'`UpdateBailDto`). Trace historique du moment administratif de l'activation — **n'entre plus dans aucun calcul financier** (ni la première échéance, ni la résiliation, voir décisions ci-dessous). Sert, avec `date_resiliation`, à choisir le bail du précédent locataire pour la mention du loyer précédent (art. 3) du bail généré : un bail n'est retenu que si l'une des deux est renseignée (seuls `activer()` et `resilier()` les posent, jamais un brouillon ; `a2aadb2`). `null` pour les baux passés à `actif` avant l'introduction de cette colonne (migration 0007, sans backfill) |
| date_resiliation | timestamp with time zone, nullable | Posée une seule fois par `BauxService.resilier()`, jamais modifiée ensuite (absente d'`UpdateBailDto`) — même principe d'immutabilité que `date_activation`. **N'entre dans aucun calcul financier**. Sert au backend pour le bail du précédent locataire (mention art. 3 du bail généré, `a2aadb2`) : retenu si `date_activation` OU `date_resiliation` est renseignée, tri `date_fin` décroissante puis `date_resiliation` décroissante (un bail sans `date_resiliation` passe en dernier à date de fin égale) ; trou connu : bail activé avant la migration 0007 ET résilié avant la 0013, jamais retenu. Sert aussi au frontend (`BailActuelTab`) pour identifier, parmi **plusieurs baux résiliés sur un même appartement** (historique de locataires successifs), celui qui vient d'être résilié à l'instant, afin d'y donner accès au dépôt de garantie et aux remboursements (section "versements & remboursements" ci-dessous). Timestamp (pas une simple date) : contrairement à `date_fin` (date métier de fin d'occupation), qui peut coïncider entre deux baux différents et ne départage donc pas de façon fiable, `date_resiliation` est toujours strictement croissante d'une résiliation à l'autre. `null` pour les baux résiliés avant l'introduction de cette colonne (migration 0013, sans backfill) — **repli explicite sur `updated_at` pour ces seuls cas legacy**, jamais la méthode de tri normale (bug réel constaté : sans tri du tout, un ordre de scan SQL non garanti pouvait faire apparaître le bail résilié d'un ancien locataire à la place de celui qu'on venait de résilier) |
| travaux_realises | text, nullable | Mention obligatoire du contrat-type ("travaux effectués depuis le dernier bail") — texte libre par nature, aucun vocabulaire fermé possible côté décret. Modifiable via `UpdateBailDto`, contrairement à `date_activation`/`date_resiliation` (docs/backlog.md, section "Édition d'un bail") |
| honoraires_bailleur, honoraires_locataire | decimal, nullable (les deux) | Section IX du contrat-type ("Honoraires de location"). Rattachés au bail, pas à la SCI/organisation : un même bailleur peut ou non recourir à un professionnel selon la location. Les deux `null` → section affichée "néant" dans le document généré. Sans objet dans l'usage actuel (particulier/SCI gérant en direct), prêt sans changement de code le jour où un professionnel intervient |
| trimestre_reference_revision | integer, nullable, 1-4 | Trimestre IRL de référence de la clause d'indexation (Module Tâches, Étape 5, 2026-08-30) — propre à chaque contrat, **non déductible automatiquement de façon fiable**, jamais deviné en silence : `null` tant que non renseigné explicitement, aucune révision de loyer générée pour ce bail dans ce cas. `CHECK` en base (`baux_trimestre_reference_revision_valide`) en plus de la validation applicative |
| assurance_loyers_impayes | boolean, NOT NULL, défaut `false` | Le bailleur a souscrit une assurance loyers impayés pour ce bail (2026-11-08, migration 0078, chantier garants). Une caution personne physique est alors refusée à la génération, sauf locataire garanti étudiant (boursier ou non) ou apprenti (loi n° 89-462, art. 22-1). Synchronisé par le stream PowerSync `baux` |

**Décision produit (génération des échéances à l'activation, tranchée avec l'utilisateur — révisée après un bug réel constaté en test manuel)** :
- Chaque échéance de loyer correspond à un **mois calendaire complet** (1er au dernier jour). Seule la **première** est proratisée, et uniquement si `date_debut` ne tombe pas le 1er du mois — jamais en fonction du jour d'activation ni de `jour_echeance`, qui n'ont d'effet sur AUCUNE des deux lignes générées à l'activation.
- À l'activation d'un bail (`BauxService.activer()`), deux lignes de `paiements` sont générées dans la même transaction que le passage à `actif`, **toutes deux exigibles à `date_debut`** (l'entrée réelle dans les lieux, jamais la date d'activation administrative qui peut lui être largement postérieure — un bail peut rester en `brouillon` des semaines ou des mois après sa date de début contractuelle) :
  1. Dépôt de garantie, si `depot_garantie > 0` : `type=depot_garantie`, `montant=depot_garantie`, `date_echeance=date_debut`.
  2. Première échéance de loyer : `type=loyer`, `date_echeance=date_debut`. `montant = loyer_mensuel + (provisions_charges ?? 0)` si `date_debut` tombe le 1er du mois ; sinon proratisé du jour de `date_debut` jusqu'à la fin de ce mois calendaire (packages/core, `calculerMontantEcheanceEntree`, qui réutilise `calculerProrataOccupationPartielle` — la même fonction que la résiliation, renommée car son usage dépasse maintenant la seule sortie).
  - Les échéances suivantes ne sont **jamais** générées d'avance : elles seront produites par le job planifié quotidien du Module 6 (moteur d'alertes, `docs/backlog.md`), qui n'existe pas encore au moment de cette décision — c'est à ce moment-là que `jour_echeance` entrera enfin en jeu.
- Le dépôt de garantie (`type=depot_garantie`) ne compte **jamais** comme un impayé au sens des futures alertes/indicateurs (Module 6/7) — seules les échéances `type=loyer` (et `charges`) sont concernées par cette notion.

**Décision produit (prorata à la résiliation, tranchée avec l'utilisateur)** :
- À la résiliation (`BauxService.resilier()`), deux cas selon qu'une échéance de loyer couvre déjà ou non le mois calendaire de `date_fin` :
  - **Cas A — une échéance existe déjà pour ce mois** : elle est recalculée au prorata, **uniquement si son statut est encore `impaye` ou `partiel`** :
    `nouveau_montant = (loyer_mensuel + provisions_charges) × jours_occupes / jours_du_mois`, tronqué à deux décimales (jamais d'arrondi flottant, même convention que `montantEnCentimes`).
    **Convention légale à valeur de prorata temporis, non négociable sans nouvelle décision** : `jours_occupes` compte les jours **du début du mois jusqu'à `date_fin` inclus** — le jour du départ est facturé en entier, pas exclu. **Exception explicite** : si `date_debut` tombe dans le **même mois calendaire** que `date_fin` (bail résilié le mois même de son entrée — l'échéance couvrant ce mois est alors nécessairement l'échéance d'entrée, déjà proratisée depuis `date_debut`), `jours_occupes` se compte **depuis `date_debut`**, pas depuis le 1er du mois — sans quoi le montant serait proratisé une seconde fois sur une base déjà partielle (bug réel corrigé après revue financial-logic-reviewer : un bail entré et résilié le même jour facturait 238,80 € au lieu de 29,03 € pour un loyer de 900 €). `calculerProrataOccupationPartielle` reçoit toujours `date_debut` en troisième argument (`dateDebutOccupation`) ; cette exception ne s'applique — par construction de la fonction — que lorsque les deux dates tombent le même mois, sinon le comportement décrit ci-dessus (depuis le 1er du mois) reste inchangé.
    Si cette échéance est déjà réglée intégralement (`statut=paye`) au moment de la résiliation, elle **n'est pas touchée automatiquement** — voir `docs/backlog.md`, dette technique, pour le cas du trop-perçu non traité.
  - **Cas B — aucune échéance ne couvre ce mois** : `resilier()` **génère la ligne manquante**, toujours proratisée **depuis le 1er jour** du mois de `date_fin` (jamais depuis `date_activation` ni `date_debut`) — règle sans ambiguïté : le mois de `date_debut` est **exclusivement** traité par le Cas A (l'échéance d'entrée, toujours générée pour ce mois précis dès l'activation, voir décision ci-dessus), donc tout mois que le Cas B doit encore combler est nécessairement postérieur, occupé en continu depuis son 1er jour. `date_echeance=date_fin`, statut `impaye` par défaut. Aucune ligne n'est créée si le montant proratisé est nul.
    **Portée volontairement limitée** : seul le mois de `date_fin` est comblé. Si plusieurs mois consécutifs n'ont jamais eu d'échéance générée (écart de plusieurs mois entre l'activation et la résiliation, en l'absence du job du Module 6), les mois intermédiaires restent non facturés — un rattrapage multi-mois n'est pas traité ici, c'est le rôle du Module 6 une fois construit (voir `docs/backlog.md`, prérequis de conception posé sur ce module).

**Décision produit (clôture financière à la résiliation, chantier financier de la résiliation, conception 1, décisions de Jimmy du 2026-11-14 — commits `8b6fb9f` et `55708ef`)** : complète les deux cas ci-dessus. Calculs purs dans packages/core (`baux/cloture-financiere-resiliation.ts`, `calculerDecompositionEcheanceFin` dans `baux/echeances.ts`), relus par financial-logic-reviewer.
- **Date de fin obligatoire**, jamais future (409). Ordre des contrôles : 404 d'appartenance, 400 sans date, puis dans la transaction 409 (statut, fin avant le début, date future, plusieurs échéances le mois de fin) — tout est lu avant la première écriture.
- **Classement** des échéances `type=loyer` non archivées selon le **mois** de `date_echeance` (le jour n'intervient pas) : avant le mois de fin, mois de fin, mois strictement après.
- **Mois de fin** : au plus **une** échéance non archivée, sinon 409 explicite (plus de choix silencieux). Cas A impayé/partiel : `montant`, `loyer_hors_charges`, `charges` ET `statut` recalculés (charges proratisées par troncature, loyer hors charges = montant − charges, même règle que l'échéance d'entrée) ; payé : inchangé, trop-perçu = reçu − prorata signalé. Cas B : échéance créée **avec** sa décomposition, datée de `date_fin`. Une échéance du mois de fin **archivée auparavant** (même volontairement, ex. un mois offert) ne compte pas : le mois est dû, le Cas B en recrée une au prorata — comportement voulu (décision de Jimmy), à connaître avant de résilier.
- **Mois après la fin** : échéance **archivée** (`archived_at`, `updated_by`, `version`, comme `PaiementsService.archive()`) si elle n'a **aucun versement actif** (versements tous annulés compris) ; sinon **conservée**, montant inchangé, et tout le reçu est un trop-perçu signalé. Jamais de suppression, jamais de remboursement automatique.
- **Réponse** de `PATCH /baux/:id/resilier` : `tropPercu` (mois de fin, forme d'origine), `echeancesArchivees`, `echeancesConservees` (`paiementId`, `dateEcheance`, `montant`, `tropPercu`, `resteARembourser`), `tropPercuTotal` (brut) et `resteARembourserTotal` (net des remboursements actifs déjà saisis, paiement par paiement).
- **Remboursements en attente** (`GET /tableau-de-bord/remboursements-en-attente`) : mois de fin comme avant, plus les échéances d'un mois après la fin d'un bail résilié ou archivé ; chaque ligne est réduite des remboursements actifs **de son paiement** (`calculerResteARembourser`), jamais d'un total — pas de double compte. Plusieurs lignes possibles par bail.
- **Quittance** refusée (409) pour une échéance d'un mois après la `date_fin` d'un bail résilié ou archivé (`estEcheanceMoisNonDu`), après le contrôle d'appartenance ; le job des tâches ne crée plus de tâche « Quittance mensuelle » pour un tel mois. Les tâches déjà ouvertes avant le déploiement restent (génération refusée).
- **Concurrence** : `resilier()` et le job de génération verrouillent tous deux la ligne du bail (`SELECT … FOR UPDATE`) ; le job revérifie le statut sous verrou (voir « génération récurrente » ci-dessous). **Non protégé** : une échéance saisie à la main (`POST /paiements`) au même instant qu'une résiliation — action humaine, risque accepté.

**Décision produit (génération récurrente des échéances, Module 6, tranchée
avec l'utilisateur — prérequis posé lors du Module 5)** :
- Le job planifié quotidien (`docs/backlog.md`, Module 6) génère, pour tout
  bail `actif`/`preavis`, l'échéance de loyer du **mois calendaire
  courant** si elle n'existe pas déjà (même critère d'existence que Cas A/B
  ci-dessus : une échéance `type=loyer` dont `date_echeance` tombe dans ce
  mois, peu importe sa source — `activer()`, `resilier()`, ou une
  exécution antérieure du job — rend l'opération naturellement idempotente
  sans état supplémentaire à suivre). Montant = `loyer_mensuel +
  (provisions_charges ?? 0)` (`calculerMontantEcheanceLoyer`),
  `date_echeance = <mois-courant>-jour_echeance`, statut `impaye`.
- **Aucun rattrapage automatique des mois déjà écoulés avant la première
  exécution du job.** Si un bail actif depuis plusieurs mois n'a aucune
  échéance pour les mois antérieurs (aucun job n'existait encore pour les
  générer), ces mois-là ne sont **jamais** comblés automatiquement — ni au
  premier passage du job, ni plus tard. Raison : la quasi-totalité des
  loyers concernés (usage réel de l'application) ont très probablement déjà
  été perçus hors logiciel, faute d'outil pour les tracer plus tôt ; les
  facturer automatiquement créerait de fausses lignes `impaye` et de
  fausses alertes. Le rattrapage de ces mois-là reste une action
  **manuelle et explicite** de l'utilisateur, via le formulaire de création
  de paiement existant (Module 5), avec le statut qu'il sait être le bon
  (`paye` ou `impaye`) — jamais une décision automatique du système.
- **Le mois courant, lui, n'est jamais sauté** — y compris à la toute
  première exécution du job, même si `jour_echeance` est déjà dépassé dans
  ce mois (ex. job déployé le 20 avec `jour_echeance=5`) : l'échéance du
  mois courant est générée quand même, datée du `jour_echeance` déjà passé
  (donc immédiatement visible comme en retard) — seuls les mois
  **antérieurs** au mois courant au moment de la première exécution sont
  concernés par la règle de non-rattrapage ci-dessus, jamais le mois en
  cours.
- Garde-fou : le job ne génère jamais une échéance pour un mois antérieur
  au mois de `date_debut` du bail (n'a de sens que si un bail est passé
  `actif` avec une `date_debut` future — cas normalement inexistant en
  usage correct, mais évite une échéance absurde le cas échéant).
- Verrou (2026-11-14, commit `55708ef`) : chaque bail est traité dans une
  transaction qui commence par `SELECT … FOR UPDATE` sur sa ligne, statut
  `actif`/`preavis` revérifié. Une résiliation en cours fait attendre le
  job ; à la reprise (READ COMMITTED), le bail est `resilie` et rien n'est
  inséré. Pour un bail **actif**, le job ne regarde toujours **pas**
  `date_fin` : il génère le mois courant même si la fin est connue
  (décision 8 du 2026-11-15). Pour un bail **en préavis**, voir ci-dessous.

**Décision produit (vrai préavis, résiliation conception 2, décisions de
Jimmy du 2026-11-15 — commits `92e52a3`, `763ad2d`, `02478d0`, `9c6f8ed`,
`4a6bb29`)** : textes lus par Jimmy, loi n° 89-462 art. 15 (vide) et
art. 25-8 (meublé). Calculs purs dans packages/core
(`baux/preavis.ts`), relus par financial-logic-reviewer ; stockage dans
`bail_preavis` (section suivante).
- **Déclaration** (`POST /baux/:id/preavis`, bail `actif` seulement) :
  auteur, date de réception, mode de remise facultatif, durée (1 à 6
  mois, proposée par `dureePreavisProposee`, modifiable), motif de préavis
  réduit (congé du locataire sur un bail vide seulement), date de fin
  **confirmée par l'utilisateur** (la date proposée n'est jamais présentée
  comme certaine). Contrôles (`validerDeclarationPreavis`, 400) : dates
  valides, fin ≥ réception, réception ≥ début du bail. Aucun contrôle de
  validité juridique du congé (décision 5). Le bail passe `preavis`,
  `date_fin` reçoit la date de fin.
- **Correction** (`PATCH /baux/:id/preavis`) : à tout moment tant que le
  bail est en préavis ; **annulation** (`PATCH /baux/:id/preavis/annuler`)
  jusqu'à la date de fin incluse (heure de Paris), 409 ensuite. Le bail
  redevient `actif` avec sa `date_fin` d'avant le préavis.
- **Ordre des contrôles** : 404 d'appartenance, 400 de cohérence, puis dans
  une transaction qui verrouille le bail (`SELECT … FOR UPDATE`, même
  verrou que le job, `resilier()` et `update()`) : 409 (statut, préavis
  déjà en cours ou absent, préavis incohérent — `baux.date_fin` différente
  de celle du préavis actif —, loyer ou jour d'échéance manquant, mois
  déjà remboursé).
- **Job** (`echeanceRecurrenteAGenerer`) : pour un bail `preavis`, mois
  courant plein avant le mois de fin, **au prorata** le mois de fin
  (`calculerDecompositionEcheanceFin`, même règle que la résiliation),
  **rien** après. Même règle pour un congé du bailleur : le dernier mois se
  ramène au départ réel à la résiliation. Un bail `preavis` sans
  `date_fin` est une incohérence : erreur journalisée, les autres baux
  sont traités.
- **Réalignement** des échéances `type=loyer` non archivées à chaque
  action (`planRealignementEcheances`, qui lit aussi les dates des
  échéances `type=loyer` archivées, pour les mois à venir ci-dessous),
  dans la même transaction :
  - déclaration et date avancée : règles de la clôture financière
    (conception 1) sur la nouvelle fin — mois de fin au prorata s'il est
    impayé ou partiel, inchangé s'il est payé (trop-perçu signalé) ; mois
    suivants archivés sans versement actif, sinon gardés avec tout le reçu
    en trop-perçu ;
  - date reculée et annulation : chaque mois redevenu dû est remis plein
    et le nouveau mois de fin au nouveau prorata, **même payés** (ils
    repassent partiels, décision 9) ; les mois manquants sont créés
    jusqu'au mois courant ; une échéance archivée n'est jamais
    désarchivée (le mois est recréé) ; au-delà du mois courant, un mois
    redevenu dû (ou le nouveau mois de fin, au prorata) est aussi recréé
    s'il a une échéance archivée et aucune non archivée (correctif du
    défaut B, 2026-12-03 : le job, qui compte aussi les échéances
    archivées du mois, ne le générerait jamais) ; un mois à venir sans
    aucune échéance reste généré par le job ;
  - **option (b)** de ce correctif (décision du 2026-12-03, 14 h 32) :
    seules comptent les échéances archivées **à partir de la déclaration
    du préavis en cours** (`paiements.archived_at >=
    bail_preavis.declaree_le`, deux `timestamptz` : comparaison
    d'instants, sans passer par la date de Paris ;
    `datesArchiveesDuPreavisEnCours`). Préavis en cours : la ligne active
    (à instant égal, avant une ligne close), puis, en remontant, chaque
    ligne précédente close `corrige` ; la référence est la `declaree_le`
    de la première ligne de cette chaîne (une ligne `annule` ou `resilie`
    l'arrête). Sans ligne active (réparation 1a, préavis manquant ;
    décision D2 (i) du 2026-12-03) : aucun préavis en cours, aucun mois à
    venir recréé (les mois passés restent créés par la boucle jusqu'au mois
    courant). Une échéance archivée avant (franchise, mois non dû,
    préavis antérieur) n'est jamais recréée. Une action de préavis
    (déclaration, correction, annulation, réparation) horodate ses
    archivages d'échéances et la `declaree_le` d'une ligne insérée avec le
    **même instant** ;
  - **D1 (i)**, décision du 2026-12-03, 14 h 58 : règle exacte
    `archived_at >= declaree_le`, sans tolérance. Les préavis déclarés
    avant le correctif (`e9fb964`) archivaient leurs échéances quelques
    millisecondes avant d'écrire leur `declaree_le` : ces mois ne sont
    donc pas recréés. Les requêtes 14 (archivages concernés) et 15 (mois
    dus restés sans échéance, mois à venir compris) du script de contrôle
    de production le vérifient, en lecture seule, avant chaque
    déploiement ;
  - **D2 (i)** : la réparation 1a (préavis manquant, sans ligne active) ne
    recrée aucun mois à venir. Un mois à venir archivé reste alors sans
    échéance active, et le job ne le génère pas : il est à recréer à la
    main dans Finances s'il est dû ;
  - **D3** (confirmé) : un mois archivé à la main **pendant** le préavis
    (après sa déclaration) est recréé, plein et impayé, à l'annulation ou
    au recul, puisqu'il redevient dû ;
  - **décision 15** : si un mois à remonter a un trop-perçu déjà
    remboursé (remboursement actif sur son paiement), l'action entière est
    **refusée (409)** — corriger d'abord le remboursement. Le statut d'une
    échéance reste calculé sur les versements, jamais sur le reçu net ;
  - aucune échéance d'un mois antérieur à l'ancien mois de fin n'est
    touchée ; deux échéances non archivées dans un mois recalculé : 409.
  - Réponse : `realignement` (échéances recalculées, archivées, gardées,
    créées, trop-perçu du mois de fin, `tropPercuTotal`,
    `resteARembourserTotal`), totaux **de cette action seulement** ; le
    desktop les affiche (« Pour cette action : … ») sans les conserver.
- **Résiliation d'un bail en préavis** : date de fin **au plus tard à la
  fin du préavis** (409 au-delà : indemnité d'occupation, à gérer à part,
  décision 10) ; avant = relocation anticipée. Refusée (409) si le préavis
  est incohérent. La ligne active de `bail_preavis` est archivée avec
  `motif_fin = 'resilie'`. Le reste suit la clôture financière ci-dessus.
- **`PATCH /baux/:id`** : `dateFin` refusée (409) pour un bail en préavis
  (passer par la correction du préavis, décision 12), toujours modifiable
  pour un bail actif ; la mise à jour prend le verrou du bail.
- **Inchangés** : révision IRL et régularisation automatique, baux `actif`
  seulement (décision 11, en attendant l'ADIL).

**Décision produit (taux d'occupation, Module 7, tranchée avec
l'utilisateur)** : pour un appartement, sur une période donnée,
`calculerTauxOccupation`/`calculerJoursOccupes` (packages/core)
reconstituent l'occupation réelle depuis l'historique complet des baux
(pas seulement le bail courant) :
- Un bail ne contribue que si `date_activation` n'est pas `null` — un bail
  jamais activé (`brouillon`, y compris archivé directement depuis
  `brouillon`) n'a jamais été réellement occupé, quel que soit son
  `statut` actuel.
- Un bail contributeur occupe `[date_debut, date_fin]` — un bail `preavis`
  compte occupé jusqu'à sa `date_fin` **exactement comme n'importe quel
  bail dont `date_fin` est renseignée**, jamais tronqué à la date du jour
  (aucun traitement spécial par statut n'est nécessaire, ni souhaitable).
  Si `date_fin` est absente (bail encore `actif`/`preavis` en cours, ou
  cas rare d'un bail déjà `resilie`/`archive` sans `date_fin` renseignée —
  `ResilierBailDto.dateFin` était optionnel jusqu'au commit `55708ef` du
  2026-11-14 — des baux résiliés avant peuvent encore n'en avoir aucune), l'occupation est considérée se
  prolonger au moins jusqu'à la fin de la période demandée : exact pour un
  bail réellement en cours, **approximation optimiste assumée** pour le
  cas rare d'une résiliation sans date renseignée (voir `docs/backlog.md`,
  dette technique sur l'absence de validation `date_fin`).
- Les intervalles de tous les baux contributeurs sont fusionnés en une
  **vraie union** (jamais une simple somme des durées) avant de compter les
  jours : deux baux qui se chevaucheraient dans les données (saisie
  erronée, ou chevauchement volontaire lors d'une transition de locataire)
  ne comptent jamais deux fois le même jour occupé.
- Agrégation SCI/immeuble : moyenne des taux d'occupation par appartement,
  pondérée par le nombre de jours de la période (identique pour tous les
  appartements dans la pratique, puisque tous calculés sur la même
  période demandée).

## bail_preavis
Préavis d'un bail (2026-11-15, migration 0079, résiliation conception 2
« vrai préavis », décisions de Jimmy du même jour) : congé du locataire ou
du bailleur, daté, gardé comme trace — c'est un acte juridique (loi
n° 89-462, art. 15 pour le vide, art. 25-8 pour le meublé). Même modèle
que `garant_remise_bail` : une ligne active par bail, une correction
archive la ligne active et en insère une nouvelle. **Hors publication et
hors PowerSync**, lue par l'API uniquement : le desktop voit le préavis par
`baux.statut` et `baux.date_fin`, déjà synchronisés (stream `baux`) — aucun
redéploiement PowerSync.
| Champ | Type | Description |
|---|---|---|
| bail_id | uuid, FK `baux` | |
| organisation_id | uuid, FK `organisations` | Dénormalisé (scoping sans jointure), comme `garant_remise_bail` |
| auteur | enum `preavis_auteur` | `locataire` \| `bailleur` |
| date_reception | date | Point de départ du préavis : réception de la LRAR, signification par commissaire de justice ou remise en main propre |
| mode_remise | enum `preavis_mode_remise`, nullable | `lrar` \| `commissaire_justice` \| `main_propre` — facultatif, trace seulement |
| duree_mois | integer, CHECK 1 à 6 | Durée **proposée** par Briky (`dureePreavisProposee`, packages/core : vide — locataire 3, ou 1 avec un motif ; bailleur 6 ; meublé — locataire 1, bailleur 3), modifiable |
| motif_reduit | enum `preavis_motif_reduit`, nullable | Motif de préavis réduit (art. 15 I, 1° à 5°) : `zone_tendue` \| `premier_emploi` \| `mutation` \| `perte_emploi` \| `nouvel_emploi_apres_perte` \| `sante` \| `violences` \| `rsa_aah` \| `logement_social`. CHECK `bail_preavis_motif_reduit_locataire` : toujours NULL pour un congé du bailleur ; « congé du locataire sur un bail vide seulement » est vérifié par le service (le type de bail est dans `baux`) |
| date_fin_proposee | date | Calculée par Briky (`dateFinPreavisProposee` : réception + durée, ramenée au dernier jour du mois si besoin), gardée pour trace — **jamais présentée comme certaine** (dernier jour exact du préavis : question ADIL) |
| date_fin | date, CHECK ≥ `date_reception` | Date de fin **confirmée ou corrigée par Jimmy** ; recopiée dans `baux.date_fin` |
| date_fin_bail_avant | date, nullable | Valeur de `baux.date_fin` avant la déclaration, rétablie à l'annulation |
| motif_fin | enum `preavis_motif_fin`, nullable | `corrige` \| `annule` \| `resilie` — pourquoi la ligne n'est plus active. CHECK `bail_preavis_archivage_coherent` : posé si et seulement si `archived_at` l'est |
| accord_annulation_autre_partie | boolean, nullable | Migration 0089 (point 32, décision 2 de Jimmy du 2026-12-19) : « accord de l'autre partie obtenu », case obligatoire de « Annuler le préavis » (`PATCH /baux/:id/preavis/annuler`, corps `{ accordAutrePartie: true, dateAccord }`, 400 sinon), posée à l'archivage `annule`. NULL : autres motifs, annulations antérieures à 0089, clôture par la réparation d'un préavis incohérent |
| date_accord_annulation | date, nullable | Migration 0089 : date de cet accord ; pas avant `date_reception`, pas après aujourd'hui (Paris), 400 sinon. CHECK `bail_preavis_accord_annulation` : les deux colonnes NULL, ou `motif_fin = 'annule'`, accord `true` et date renseignée. Figées ensuite comme le reste de la ligne (trigger de 0079 : une ligne archivée ne change plus) |
| declaree_le | timestamptz | Posé par le serveur |
| declaree_par | uuid, FK `utilisateurs` | Auteur de la déclaration |
| archived_at | timestamptz, nullable | Posé à la correction, à l'annulation ou à la résiliation (avec `motif_fin`) |

**Cycle de vie et lien avec `baux`** (cohérence tenue par le service, une
CHECK ne lisant pas une autre table) :
- **déclaration** (« Préavis reçu », bail `actif`) : insertion d'une ligne
  active ; `baux.statut` passe à `preavis`, `baux.date_fin` reçoit
  `date_fin` (l'ancienne valeur va dans `date_fin_bail_avant`) ;
- **correction** (date de fin avancée ou reculée, autre durée…) : la ligne
  active est archivée avec `motif_fin = 'corrige'`, une nouvelle ligne est
  insérée (même `date_fin_bail_avant`) ; `baux.date_fin` suit ;
- **annulation** (jusqu'à la date de fin incluse) : la ligne active est
  archivée avec `motif_fin = 'annule'` ; `baux.statut` revient à `actif`,
  `baux.date_fin` reprend `date_fin_bail_avant` ;
- **résiliation** du bail : la ligne active est archivée avec
  `motif_fin = 'resilie'`.

À chaque déclaration, correction ou annulation, les échéances de loyer sont
réalignées (`planRealignementEcheances`, packages/core), et le job ne génère
plus rien après le mois de `date_fin` d'un bail en préavis
(`echeanceRecurrenteAGenerer`) — règles détaillées dans la section `baux`,
« Décision produit (vrai préavis) ».

Garanties portées par la base (triggers posés à la main dans la migration
0079) : aucune suppression (`bail_preavis_sans_suppression`) ni vidage
(`bail_preavis_sans_vidage`) ; une ligne n'est jamais modifiée, sauf pour
être archivée une seule fois avec son `motif_fin`
(`bail_preavis_sans_modification`), erreur `restrict_violation` sinon. Index
unique partiel `bail_preavis_actif_unique` : un seul préavis actif par bail ;
index `bail_preavis_historique_idx` sur `bail_id`.

**Cohérence contrôlée par la carte « Préavis à régulariser »**
(`GET /tableau-de-bord/preavis-a-regulariser`, `9943769`, 2026-11-28) : un
bail est en préavis si et seulement s'il a une ligne active, et
`baux.date_fin` = sa `date_fin`. Motifs calculés par
`classerPreavisARegulariser` (packages/core) : « préavis incohérent »
(prioritaire ; forme 1 sans préavis actif, forme 2 dates divergentes,
forme 3 préavis resté ouvert hors préavis) et « préavis échu » (lendemain
de la date de fin, bail en préavis cohérent). Pas de type d'alerte ni de
tâche ; un bail sort de la liste à la résiliation ou quand les données
redeviennent cohérentes.

**Réparation d'un préavis incohérent** (`POST /baux/:id/preavis/reparer`,
`a09d573` et `271950d`, 2026-11-29/30) : ordre 404 → 400 → verrou du
bail → reclassement (409 si la forme ou une date vue à l'écran a changé).
Forme 1 : nouvelle ligne (date de fin d'origine reprise de la dernière
ligne archivée). Forme 2 : `baux.date_fin` alignée (2a), ou ligne archivée
`corrige` et nouvelle ligne à la date du bail (2b). Forme 3 : clôture avec
`annule` (bail actif ou brouillon) ou `resilie` (résilié ; archivé si
`date_resiliation`) ; sur un bail **actif**, échéances réalignées comme une
annulation. Mois sautés pendant une date de fin vide recréés
(`echeancesSauteesACreer`), plafond de 12 créations ; refus en cas de
révision de loyer pendant la période (Q8/Q9) ou d'une échéance payée
datée après la nouvelle fin quand la réparation crée un mois (Q10).
Depuis le correctif du défaut B (2026-12-03), les mois à venir recréés
par un recul (2b, clôture sur bail actif) comptent dans le plafond de 12
et comme « mois créé » pour Q10 : une réparation qui ne créait rien peut
désormais être refusée par Q10 si un mois à venir archivé est recréé et
qu'une échéance payée est datée après la nouvelle fin (voulu : prudence
de l'outil de réparation, décision du 2026-12-03). Même règle de
l'option (b) dans l'aperçu et la réparation : seules les échéances
archivées depuis la déclaration du préavis en cours sont recréées (forme
1, sans ligne active : aucun mois à venir recréé, décision D2 (i) du
2026-12-03).
Aperçu en lecture seule `POST /baux/:id/preavis/reparer/apercu` ; la
réparation reçoit la liste vue (`echeancesACreerVues`) et répond 409 « Les
échéances à créer ont changé depuis l'affichage : rechargez la fiche. » si
elle a changé. Trace d'audit `reparation` (échéances créées). Aucune
nouvelle valeur d'enum.

## bail_sortie
Sortie du locataire : remise des clés et restitution du dépôt de garantie
(2026-11-30, migration 0080, petites suites, commit 11, décisions de Jimmy
du même jour ; loi n° 89-462, art. 22, applicable au meublé par
l'art. 25-3). **Hors publication et hors PowerSync**, lue et écrite par
l'API uniquement (`/baux/:id/sortie`). Une ligne active par bail, corrigée
en place avec contrôle de version, archivée sans désarchivage.
**Rien de calculé n'est stocké** : date limite de restitution, plafond de la
provision, date limite du solde et majoration sont recalculés à chaque
lecture par packages/core (`baux/restitution-depot.ts`,
`baux/restitution-depot-entrees.ts`). La majoration n'est qu'**indicative** :
affichée, jamais écrite (décision 11.15).
| Champ | Type | Description |
|---|---|---|
| bail_id | uuid, FK `baux` | |
| organisation_id | uuid, FK `organisations` | Dénormalisé (scoping sans jointure), comme `bail_preavis` |
| date_remise_cles | date, NOT NULL | Point de départ du délai de restitution. Pour une LRAR : date de réception, saisie librement (décision 11.1 ; à l'écran « en cas de doute, retenez la plus ancienne ») |
| mode_remise_cles | enum `bail_sortie_mode_remise_cles`, NOT NULL | `main_propre` | `lrar` |
| nouvelle_adresse_locataire | text, nullable | Préremplie à l'écran depuis `etats_des_lieux.nouvelle_adresse_locataire`, modifiable. Jamais copiée en clair dans `journal_audit` (seulement sa présence) |
| adresse_transmise_le | date, nullable | Sert seulement à **signaler** que la majoration peut ne pas être due (al. 7, 2ᵉ phrase ; décision 11.2). CHECK `bail_sortie_adresse_transmise_avec_adresse` : jamais sans adresse |
| etat_des_lieux_sortie | enum `bail_sortie_etat_des_lieux`, NOT NULL, défaut `non_renseigne` | `conforme` | `non_conforme` | `non_renseigne` — **déclaré** par Jimmy, jamais calculé. Délai d'un mois seulement si `conforme`, sinon deux mois (décision 11.6) |
| provision_conservee | decimal(10,2), nullable | Immeuble collectif seulement (`bien.type_habitat = 'collectif'`, décision 11.7), au plus 20 % du dépôt **réellement reçu** (versements actifs des échéances `depot_garantie`, décision 11.8), plafond arrondi au centime inférieur. Contrôlé par le service sous le verrou du bail (une CHECK ne lit pas les versements). CHECK `bail_sortie_provision_positive` : ≥ 0 |
| date_approbation_comptes_immeuble | date, nullable | Point de départ du délai du solde (un mois) ; vide : « Date d'approbation des comptes à saisir » (décision 11.10) |
| solde_immediat_convenu | boolean, NOT NULL, défaut `false` | « les parties peuvent amiablement convenir de solder immédiatement l'ensemble des comptes » (al. 5). CHECK `bail_sortie_solde_immediat_sans_provision` : pas de provision dans ce cas |

**Règles du service** (`SortieLocataireService`) : 404 si le bail n'est pas
dans l'organisation ; puis, sous le verrou du bail (`SELECT … FOR UPDATE`),
409 si le bail n'est ni en préavis ni résilié (enregistrer) ou ni en
préavis, ni résilié, ni archivé (modifier : un bail archivé avant
l'approbation des comptes doit pouvoir recevoir cette date), si
une sortie active existe déjà (enregistrer), s'il n'y en a pas (modifier,
archiver) ou si la version envoyée n'est plus la bonne (modifier) ; puis 400
pour une saisie incohérente (remise des clés dans le futur ou avant le début
du bail, date de transmission sans adresse, provision refusée par
`verifierProvision`). L'archivage est permis quel que soit le statut du bail.

**Situation de restitution** (lecture `GET /baux/:id/sortie`) : principal =
dépôt reçu − provision, dû au plus tard à la remise + 1 ou 2 mois (même
quantième, sinon dernier jour du mois, décision 11.5) ; solde = provision,
dû un mois après l'approbation des comptes. « Réglé » = remboursé + retenues
justifiées hors provision (remboursements `depot_garantie` non archivés) ;
la date de règlement est le jour où le cumul atteint la somme due.
Majoration indicative : 10 % du loyer hors charges en vigueur à la remise
des clés (`baux.loyer_mensuel`, ou le « loyer avant » de la première
révision prenant effet après la remise ; décision 11.11) par période
mensuelle commencée en retard, la première commençant le lendemain de la
date limite (décisions 11.12 à 11.14), total arrondi au centime supérieur.
Loyer non renseigné : délais et montants calculés, seule la majoration est
retirée (message). Situation incalculable (donnée devenue incohérente) :
message affiché, jamais d'erreur 500.
Carte calculée « Sorties à régulariser » au tableau de bord
(`GET /tableau-de-bord/sorties-a-regulariser`, décision 11.16, élargie et
renommée au commit 8, `68997d2`) : une ligne par bail tant qu'une
restitution est due, qu'une régularisation des charges de sortie est à
faire OU que le signalement Q2 est présent (depuis `ba69beb`, voir plus
bas) (`{ restitution, regularisationCharges, signalementApprobation,
anomalie }`) ; une anomalie garde la ligne (date limite et message),
jamais retirée en silence.

**Régularisation des charges de sortie** (`68997d2`, décisions de Jimmy
du 2026-12-01) : champ `regularisationCharges` de `GET /baux/:id/sortie`,
calculé par `regularisationSortieAFaire` (packages/core), jamais stocké,
sans tâche ni type :
- rien sans sortie active (bail résilié sans remise des clés saisie) ni
  sans date de fin ;
- `sans_provisions` si le bail n'a jamais eu de provisions
  (`bailAEuDesProvisions` : `baux.provisions_charges` > 0, ou une échéance
  de loyer non archivée à part de charges figée > 0, ou une échéance
  `charges` non archivée de montant > 0 — mêmes échéances que le calcul
  du bilan ; une échéance de loyer sans décomposition ne compte pas) ;
- `a_faire` tant que le dernier bilan du bail est absent ou antérieur à
  `baux.date_fin` : période du lendemain du dernier bilan (ou du début du
  bail) à la date de fin, avec la date limite de restitution du dépôt ;
  nature « provisoire » en immeuble collectif avec une provision conservée
  (et sans solde immédiat convenu), « unique » sinon ;
- `definitive_a_faire` (immeuble collectif avec provision, bilan
  provisoire fait) tant que le solde du dépôt n'est pas réglé : la
  régularisation définitive se saisit comme solde du dépôt (remboursement
  existant), au plus tard un mois après l'approbation des comptes, ou
  « Date d'approbation des comptes à saisir » ;
- `faite` sinon (calculer le bilan suffit à fermer le signalement).

**Passage à « faite » en immeuble collectif avec provision** (décisions de
Jimmy du 2026-12-03, 16 h 42, et du 2026-12-04, 08 h 40 ; `ba69beb`) :
l'état passe de `definitive_a_faire` à `faite` dès que le **solde du
dépôt est réglé** (`situation.solde.dateReglement`). « Réglé » = cumul des
remboursements et des retenues justifiées sur le solde ; une retenue au
motif `provision_immeuble_collectif` n'entre pas dans ce cumul.
- **Q1** : un solde entièrement remboursé, sans retenue, passe à
  « faite » sans justificatif. C'est voulu.
- **Q2** : un solde réglé **sans** date d'approbation des comptes saisie
  est accepté, sans refus. La régularisation passe à « faite », avec un
  signalement **non bloquant**, calculé et jamais stocké
  (`signalementSoldeAvantApprobation`, packages/core) : « Solde du dépôt
  réglé le JJ/MM/AAAA avant la saisie de la date d'approbation des comptes
  de l'immeuble : saisissez cette date pour vérifier la régularisation
  définitive. »
  - **Conditions** : immeuble collectif, provision conservée > 0, pas de
    solde immédiat convenu, solde réglé, aucune date d'approbation, et
    régularisation à l'état `faite`.
  - **Exposition** : champ `signalementApprobation` de
    `GET /baux/:id/sortie` et de chaque ligne de la carte « Sorties à
    régulariser ». La carte garde la ligne tant que la date n'est pas
    saisie : elle est retirée par la saisie de la date ou par l'archivage
    de la sortie.
  - **Hors du signalement** : une date d'approbation saisie après coup,
    même postérieure au règlement (cas non décidé, backlog).
- **Q3** : « faite » ne concerne **que le dépôt**. Un complément dû par le
  locataire au-delà de la provision n'est pas enregistré par Briky : le
  bailleur doit le saisir à part, sans avertissement automatique
  (l'avertissement est au backlog).
- **Q4** : la retenue de régularisation définitive utilise le motif
  **existant** « Charges impayées » (`charges_impayees`). Il n'y a ni
  nouvelle valeur d'énumération, ni migration. Le formulaire « Restituer
  le dépôt » affiche, pour le **solde seulement**, le texte d'aide
  `AIDE_RETENUE_REGULARISATION_DEFINITIVE`
  (`apps/desktop/src/renderer/src/lib/textes-sortie-locataire.ts`) :
  « Solde du dépôt (régularisation définitive des charges) : si cette
  régularisation fait apparaître des charges dues par le locataire, vous
  pouvez les retenir sur ce solde, dans sa limite, avec le motif
  « Charges impayées ». Justificatif attendu : le décompte de
  régularisation établi d'après les comptes approuvés de l'immeuble.
  L'application accepte tout document : vérifiez qu'il justifie bien le
  montant retenu. »

Les questions Q1 à Q4 sont posées à l'ADIL
(docs/questions-adil-sortie-et-preavis.md, section D).

Garanties portées par la base (posées à la main dans la migration 0080) :
aucune suppression ni vidage (triggers `BEFORE DELETE` et
`BEFORE TRUNCATE`, fonction `bail_sortie_interdire_suppression`). Index
unique partiel `bail_sortie_active_unique` : une seule sortie active par
bail ; index `bail_sortie_historique_idx` sur `bail_id`.

## bail_locataires
Table de liaison pour gérer la colocation.
| Champ | Type | Description |
|---|---|---|
| role | enum | `titulaire` \| `colocataire` |
| date_effet_conge | date, nullable | Date d'effet du congé donné par ce locataire (2026-11-08, migration 0078, chantier garants). Sert à afficher la fin d'engagement de sa caution en colocation (loi n° 89-462, art. 8-1, VI). Distincte d'`archived_at`, date de retrait du lien dans l'appli. Saisie par `PATCH /bail-locataires/:id` (vidable avec `null`, aussi sur un lien déjà retiré) ou avec le retrait (`PATCH /bail-locataires/:id/archiver`, facultative, date future acceptée : le colocataire peut partir avant la fin de son préavis) — commit `c7df5ff`. Synchronisé par le stream PowerSync `bail_locataires` |

**Unicité du titulaire (2026-08-31, Module Tâches — extension notifications)** :
index unique partiel `bail_locataires_bail_id_titulaire_actif_unique` sur
`(bail_id) WHERE role = 'titulaire' AND archived_at IS NULL` — au plus un
titulaire non archivé à la fois par bail, quel que soit son statut. Non
scopé par statut de bail (contrairement à `baux_appartement_id_actif_unique`) :
un index partiel ne peut référencer que les colonnes de sa propre table, et
il n'y a de toute façon aucune raison légitime qu'un bail ait plus d'un
titulaire actif, quel que soit son statut. Audit de données réalisé avant
l'ajout (2026-08-31) : zéro bail actif/préavis sur Scaleway au moment de
l'ajout, aucun risque de violation par une donnée réelle. Le cas **zéro
titulaire** (bail avec uniquement des `colocataire`) reste possible et
volontairement non contraint — la résolution du titulaire pour une
notification (`TachesJobService`) doit le gérer explicitement (retourne
`null`, jamais une erreur), voir section tâches ci-dessus.

## documents
| Champ | Type | Description |
|---|---|---|
| entite_type | enum | `sci` \| `immeuble` \| `bien` \| `appartement` \| `locataire` \| `bail` \| `etat_des_lieux` \| `garant` — lien polymorphe. Pas de contrainte de clé étrangère possible (8 tables cibles) : `DocumentsService.verifierEntiteExiste()` vérifie applicativement que `entite_id` existe bien dans la table correspondant à `entite_type` avant d'insérer. `etat_des_lieux` ajouté pour les photos prises pendant la saisie numérique (module État des lieux, 2026-08-03). `garant` ajouté le 2026-08-24 (checklist documentaire, pièce d'identité du garant). `bien` ajouté le 2026-08-26 (migration bien) : seul chemin possible pour rattacher un document à un bien non-immeuble (maison, parking, bureau, local_commercial) ou à un immeuble créé après cette date via `BienService` — `immeuble` reste réservé aux documents déjà rattachés à une ligne `immeubles` existante (table conservée, voir section `bien` ci-dessous) |
| entite_id | uuid | Voir `entite_type` ci-dessus |
| categorie | enum | `bail` \| `assurance` \| `etat_des_lieux` \| `diagnostic` \| `dpe` \| `elec_gaz` \| `crep_plomb` \| `erp` \| `piece_identite` \| `rib` \| `caf` \| `quittance` \| `courrier` \| `photo` \| `fiche_de_paie` \| `contrat_travail` \| `avis_imposition` \| `signature` \| `etat_des_lieux_docx` \| `etat_des_lieux_pdf` \| `etat_des_lieux_entree_papier` — `diagnostic` reste le seau générique pour tout diagnostic non encore distingué (ex. amiante, hors périmètre à ce jour) ; `dpe`/`elec_gaz`/`crep_plomb`/`erp` existent en valeurs dédiées uniquement pour permettre à `BailDocumentDocxService` de détecter leur présence en pièce annexée — aucun résultat structuré stocké ici (voir table `diagnostics`, 1:1 avec `documents`, encore non reliée à aucun module/UI à ce jour). `fiche_de_paie`/`contrat_travail`/`avis_imposition` ajoutées le 2026-09-15 (checklist documentaire candidat, voir section `candidat` ci-dessous). `signature` ajoutée le 2026-10-24 (chantier Signatures, voir section `etat_des_lieux_signature` ci-dessous) : toujours `entiteType='etat_des_lieux'`, l'image étant référencée par `etat_des_lieux_signature.document_id`, jamais affichée par ailleurs. `etat_des_lieux_entree_papier` ajoutée le 2026-11-06 (migration 0075) : scan PDF d'une entrée papier, catégorie réservée, voir section `etat_des_lieux_entree_papier`. `contrat_cautionnement_visale` et `acte_cautionnement_signe` ajoutées le 2026-11-08 (migration 0078, chantier garants) : pièces d'un garant (`entite_type = 'garant'`), le PDF du contrat Visale et le scan de l'acte de cautionnement signé |
| statut | enum | `valide` \| `expire` \| `archive` — voir décision produit ci-dessous : `archive` seul est réellement écrit en base, `valide`/`expire` sont calculés à la lecture |
| date_expiration | date, nullable | Alimente le moteur d'alertes (Module 6) et le calcul de `statut` |
| nom_fichier | text | Nom original du fichier, affiché et utilisé pour la recherche plein texte de l'écran Documents |
| mime_type | text | Type MIME déclaré à l'upload, renvoyé tel quel au téléchargement (`Content-Type`) |
| taille_octets | integer | Taille du fichier original (avant chiffrement). Une photo JPEG est stockée **sans position GPS** depuis la décision 11 (défaut C2, `retirerPositionGps`, à chaque envoi et nouvelle version) : position effacée par des zéros, sans ré-encodage, date de prise de vue gardée — taille inchangée. Photos stockées avant : non touchées |
| chemin_stockage | text | Clé/chemin du blob chiffré sur le stockage configuré (voir décision ci-dessous) — `documents/<entite_type>/<entite_id>/<id>.enc`, interne à `DocumentsService`/`DocumentStorageService` |
| etat_des_lieux_piece_type | enum, nullable | `entree` \| `sejour` \| `cuisine` \| `chambre` \| `salle_de_bain` \| `wc` \| `autre` — significatif uniquement quand `entite_type = 'etat_des_lieux'` (photos prises depuis le parcours mobile pas-à-pas, un bouton "+ Photo" par pièce). Ajouté le 2026-08-07 : corrige un trou identifié en test manuel (photo visible dans Documents mais pas rattachée à sa pièce en relecture desktop) |
| etat_des_lieux_piece_numero | integer, nullable | Numéro d'instance pour chambre/salle_de_bain/wc/autre (null pour entrée/séjour/cuisine, pièces à instance unique) |
| etat_des_lieux_phase | enum, nullable | `entree` \| `sortie` (`etat_des_lieux_phase`, même enum que `etat_des_lieux_signature.phase`) — distingue une photo prise à la visite d'entrée de celle prise à la sortie, significatif uniquement quand `entite_type = 'etat_des_lieux'`. Ajouté le 2026-10-24 (chantier Signatures) : corrige un trou où toutes les photos d'une pièce étaient mélangées sans notion de phase (`EtatDesLieuxDocumentDocxService.idsPhotos`), condition nécessaire pour que le verrou posé par la signature d'entrée puisse bloquer les photos de l'entrée sans bloquer celles de la sortie. Posé automatiquement à l'upload selon la phase en cours, jamais transmis par le client ; `NULL` pour les lignes historiques (aucune migration de données rétroactive). Document généré (2026-11-05) : les photos de chaque pièce y sont groupées en « Photos à l'entrée » puis « Photos à la sortie », `NULL` comptant comme `entree` ; le document d'entrée n'inclut jamais une photo `sortie` (`photos-par-phase.ts`) |
| candidat_role | enum, nullable | `candidat` \| `garant` (`document_candidat_role`) — distingue un document du candidat lui-même de celui de son garant (le garant d'un candidat n'est pas une entité `garant` réelle, juste `garant_nom`/`garant_revenu_mensuel_net` en texte sur `candidat`). Obligatoire quand `entite_type = 'candidat'`, interdit sinon (vérifié applicativement dans `DocumentsService.verifierCandidatRoleSelonEntiteType`). Ajouté le 2026-09-15 (checklist documentaire candidat) |
| identifiant_client | uuid, nullable | UUID v7 créé par le téléphone à la prise d'une photo (brouillon local de l'état des lieux, décision 12 du 2026-12-12, migration 0084). Envoyé par `POST /documents` (champ `identifiantClient`, refusé en 400 s'il n'est pas un UUID v7). Un envoi rejoué (réponse perdue, file d'envoi du téléphone) avec le même identifiant pour la même entité (`entite_type`, `entite_id`) rend le document déjà créé, sans nouvelle ligne ni nouveau verrou à passer : la recherche a lieu avant le verrou de signature, un envoi accepté avant la signature reste un succès rejoué après. Le même identifiant pour une autre catégorie, pièce ou rôle de la même entité : 409. Index unique partiel `documents_identifiant_client_unique` sur (`entite_type`, `entite_id`, `identifiant_client`) `WHERE identifiant_client IS NOT NULL` : il tranche deux envois simultanés (`insert … on conflict do nothing`, le perdant relit le document du gagnant ; le blob déjà écrit par le perdant reste sans ligne, jamais lu ni listé). `NULL` pour tout document envoyé sans (desktop, lignes antérieures) : comportement inchangé |

**Rattachement des photos à une pièce précise (2026-08-07)** : `entite_id`
pour une photo d'état des lieux reste l'id de l'en-tête `etats_des_lieux`
(jamais celui d'une ligne de pièce) — les lignes de pièce
(`etat_des_lieux_pieces_chambre` etc.) sont créées paresseusement par
upsert-by-id seulement à la soumission de l'étape mobile correspondante
("Suivant"), potentiellement APRÈS que la photo ait été prise (le bouton
"+ Photo" envoie immédiatement, indépendamment du cycle de soumission de
l'étape — voir docs/backlog.md, section État des lieux). Utiliser l'id
d'une ligne de pièce comme `entite_id` ne serait donc pas fiable : cette
ligne peut ne pas encore exister. `etat_des_lieux_piece_type`/`_numero`
identifient la pièce par sa position dans le parcours (déterministe dès
l'étape mobile, indépendante de l'existence de la ligne), pas par clé
étrangère — la relecture desktop les associe à la ligne réelle par
correspondance `(type, numero)`, dans n'importe quel ordre de création.
Garde-fou applicatif (`DocumentsService.upload`) : ces deux champs sont
rejetés (400) si `entite_type` n'est pas `etat_des_lieux`.

**Décision produit (stockage, tranchée avec l'utilisateur, 2026-08-09)** :
deux backends selon la présence de `OBJECT_STORAGE_ACCESS_KEY`/
`OBJECT_STORAGE_SECRET_KEY`/`OBJECT_STORAGE_BUCKET_NAME`
(`DocumentStorageService`, `apps/backend/src/documents/storage`) — même
bascule que `DATABASE_URL` entre Postgres local et Scaleway (nommage sans
préfixe `SCW_`, réservé par la plateforme — voir docs/error-log.md,
[2026-08-11]) :
- **absentes → disque local** (dev par défaut, comportement historique) :
  dossier configurable `DOCUMENTS_STORAGE_DIR` (repli par défaut
  `storage/documents` relatif au dossier `apps/backend` — voir
  `.env.example`) ;
- **présentes → Scaleway Object Storage** (S3-compatible, région fr-par
  fixe, bucket chiffré SSE-ONE — voir docs/integrations.md).

Dans les deux cas, chaque document est chiffré (AES-256-GCM,
`EncryptionService.encryptBuffer` — `apps/backend/src/crypto`, mêmes
clé/algorithme que l'IBAN/BIC) **avant** d'être écrit, sous la même clé/
chemin : `documents/<entite_type>/<entite_id>/<id>.enc` (organisé par
entité plutôt qu'un préfixe plat, cohérent avec le lien polymorphe —
`construireCheminStockage`, `apps/backend/src/documents/storage`). Seuls
des UUID apparaissent dans ce chemin — jamais le nom de fichier original
(`documents.nom_fichier`), qui reste uniquement en base. L'id de la ligne
`documents` est généré côté application (`uuidv7()`, avant l'insertion) et
non par le défaut du schéma, car il doit être connu pour construire le
chemin avant l'écriture du blob.

Le contenu en clair n'est accessible que via `GET /documents/:id/contenu`,
route authentifiée qui journalise l'accès dans `journal_audit`
(`AuditService.logAccesDocumentSensible`, même mécanisme que l'IBAN/BIC),
jamais via une URL publique ou un chemin de fichier exposé au frontend
(CLAUDE.md, section Règles importantes).

**Exception délibérée — fichiers de référence (2026-08-24)** : les
fichiers fixes, publics, partagés par toute l'app et non rattachés à une
entité (ex. la notice d'information légale annexée au bail, arrêté du
29 mai 2015) vivent sous le préfixe `references/` (pas
`documents/<entite_type>/...`), **jamais chiffrés** (aucune donnée
utilisateur — chiffrer un texte légal public serait un contre-sens) et
sans ligne `documents` associée (aucun `entite_type` ne représente
"aucune entité"). Nouveau module `apps/backend/src/references`
(`ReferencesService`/`ReferencesController`, route `GET
/references/:slug`) — réutilise `DocumentStorageService` en instance
séparée (`chiffrer: false` sur `enregistrer`/`lire`), jamais
`DocumentsModule` en entier, qui dépendrait alors inutilement de
Postgres. Script réutilisable `pnpm --filter backend
upload:notice-information` pour déposer/mettre à jour ces fichiers.

**Décision produit (`ENCRYPTION_KEY` dev/prod, tranchée avec l'utilisateur,
2026-08-11)** : la clé de production (Scaleway Serverless Containers) est
générée indépendamment de celle utilisée en développement local — jamais
la même valeur, jamais copiée de l'une vers l'autre. Cohérent avec la
séparation dev/prod déjà en place pour `DATABASE_URL`
(`DEFAULT_DEV_DATABASE_URL` vs base Scaleway). Décision possible sans
contrainte de migration : au moment de la génération de la clé de
production, aucune donnée réelle n'était encore chiffrée sur la base
Scaleway (seul le schéma avait été migré — voir docs/backlog.md,
Hébergement backend) ; rien ne dépendait donc de la clé de dev côté
production. Si des données de dev doivent un jour être reprises en
production, elles devront être déchiffrées avec la clé de dev puis
rechiffrées avec la clé de prod — jamais migrées telles quelles.

**Décision produit (statut `expire`, tranchée avec l'utilisateur)** : le job
planifié quotidien qui fera de `expire` un fait réellement persisté n'existe
pas encore (Module 6). En attendant, `documents.statut` en base ne contient
jamais `expire` : seule sa valeur par défaut `valide` et la valeur explicite
`archive` (écrite par `DocumentsService.archiver()`) y sont réellement
écrites. `valide`/`expire` sont calculés à chaque lecture par
`calculerStatutDocument` (packages/core, pure, sans effet de bord) à partir
de `date_expiration` comparée à la date du jour — `archive` prime toujours
sur ce calcul. Le Module 4 satisfait ainsi son critère de complétion
("vérifier qu'un document expiré change bien de statut") via l'API, sans
qu'aucune écriture ne soit nécessaire ; le Module 6 réutilisera cette même
fonction telle quelle pour, lui, réellement persister `expire` via son job
quotidien. Convention de bord : le jour de `date_expiration` lui-même est
encore valide (expiration en fin de journée) — `expire` seulement à partir
du lendemain.

**Versioning des documents (dette technique résolue)** : `document_precedent_id`
(auto-référence nullable vers `documents.id`) chaîne un nouvel upload à la
version qu'il remplace. `DocumentsService.remplacerDocument()` crée la
nouvelle ligne puis archive l'ancienne (`archived_at` posé, `statut =
archive`) dans la même transaction — jamais de suppression physique, jamais
deux versions `valide` simultanées dans une même chaîne. La version courante
d'une chaîne est celle qu'aucune autre ligne ne référence via
`document_precedent_id`. Seule la version courante (non archivée) peut être
remplacée : `remplacerDocument()` rejette (409) toute tentative sur une
ligne déjà archivée, qu'elle le soit via un remplacement précédent ou via
`archiver()` manuel — un nouvel upload sans lien de version reste toujours
possible via `DocumentsService.upload()`, y compris pour une entité qui a
déjà un document archivé. Endpoint dédié `POST /documents/:id/remplacer`
(multipart, même mécanique que `POST /documents`), distinct de l'upload
simple plutôt qu'un flag conditionnel sur celui-ci. Affichage d'un
historique de versions côté desktop : hors périmètre de ce chantier (sujet
UX futur).

## paiements
Rattaché à un bail (`baux`, Module 3). `montant` est la somme attendue à
l'échéance. Depuis le chantier "versements & remboursements" (voir
section dédiée ci-dessous), `paiements` ne porte plus lui-même ce qui a
été effectivement réglé — `mode`/`montant_paye`/`date_paiement`/
`reference_rapprochement` ont été retirés à la Phase 3 (contract) de ce
chantier, remplacés par la table `versements` (un ou plusieurs
encaissements réels par paiement). `statut` reste calculé, jamais saisi
directement (packages/core, `calculerStatutPaiement`), mais désormais
depuis la somme des versements actifs (`calculerMontantRecuTotal`) : `impaye`
si aucun versement actif, `paye` si la somme couvre `montant`, `partiel`
sinon.
| Champ | Type | Description |
|---|---|---|
| type | enum | `loyer` \| `charges` \| `depot_garantie` |
| statut | enum | `paye` \| `impaye` \| `partiel` |
| montant | decimal | Somme attendue à l'échéance |
| date_echeance | date | |
| loyer_hors_charges | decimal, nullable | **Module Tâches, Étape 4 — quittance mensuelle, 2026-08-31.** Décomposition FIGÉE au moment de la génération de l'échéance (`AlertesJobService.genererEcheancesRecurrentes`, copie directe de `baux.loyer_mensuel`), **jamais recalculée** ensuite même si le bail est révisé — décision produit explicite, tranchée avec l'utilisateur, volontairement différente de l'ESTIMATION `calculerProvisionsRecuesEcheance`/`calculerLoyerNetRecuEcheance` décrite juste au-dessus (celles-ci restent inchangées, utilisées uniquement par l'agrégation du tableau de bord Module 7). Nullable : compatibilité avec les échéances déjà existantes avant l'ajout de cette colonne, jamais rétro-remplies. Sert de garde-fou bloquant pour `QuittanceDocumentDocxService` (`validerCompletudeGenerationQuittance`, packages/core) : une échéance antérieure à cette date n'est pas éligible à la génération de quittance tant qu'elle n'est pas figée. **Invalidé (repassé à `NULL`) par `PaiementsService.update()`** dès que `montant` change sur une échéance déjà figée (revue financial-logic-reviewer, 2026-08-31) : sans ce garde-fou, une correction légitime de `montant` (typo, ajustement) laisserait `loyer_hors_charges`/`charges` PÉRIMÉS, et une quittance générée ensuite afficherait un montant faux plutôt que de bloquer explicitement |
| charges | decimal, nullable | Symétrique de `loyer_hors_charges` ci-dessus (copie de `baux.provisions_charges`, figée ; seule exception : « Corriger les provisions » recalcule une échéance sans aucun versement, au mois plein, datée à partir de la date d'effet, voir `correction_provisions`). Vaut `'0.00'` (jamais `NULL`) quand le bail n'a pas de provisions pour charges, pour qu'une quittance affiche explicitement zéro plutôt qu'un champ vide ambigu — `NULL` signifie uniquement "cette colonne n'existait pas encore lors de la génération de cette échéance", jamais "pas de charges" |

**Décision produit (Module 5, tranchée avec l'utilisateur)** : le critère
"référence" du rapprochement bancaire (`packages/core`,
`proposerRapprochements`) compare le libellé d'une ligne de relevé CSV au
nom/prénom du ou des locataires du bail concerné (correspondance partielle,
insensible à la casse et aux accents — tolère troncatures/abréviations
bancaires). Deux règles non négociables, à ne jamais régresser :
1. Un rapprochement n'est **jamais appliqué automatiquement**, même en cas
   de correspondance apparemment évidente sur les trois critères — le
   moteur ne fait que proposer, une confirmation humaine explicite est
   requise pour écrire quoi que ce soit (cohérent avec "semi-automatique",
   docs/backlog.md Module 5).
2. En cas d'ambiguïté (plusieurs baux candidats à montant/date identiques
   sans que le nom ne départage clairement, ou aucun nom ne correspond),
   **tous** les candidats sont présentés à l'utilisateur — jamais de choix
   silencieux, jamais de paiement laissé sans suggestion visible s'il y a
   au moins un candidat montant+date.

**Décision produit ("Provisions collectées" du Module 7, tranchée avec
l'utilisateur)** : `montant` ne distingue **jamais** loyer et
provisions_charges pour une échéance `type=loyer` — une seule colonne,
les deux parts y sont fondues dès la génération (`calculerMontantEcheanceLoyer`).
Le montant de provisions réellement perçu est donc une **estimation
dérivée**, jamais une valeur stockée, calculée par
`calculerProvisionsRecuesEcheance` (packages/core) :
`provisions_reçues = montant_reçu × (provisions_charges / (loyer_mensuel + provisions_charges))`,
appliquée à `montant_reçu` (somme des versements actifs de l'échéance,
`calculerMontantRecuTotal`) pour chaque paiement `type=loyer` de la
période. Cette formule
proportionnelle règle complètement deux limites d'une approche forfaitaire
(`provisions_charges × nombre d'échéances payées`) :
- **Échéances proratisées** (entrée, résiliation) : la proportion s'applique
  au montant réellement dû sur le mois partiel, jamais à un forfait mensuel
  plein qui surestimerait la part provisions d'un mois incomplet.
- **Paiements partiels** : la part provisions est calculée sur ce qui a été
  réellement reçu, pas sur le montant total dû.

**Limite résiduelle, non réduite par cette formule — à ne jamais présenter
comme résolue** : `loyer_mensuel`/`provisions_charges` utilisés sont les
valeurs **actuelles** du bail (`baux`), jamais un instantané historique de
ce qu'elles valaient au moment où chaque échéance a été générée (non
stocké). Si ces valeurs ont été révisées en cours de bail, le ratio
appliqué à une échéance antérieure à la révision est **tout aussi faux**
qu'un montant forfaitaire l'aurait été — l'amélioration apportée par la
formule proportionnelle ne porte que sur le prorata et les paiements
partiels, pas sur ce point, qui reste entier.

**Hors périmètre de ce calcul** : les paiements manuels `type=charges`
(distincts des échéances `type=loyer` groupées) existent dans le modèle
(`CreatePaiementDto` les autorise) mais ne sont **jamais** additionnés à
"Provisions collectées" — pas parce qu'ils sont sans intérêt, mais parce
qu'ils appartiennent au futur module "Suivi des charges et fiscalité"
(voir `docs/backlog.md`, section Modules futurs) qui leur donnera un vrai
traitement, pas une simple addition à une estimation dérivée d'une autre
nature.

**Décision produit ("Revenus locatifs" du Module 7, tranchée avec
l'utilisateur)** : le graphique principal du tableau de bord affiche le
**loyer net** (`calculerLoyerNetRecuEcheance`, packages/core — part
provisions exclue), jamais le montant brut total encaissé. Les
"Provisions collectées" (décision ci-dessus) sont affichées **séparément**
: les deux sections ne se recoupent jamais, leur somme reconstitue
exactement le montant total réellement encaissé (`loyerNet + provisions =
montantRecu`, garanti par construction — les deux fonctions partagent la
même soustraction en centimes entiers, jamais deux ratios indépendants qui
pourraient dériver l'un de l'autre par arrondi).

Base de calcul : **date de versement réelle** (`versements.date_versement`,
une ligne par encaissement — voir section ci-dessous), pas `date_echeance`
— seul l'argent réellement reçu compte, cohérent avec le libellé
"encaissés". Un paiement encore `impaye`/`partiel` non réglé ne contribue
que pour la part effectivement reçue, jamais le montant dû. Un règlement en
plusieurs versements sur des dates différentes (ex. 400 € le 5, 400 € le
20 pour une échéance de 800 €) est représenté correctement : chaque
versement est attribué au mois de sa **propre** date, contrairement à la
limite qui existait avant ce chantier (voir ci-dessous) où `paiements` ne
portait qu'un seul couple montant/date par ligne.

## depense (Module Charges et fiscalité, Étape 1 — socle, 2026-09-06)

Flux de dépenses ponctuelles réelles (facture, note de frais), saisies
manuellement ou confirmées une par une depuis un import CSV — jamais un
fourre-tout pour les cases à saisie manuelle du formulaire 2072 (voir
`docs/backlog.md`, section "Suivi des charges et fiscalité", note Étape 4).
Create/findAll uniquement (`DepensesService`, `apps/backend/src/depenses`)
— pas d'update à cette étape, cohérent avec un flux de saisie/confirmation
plutôt que d'édition a posteriori.

| Champ | Type | Description |
|---|---|---|
| categorie | enum `depense_categorie` | `frais_gestion` \| `assurance` \| `reparation_entretien` \| `impots_taxes` \| `charges_copropriete` \| `interets_emprunt` \| `autre` — mappe directement les groupes du Plan Comptable Général alimentant le tableau VII (Annexe 1, revenus fonciers) du formulaire 2072, pas une nomenclature arbitraire |
| montant | decimal | **Strictement positif** — `CreateDepenseDto`, décorateur `MontantSaisi` (décision 3 des petites suites, `81fdd6c` ; une dépense à 0 € est refusée). Attention : `parserReleveCsv` (packages/core) renvoie une ligne de débit en montant **négatif** (convention du rapprochement bancaire, `paiements`/`versements`) — domaine différent, jamais la même convention de signe. `ImportCsvDepensesView` applique `valeurAbsolueMontant` (packages/core) avant tout appel `POST /depenses` pour cette raison |
| date_depense | date | |
| libelle | text | |
| recuperable | boolean, NOT NULL, défaut `false` | **Module Régularisation des charges, Sous-commit E (2026-10-03).** Récupérable auprès du locataire au sens du décret n° 87-713 du 26 août 1987 — dépend de la **nature précise** de la dépense, jamais de `categorie` : une même catégorie PCG peut contenir une charge récupérable et une non récupérable (ex. `reparation_entretien` : réparation courante récupérable vs grosse réparation non récupérable). Aucun mapping automatique catégorie → récupérable n'est fiscalement fiable, d'où cet indicateur saisi dépense par dépense, jamais déduit. Défaut à `false` (décision actée) : une dépense non cochée explicitement n'entre jamais dans le bilan de régularisation. **Aucun impact sur la déductibilité fiscale** (Annexe 1/2044) — une charge reste déductible l'année de son paiement quelle que soit sa récupérabilité locative, `FiscaliteService` ne filtre jamais sur ce champ (voir section "Répartition des charges..." plus bas pour la preuve par test) |
| bien_id | uuid, nullable | Rattachement à un bien précis. **Dénormalisé depuis `appartements.bien_id`** quand `appartement_id` est fourni sans `bien_id` explicite (voir ci-dessous) — jamais laissé incohérent avec l'appartement réel |
| sci_id | uuid, nullable | **Dénormalisé** depuis `bien.sci_id` quand `bien_id` est fourni (jamais la valeur transmise par le client — `DepensesService.create` la recalcule systématiquement), sûr car `bien.sci_id` est immuable après création (`UpdateBienDto` l'exclut). Renseignable seul, sans `bien_id`, pour une dépense de niveau SCI sans bien précis (frais de gestion, comptable). Même précédent que `bien.organisation_id` |
| appartement_id | uuid, nullable | **Module Régularisation des charges, Sous-commit A (2026-09-30).** Granularité optionnelle SOUS `bien_id` : une dépense imputable à un logement précis (ex. réparation dans l'appartement 3B), par opposition à une charge commune d'immeuble à répartir manuellement entre plusieurs lots (`appartement_id` absent, `bien_id` seul renseigné). `DepensesService.create` résout l'appartement AVANT `bien_id`/`sci_id` : si `appartement_id` est fourni sans `bien_id`, `bien_id` est dérivé depuis `appartements.bien_id` (même principe de dénormalisation que `sci_id` depuis `bien.sci_id`) ; si les deux sont fournis et désignent des biens différents, `BadRequestException` explicite — jamais laissé passer silencieusement. Aucune contrainte SQL cross-table possible (CHECK Postgres ne porte que sur la même ligne) — la cohérence est donc uniquement applicative, comme `BienService.create` `.verifierAppartenanceSci` |
| organisation_id | uuid | Résolu côté serveur depuis l'utilisateur authentifié, jamais transmis par le client (même mécanisme que `BienService.create`) |
| depense_source_id | uuid, nullable, FK `depense.id` (auto-référentielle) | **Module Régularisation des charges, Sous-commit D (2026-10-02).** Renseigné UNIQUEMENT sur une dépense enfant créée par `DepensesService.repartirDepenseEntreLots` — pointe vers la dépense de niveau bien d'origine. Double rôle : trace de provenance, et garde-fou anti-double-répartition (voir ci-dessous) |

CHECK `depense_rattachement_requis` : `bien_id IS NOT NULL OR sci_id IS NOT NULL`
— une dépense orpheline (ni bien ni SCI) est rejetée en base, en plus de la
vérification applicative dans `DepensesService.create` (message d'erreur
clair avant d'atteindre la contrainte SQL). **Non modifiée** par l'ajout de
`appartement_id` : `bien_id` est toujours résolu et stocké dès que
`appartement_id` est fourni (voir ci-dessus), donc cette contrainte reste
automatiquement satisfaite sans qu'il soit nécessaire de l'assouplir.

**Impact fiscal (2072-S/2044) : aucun, y compris après une répartition
(Sous-commit D).** `FiscaliteService` (Annexe 1 et formulaire 2044) groupe
toujours les dépenses par `bien_id` — une dépense portant `appartement_id`
reste comptée exactement comme avant dans les lignes automatiques du bien
parent, puisque `bien_id` y est systématiquement renseigné en cohérence.
Pour une dépense répartie : la source passe à `montant = "0.00"` au moment
de la répartition (son montant d'origine n'est conservé que dans son
libellé, en texte) tandis que les N dépenses enfants créées portent
exactement ce total réparti sur le même `bien_id` — la somme groupée par
bien reste donc rigoureusement identique avant/après, sans double comptage
ni perte. Prouvé par un test dédié dans chacune des trois suites
d'intégration concernées (`fiscalite.integration.spec.ts`,
`depenses.integration.spec.ts`). `appartement_id` sert aussi à alimenter le
bilan de régularisation par bail construit au Sous-commit C
(`RegularisationChargesService.calculerBilanPourBail`).

## Répartition des charges communes d'immeuble, Sous-commit D (2026-10-02)

`DepensesService.repartirDepenseEntreLots(depenseId, userId)` — répartit
une dépense de niveau bien (`bien_id` renseigné, `appartement_id` NULL)
entre tous les appartements éligibles d'un immeuble, crée une dépense par
lot et neutralise la source. Opération manuelle (déclenchée par
l'utilisateur, jamais automatique), irréversible, toute entière dans une
transaction.

**Base de répartition** : tous les appartements du bien avec
`statut <> 'archive'` ET `archived_at IS NULL` — **lots vacants inclus**
(le tantième est une clé de copropriété attachée à la propriété du lot, pas
à son occupation ; les exclure fausserait la part de tous les autres lots).
Décision actée avec l'utilisateur après audit (pas un choix par défaut
implicite).

**Clé de répartition** : tantième si **tous** les lots éligibles en ont un
renseigné, sinon surface pour **tous** les lots — jamais de mélange des
deux unités dans un même calcul (si un seul lot a un tantième mais pas les
autres, le tantième de ce lot est ignoré et la surface est utilisée pour
tous, y compris lui). Si un lot éligible n'a ni l'un ni l'autre,
`BadRequestException` explicite listant les lots concernés — jamais une
valeur devinée.

**Calcul** : `packages/core/src/charges/repartir-proportionnellement.ts`,
`repartirProportionnellement(totalCentimes, poids)` — répartition
proportionnelle en centimes entiers par la méthode du plus grand reste
(troncature à l'entier inférieur puis distribution des centimes non
distribués aux plus grands restes fractionnaires, déterministe par l'ordre
du tableau d'entrée en cas d'égalité). Fonction générique, sans dépendance
à `depense`/`appartements` — testée indépendamment (tombe juste, reste à
distribuer, un seul lot, poids à zéro, somme des poids nulle).

**Héritage de `recuperable`** (Module Régularisation des charges,
Sous-commit E, 2026-10-03) : chaque dépense enfant créée reprend
exactement la valeur `recuperable` de la dépense source — la répartition
ventile un montant entre lots, elle ne change jamais la nature
(récupérable ou non au sens du décret n° 87-713) de la charge.

**Neutralisation de la source** : `montant` mis à `"0.00"`, `libelle`
complété avec le montant d'origine et la date de l'opération (ex.
`"<libellé> — réparti entre les lots le AAAA-MM-JJ, montant original :
X,XX €"`) — jamais supprimée ni archivée, le montant original reste lisible
en texte. C'est cette neutralisation (pas une suppression) qui évite le
double comptage fiscal décrit ci-dessus.

**Garde-fou anti-double-répartition** : `depense_source_id` sert à la fois
de trace et de verrou. Rejetée si la dépense a `appartement_id` renseigné,
si elle a elle-même un `depense_source_id` (c'est déjà un enfant), ou si
une autre dépense porte déjà `depense_source_id` pointant vers elle (déjà
répartie) — jamais une double répartition silencieuse. Verrouillage
`SELECT ... FOR UPDATE` sur la dépense source (revue
financial-logic-reviewer, 2026-10-02) en complément de la vérification
applicative : sans lui, deux appels concurrents sur la même dépense
pouvaient tous les deux passer la vérification avant qu'aucun n'ait
committé ses écritures — même classe de race que celle déjà corrigée au
Sous-commit C (`tache_bail_periode_regularisation_active_unique`), mais
sans contrainte SQL possible ici (plusieurs enfants partagent légitimement
le même `depense_source_id`, un index unique ne peut donc pas jouer ce
rôle) — le verrou de ligne est le mécanisme retenu à la place. Jamais
appliqué sur `previsualiserRepartition` (lecture seule, hors transaction
explicite).

**Aperçu avant confirmation** : `DepensesService.previsualiserRepartition`
— même calcul exact (factorisé), mais lecture seule, aucune écriture.
Le frontend (`DepensesListView.tsx`, bouton "Répartir entre les lots",
visible uniquement pour une dépense de niveau bien d'un immeuble à
plusieurs lots éligibles, pas déjà répartie) affiche systématiquement cet
aperçu (base utilisée + part de chaque lot) avant toute confirmation —
jamais d'exécution silencieuse sur une opération irréversible.

`POST /depenses/:id/repartir-entre-lots` (exécution) et
`GET /depenses/:id/apercu-repartition` (aperçu) — les deux routes vivent
sur `DepensesController`/`DepensesService` (pas
`RegularisationChargesService`, posé au Sous-commit C) : cette opération
crée/modifie des `depense`, elle ne calcule aucun bilan de régularisation —
les dépenses enfants qu'elle produit sont simplement de futures lignes
imputables au logement, consommées plus tard par
`RegularisationChargesService.calculerBilanPourBail` exactement comme
n'importe quelle autre dépense `appartement_id` renseigné.

**Pièce jointe** : `document_entite_type` étendu avec la valeur `depense`
(demandé explicitement pour cette étape), permettant en théorie de
réutiliser le lien polymorphe `documents` existant (Module 4). Aucun flux
d'upload de document pour une dépense n'a été construit à cette étape
(create/findAll de `depense` uniquement) — une tentative d'ajout de la
valeur `facture` à `document_categorie` (`categorie` étant `NOT NULL` sur
`documents`) a été faite puis **retirée** (2026-09-07) : rien dans le code
de cette étape n'insère de ligne `documents` pour une dépense, cet ajout
était une anticipation non demandée, pas un besoin réel du flux construit.
À réévaluer le jour où un vrai flux d'upload de justificatif de dépense
sera construit.

**Import CSV — distinct du rapprochement de Module 5** : `parserReleveCsv`
(packages/core) a été étendu pour accepter, en plus du format historique à
colonne montant unique signée, un format à deux colonnes Débit/Crédit
(export bancaire réel de Jimmy) — détecté par la seule présence d'une
colonne "débit" (jamais "crédit" seule, déjà candidate du format historique).
`POST /depenses/parser-csv` (`DepensesService.parserCsv`) expose une analyse
**pure** de ce parseur — aucune écriture, aucun rapprochement automatique
contre des dépenses existantes (contrairement à `PaiementsService
.rapprocherCsv`) : chaque ligne renvoyée reste à catégoriser et rattacher
manuellement côté frontend avant de devenir une dépense réelle via un appel
`POST /depenses` séparé par ligne confirmée. Depuis l'Étape 2
(`docs/backlog.md`), chaque ligne est enrichie d'une `categorieSuggeree`
(voir section `regle_categorisation` ci-dessous) — une présélection du menu
déroulant catégorie côté `ImportCsvDepensesView`, jamais une catégorisation
automatique : la confirmation manuelle ligne par ligne reste obligatoire.

**Hors périmètre de l'Étape 1** — à ne jamais présenter comme fait :
dashboard recettes/dépenses et rentabilité nette (Étape 3), export
formulaire 2072 (Étape 4, nécessitera très probablement une entité séparée
pour les cases à saisie manuelle, voir `docs/backlog.md`).

## regle_categorisation (Module Charges et fiscalité, Étape 2, 2026-09-11)

Règle mot-clé -> catégorie gérée par l'utilisateur lui-même via un écran
dédié (`ReglesCategorisationView`, sous-onglet "Règles de catégorisation"
de l'onglet Transactions depuis la restructuration de l'Étape 3, voir
section "Finances — restructuration Étape 3" ci-dessous) — **pas un
script de seed** : Jimmy en ajoute au fil de l'usage réel de
l'import CSV, à mesure qu'il rencontre de nouveaux libellés bancaires.
Create/findAll/archive uniquement (`ReglesCategorisationService`,
`apps/backend/src/regles-categorisation`) — pas d'update, modifier une
règle revient à l'archiver et en créer une nouvelle (volume de données
trop faible pour justifier plus).

| Champ | Type | Description |
|---|---|---|
| mot_cle | text | Comparé au libellé d'une ligne de relevé CSV via `libelleContient` (packages/core, voir ci-dessous) — correspondance insensible à la casse/aux accents/à la ponctuation |
| categorie | enum `depense_categorie` | Même enum que `depense.categorie` — 7 valeurs, voir section ci-dessus |
| organisation_id | uuid | Résolu côté serveur depuis l'utilisateur authentifié, jamais transmis par le client (même mécanisme que `depense.organisation_id`) |

**`suggererCategorie`** (packages/core, `depenses/suggerer-categorie.ts`) :
fonction pure prenant un libellé + une liste de règles déjà chargées (aucun
accès base) — retourne la catégorie **seulement si exactement une règle
correspond**, `null` si zéro ou plusieurs correspondances. **Décision
produit non négociable** : si plusieurs règles correspondent à un même
libellé, aucune suggestion n'est faite — jamais un choix arbitraire entre
deux règles candidates. Appelée par `DepensesService.parserCsv` avec les
règles actives (`ReglesCategorisationService.findAllActives`, scopées par
organisation, règles archivées exclues) de l'organisation de l'utilisateur
authentifié.

**`libelleContient`/`normaliserPourCorrespondance`** (packages/core,
`texte/normaliser-texte.ts`) : extraites le 2026-09-11 de
`proposerRapprochements` (Module 5, correspondance libellé/nom de
locataire) pour être réutilisées ici — même besoin (correspondance
partielle insensible casse/accents/ponctuation), domaines différents
(rapprochement de paiements vs catégorisation de dépenses), comportement
inchangé (tests de `proposerRapprochements` toujours verts après
l'extraction).

**Hors périmètre de l'Étape 2** — à ne jamais présenter comme fait :
dashboard recettes/dépenses (Étape 3), export formulaire 2072 (Étape 4).

## Finances (module desktop) — restructuration Étape 3 (2026-09-15)

Aucun changement de schéma ni de logique métier — restructuration
purement de navigation/présentation dans `apps/desktop`. `FinancesPage` a
3 onglets de premier niveau :

- **Comptabilité** (`finances/ComptabiliteView.tsx`) : cockpit
  revenus/dépenses/résultat net sur une période sélectionnée
  (`PeriodeFilter`, `apps/desktop/src/renderer/src/components/`, extrait
  du motif inline dupliqué de `TableauDeBordPage` — 2ᵉ usage, facturisé).
  Revenus = `totalLoyerNet` de `getRevenusLocatifs` (même définition
  faisant autorité que le Tableau de bord — loyer NET réellement encaissé
  via les versements réels, jamais les loyers dus). Dépenses = somme de
  `listDepenses` sur la période. Répartition des dépenses par catégorie
  affichée en anneau **SVG pur** (segments via stroke-dasharray/
  stroke-dashoffset) — `recharts` était disponible dans l'environnement
  mais explicitement écarté pour rester cohérent avec le choix déjà fait
  pour les barres CSS de `RevenusLocatifsView` (aucune dépendance de
  graphique dans `apps/desktop`).

  **Filtre bien/SCI (2026-09-12)** : sélecteur "Toutes les propriétés" /
  bien / SCI, même encodage `"bien:<id>"`/`"sci:<id>"` que
  `DepensesListView`. Filtre réel, pas cosmétique : `getRevenusLocatifs`
  (backend, `TableauDeBordService`) accepte désormais un 3ᵉ paramètre
  optionnel `{ bienId?, sciId? }` — résolution d'un ensemble
  `appartementIdsAutorises` en amont de la boucle d'agrégation existante,
  filtre purement additif (comportement inchangé sans filtre, testé).
  Volontairement **pas** une réutilisation de `getSynthese` : cet
  endpoint exclut par construction les biens en nom propre
  (`proprietaireType='personne_physique'`, sans SCI) de sa hiérarchie, ce
  qui l'aurait rendu incorrect comme filtre général "n'importe quel
  bien" — vérifié par un test dédié. Le même `bienId`/`sciId` résolu est
  transmis en parallèle à `listDepenses`, donc les 3 chiffres du cockpit
  et l'anneau de répartition recalculent tous les deux depuis les données
  filtrées. Portée limitée à ce cockpit — Revenus/Dépenses (onglet
  Transactions) restent non filtrés par bien/SCI à ce stade.
- **Transactions** (`finances/TransactionsView.tsx`) : 4 sous-onglets —
  Revenus (`FinancesListView`, inchangé), Dépenses (`DepensesListView`,
  inchangé), Import CSV (`ImportCsvFusionneView`, nouveau), Règles de
  catégorisation (`ReglesCategorisationView`, inchangé). **Décision
  produit explicite, tranchée avec Jimmy** : ce regroupement est purement
  une question de navigation — Revenus et Dépenses restent deux listes
  distinctes, sources différentes en base (`paiements`/`versements` vs
  `depense`), **jamais fusionnées en un flux chronologique unique**.
- **Fiscalité** (`finances/FiscaliteView.tsx`) : onglet réservé, contenu
  réel à l'Étape 4 (export 2072/2033) — message "à venir" uniquement.

**`ImportCsvFusionneView`** remplace les deux anciens écrans séparés
(`RapprochementCsvView`, `ImportCsvDepensesView`, supprimés) : un relevé
bancaire réel contient à la fois des lignes de loyer et de dépense,
obliger à l'importer deux fois était la confusion corrigée ici. Un seul
upload, une seule analyse — les deux endpoints existants
(`POST /paiements/rapprocher-csv`, `POST /depenses/parser-csv`) sont
appelés **en parallèle côté frontend** sur le même contenu (`Promise.all`)
— **aucune fusion côté backend**, décision explicite pour ce volume
d'usage (le fichier est donc analysé deux fois côté serveur, un appel
réseau par domaine, jamais un souci fonctionnel). Les lignes sont ensuite
routées par signe : positives (crédit) → section "Revenus à rapprocher"
(logique de l'ancien `RapprochementCsvView`, inchangée) ; négatives
(débit) → section "Dépenses à créer" (logique de l'ancien
`ImportCsvDepensesView`, inchangée, y compris le garde-fou
`estMontantNegatif` du 2026-09-07). Aucun changement dans
`parserReleveCsv`/`proposerRapprochements`/`suggererCategorie`
(packages/core).

**Rapprochement CSV : solde restant, verrou, réimport** (`b061529`,
`cb9f9e8`, décisions du 2026-12-03 et du 2026-12-04) :
- **Candidats** (`POST /paiements/rapprocher-csv`) : seules les échéances
  non archivées `impaye` ou `partiel` de l'organisation sont candidates,
  avec leur **solde restant** (montant dû − versements actifs). Un
  candidat n'est proposé que si ce solde est égal **au centime** au
  montant de la ligne, et si la date de la ligne est à
  `TOLERANCE_JOURS_RAPPROCHEMENT` = **5 jours** au plus de la date
  d'échéance, avant ou après (`proposerRapprochements`). Pour une
  échéance partielle, l'écran affiche le solde à côté du montant dû
  (« … € dû le … (solde restant … €) »).
- **Verrou** : la confirmation est verrouillée par ligne du relevé
  pendant l'envoi, et un seul versement est créé par confirmation. Il n'y
  a pas de clé d'idempotence côté serveur (backlog).
- **`reference_rapprochement`** : le versement créé porte le libellé de
  la ligne, tel qu'affiché. Ce champ n'est **jamais renvoyé par l'API**,
  par choix : c'est un libellé bancaire externe. Il sert seulement au
  contrôle du réimport ci-dessous.
- **Deux avertissements, jamais un refus** : la ligne reste proposée et
  confirmable, car deux virements identiques restent possibles.
  1. `lignes[].dejaRapprocheeLe` (`datesRapprochementAnterieur`) : un
     versement **actif** de l'organisation porte une
     `reference_rapprochement` égale au libellé de la ligne (espaces de
     début et de fin retirés, casse comprise), à la même date et au même
     montant au centime. Message : « Ligne déjà rapprochée le JJ/MM/AAAA
     (même libellé, même date, même montant) : vérifiez qu'il ne s'agit
     pas du même virement avant de la confirmer de nouveau. » La date
     affichée est celle de la **création** du versement (`created_at`, à
     Paris), la plus ancienne s'il y en a plusieurs. Pour un versement
     repris à la bascule paiements → versements, ce serait la date de
     reprise.
  2. `propositions[].candidats[].versementSimilaireExistant`
     (`candidatsAvecVersementSimilaire`) : l'échéance candidate a déjà un
     versement actif du **même montant au centime**, daté à 5 jours au
     plus de la ligne (même constante), avant ou après, **sans condition
     de libellé**. Ce cas couvre un versement saisi à la main. Message :
     « Un versement actif du même montant, daté à quelques jours près,
     existe déjà sur cette échéance : vérifiez qu'il ne s'agit pas du même
     virement avant de confirmer. »
- **Masquage** : sur une ligne « déjà rapprochée », seul le premier
  message s'affiche ; le second est masqué sur tous ses candidats.
- **Limites connues** (docs/backlog.md) : un versement saisi sur une
  **autre** échéance du même bail n'est pas signalé. Un loyer payé en
  deux parts égales est signalé à tort. Deux lignes d'un même relevé
  peuvent viser la même échéance.

## annexe1_saisie_manuelle (Module Charges et fiscalité, Étape 4, 2026-09-12)

Calcul et affichage ligne par ligne de l'**Annexe 1** (2072-S-A1-SD, cadre
VII — "Détermination des revenus... par immeuble"), pour recopie manuelle
dans la téléprocédure sur impots.gouv.fr ou transmission au comptable —
**aucun PDF n'est généré** (la déclaration réelle doit obligatoirement être
télédéclarée, le formulaire papier n'est même pas remplissable). Périmètre
volontairement réduit : uniquement le cadre VII, par bien et par année
civile — le formulaire principal (répartition entre associés) et
l'Annexe 2 (données associés) restent hors périmètre. Uniquement les SCI au
régime **IR** (`scis.regime_fiscal`) — une SCI à l'IS est rejetée
(`BadRequestException`, 2033 hors périmètre).

**Rien n'est stocké de calculé** : `FiscaliteService.calculerAnnexe1PourSci`
(`apps/backend/src/fiscalite`) recalcule tout à chaque lecture, pour chaque
bien actif de la SCI :
- Ligne 1 (loyers encaissés) : `TableauDeBordService.getRevenusLocatifs`
  tel quel, borné à l'année civile (`${annee}-01-01` → `${annee}-12-31`),
  filtré par `bienId` — aucune nouvelle définition du revenu.
- Lignes 6/8/9/12/13/17 : somme de `depense.montant` par catégorie pour ce
  bien sur l'année (mapping fixe `depense.categorie` → ligne, voir
  `packages/core/src/fiscalite/mapping-categorie-annexe1.ts`).
- Ligne 7 (forfait 20 €/lot) : `20 × nombre d'appartements non archivés du
  bien au moment du calcul` (`calculerForfaitLigne7`, packages/core).
- Lignes 5/16/18/21/23 : assemblage pur (`calculerAnnexe1`, packages/core)
  — `ligne5 = 1+2+3+4` ; `ligne16 = 6+7+8+9+10+11+12+13-14+15` (ligne 9bis
  **volontairement exclue** de cette somme : ligne mémo "dont...", comme
  sur le formulaire réel) ; `ligne18 = 5-16-17` ; `ligne21 = 18+19-20` ;
  `ligne23 = 21+22`. Toute l'arithmétique passe par des centimes entiers
  (`montantEnCentimes`/`centimesVersMontant`), jamais de flottant.
- Lignes 2, 3, 4, 9bis, 10, 11, 14, 15, 19, 20, 22 : saisie manuelle
  (`annexe1_saisie_manuelle`, une ligne par `bien_id`+`annee`, colonnes
  nullable traitées comme 0 dans les calculs) — trop spécifiques
  fiscalement (subventions, indemnités d'éviction, régularisations
  d'années antérieures, déduction spécifique, rémunérations aux associés,
  parts dans d'autres sociétés) pour être dérivées automatiquement, jamais
  devinées. Upsert par `(bien_id, annee)` (contrainte unique) via
  `FiscaliteService.sauvegarderSaisieManuelle` — chaîne vide ou `null`
  efface explicitement la valeur (colonne remise à `NULL`).
- Total par SCI (`totalSci`, informatif) : somme des lignes 23 de tous les
  biens — cohérent avec R5 du formulaire principal, qui reste lui-même hors
  périmètre.

**Prorata des dépenses de niveau SCI** (`depense.sci_id` renseigné,
`depense.bien_id` NULL) : réparties à parts égales entre les seuls biens
**actifs** de la SCI (`archived_at IS NULL`), catégorie par catégorie, via
`repartirCentimesEgalement` (packages/core, paiements/montant.ts) —
division entière en centimes avec distribution du reste 1 centime à la
fois aux premiers biens, jamais de perte d'arrondi (la somme des parts
reconstitue exactement le montant d'origine). Chaque part appliquée est
signalée au bien concerné (`proratasAppliques`, affiché dans
`FiscaliteView` sous la ligne concernée — "dont X € de dépenses réparties
depuis le niveau SCI").

**Sélection des biens inclus dans le calcul — correction du 2026-09-12
(revue financial-logic-reviewer)** : `calculerAnnexe1PourSci` sélectionne
**tous les biens de la SCI, sans filtre `archived_at`**, pour construire la
liste `biens` du résultat et calculer leurs lignes 1/6/8/9/12/13/17 — un
bien archivé en cours d'année (vendu, sorti du portefeuille) **reste**
dans l'Annexe 1 de cette année-là, avec ses propres loyers/dépenses
réellement perçus jusqu'à son archivage. Même principe et même bug
(déjà rencontré une fois) que `TableauDeBordService.getSynthese` : *"le
revenu perçu sur la période est un fait historique, jamais invalidé par un
archivage survenu APRÈS coup"* — sans cette règle, un bien vendu
disparaîtrait entièrement de sa dernière année de déclaration. Seul le
**prorata** (ci-dessus) reste scopé aux biens actifs : un bien archivé ne
reçoit aucune part et ne compte pas dans le diviseur (hypothèse actée
explicitement avec Jimmy). `FiscaliteView` affiche "(archivé — historique
conservé)" à côté du nom d'un tel bien.

**Deux limites connues, actées avec Jimmy, acceptées pour cette première
version (non résolues maintenant)** — distinctes du point précédent : ces
deux-là supposent que le bien reste présent dans le calcul, juste
imprécisément pondéré, contrairement au bug corrigé ci-dessus où le bien
disparaissait entièrement :
1. Ligne 7 compte les lots **non archivés au moment du calcul** — aucune
   reconstitution de l'état réel du bien à une date passée. Un lot créé ou
   archivé en cours d'année compte comme s'il avait existé toute l'année.
2. Le prorata des dépenses de niveau SCI compte les biens **actifs au
   moment du calcul**, indépendamment de leur statut locatif et **sans
   pondération temporelle** — un bien acquis en cours d'année compte comme
   un bien entier dans le prorata, au même titre qu'un bien détenu toute
   l'année.

**Écran** : `FiscaliteView` (`apps/desktop/src/renderer/src/finances`,
onglet "Fiscalité" de `FinancesPage`) — sélection SCI (IR uniquement) +
année, tableau des 23 lignes par bien (lecture seule pour les lignes
automatiques, `<input>` avec sauvegarde à la perte de focus pour les lignes
manuelles, même motif que `ParametresAlertesView`), total SCI en bas.

## contact (Module Carnet de contacts, 2026-09-13)

Nouvelle table pour les contacts professionnels (artisans,
diagnostiqueurs, syndic, assureurs...) — un contact professionnel n'est
**jamais** rattaché à un bien précis (fiche indépendante, décision actée
avec Jimmy), contrairement aux locataires/garants qui restent dans leurs
propres tables. Pas de pièce jointe à cette étape (non demandé). Un seul
champ `nom` couvre personne physique ET entreprise — pas de séparation
nom/prénom/raison sociale.

| Champ | Type | Description |
|---|---|---|
| nom | text | Personne physique ou entreprise, un seul champ |
| type_entite | enum `contact_type_entite` | `personne_physique` \| `entreprise` |
| role | enum `contact_role` | `artisan` \| `diagnostiqueur` \| `syndic` \| `assureur` \| `autre` |
| telephone | text, nullable | |
| email | text, nullable | |
| notes | text, nullable | |
| organisation_id | uuid | Résolu depuis l'utilisateur authentifié à la création |

`ContactsService` : create/findAll (scopé par organisation)/update/archive
— **update() ajouté au-delà du périmètre backend initialement proposé**
(create/findAll/archive) : le frontend exige explicitement de pouvoir
"ouvrir/éditer sa fiche propre" pour un contact pro, ce qui nécessite un
update() — se restreindre à create/findAll/archive aurait été
incohérent avec cette exigence, décision prise sans revalidation
séparée (le prompt laissait explicitement ce point à l'appréciation).

**Écran "Carnet de contacts"** (`CarnetContactsView`, nouvelle entrée de
sidebar juste après "Locataires") : liste unifiée locataires + garants +
contacts pro (`GET /contacts/unifie`, `ContactsService.findAllUnifie`),
badge de type/rôle par ligne, filtre par type, formulaire de création
limité aux contacts pro (les locataires/garants ne se créent pas depuis
cet écran). Locataires et garants restent **en lecture seule** ici —
clic sur une ligne locataire redirige vers `/locataires?locataireId=`
(deep-link déjà existant, Module 8) ; clic sur une ligne garant résout
`garant.bailId -> bail.appartementId` puis redirige vers
`/patrimoine?appartementId=...&onglet=bail` (un garant n'a pas de fiche
autonome, il vit dans l'onglet Bail de son appartement) ; clic sur un
contact pro ouvre sa propre fiche en édition.

**Correction de scoping, découverte pendant l'audit préalable** :
`LocatairesService.findAll()` et `GarantsService.findAll()` ne
filtraient **aucune** organisation jusqu'ici (contrairement à
`depense`/`tache`, scopés depuis longtemps) — un écart pré-existant, pas
introduit par ce module, mais qui aurait rendu `findAllUnifie` incohérent
(un des trois flux scopé, deux non). Corrigé à la racine plutôt que
contourné dans l'agrégation :
- `locataires.organisation_id` et `garants.organisation_id` ajoutés
  (nullable puis backfillés via
  `apps/backend/scripts/backfill-organisation-locataires-garants.ts`,
  puis passés en NOT NULL — même méthode en deux phases que
  `appartements.bien_id`, migration bien 2026-08-27).
- **Résolus à la création, jamais déduits par jointure à la lecture** :
  une première version envisagée scopait `LocatairesService.findAll()`
  via la jointure `locataire -> bail_locataires -> baux -> appartements
  -> bien -> organisation_id`, mais un locataire créé de manière autonome
  (`LocatairesListView` permet de créer un locataire avant de le
  rattacher à un bail) n'a alors aucune ligne `bail_locataires` et
  disparaîtrait de sa propre liste tant qu'il n'est pas affecté — bug
  réel, pas un cas limite théorique. `garants.organisation_id` est lui
  résolu depuis `bail -> appartement -> bien` à la création (toujours
  déterminable, `bail_id` est NOT NULL).
- `LocatairesService.findAll()`/`GarantsService.findAll()` filtrent
  désormais directement sur cette colonne, même mécanisme que
  `TachesService.findAll()` (scoping actif uniquement en contexte HTTP
  authentifié, no-op sinon — scripts/tests appelant le service
  directement).

## candidat, evenement_calendrier, calendrier_abonnement (Module Calendrier d'interventions, 2026-09-15)

Calendrier de planification (intervention artisan, visite candidat, état
des lieux, autre) avec synchronisation à sens unique (app → téléphone)
via un flux iCalendar (ICS) par abonnement — décisions actées avec
Jimmy : pas de CalDAV, pas d'API Google/Apple Calendar, pas de
synchronisation retour (voir docs/backlog.md, "Portail externe" pour le
chantier différé qui traiterait un jour l'accès externe).

### candidat

Prospect visitant un logement, pas encore locataire — entité **séparée**
de `contact` (Carnet de contacts) : un candidat a besoin d'être rattaché
à un appartement précis, ce que `contact` exclut explicitement par
conception (un contact professionnel n'est jamais lié à un bien). Jamais
fusionné avec `locataires` non plus : la conversion en locataire reste un
acte manuel (aucune migration automatique candidat → locataire à ce
stade).

**Décision révisée en cours de conception** : `candidat` est son propre
module de navigation (sidebar "Candidats"), pas une sous-entité du
Calendrier — anticipation du futur portail externe de dépôt de dossier
(docs/backlog.md, "Portail externe (locataires/candidats)"), qui aura
besoin d'une base candidat déjà solide le jour venu. Le Calendrier
référence un candidat (`evenement_calendrier.candidat_id`, optionnel)
sans posséder son cycle de vie.

| Champ | Type | Description |
|---|---|---|
| nom | text | |
| telephone | text, nullable | |
| email | text, nullable | |
| appartement_id | uuid, nullable, FK `appartements` | Appartement visité |
| notes | text, nullable | |
| statut | enum `candidat_statut` | `en_attente` \| `valide` \| `refuse` \| `converti` — défaut `en_attente` |
| revenu_mensuel_net | numeric(10,2), nullable | |
| loyer_vise | numeric(10,2), nullable | Pré-rempli côté frontend depuis `appartement.loyer_reference` si disponible, modifiable ensuite, jamais recalculé automatiquement après coup |
| situation_professionnelle | text, nullable | Texte libre, pas d'enum |
| garant_nom | text, nullable | |
| garant_revenu_mensuel_net | numeric(10,2), nullable | |
| organisation_id | uuid | |

`CandidatsService` : create/findAll (scopé par organisation)/update/archive
— même pattern que `contact`. Pièces jointes (pièce d'identité,
justificatifs de revenu) via le système `documents` polymorphe existant,
nouvelle valeur `candidat` sur `document_entite_type` (voir section
`documents` ci-dessus).

`calculerTauxEffort(loyerVise, revenuMensuelNet)` (packages/core,
`src/candidats/calculer-taux-effort.ts`) : `loyerVise / revenuMensuelNet
× 100`, renvoyé en **centimes entiers** (même convention que
`montantEnCentimes` — un taux de 33,33 % est renvoyé en `3333`, jamais un
flottant). Renvoie `null` si l'une des deux données est absente ou si le
revenu est nul — jamais de division par zéro, jamais de calcul trompeur
sur une donnée incomplète. Purement informatif : **aucun seuil
"acceptable" codé en dur**, ce n'est pas à l'application de juger un
candidat.

### Extension checklist candidat + conversion (2026-09-15)

Suite au retour de Jimmy après test manuel du module ci-dessus : checklist
documentaire du candidat (et de son garant) + conversion en locataire.

**Pièces attendues** : pièce d'identité, 3 fiches de paie, contrat de
travail, avis d'imposition — pour le candidat **et** pour son garant
(même liste, deux personnes). **Seule la pièce d'identité est
bloquante** — les 3 autres s'affichent comme manquantes dans la checklist
sans rien empêcher (ni la validation du candidat, ni sa conversion).

`document_categorie` étendu de 3 valeurs : `fiche_de_paie`,
`contrat_travail`, `avis_imposition` (`piece_identite` existait déjà).
Aucune contrainte d'unicité catégorie+entité sur `documents` (vérifié en
amont) : plusieurs `fiche_de_paie` pour le même candidat s'insèrent sans
problème.

**Distinguer un document du candidat de celui de son garant** — le
garant du candidat n'est pas une entité `garant` réelle à ce stade (juste
`garant_nom`/`garant_revenu_mensuel_net` en texte sur `candidat`), donc
`entiteType`/`entiteId` seuls ne suffisent pas. Nouvelle colonne
`documents.candidat_role` — enum `document_candidat_role` (`candidat` |
`garant`), **nullable**, obligatoire quand `entiteType = 'candidat'`,
interdite sinon (vérifié applicativement dans
`DocumentsService.verifierCandidatRoleSelonEntiteType`, même principe que
`etatDesLieuxPieceType`/`Numero`).

**Réutilisation du mécanisme de checklist existant** : `evaluerCompletudeCategories`
(packages/core) reste inchangée — présence simple d'au moins un document
valide par catégorie, jamais un compte. Une catégorie comme
`fiche_de_paie` apparaît donc "présente" dès le premier document déposé,
jamais "2 sur 3" — accepté tel quel puisque ces pièces ne sont pas
bloquantes. `TableauDeBordService.getCompletudeDocumentaire` étend son
switch d'un cas `'candidat'` avec un paramètre `role` obligatoire
(`'candidat'` ou `'garant'`), appelant `evaluerCompletudeCategories` avec
les 4 catégories filtrées par `candidat_role`.

**"Convertir en locataire"** (`CandidatsService.convertirEnLocataire`) :
crée un `locataire` et passe `candidat.statut` à `converti`. **Ne génère
jamais de bail** — les données de bail (dates, loyer réel) n'existent pas
dans le dossier candidat, ce serait les deviner ; la création du bail
reste un geste séparé via l'écran Patrimoine existant. `nom`/`prenom`/
`telephone`/`email` sont copiés **directement** depuis le candidat, sans
ressaisie (`candidat.prenom` a été séparé de `nom` exactement pour
permettre cette copie directe, voir section `candidat` ci-dessus) — rejeté
avec un `BadRequestException` si le candidat n'a pas de prénom renseigné
(candidats créés avant l'ajout de cette colonne). Rejette la conversion
d'un candidat déjà `converti` (`ConflictException`).

Documents du candidat (`candidat_role='candidat'`) rattachés au nouveau
locataire (`entiteType`/`entiteId` mis à jour vers `locataire`/le nouvel
id, `candidat_role` vidé — n'a plus de sens hors contexte candidat).
Documents du garant (`candidat_role='garant'`) laissés inchangés sur le
dossier candidat archivé : aucune destination logique à cette étape, la
conversion ne crée aucune entité `garant` réelle. Seule la ligne
`documents` est déplacée, jamais le blob physique (`chemin_stockage` est
un chemin stocké littéralement, jamais recalculé depuis entiteType/
entiteId après l'upload — les lectures continuent de fonctionner).

Pas de transaction DB unique entre la création du locataire, le
rattachement des documents et la mise à jour du statut
(`LocatairesService.create()` a sa propre connexion) : un échec d'une
étape après la première laisserait les écritures désynchronisées —
risque accepté pour une action manuelle et peu fréquente.

### evenement_calendrier

| Champ | Type | Description |
|---|---|---|
| type | enum `evenement_type` | `intervention_artisan` \| `visite_candidat` \| `etat_des_lieux` \| `expertise_sinistre` \| `autre` — `expertise_sinistre` ajouté le 2026-09-16 (Module Suivi sinistre et assurance, voir section `sinistre` ci-dessous) |
| titre | text | |
| date_debut | timestamptz | |
| date_fin | timestamptz, nullable | Absente = événement ponctuel sans durée, jamais de durée par défaut inventée |
| bien_id | uuid, nullable, FK `bien` | |
| appartement_id | uuid, nullable, FK `appartements` | |
| contact_id | uuid, nullable, FK `contact` | |
| candidat_id | uuid, nullable, FK `candidat` | |
| sinistre_id | uuid, nullable, FK `sinistre` | Ajouté le 2026-09-16, même principe que les quatre rattachements précédents — couvre `type='expertise_sinistre'` sans être imposé au niveau du schéma |
| notes | text, nullable | |
| organisation_id | uuid | |

Les cinq rattachements (`bien_id`/`appartement_id`/`contact_id`/
`candidat_id`/`sinistre_id`) sont **tous indépendamment optionnels** —
aucune contrainte au niveau schéma ni DTO liant un `type` donné à un
rattachement obligatoire (ex. `visite_candidat` n'impose pas
`candidat_id`), laissé à l'appréciation de l'utilisateur plutôt qu'une
rigidité prématurée.

**État des lieux — audit préalable** : pas de date de rendez-vous stockée
sur `etats_des_lieux` aujourd'hui ; décision actée (AskUserQuestion) de
garder une **saisie manuelle indépendante** dans le Calendrier pour la v1,
plutôt que d'ajouter une colonne de synchronisation — aucun lien
structurel entre un `evenement_calendrier` de type `etat_des_lieux` et une
ligne `etats_des_lieux` réelle à ce stade.

`EvenementsCalendrierService` : create/findAll (filtrable par
`periodeDebut`/`periodeFin` sur `date_debut`, et par `type`)/update/archive,
scopé par organisation. `findAllPourOrganisation(organisationId)` :
variante sans filtre de période utilisée uniquement par le flux ICS
(événements non archivés d'une organisation, sans pagination — le volume
attendu, calendrier personnel, reste faible).

### calendrier_abonnement

| Champ | Type | Description |
|---|---|---|
| jeton | text, unique | `crypto.randomBytes(32).toString("hex")`, stocké en clair |
| organisation_id | uuid, unique | Une seule ligne par organisation |

**Une seule ligne par organisation** (index unique sur `organisation_id`,
ajout au-delà du schéma cible littéralement fourni, documenté ici) :
régénérer le jeton met à jour la ligne existante plutôt que d'en créer
une deuxième — révoque implicitement l'ancienne URL
(`mettreAJourAvecAudit`, jamais de suppression physique).

`jeton` n'est **pas un mot de passe** (aucun hash à vérifier) : c'est une
URL non listée, longue et aléatoire (256 bits), à traiter comme un
secret côté transport — c'est la **seule** barrière de sécurité du flux
ICS (une application calendrier ne peut pas fournir de Bearer JWT).

**`GET /calendrier/ics/:jeton`** (`CalendrierIcsController`, `@Public()`)
: génère un flux iCalendar (RFC 5545) via `genererIcs`
(packages/core, `src/calendrier/generer-ics.ts`) à partir des événements
actifs de l'organisation résolue depuis le jeton. Un jeton invalide ou
inexistant renvoie **toujours le même 404 générique** — jamais un message
qui permettrait de distinguer "ce jeton n'existe pas" de "cette route
existe mais le jeton est mauvais" (`CalendrierAbonnementService.
trouverOrganisationParJeton`, renvoie `null` dans les deux cas).

`genererIcs` : générateur ICS fait main (VCALENDAR/VEVENT avec
UID/DTSTAMP/DTSTART/DTEND/SUMMARY/DESCRIPTION) — aucune bibliothèque ICS
dans les dépendances du projet, sous-ensemble jugé suffisant. Repli de
ligne à 75 octets (RFC 5545 §3.1) mesuré en **octets UTF-8** via un calcul
arithmétique pur sur le code point (`codePointAt`), **jamais** via
`Buffer` (Node) ni `TextEncoder` (DOM) : `packages/core` doit rester
utilisable aussi bien côté `apps/backend` que côté `apps/desktop`
(CLAUDE.md, "TypeScript pur, sans dépendance Node ni navigateur") —
`Buffer.byteLength` compile mais casse le build `apps/desktop` en
pratique, piège découvert pendant ce chantier. CRLF uniquement (jamais
LF seul), échappement TEXT (`\`, `;`, `,`, `\n`) par la RFC. Volontairement
sans RRULE/VTODO/mise à jour bidirectionnelle — cohérent avec la
synchronisation à sens unique.

`CalendrierAbonnementController` (protégé par le `JwtAuthGuard` global,
pas de `@Public()`) : `GET /calendrier-abonnement` (abonnement actuel de
l'utilisateur, `null` si jamais généré) et `POST
/calendrier-abonnement/regenerer` (génère ou régénère).

**Écrans desktop** : "Candidats" et "Calendrier" sont deux entrées de
sidebar séparées (voir décision `candidat` ci-dessus). Paramètres affiche
l'URL d'abonnement ICS complète (avec avertissement de confidentialité)
et un bouton de régénération.

**Vue grille mensuelle** (extension 2026-09-15, `CalendrierGrilleMensuelle`)
: ajoutée en complément de la vue liste initiale (bascule Liste/Mois dans
`CalendrierView`, jamais un remplacement — retour de Jimmy après test
manuel). Grille faite main (7 colonnes lundi→dimanche, semaines en
lignes) — aucune bibliothèque de calendrier dans les dépendances du
projet, cohérent avec le refus déjà acté de `recharts` pour un besoin
similaire. Alignement du 1er jour du mois via `jourDeLaSemaine`
(packages/core, `src/dates/calendrier.ts`) — calcul arithmétique pur
(ancre `2024-01-01`, lundi connu, `dateVersJourOrdinal` modulo 7), aucun
`Date` natif pour rester indépendant du fuseau horaire de la machine.
Portée volontairement limitée à la vue **mensuelle** pour cette
itération (pas de vue annuelle — composant substantiellement différent,
12 mini-grilles, densité d'information réduite, laissé pour une
itération future si le besoin se confirme).

## Contraintes CHECK des montants (lot 1b, migration 0087)

Décisions 44 et 45 du 2026-12-18. 23 contraintes, filet en base sous les
contrôles de saisie de l'application (`MontantSaisi`,
`MontantPositifOuNulOptionnel`), mêmes bornes. Elles ne portent que sur
les lignes **actives** : `CHECK (archived_at IS NOT NULL OR <règle>)`
(utilitaire `montantBorne`, `packages/db/src/schema/contraintes-montants.ts`) ;
une ligne archivée n'est jamais touchée, quelle que soit sa valeur. Une
valeur `NULL` passe (champ facultatif). La migration ne modifie aucune
donnée. Le message vu à l'écran reste celui de l'application : la base
ne refuse (code `23514`) que si un contrôle de saisie manquait.

| Contrainte | Règle |
|---|---|
| `versements_montant_positif` | `montant > 0` |
| `paiements_montant_positif` | `montant > 0` |
| `remboursements_montant_origine_positif` | `montant_origine > 0` |
| `remboursements_montant_rembourse_non_negatif` | `montant_rembourse >= 0` (0 € = retenue totale du dépôt) |
| `baux_loyer_mensuel_positif` | `statut = 'brouillon' OR loyer_mensuel > 0` : un brouillon peut porter un loyer prérempli à 0 € (loyer de référence du logement à 0) ; c'est l'activation qui refuse un loyer nul (réponse de Jimmy du 2026-12-18) |
| `baux_provisions_charges_non_negatif` | `provisions_charges >= 0` |
| `baux_depot_garantie_non_negatif` | `depot_garantie >= 0` |
| `baux_honoraires_bailleur_non_negatif` | `honoraires_bailleur >= 0` |
| `baux_honoraires_locataire_non_negatif` | `honoraires_locataire >= 0` |
| `depense_montant_non_negatif` | `montant >= 0` : 0 € permis en base, car la répartition entre lots remet la dépense source à 0,00 € (décision 45) ; la création d'une dépense à 0 € reste refusée par l'application |
| `appartements_loyer_reference_non_negatif` | `loyer_reference >= 0` |
| `appartements_depenses_energie_min_non_negatif` | `depenses_energie_min >= 0` |
| `appartements_depenses_energie_max_non_negatif` | `depenses_energie_max >= 0` |
| `bien_valeur_acquisition_non_negatif` | `valeur_acquisition >= 0` |
| `bien_immeuble_detail_charges_copro_annuelles_non_negatif` | `charges_copro_annuelles >= 0` |
| `sinistre_montant_reclame_non_negatif` | `montant_reclame >= 0` |
| `sinistre_montant_indemnise_non_negatif` | `montant_indemnise >= 0` |
| `sinistre_franchise_non_negatif` | `franchise >= 0` |
| `candidat_revenu_mensuel_net_non_negatif` | `revenu_mensuel_net >= 0` |
| `candidat_loyer_vise_non_negatif` | `loyer_vise >= 0` |
| `candidat_garant_revenu_mensuel_net_non_negatif` | `garant_revenu_mensuel_net >= 0` |
| `annexe1_saisie_manuelle_lignes_non_negatives` | `least(ligne_2, ligne_3, ligne_4, ligne_9_bis, ligne_10, ligne_11, ligne_14, ligne_15, ligne_19, ligne_20, ligne_22) >= 0` (chaque ligne renseignée) |
| `revision_loyer_loyer_apres_positif` | `loyer_apres > 0` |

Contrôle avant migration : requête 26 de
`tmp/verifier-production-petites-suites.sql` (lignes actives hors bornes,
attendu 0 partout). Tests :
`apps/backend/src/database/contraintes-montants.integration.spec.ts`.

## versements & remboursements — décisions de conception (chantier terminé)

**`versements.identifiant_client` (lot 1b, 2026-12-18, migration 0086)** :
`uuid`, nullable. Identifiant créé par le desktop à l'ouverture du
formulaire « Ajouter un versement » (jamais par clic ; le formulaire se
ferme après l'enregistrement, le versement suivant en reçoit un nouveau),
ou par ligne de relevé et par analyse au rapprochement CSV. Envoyé par
`POST /versements` (champ `identifiantClient`, UUID). Même identifiant et
même contenu (échéance, montant au centime, mode, date, référence de
rapprochement) : le versement déjà créé est rendu (200 au lieu de 201),
rien n'est écrit, statut de l'échéance inchangé ; la recherche a lieu
avant toute autre vérification (une requête acceptée puis rejouée reste
un succès). Autre contenu, ou identifiant d'une autre organisation : 409
« Ce versement a déjà été enregistré avec d'autres informations… ».
Index unique partiel `versements_identifiant_client_unique` sur
(`identifiant_client`) `WHERE identifiant_client IS NOT NULL`, toutes
organisations confondues (`versements` n'a pas de colonne
`organisation_id` ; l'unicité globale contient l'unicité par
organisation). Deux requêtes simultanées : sous le verrou du bail, la
seconde voit la première ; sur deux baux différents, l'index tranche
(`insert … on conflict do nothing`), le perdant relit le gagnant. `NULL`
pour les versements antérieurs et tout client qui n'en envoie pas :
comportement inchangé. Même modèle que `documents.identifiant_client`.

**Compléments des petites suites (2026-11-22 au 2026-12-01)** :
- une échéance archivée n'accepte ni versement (rapprochement CSV compris)
  ni remboursement lié (409) ; son statut n'est plus jamais recalculé ; un
  remboursement sur un **bail** archivé reste permis (`dae6cc5`) ;
  l'annulation d'un versement resté actif sur une échéance archivée (cas
  hérité) reste permise et ne touche pas l'échéance ;
- le plafond « total remboursé ≤ reçu » d'une échéance est vérifié sous le
  verrou du bail au moment de l'insertion (`dae6cc5`) ;
- `montant_rembourse` > 0 pour un `trop_percu`, >= 0 pour un
  `depot_garantie` (0 € = retenue totale, motif et justificatif exigés ;
  `81fdd6c`) ;
- annuler un versement est refusé (409) s'il ferait dépasser le total
  remboursé lié à l'échéance au-delà du reçu restant (« archivez d'abord le
  remboursement ») ; une échéance qui porte des remboursements actifs
  n'est pas archivable (409, `a2aadb2`) ; un remboursement archivé ne
  compte plus (reste à rembourser, plafond, carte « Remboursements en
  attente »), son justificatif reste en stockage ; les remboursements
  restent visibles et archivables depuis la fiche du bail (tout statut) et
  « Historique des baux » (`1b49f31`) ;
- motif `provision_immeuble_collectif` et définition de « réglé » au
  locataire : voir section `bail_sortie` et « Motif de retenue » ci-dessous
  (`5fe49ba`).

Corrige la limite ci-dessus (versements multiples non représentables) et
modélise pour la première fois le remboursement (trop-perçu à la
résiliation, dépôt de garantie) — absent jusqu'ici. Décisions tranchées
avec l'utilisateur avant tout code :

- **`versements`** (nouvelle table, liée à `paiements`) : un `paiement`
  reste "ce qui est dû à une échéance", un `versement` devient "un
  encaissement réel" — plusieurs par paiement, y compris plusieurs le même
  jour. `montant_paye`/`mode`/`date_paiement`/`reference_rapprochement`
  quittent `paiements` pour `versements` ; `paiements.statut` reste, mais
  recalculé en sommant les versements actifs.
- **`remboursements`** (nouvelle table générique, liée à `baux` et
  optionnellement à `paiements`) : couvre à la fois le trop-perçu à la
  résiliation et le remboursement du dépôt de garantie via un champ
  `type`, plutôt que deux tables spécifiques. Jamais un `paiements.type`
  négatif — un remboursement inverse le sens du flux (propriétaire →
  locataire), une table à part rend cette direction structurellement
  impossible à confondre avec un encaissement.
- **Rapprochement CSV** (Module 5) : matche désormais sur le **solde
  restant** d'un paiement (montant dû − versements actifs), pas son
  montant total — un second versement partiel redevient proposable au
  rapprochement. Ambiguïté (une ligne CSV correspond par coïncidence à
  plusieurs critères de paiements différents) gérée par la règle déjà en
  place, inchangée : tous les candidats sont présentés, jamais de choix
  silencieux.
- **Annulation d'un versement** : `annulerVersement(versementId)` cible un
  versement précis (archivé directement sur la table `versements`, jamais
  une action groupée qui en archive plusieurs sans identification
  individuelle). Traçabilité déjà garantie par les colonnes d'audit du
  row lui-même (`updated_at`/`updated_by`/`version` sur ce `versement`
  précis) — `journal_audit` n'intervient pas ici : cette table est
  réservée aux événements d'**accès** à une donnée sensible (déchiffrement
  IBAN/BIC, action `acces`, voir `AuditService`), jamais à la trace
  générale des créations/modifications/archivages des tables métier
  (exception : déclarations de remise du bail à la caution, voir
  `journal_audit`). **Auteur à la création** : `updated_by` est
  renseigné dès la création d'un versement depuis `e541124`
  (2026-12-03), et NULL hors contexte HTTP. Les versements créés avant
  gardent un `updated_by` vide, sans reprise (décision du 2026-12-03) :
  ce n'est pas une anomalie (docs/error-log.md).
- **Trop-perçu à la résiliation** : `resilier()` calcule et expose le
  trop-perçu (`somme des versements actifs − nouveau montant proratisé`,
  si positif), mais ne crée **jamais** de ligne `remboursements`
  automatiquement — cohérent avec la règle "jamais d'automatisation
  silencieuse" déjà appliquée au rapprochement et aux alertes. La création
  du remboursement reste un acte humain explicite.
- **Visibilité durable du trop-perçu, indépendante de tout archivage
  ultérieur** — même principe que le correctif Module 7 sur les
  revenus/le taux d'occupation (`docs/backlog.md`, "Les totaux
  SCI/immeuble n'excluent jamais un appartement archivé depuis") :
  l'indicateur "Remboursements en attente" (carte du tableau de bord,
  calculée à la volée plutôt que stockée comme une alerte du Module 6) ne
  filtre **jamais** par statut archivé de l'appartement, de l'immeuble ou
  du bail concerné. Un trop-perçu réel reste une obligation financière
  réelle même si le bien a été vendu, l'appartement archivé, ou le bail
  lui-même archivé après sa résiliation — l'archivage d'une entité ne doit
  jamais faire disparaître silencieusement une créance/dette financière
  qui la concerne. L'indicateur ne disparaît que lorsqu'un `remboursement`
  couvrant ce paiement existe réellement, jamais par effet de bord d'un
  archivage sans rapport.
- **Remboursements multiples sur un même dépôt de garantie** : autorisés
  (partiel maintenant, reste plus tard), validés à la création — rejet
  strict (`ConflictException`, sans exception) si
  `somme(montant_rembourse) > montant reçu`.
- **Migration en 3 phases (expand → migrate → contract), sans perte
  d'historique — les 3 terminées** : (1) migration Drizzle ajoutant
  `versements`/`remboursements` sans toucher aux colonnes existantes de
  `paiements` ; script de backfill (pas une migration générée, usage
  unique et non rejouable — supprimé à la Phase 3, sans utilité une fois
  les colonnes qu'il lisait disparues) créant un `versement` par paiement
  déjà réglé (`montant_paye`→`montant`, `date_paiement`→`date_versement`,
  `mode`, `reference_rapprochement` repris tels quels), vérifié avant de
  continuer ; (2) bascule du code listé ci-dessus vers
  `versements`/`remboursements` ; (3) migration supprimant
  `montant_paye`/`mode`/`date_paiement`/`reference_rapprochement` de
  `paiements`, après recherche exhaustive confirmant plus aucune lecture
  ni écriture de ces colonnes nulle part dans le code.

**Non-régression confirmée à la clôture du chantier (Module 5 et Module 7,
pas seulement les nouveaux tests versements/remboursements)** : nombre de
tests d'intégration backend, par fichier, comparé entre le commit
`14a2b8d` (dernier commit avant l'ouverture de ce chantier) et l'état
après la Phase 3 — aucun fichier n'a perdu de test, tous ont soit
maintenu leur nombre soit grandi :

| Fichier | Avant | Après |
|---|---|---|
| alertes.integration.spec.ts | 12 | 12 |
| auth.integration.spec.ts | 4 | 4 |
| baux/locataires-baux.integration.spec.ts (Module 3, proration Module 5) | 26 | 30 |
| documents.integration.spec.ts | 7 | 7 |
| immeubles/patrimoine.integration.spec.ts (Module 2) | 6 | 7 |
| paiements.integration.spec.ts (Module 5) | 10 | 12 |
| remboursements.integration.spec.ts (nouveau) | — | 6 |
| scis.integration.spec.ts | 5 | 5 |
| tableau-de-bord.integration.spec.ts (Module 7) | 12 | 16 |
| **Total** | **82** | **99** |

packages/core : 183 tests, tous passants après la Phase 3 (renommage du
paramètre `montantPaye`→`montantRecu` de `calculerStatutPaiement` sans
impact sur les tests, positionnels).

### Motif de retenue dépôt de garantie (2026-08-24)

Complète la dette technique identifiée ci-dessus (`remboursements.commentaire`
texte libre jugé insuffisant, `docs/backlog.md`) : ajoute un motif structuré
et une pièce jointe chiffrée, sans nouveau chantier de conception séparé —
décisions tranchées avec l'utilisateur avant tout code.

- **`remboursements.motif_retenue`** (nouvel enum `remboursement_motif_retenue`,
  nullable) : `degradation_locative` \| `reparations_locatives_non_effectuees`
  \| `charges_impayees` \| `loyers_impayes` \| `autre`. Catégories issues de la
  pratique/jurisprudence, pas de la loi n° 89-462 elle-même — l'art. 22 impose
  seulement que toute retenue soit "dûment justifiée", sans nomenclature.
  "Ménage non fait" volontairement fondu dans
  `reparations_locatives_non_effectuees` (même fondement juridique : entretien
  courant à la charge du locataire, pas une dégradation) plutôt qu'une valeur
  séparée.
- **`provision_immeuble_collectif`** (ajouté le 2026-11-30, migration 0080,
  petites suites, commit 11, décision 11.9) : provision conservée sur le
  dépôt en immeuble collectif (art. 22, al. 5). Justificatif obligatoire
  comme toute retenue ; la provision doit d'abord être enregistrée dans
  `bail_sortie` (409 sinon) et la retenue lui être égale (400 sinon). Saisie :
  restitution provisoire (`montant_origine` = reçu, `montant_rembourse` =
  reçu − provision), puis solde en second remboursement de
  `montant_origine` = provision. Cette retenue n'est **pas** comptée comme
  réglée au locataire (le solde reste dû) ; toute autre retenue justifiée
  l'est.
- **Pièce jointe : 4 colonnes dédiées sur `remboursements`**
  (`piece_justificative_chemin/nom_fichier/mime_type/taille_octets`), pas une
  7e cible sur le lien polymorphe `documents`. Choix délibéré : relation 1:1
  stricte (un seul justificatif par remboursement, pas de système de motifs
  multiples pour l'instant), aucun cycle de vie expiration/versioning à gérer
  ici contrairement à `documents` — la 7e cible aurait forcé à faire cohabiter
  deux sémantiques différentes (entité patrimoniale vs. transaction
  financière) dans le même enum `document_entite_type`.
  `piece_justificative_chemin` suit exactement les mêmes règles que
  `documents.chemin_stockage` : chiffré (`DocumentStorageService.enregistrer`,
  `{ chiffrer: true }` — donnée personnelle, contrairement à l'exception
  `ReferencesService`), jamais exposé au frontend (projection explicite dans
  `RemboursementsService.versDto`), jamais dans le Sync Stream PowerSync.
- **Règle de complétude, appliquée dans `RemboursementsService.create()`** :
  motif et pièce jointe sont exigés **ensemble**, uniquement quand
  `type = depot_garantie` ET `montant_rembourse < montant_origine` (retenue
  réelle) — rejet strict (`BadRequestException`) si l'un manque dans ce cas,
  ou si l'un des deux est fourni hors de ce cas (remboursement intégral,
  trop-perçu). Un remboursement partiel du dépôt est toujours une retenue au
  sens de la loi, même s'il s'agit d'un versement échelonné négocié — aucune
  exception à cette règle.
- **Endpoint combiné** : `POST /remboursements` accepte un corps multipart
  (`FileInterceptor("pieceJustificative")`), même pattern que
  `DocumentsController.upload()`, fichier optionnel (contrairement à
  `documents`, la plupart des remboursements n'en ont pas). Téléchargement via
  `GET /remboursements/:id/piece-justificative`, avec le même mécanisme
  d'audit que `documents.telecharger()` (`AuditService.logAccesDonneeSensible`,
  `entiteType: "remboursement_piece_justificative"`).

### Checklist documentaire (2026-08-24)

Complète la carte "Documents expirés" ci-dessus — voir aussi
`docs/backlog.md`, section Modules futurs, pour l'historique de la
décision de la traiter séparément. `TableauDeBordService.getChecklistDocumentaire()`,
calculée à la volée (même philosophie que "Remboursements en attente" :
volume négligeable à l'échelle de l'app, ~20 logements, CLAUDE.md).
Portée simple, sans distinction obligatoire/recommandé, tranchée avec
l'utilisateur avant tout code :

- **Par appartement (non archivé)** : DPE, élec/gaz, CREP, ERP —
  document `statut='valide'` (calculé via `calculerStatutDocument`,
  expiration comprise) rattaché à l'appartement OU à son bien parent
  (migration bien, 2026-08-26 : `appartement.immeuble_id` **et**
  `appartement.bien_id` sont vérifiés en parallèle — un appartement
  backfillé a les deux, un appartement créé après cette date n'a plus que
  `bien_id` — jamais l'un à la place de l'autre, sous peine de perdre la
  couverture des diagnostics déjà rattachés à une ligne `immeubles`
  existante), même logique de détection que `BailDocumentDocxService`. Un
  diagnostic expiré compte comme **manquant** ici (contrairement à
  l'annexe d'un bail déjà signé, qui ne regarde que l'archivage) — deux
  besoins différents, pas une incohérence à corriger.
- **Par locataire actif** (rattaché via `bail_locataires` non archivé à
  un bail `statut IN ('actif', 'preavis')`, jamais les locataires
  historiques) : pièce d'identité.
- **Par garant actif** (`bailId` pointant vers un bail
  `statut IN ('actif', 'preavis')`, garant lui-même non archivé) : pièce
  d'identité.

Ne renvoie que les entités avec au moins un document manquant, jamais un
état exhaustif — même convention que "Remboursements en attente".

**Blocage découvert en implémentant le volet garant** : `documents.entite_type`
ne comportait que 6 valeurs (sci, immeuble, appartement, locataire, bail,
etat_des_lieux) — aucun moyen d'attacher un document à un garant.
Résolu en ajoutant `garant` comme 7e cible du lien polymorphe existant
(même mécanisme que locataire/bail, décision reprise avec l'utilisateur
plutôt que travaillée en silence) : migration Drizzle,
`DocumentsService.verifierEntiteExiste()` étendu, `documentEntiteTypeEnum`
mis à jour, et la 7e branche ajoutée aux 4 requêtes du Sync Stream
PowerSync qui filtrent par `documents.entite_type`
(`docs/archive/powersync-sync-streams.yaml` : streams `documents`, `diagnostics`,
et les deux branches `document_expire`/`document_expire_proche` du
stream `alertes`).

**Gap connu, non traité dans ce chantier** : aucune interface desktop
n'existe encore pour attacher un document à un garant (contrairement à
locataire/appartement, qui ont déjà `DocumentsForEntite`) — la checklist
signalera donc les garants comme "manquants" sans qu'un utilisateur
puisse actuellement corriger ça depuis l'écran Garants. À traiter avec
le pendant desktop de la checklist.

**`locataires.lieu_naissance`** (colonne ajoutée dans le même chantier) :
même besoin que `garants.lieu_naissance`, absent jusqu'ici côté
locataires — déclaration fiscale annuelle du bailleur, date + lieu de
naissance du locataire requis. Saisissable depuis le 2026-11-11 (commit
`c7df5ff` : `CreateLocataireDto`/`UpdateLocataireDto`, formulaires et
fiche locataire du desktop) et imprimé dans l'acte de cautionnement
(« Date et lieu de naissance » du locataire) ; avant, l'acte imprimait
« [À COMPLÉTER] ».

## alertes
| Champ | Type | Description |
|---|---|---|
| type | enum | `bail_fin_proche` \| `document_expire` \| `document_expire_proche` \| `entretien_equipement` \| `impaye` \| `sinistre_stagnation` (voir section `sinistre` ci-dessous) \| `revision_loyer_limite_proche` \| `revision_loyer_prescrite` (migration 0082, lot B3 du 2026-12-11, voir section « Révision de loyer » : jamais de tâche dérivée, délai de 60 jours fixe, non configurable) |
| entite_id | uuid | Id de la ligne concernée — la table cible se déduit de `type` (bail pour bail_fin_proche et les deux alertes de révision, paiement pour impaye, document pour document_expire(_proche), equipement pour entretien_equipement, sinistre pour sinistre_stagnation). Pas de FK possible (cibles différentes selon le type), même principe que `documents.entite_id` |
| statut | enum | `active` \| `traitee` \| `ignoree` \| `resolue` — voir cycle de vie ci-dessous |
| message | text | Résumé lisible, généré à la création de l'alerte |
| date_reference | date | Date métier à laquelle l'alerte se rapporte (`date_fin` du bail, `date_expiration` du document, prochaine date d'entretien calculée, `date_echeance` du paiement en retard, ou `date_changement_statut` du sinistre) |
| derniere_condition_vraie | boolean | **Champ interne, jamais exposé à l'utilisateur** — voir ci-dessous |

**Cycle de vie complet (tranché avec l'utilisateur, prérequis du Module 6,
révisé après la revue financial-logic-reviewer qui a signalé le risque
d'"alerte impayé fantôme" — un paiement réglé après coup dont l'alerte
restait active indéfiniment)** :

- `active` : problème en cours, pas encore traité par l'utilisateur.
- `resolue` : le **job** a constaté que la condition déclenchante n'est
  plus vraie et a fermé l'alerte lui-même — distinct de `traitee`/`ignoree`
  (décisions humaines explicites), pour que le Module 7 puisse un jour
  distinguer "l'utilisateur a agi" de "le système a constaté que ce n'est
  plus un problème".
- `traitee` / `ignoree` : décision humaine, **définitive pour cette
  occurrence précise** — le job ne réécrit **jamais** ce statut.

**Réouverture (comportement volontairement différent selon le statut)** :
une alerte `resolue` peut se **rouvrir en place** (même ligne, repasse à
`active`) si la condition redevient vraie. Une alerte `traitee`/`ignoree`,
elle, ne se rouvre jamais — si la condition redevient vraie après avoir
été observée fausse, le job crée une **nouvelle ligne** (nouvelle
occurrence), sans jamais toucher à l'ancienne. Résultat : plusieurs lignes
peuvent exister dans le temps pour un même `(type, entite_id)` — l'index
unique ne porte donc que sur les lignes `active`
(`WHERE statut = 'active'`), jamais un unique permanent par entité.

**`derniere_condition_vraie` (champ interne)** : mémorise si la condition
déclenchante était vraie au dernier passage du job, y compris pour une
alerte `traitee`/`ignoree` dont le `statut`, lui, ne bouge jamais. Sert
uniquement à distinguer une condition restée vraie sans interruption
depuis le traitement (aucune action : sinon une alerte `bail_fin_proche`
déjà traitée, dont la condition reste vraie indéfiniment par construction,
se dupliquerait chaque jour) d'une vraie transition faux→vrai qui justifie
une nouvelle occurrence (ex. un paiement repassé `impaye` via
`PaiementsService.annulerEnregistrement()` après avoir été marqué payé).
Défaut `true` pour les lignes existantes lors de la migration d'ajout de
cette colonne — comportement sûr (aucune duplication intempestive au
premier passage suivant la migration).

## tache (Module Tâches, Étape 1, 2026-08-28)
Alertes et Tâches sont deux concepts distincts, pas un seul dédoublé.
**Alertes** = détection passive d'une condition (le document est expiré, le
loyer n'est pas payé) — inchangé, voir section `alertes` ci-dessus.
**Tâches** = gestion de l'action à mener suite à ce constat, avec un cycle de
vie propre (`a_faire`/`en_cours`/`fait`/`annulee`), volontairement distinct
de celui d'`alertes` (`active`/`traitee`/`ignoree`/`resolue`) — pas de
réutilisation de la state machine `synchroniserAlerte`/`calculerActionAlerte`.

| Champ | Type | Description |
|---|---|---|
| type | enum | `impaye` \| `entretien_equipement` \| `document_expire` \| `quittance_mensuelle` \| `revision_loyer` \| `sinistre_stagnation` \| `regularisation_charges` \| `autre` — `quittance_mensuelle`/`revision_loyer`/`autre` sont posées dès cette étape pour éviter une migration de plus, mais aucune logique ne les produit encore (étapes futures). `sinistre_stagnation` ajouté le 2026-09-16 (Module Suivi sinistre et assurance, voir section `sinistre` ci-dessous). `regularisation_charges` ajouté le 2026-10-01 (voir section "Régularisation des charges" ci-dessous) |
| statut | enum | `a_faire` \| `en_cours` \| `fait` \| `annulee` |
| origine | enum | `alerte` \| `planifiee` \| `manuelle` — seule `alerte` est produite dans cette étape (par `TachesJobService`) |
| alerte_source_id | uuid, FK `alertes` | Alerte à l'origine de la tâche, uniquement pour `origine='alerte'`. Sert de clé d'idempotence (voir index unique ci-dessous) |
| bail_id | uuid, FK `baux` | Résolu depuis l'alerte source quand applicable (voir résolution par type ci-dessous) |
| appartement_id | uuid, FK `appartements` | Idem |
| bien_id | uuid, FK `bien` | Pour une tâche résolue au niveau du bien lui-même (ex. document expiré attaché à `documents.entiteType='bien'`, ou sinistre rattaché à un bien seul), pas à un appartement ou un bail précis |
| locataire_id | uuid, FK `locataires` | Titulaire résolu via `resoudreTitulaire` (déterministe grâce à l'index unique titulaire actif, voir section `bail_locataires`) — `null` si le bail n'a aucun titulaire (colocataires uniquement), **et toujours `null` pour `type='sinistre_stagnation'`** (destinataire = contact assureur, jamais un locataire — voir `sinistre_id` ci-dessous). Renseigné pour `type='quittance_mensuelle'` depuis l'Étape 4 ; **renseigné pour les 3 autres types tenant-centric depuis le Module Tâches Étape 3 (Gmail, 2026-09-01)** — jusque-là `genererTachesDepuisAlertes`/`genererTachesRevisionLoyer` résolvaient déjà un titulaire pour construire la notification mais ne le persistaient jamais sur `tache.locataireId`, un trou bloquant pour `envoyerNotification` (voir section Gmail ci-dessous), corrigé rétroactivement |
| paiement_id | uuid, FK `paiements`, nullable | **Module Tâches, Étape 4 — quittance mensuelle, 2026-08-31.** Échéance à l'origine d'une tâche `type='quittance_mensuelle'`, jamais renseigné pour les autres types. Sert de clé d'idempotence (voir index unique ci-dessous), même principe que `alerte_source_id` |
| sinistre_id | uuid, FK `sinistre`, nullable | **Module Suivi sinistre et assurance, 2026-09-16.** Sinistre à l'origine d'une tâche `type='sinistre_stagnation'`, jamais renseigné pour les autres types. Simple référence, pas une clé d'idempotence dédiée : cette tâche reste `origine='alerte'`, déjà couverte par `tache_alerte_source_active_unique` (`alerte_source_id`) — contrairement à `quittance_mensuelle` (`origine='planifiee'`, sans alerte source, d'où son index dédié sur `paiement_id`) |
| date_echeance | date | |
| date_completion | timestamptz | Posée automatiquement par `TachesService.marquerFait()`, jamais par un `update()` générique |
| periode_recurrence | text | `revision_loyer` : année civile en texte (ex. `'2026'`). `regularisation_charges` (2026-10-01) : période exacte `"periodeDebut_periodeFin"` (ex. `'2025-03-15_2026-03-15'`) — jamais une année civile, une régularisation n'étant pas forcément alignée sur l'année civile (voir section "Régularisation des charges" ci-dessous) |
| notes | text | |
| metadata | jsonb | |
| organisation_id | uuid, FK `organisations`, NOT NULL | Scoping multi-tenant direct, même principe que `bien.organisationId` — résolu côté serveur depuis le bien concerné, jamais transmis par le client |

**Résolution par type d'alerte (`TachesJobService.genererTachesDepuisAlertes`)** —
`alertes` n'a pas de colonne `entiteType` générique (contrairement à
`documents`) : la table cible se déduit de `alerte.type` via une branche
dédiée par type, pas une requête uniforme.

- `impaye` : `entiteId` → `paiements.id` → `paiements.bailId` →
  `baux.appartementId`. Résout `bailId` et `appartementId`.
- `entretien_equipement` : `entiteId` → `equipements.id` →
  `equipements.appartementId`. Résout `appartementId` uniquement.
- `document_expire` (uniquement cette valeur, jamais `document_expire_proche`) :
  `entiteId` → `documents.id` → `documents.entiteType`/`documents.entiteId`.
  Si `entiteType='appartement'` : résout `appartementId` directement. Si
  `entiteType='bail'` : résout `bailId`, puis `appartementId` via
  `baux.appartementId`. Si `entiteType='bien'` : résout `bienId`
  directement, laisse `appartementId`/`bailId` à `null`. Pour tout autre
  `entiteType` (`sci`, `locataire`, `garant`, `etat_des_lieux`) : **aucune
  tâche générée** pour cette étape.
- `sinistre_stagnation` (Module Suivi sinistre et assurance, 2026-09-16) :
  `entiteId` → `sinistre.id`, qui porte déjà directement `bienId`/
  `appartementId`/`organisationId` — **aucune traversée bail/appartement**,
  contrairement aux 3 cas ci-dessus. `bailId` et `locataireId` restent
  toujours `null`.
- `bail_fin_proche` et `document_expire_proche` : **exclus de la génération
  de tâches dans cette étape** — décision explicite, pas un oubli. L'alerte
  seule suffit pour l'instant ; à réévaluer dans une étape future si le
  besoin se confirme.

**Idempotence** : un index unique partiel garantit qu'il n'existe jamais
plus d'une tâche `a_faire`/`en_cours` à la fois pour une même
`alerte_source_id` — le job quotidien vérifie son existence avant toute
création plutôt que de s'appuyer sur une violation de contrainte. Même
principe pour `paiement_id` (index `tache_paiement_active_unique`, voir
section "Quittance mensuelle" ci-dessous), et pour `(bail_id,
periode_recurrence)` scopé par type (`tache_bail_periode_revision_active_unique`,
`tache_bail_periode_regularisation_active_unique` — voir sections "Révision
de loyer" et "Régularisation des charges" ci-dessous).

## Quittance mensuelle (Module Tâches, Étape 4, 2026-08-31)
`TachesJobService.genererTachesQuittanceMensuelle()` (job quotidien) crée
une tâche `type='quittance_mensuelle'`/`origine='planifiee'` pour chaque
`paiements` de `type='loyer'` **effectivement réglé** (`statut='paye'`) sans
tâche active déjà liée (`paiement_id`) — jamais anticipée sur une échéance
à venir ou encore impayée/partielle : une quittance atteste un paiement
reçu, pas une échéance due. Idempotence par `paiement_id`, index unique
partiel `tache_paiement_active_unique` — même mécanique que
`tache_bail_periode_revision_active_unique` (section Révision de loyer).
Résout `bailId`/`appartementId` depuis le paiement, `locataireId` via
`resoudreTitulaire`, et la notification (`notificationObjet`/
`notificationCorps` dans `metadata`, modèle de courrier `code='quittance_mensuelle'`,
variables `nomLocataire`/`libelleBien`/`periode`/`montant`) — même
discipline "jamais silencieux" que l'extension notifications alertes
(`notificationIndisponible` + motif si titulaire/bien/modèle introuvable,
erreur de résolution jamais fatale au job).

**`QuittanceDocumentDocxService`** (`apps/backend/src/quittance-document-docx`,
route `POST /paiements/:id/document-quittance-docx`) génère le document
(docxtemplater/pizzip, modèle embarqué `assets/modele-quittance.docx`,
surcharge facultative `QUITTANCE_DOCUMENT_DOCX_TEMPLATE_PATH`, même
mécanique que `bail-document-docx`/`etat-des-lieux-document-docx`) — jamais persisté (streamé au client
uniquement, cohérent avec les deux précédents). Lit directement
`paiements.loyer_hors_charges`/`paiements.charges` (jamais recalculés) et
bloque explicitement (`validerCompletudeGenerationQuittance`, packages/core)
si ces deux colonnes sont `NULL` plutôt que d'imprimer un montant recalculé
potentiellement faux : échéance antérieure au 2026-08-31, ou **saisie à la
main** sans détail. Depuis la décision 41 (2026-12-17), « Nouveau paiement »
demande « dont charges » pour un loyer, prérempli par
`GET /paiements/loyer-prevu` (`echeanceLoyerPrevue`, packages/core), et
`PaiementsService.create` enregistre `charges` et `loyer_hors_charges` =
total − charges (`detaillerLoyerCharges` ; 400 si charges < 0 ou > total, ou
pour un autre type que loyer) ; champ facultatif dans l'API, les deux
colonnes restent alors `NULL`.
Total inférieur à ce que le bail prévoit pour le mois : avertissement non
bloquant dans le formulaire (`avertissementLoyerPartiel`, décision 42).
« Compléter loyer / charges » (Finances, et carte de la tâche après un
refus) les renseigne : `PATCH /paiements/:id/completer-detail` `{ charges }`,
sous le verrou du bail, `updated_by` et `journal_audit` (`modification`,
`action: completer_detail_loyer`) ; total, statut et versements inchangés ;
409 si l'échéance est archivée ou a déjà les deux montants, 400 si ce n'est
pas un loyer. Effet sur la régularisation des charges : le versement compte
dans les bilans calculés ensuite dont la période contient sa date ; un bilan
enregistré n'est jamais modifié, et ses versements n'entrent pas dans le
suivant (périodes contiguës, sans recouvrement). Refus
en 400 avec `champsManquants` (liste exacte, en français), affichée sur la
carte de la tâche, pour « Générer la quittance » comme pour « Envoyer ».
Date de règlement résolue via le dernier `versements` actif du paiement
(même précédent que "date de versement loyer précédent locataire" dans
`bail-document-docx.service.ts`). Résolution du bailleur partagée avec
`bail-document-docx` via `BienService.resoudreBailleur` (voir sections
`bien` et `proprietaire`). Adresse du bailleur (fiche propriétaire ou siège
de la SCI, décision 29 du 2026-12-17) imprimée sous son nom, sur la ligne
« Bailleur : » : ajoutée en mémoire si le modèle n'a pas de balise
`{Adresse du bailleur}` ; absente, elle ne bloque jamais la génération.

**Dette technique corrigée (2026-09-17)** : l'échéance d'ENTRÉE générée par
`BauxService.activer()` (distincte du job récurrent
`genererEcheancesRecurrentes`) ne renseignait pas `loyer_hors_charges`/
`charges` — la quittance du premier mois d'un nouveau bail était donc
systématiquement bloquée. Corrigé via `calculerDecompositionEcheanceEntree`
(packages/core/src/baux/echeances.ts) : `charges` proratisé normalement
(troncature), `loyerHorsCharges` DÉRIVÉ par soustraction
(`montant - charges`), jamais proratisé indépendamment — garantit
`loyerHorsCharges + charges === montant` exactement, décision produit
actée avec l'utilisateur : l'écart d'arrondi éventuel entre deux
troncatures indépendantes (jusqu'à 1 centime) est toujours absorbé sur la
composante loyer plutôt que sur les charges, jamais laissé divergent sur
un document à valeur probante.

## Gmail (Module Tâches, Étape 3 — intégration OAuth2, 2026-09-01)

**Désactivé depuis le 2026-09-22** (dormant depuis le Module Messagerie,
2026-09-16, jusqu'à cette date) : `TachesService.envoyerNotification`
envoie désormais via `SmtpEnvoiService` (boîte mail dédiée, IMAP/SMTP) —
voir section "Messagerie" ci-dessous pour la décision technique
complète. Tout ce qui suit reste exact techniquement — code, schéma
`connexion_gmail`, variables d'environnement Google (`GOOGLE_CLIENT_ID`/
`GOOGLE_CLIENT_SECRET`/`GOOGLE_REDIRECT_URI`) tous intacts, décision
actée avec Jimmy — mais l'accès est désormais bloqué des deux côtés,
suppression définitive laissée à une décision future distincte :
- **Backend** : `GoogleOAuthModule` retiré des imports d'`AppModule`
  (`apps/backend/src/app.module.ts`) — Nest ne charge plus jamais le
  module, donc `GoogleOAuthController` n'est jamais instancié et ses 3
  routes (`/gmail/url-consentement`, `/gmail/statut`, `/gmail/callback`
  — y compris le callback `@Public()`, non protégé par `JwtAuthGuard`)
  ne sont jamais enregistrées, quelle que soit la requête.
  `GoogleOAuthController`/`GoogleOAuthService` restent intacts dans le
  dépôt. Testé directement (`app.module.spec.ts`) : lecture de la
  métadonnée `@Module` d'`AppModule`, vérifie l'absence de
  `GoogleOAuthModule`.
- **Frontend** : le montage de `ConnexionGmailView` dans
  `ParametresPage.tsx` (écran Paramètres) est commenté — plus aucun
  bouton visible. `gmail/ConnexionGmailView.tsx` et `gmail/api.ts`
  restent intacts.

Clôt le cycle "notification résolue en `metadata` mais jamais réellement
envoyée" ouvert depuis les étapes précédentes (alertes, révision de loyer,
quittance mensuelle) : `TachesService.envoyerNotification(id)` envoyait
effectivement l'email via l'API Gmail (compte Google de l'utilisateur,
jamais un compte technique partagé) et clôturait la tâche — jamais
l'inverse (voir plus bas, "jamais fait sur un échec d'envoi").

### connexion_gmail
| Champ | Type | Description |
|---|---|---|
| organisation_id | uuid, FK `organisations`, NOT NULL | Une connexion Gmail par organisation (pas par utilisateur) — le compte Gmail connecté envoie au nom de l'organisation |
| email_compte | text | Adresse du compte Gmail connecté, résolue via `users.getProfile` au moment du callback OAuth — jamais saisie manuellement |
| access_token_chiffre | text | AES-256-GCM via `EncryptionService`, même mécanique que `comptes_bancaires_sci.iban_chiffre`/`bic_chiffre` (voir section `comptes_bancaires_sci`) — jamais de jeton en clair en base |
| refresh_token_chiffre | text | Idem. Jamais écrasé par un rafraîchissement de l'access token (Google ne le renvoie que lors du tout premier consentement, ou d'une reconnexion avec `prompt=consent`) |
| expires_at | timestamptz | Expiration réelle de l'access token — `GoogleOAuthService.obtenirAccessTokenValide` rafraîchit par anticipation avec une marge de 60s |
| scope | text | `https://www.googleapis.com/auth/gmail.send` uniquement — jamais `gmail.readonly`/`gmail.modify`, l'app n'a besoin que d'envoyer |

Index unique partiel `connexion_gmail_organisation_active_unique` sur
`(organisation_id)` où `archived_at IS NULL` : une reconnexion **archive**
l'ancienne ligne active plutôt que de la modifier en place — historique
conservé, même principe que `revision_loyer`.

### Flux OAuth2 (`apps/backend/src/google-oauth`)
`GoogleOAuthService.genererUrlConsentement(utilisateurId)` signe un `state`
via le `JwtService` global de l'application (même secret `JWT_SECRET` que
les JWT applicatifs — **pas un nouveau secret provisionné**, distingué par
un claim `purpose: "gmail_oauth_state"`), TTL 5 minutes : protection CSRF
stateless, aucune table de sessions OAuth. Le navigateur système (jamais
une fenêtre Electron interne) affiche le consentement Google, puis
redirige vers `GET /gmail/callback` — deuxième route `@Public()` du
projet après `POST /auth/login` (voir section Authentification), protégée
non pas par le JWT applicatif mais par la vérification de signature/
fraîcheur du `state` dans `GoogleOAuthService.traiterCallback`. Réponse :
une page HTML minimale ("Connexion réussie, fermez cette fenêtre") — aucune
redirection vers l'app desktop, impossible depuis un navigateur système
générique ; l'écran Paramètres reflète l'état à sa prochaine ouverture
(`GET /gmail/statut`, pas de polling).

**Scope réellement configuré côté Google Cloud Console : `gmail.send`
seul.** Le code (`GoogleOAuthService`, `SCOPES = "openid email gmail.send"`)
demande toujours `openid`/`email` en plus dans l'URL de consentement — ces
deux scopes avaient été ajoutés le 2026-09-04 pour résoudre `emailCompte`
par décodage d'`id_token` plutôt que par `users.getProfile` (voir "Dette
technique" ci-dessous) — mais **jamais autorisés côté Console** : en
tentant de les ajouter à l'écran de consentement OAuth, Jimmy s'est heurté
à une exigence de vidéo de démonstration bloquante pour la vérification de
l'app, jugée disproportionnée. **Décision prise le 2026-09-16 : abandon de
cet ajout, retour à `gmail.send` seul**, scope déjà fonctionnel et testé en
conditions réelles pour l'envoi. Plus aucune action requise côté Google
Cloud Console.

**Incohérence code/configuration qui en résulte** : le code demande
toujours `openid`/`email` dans l'URL de consentement alors que la Console
n'autorise que `gmail.send` — si ce module était un jour réactivé
(réintroduire `GoogleOAuthModule` dans les imports d'`AppModule`, voir
ci-dessus) sans corriger ce point, le consentement échouerait sur les
scopes non autorisés. Non corrigé à ce jour car `GoogleOAuthService` est
désormais un module désactivé (dormant depuis le passage de l'envoi de
notifications à la boîte mail dédiée, désactivé depuis le 2026-09-22 —
voir section "Messagerie") — aucun appel réel ne passe plus par ce flux,
et plus aucune route ne l'expose.

Côté desktop : canal IPC générique `shell:openExternal` (`apps/desktop/src/
main/index.ts`, restreint à `http(s)`) ouvre l'URL de consentement dans le
navigateur système — deuxième précédent après le `setWindowOpenHandler`
passif déjà en place, mais celui-ci déclenchable depuis le renderer.
Depuis la désactivation du 2026-09-22 (`ConnexionGmailView` démontée de
`ParametresPage.tsx`), plus rien n'atteint ce chemin en pratique — le
canal IPC lui-même reste nécessaire, partagé avec la Messagerie
(ouverture des liens cliqués dans le corps d'un email reçu, sans rapport
avec OAuth).

### envoyerNotification (`TachesService.envoyerNotification`, `PATCH /taches/:id/envoyer-notification`)
Action générique aux 5 types de tâche, pas spécifique à un type : lit
`metadata.notificationObjet`/`notificationCorps` déjà résolus en amont
(alertes, révision de loyer, quittance mensuelle — voir sections
correspondantes), résout le destinataire via `tache.locataireId` →
`locataires.email`. **Ne tente jamais un envoi sans destinataire certain** :
`BadRequestException` explicite si `locataireId` est `null`, si le
locataire n'a pas d'email, ou si `metadata.notificationIndisponible` était
posé en amont (message reprenant `motifNotificationIndisponible`) — jamais
une adresse devinée ou un envoi silencieusement sauté.

Pour `type='quittance_mensuelle'` : génère le `.docx` à la volée via
`QuittanceDocumentDocxService.genererDocumentQuittanceDocx` et l'attache
(pas de PDF — décision actée : `QuittanceDocumentDocxService` ne produit
que du `.docx`, aucune conversion PDF dans ce codebase depuis le retrait de
`pdfmake`, voir section Quittance mensuelle).

**Jamais `fait` sur un échec d'envoi** : le passage à `statut='fait'` +
`dateCompletion` n'est atteint qu'après un `GoogleOAuthService.envoyerEmail`
réussi — toute exception (Gmail non connecté, jeton révoqué, erreur API)
remonte telle quelle au frontend et la tâche reste dans son statut courant,
jamais fermée sur un envoi qui n'a pas eu lieu.

**Verrou et second envoi (défaut R2, décision 20 du 2026-12-17)** : la
tâche est verrouillée (`FOR UPDATE`) de la relecture à son passage à
`fait`, dans une seule transaction. Si l'e-mail est parti et que la
transaction échoue ensuite, `metadata.envoyeLe` (instant ISO de l'envoi,
**clé JSONB, sans migration**) est écrit hors de la transaction et
l'erreur journalisée ; tant que `envoyeLe` existe, tout nouvel envoi de la
tâche est refusé (409, `messageCourrierDejaEnvoyeVerifierBoite` :
« Courrier déjà envoyé le … : vérifiez votre boîte d'envoi avant de le
marquer fait. ») ; `PATCH /taches/:id/marquer-fait` reste possible.

**Dette technique (2026-09-04, tentative de correction abandonnée le
2026-09-16)** : la version initiale de cette étape appelait
`users.getProfile` avec le seul scope `gmail.send` pour résoudre
`email_compte` — risque de blocage identifié avant le premier test réel
(`gmail.send` ne donne accès à aucun endpoint de lecture Gmail,
`users.getProfile` inclus). Le code a été modifié pour décoder l'`id_token`
via les scopes `openid`/`email` à la place, mais l'ajout de ces scopes côté
Google Cloud Console a ensuite été abandonné (voir "Scope réellement
configuré" ci-dessus) — `users.getProfile`/`recupererEmailCompte` n'ont pas
été restaurés, faute d'usage réel : ce flux est dormant depuis le passage à
la boîte mail dédiée avant qu'un vrai test de connexion n'ait eu lieu.

## modele_courrier (Module Tâches, Étape 2, 2026-08-29)
Brique transverse, pas un module à part entière — infrastructure de modèle
de message texte avec substitution de variables, posée en même temps que
Tâches plutôt que raccordée après coup (prévu dès la feuille de route,
docs/backlog.md). **Cette étape ne pose que l'infrastructure et un modèle
d'exemple fictif** : le vrai contenu de quittance (texte final, vraies
variables) arrive à l'Étape 4, une fois les données réellement disponibles
à la génération de quittance connues avec certitude.

À ne pas confondre avec le mécanisme docxtemplater
(`bail-document-docx.service.ts`, `etat-des-lieux-document-docx.service.ts`) :
celui-ci remplit un fichier `.docx` binaire sur disque via un mapping de
balises codé en dur dans le service — `modele_courrier` stocke un texte en
base (typiquement un email), résolu par substitution `{{variable}}` via
`packages/core`, `resoudreModeleCourrier`. Deux mécanismes distincts pour
deux besoins distincts (document contractuel complexe vs message court),
aucune duplication.

| Champ | Type | Description |
|---|---|---|
| code | text, unique | Identifiant stable utilisé par le code consommateur (ex. `'quittance_mensuelle'`), jamais l'id technique — permet de faire évoluer le contenu d'un modèle sans casser les appelants |
| nom | text | Libellé lisible |
| canal | enum | `'email'` uniquement pour l'instant. `pgEnum` retenu plutôt que `text+CHECK` malgré la valeur unique actuelle : aucun précédent `text+CHECK` dans ce schéma, et `canal` est explicitement destiné à grandir (`'lettre'`, puis SMS/notification via le futur module Messagerie) — ce codebase a déjà fait grandir un `pgEnum` existant via `ALTER TYPE ... ADD VALUE` plusieurs fois (ex. `document_entite_type`) |
| objet | text, nullable | Sujet d'email — nullable car un futur canal `'lettre'` n'en a pas |
| corps | text | Syntaxe `{{variable}}`, résolue par `resoudreModeleCourrier` |
| variables_requises | jsonb | Array de string, noms des variables attendues — permet à un appelant de valider ses données avant résolution, sans reparser `corps` à chaque appel |
| organisation_id | uuid, FK `organisations`, NOT NULL | Scoping multi-tenant, transmis explicitement par l'appelant (pas dérivé d'un `userId` comme `BienService.create` — `upsertModeleCourrier` reçoit directement `organisationId`) |

**`resoudreModeleCourrier`** (`packages/core`, pure, sans base de données) :
remplace chaque `{{cle}}` de `objet`/`corps` par `variables[cle]` ; lève une
erreur explicite listant la ou les variables manquantes plutôt que de
laisser un `{{cle}}` littéral dans le résultat (jamais de substitution
silencieuse).

**Format des valeurs** (décision 36 du 2026-12-17) : dates JJ/MM/AAAA
(`formaterDateCourteFr`) et montants avec une virgule, « 1 250,50 »
(`montantCourrier`, `apps/backend/src/taches/courrier-revision.ts`), mêmes
fonctions que les documents Word. Le format est posé dans les variables ; les
modèles stockés ne changent pas. Les autres clés de `tache.metadata`
(`solde`, `notificationLoyerApres`…) restent des données brutes.

**`ModelesCourrierService`** : `findByCode(code)` (résolution par le
consommateur) et `upsertModeleCourrier(...)`, idempotent par `code` —
réutilisable par tout script de seed futur (quittance à l'Étape 4). Pas
d'endpoints HTTP `create()`/`update()` exposés dans cette étape : aucun
écran d'édition prévu pour l'instant, décision explicite.

**Aucun Sync Stream PowerSync** pour cette table dans cette étape : rien
côté desktop ne lit `modele_courrier` (pas d'écran d'édition) — un stream
sans consommateur serait de la conception anticipée non justifiée, à
ajouter plus tard si/quand un écran d'édition est construit.

## Révision de loyer (Module Tâches, Étape 5, 2026-08-30)
Comble le trou documenté depuis le Module Tâches Étape 1 : `baux.loyer_mensuel`
ne portait que la valeur courante, sans aucune trace des révisions passées
(`revisions_loyer` n'était qu'un nom réservé dans la liste "Tables prévues
mais non modélisées", voir plus bas).

**Date anniversaire de révision** = même mois/jour que `baux.date_debut`,
chaque année — choix par défaut faute de champ dédié, décision actée avec
l'utilisateur (pas de meilleure source identifiée en cours
d'implémentation). C'est la « date convenue » supposée de l'art. 7-1,
al. 2 de la loi n° 89-462 (décision 3 du lot B du 2026-12-11 ; question
ADIL 32). Calcul : packages/core, `derniereDateAnniversairePassee(dateDebut,
dateReference)` — début + 12 × n mois (`ajouterMois`), toujours depuis la
date de début : un bail commencé le **29/02** a son anniversaire le
**28/02** les années non bissextiles et de nouveau le 29/02 les années
bissextiles. `dateLimiteRevision(dateDebutBail, dateConvenue)` = **dernier
jour accepté** = **veille de l'anniversaire suivant du bail** (premier
anniversaire de `date_debut` strictement postérieur à la date convenue,
même convention `ajouterMois` ; art. 7-1, al. 2 et art. 17-1 I, al. 3).
Décision 19 de Jimmy du 2026-12-17 (remplace la décision 7, modifie la
décision 3 du 2026-12-11), précisée par la décision 22 du même jour :
une demande au locataire **postérieure** à ce dernier jour est refusée ;
le jour de l'anniversaire suivant est donc refusé pour la période P et
n'appartient qu'à la période P+1 (jamais deux indexations le même jour).
Fonction unique, utilisée par le refus (`messageRefusRevisionTardive`,
qui reçoit aussi la date de début), la carte Tâches, les alertes
« limite proche » et « prescrite » et le contexte de la carte. Exemples :
convenue le 15/06/1999 (bail du 15/06/1998) → dernier jour le
14/06/2000. Bail commencé le 29/02/2024 : convenue le 28/02/2027 → le
28/02/2028 (anniversaire suivant le 29/02/2028) ; convenue le 29/02/2028
→ le 27/02/2029 (anniversaire suivant le 28/02/2029). Chaque jour
appartient ainsi à une seule période révisable, sans jour vide (vérifié
jour par jour sur 10 ans par les tests de core, pour des baux commencés
un 29/02, un 28/02, un 01/03 et un 15/06).

**Historique des indices (lot B1 du 2026-12-11)** :
`IndicesIrlService.synchroniser()` demande à l'INSEE les 12 derniers
trimestres (`lastNObservations=12`) avec leur date au Journal officiel
(`DATE_JO`). Un trimestre inconnu est inséré ; pour un trimestre connu, la
`valeur` n'est **jamais** réécrite, seule une `date_publication` encore
vide est complétée. `date_derniere_verification` est mise à jour sur
chaque ligne reçue. Une seule observation inexploitable rejette toute la
réponse (aucune écriture partielle).

**Choix des indices (décision 1 du 2026-12-11 10 h 47, art. 17-1 I)** :
packages/core, `choisirIndicesRevision` — le dernier indice du trimestre
de référence **publié** (`date_publication`) à la date de la révision
(date anniversaire), comparé au même trimestre de l'année précédente.
Jamais de choix deviné : « en attente » si la dernière vérification INSEE
n'est pas strictement postérieure à la date de la révision (sans elle, un
indice paru mais absent de la base ferait retenir à tort celui d'une
année plus ancienne), si un indice plus récent n'a pas de date de
publication, si aucun indice n'était publié, ou si l'indice de l'année
précédente manque. **DPE (art. 17-1 III)** : `revisionInterditeParDpe` —
logement classé F ou G (`appartements.classe_dpe`) : aucune tâche ni
proposition de révision.

**`packages/core`, `calculerRevisionLoyer(loyerActuel, indiceReference,
indicePrecedent)`** : formule légale `loyerActuel × indiceReference /
indicePrecedent`. Signature en `string`, **pas en `number`** — même
convention que `montantEnCentimes`/`centimesVersMontant`
(`packages/core/src/paiements/montant.ts`) et
`calculerProrataOccupationPartielle` (calcul de même forme, montant × ratio) :
conversion en centimes entiers, `Math.trunc` sur le ratio, jamais de
flottant sur le chemin financier. Lève une erreur explicite si
`indicePrecedent <= 0`. Une révision peut **réduire** le loyer (indice en
baisse), pas seulement l'augmenter.

**`IndicesIrlService.trouverValeur(annee, trimestre)`** : lookup ciblé
(absent avant cette étape, seul `obtenirDerniereValeur()` existait) —
retourne `null` si l'indice n'est pas encore publié pour ce couple, ne
lève jamais d'erreur (le job réessaiera le lendemain).

**`TachesJobService.genererTachesRevisionLoyer(dateReference)`** (rattrapage
depuis le lot B2 du 2026-12-11 ; avant, le jour exact de l'anniversaire
seulement, sans rattrapage si un indice manquait ce jour-là ou si le bail
était activé après) : pour chaque bail `actif` avec
`trimestre_reference_revision` renseigné, sur la **dernière date
anniversaire passée** (`derniereDateAnniversairePassee`, aucune avant le
premier anniversaire). Cet anniversaire a toujours moins d'un an : un
anniversaire plus ancien n'a **jamais** de tâche (décision 1 du lot B),
seulement l'alerte de prescription (lot B3, à venir). `periode_recurrence` = **année de
l'anniversaire** en texte (ex. `'2026'`). Aucune tâche si une tâche
`revision_loyer` existe déjà pour `(bail_id, periode_recurrence)`, **quel
que soit son statut** (faite ou annulée : jamais reproposée), ni si la
**période** de cet anniversaire est déjà traitée (décision 19 du
2026-12-17, défaut R5 ; `traitementPeriodeRevision`, même règle que
l'application d'une tâche et la révision hors Briky) : indexation non
archivée issue d'une tâche dont la date convenue est cet anniversaire,
indexation **sans tâche** (révision faite hors Briky, lot B4) dont la
`date_effet` est dans la période (`dateConvenueRattachee`, de
l'anniversaire au dernier jour accepté), ou tâche `en_cours` / `fait` de
cette date. Avant : une indexation de n'importe quelle tâche datée du jour
de l'anniversaire bloquait la tâche suivante. Une correction de loyer ne
compte jamais. L'index unique
partiel `tache_bail_periode_revision_active_unique` reste la garantie en
cas de concurrence. Logement classé F ou G (`appartements.classe_dpe`,
art. 17-1 III) : aucune tâche. Indices : `choisirIndicesRevision` (voir
plus haut, dernier indice publié à la date anniversaire) ; en cas
d'attente, **ne crée rien** — le job repasse chaque jour. Sinon, calcule
le loyer proposé et crée une `tache` (`type='revision_loyer'`,
`origine='planifiee'`, `dateEcheance` = **date anniversaire**, même en
rattrapage, `metadata` contenant loyer actuel/proposé, trimestre de
référence, `anneeReference` = **année de l'indice retenu** (peut précéder
l'année de l'anniversaire), valeurs des deux indices et
`datePublicationIndiceReference`).

**`TachesService.appliquerRevision(id, nouveauLoyerValide)`** — action
dédiée, **pas `marquerFait`** : le montant proposé par le job doit pouvoir
être ajusté avant application, jamais appliqué automatiquement.
1. Valide `type='revision_loyer'` et `statut='a_faire'`.
2. Crée la ligne `revision_loyer` (historique complet : `loyer_avant` lu
   **fraîchement** sur `baux.loyer_mensuel` au moment de l'application, pas
   depuis le `metadata` de la tâche qui a pu devenir obsolète entre temps).
3. Met à jour `baux.loyer_mensuel = nouveauLoyerValide`.
4. Résout le modèle de courrier `revision_loyer` (`ModelesCourrierService.
   findByCode` + `resoudreModeleCourrier`) avec les vraies variables
   (nom du/des locataire(s) joints via `formaterListeNoms`, libellé
   bien/appartement, loyer avant/après, date d'effet), stocke `objet`/
   `corps` résolus dans `tache.metadata`.
5. Passe `tache.statut = 'en_cours'` — **jamais `fait`** directement :
   `en_cours` signifie "appliqué financièrement, notification en attente"
   ; `fait` ne sera posé qu'une fois l'email réellement envoyé (Étape 3/4,
   actuellement bloquée sur la vérification Google OAuth — l'envoi Gmail
   lui-même est hors périmètre de cette étape, `TODO` explicite laissé à
   l'endroit exact où il sera branché).

**Lot B3 du 2026-12-11 (décisions de Jimmy de 10 h 47, loi n° 89-462,
art. 7-1 al. 2 et art. 17-1)** — `appliquerRevision(id, nouveauLoyerValide,
dateDemande)` ; `dateDemande` = date de la demande au locataire,
**aujourd'hui (Paris) par défaut** (DTO : facultative, AAAA-MM-JJ
stricte ; `null` reçu en JSON vaut absente). Avant toute écriture, dans
cet ordre :
- demande datée dans le futur → 400 `MESSAGE_DEMANDE_REVISION_FUTURE` ;
- demande antérieure à la date de début du bail (décision 2 de 11 h 42,
  faute de frappe) → 400 `messageRefusDemandeAvantDebutBail` (le jour du
  début est accepté) ;
- logement classé F ou G (`appartements.classe_dpe`, art. 17-1 III) →
  409 `MESSAGE_REVISION_INTERDITE_DPE` ;
- demande **postérieure** au dernier jour (`dateLimiteRevision`, veille de
  l'anniversaire suivant du bail, décisions 19 et 22) → 409
  `messageRefusRevisionTardive`, qui donne ce dernier jour (une demande le
  jour de l'anniversaire suivant est refusée) ;
- (lot B4) période de cette date convenue déjà traitée (révision faite
  hors Briky, autre indexation, tâche faite) → 409
  `messageRefusPeriodeDejaTraitee` ;
- ligne `revision_loyer` de nature `indexation` (lot B4 : jamais une
  correction) avec `date_effet` postérieure à la date convenue de la tâche
  (révision plus récente) → 409 `messageRefusRevisionPlusRecente`.
Puis `revision_loyer.date_effet` = **la plus tardive de la date convenue et
de la date de la demande** (`dateEffetRevision`, art. 17-1 I al. 4 : pas
d'effet rétroactif) ; `tache.date_echeance` reste la date convenue
(anniversaire). La date de la demande elle-même n'est pas conservée à
part (seule la date d'effet l'est). Messages exacts : packages/core,
`regles-revision-loyer.ts` et `choix-indices-revision.ts`, réutilisés tels
quels par la carte Tâches du desktop (`lib/textes-revision-loyer.ts`,
`CarteRevisionLoyer.tsx`) qui prévient avant l'envoi : date d'effet,
refus (bouton désactivé), avertissements « DPE non renseigné » (sans
blocage) et « limite dans moins de 60 jours ». Contexte de la carte :
`GET /taches/:id/contexte-revision` → `{ dateConvenue, dateLimite,
dateDebutBail, classeDpe }`.

**Alertes de la limite d'un an (lot B3, décision 4)** —
`AlertesJobService`, packages/core `etatAlertesRevisionLoyer`, pour chaque
bail `actif` avec clause d'indexation et logement pas classé F ou G
(entite_id = bail), **sans dépendre des indices IRL** :
- `revision_loyer_limite_proche` : dernière date convenue non traitée dont
  le dernier jour accepté (veille de l'anniversaire suivant, décision 19)
  tombe dans les 60 jours, ce jour inclus ; le jour d'un nouvel
  anniversaire, la période précédente n'est plus demandable ;
  `date_reference` = dernier jour accepté ;
- `revision_loyer_prescrite` : date convenue précédant le dernier
  anniversaire, non traitée, dernier jour passé ; `date_reference` et
  message = ce dernier jour (« … n'a pas été demandée au plus tard le
  … ») ; signalée à partir du lendemain de l'anniversaire, fausse le jour
  même, qui sépare deux occurrences pour le moteur d'alertes.
  **Seulement pour une date convenue postérieure ou égale au jour de la
  saisie du bail dans Briky** (`baux.created_at`, date de Paris ; décision 1
  de Jimmy du 2026-12-11 11 h 42) : une date convenue antérieure a pu être
  révisée hors de Briky, rien ne permet d'affirmer qu'elle est prescrite.
  « Limite proche » et la tâche de rattrapage n'ont pas cette restriction.
Une date convenue est « traitée » si une tâche `revision_loyer` de cette
date est `en_cours`, `fait` ou `annulee` (renonciation), ou si une ligne
`revision_loyer` sans tâche, de nature `indexation`, non archivée, a sa
`date_effet` dans la période `[date convenue, limite[` (lot B4 ; avant :
égalité exacte avec la date convenue). Jamais de tâche dérivée
(`genererTachesDepuisAlertes` les ignore).

**Lot B4 du 2026-12-11 (décisions de Jimmy de 16 h 04) : « Corriger le
loyer » et « Révision faite hors Briky »** — hors brouillon, le loyer ne
change plus par `PATCH /baux/:id` : `loyerMensuel` différent de la valeur
enregistrée → 409 `messageVerrouLoyer(statut)` (valeur inchangée acceptée ;
un bail sans loyer, donnée ancienne, peut recevoir le sien). Deux actions
tracées dans `revision_loyer`, sur un bail `actif`, `preavis` ou `resilie`
(brouillon → 409 `MESSAGE_LOYER_BAIL_BROUILLON` ; archivé → refus habituel ;
bail sans loyer → 409 `MESSAGE_LOYER_NON_RENSEIGNE`), motif obligatoire
(vide ou blanc → 400 `MESSAGE_MOTIF_OBLIGATOIRE`, enregistré sans les
espaces de bord, 500 caractères au plus), bail verrouillé `FOR UPDATE` :
- `POST /baux/:id/corriger-loyer` `{ nouveauLoyer, motif }` — erreur de
  saisie. Ligne `nature = 'correction'`, sans tâche ni indices,
  `date_effet` = **jour de la correction (Paris), non saisissable**
  (décision 4). Loyer identique → 400 `MESSAGE_LOYER_CORRIGE_IDENTIQUE`.
  Une correction **vaut depuis la dernière indexation** (décision 1) : la
  sortie (loyer en vigueur à la remise des clés), le préavis (refus de
  réalignement après une révision), la règle « révision plus récente » et
  les dates traitées ne lisent que les lignes `indexation`. **Aucune
  échéance n'est modifiée** (décision 2) ; la réponse
  `{ bail, echeancesACorriger, messageEcheances }` liste les échéances
  `paiements` de type `loyer`, non archivées, datées depuis la dernière
  indexation (incluse ; à défaut depuis le début du bail), dont
  `loyer_hors_charges` diffère du loyer corrigé (une échéance sans loyer
  détaillé, `loyer_hors_charges` NULL, est listée) — packages/core
  `echeancesACorrigerApresCorrection`, `messageEcheancesACorriger`. Les
  échéances suivantes sont générées au loyer corrigé (`baux.loyer_mensuel`).
  **Courrier de révision (décisions de 17 h 40)** : la réponse porte aussi
  `messageCourrier`. Seule la tâche de la **dernière indexation** est
  concernée (le courrier d'une révision plus ancienne annonce un loyer
  juste) :
  - tâche `en_cours` (courrier non envoyé) : `notificationObjet` /
    `notificationCorps` régénérés au loyer corrigé, par la même fonction
    qu'à l'application (`apps/backend/src/taches/courrier-revision.ts`,
    `preparerCourrierRevision` : modèle `revision_loyer`, mêmes variables ;
    loyer avant et date d'effet repris de la ligne d'indexation) ;
    `messageCourrierRevisionMisAJour`. Modèle absent → 404
    `MESSAGE_MODELE_COURRIER_ABSENT_CORRECTION` et **rien n'est écrit** ;
  - tâche `fait` (courrier envoyé) : correction acceptée,
    `messageCourrierRevisionDejaEnvoye` avec le montant du courrier envoyé ;
  - sinon `null`.

  L'historique garde l'indexation au montant saisi, puis la ligne de
  correction. `tache.metadata.notificationLoyerApres` : montant annoncé
  par le courrier, posé à l'application, mis à jour à la régénération.
  Verrous : tâches de révision `a_faire` / `en_cours` du bail, puis bail
  (même ordre que `appliquerRevision`).
- `POST /baux/:id/revisions-hors-briky` `{ dateEffet, nouveauLoyer, motif }`
  — révision déjà demandée au locataire hors de l'application. Ligne
  `nature = 'indexation'`, sans tâche ni indices. Dans cet ordre : date
  d'effet avant le début du bail ou dans le futur → 400
  `messageRefusDateEffetHorsBriky` ; bail sans trimestre de référence → 409
  `MESSAGE_TRIMESTRE_REFERENCE_ABSENT` ; date d'effet avant le premier
  anniversaire → 400 `messageRefusHorsBrikyAvantPremierAnniversaire`
  (décision 4 de 16 h 40) ; logement classé F ou G → 409
  `MESSAGE_REVISION_INTERDITE_DPE` (même message que la révision, art. 17-1
  III) ; période déjà traitée → 409 `messageRefusPeriodeDejaTraitee`
  (décision 2 de 16 h 40, voir plus bas) ; indexation plus récente → 409
  `messageRefusRevisionPlusRecente`. Comptée comme traitée pour sa période
  `[date convenue, limite[` (rattrapage, alertes, tâche de la même période).
  Réponse `{ bail, echeancesACorriger, messageEcheances }` : mêmes
  échéances à revoir que pour une correction, **depuis la date d'effet**
  (décision 3 de 16 h 40), message « … loyer révisé … ».

**Une seule indexation par période (décision 2 de 16 h 40)** — packages/core
`traitementDeLaPeriode`, lu par `apps/backend/src/baux/periode-revision.ts`
pour la révision hors Briky comme pour l'application d'une tâche : une
période `[date convenue, limite[` est traitée par une indexation non
archivée (issue d'une tâche : date convenue de la tâche ; sans tâche :
période qui contient sa date d'effet) ou par une tâche de révision
`en_cours` / `fait` (sans ligne : « tâche de révision faite »).

**Application d'une tâche après un changement de loyer (décision 1 de
16 h 40)** — `appliquerRevision` s'exécute dans une transaction qui
verrouille la tâche et le bail (`FOR UPDATE`) ; le maximum est recalculé
(`calculerRevisionLoyer`, centimes) sur le loyer **actuel** du bail et les
indices de la tâche ; un montant supérieur → 409
`messageRefusLoyerAuDelaDuMaximum` (art. 17-1 I, al. 2) ; un montant
inférieur reste permis ; `loyer_avant` = loyer actuel du bail. Le contexte
de la carte (`GET /taches/:id/contexte-revision`) renvoie aussi
`loyerActuel` (lu sur le bail) et `loyerPropose` (recalculé) : la carte
les affiche à la place des valeurs figées dans `tache.metadata`.

**`PATCH /baux/:id` hors brouillon avec `loyerMensuel` ou `depotGarantie`
à `null`** (décision 5 de 16 h 40) → 400 `MESSAGE_LOYER_VIDE_HORS_BROUILLON`
/ `MESSAGE_DEPOT_VIDE_HORS_BROUILLON` (un champ déjà vide renvoyé vide reste
accepté).
Les deux mettent `baux.loyer_mensuel` à jour (`loyer_avant` = loyer
enregistré avant l'action). Desktop : fiche du bail, section « Loyer »
(`ChangementLoyerSection.tsx`) ; champ loyer désactivé dans « Modifier »
hors brouillon. `revision_loyer` n'est pas synchronisée (PowerSync
inchangé).

## revision_loyer
| Champ | Type | Description |
|---|---|---|
| bail_id | uuid, FK `baux`, NOT NULL | |
| tache_id | uuid, FK `tache`, nullable | Nullable délibérément : l'historique financier ne doit jamais dépendre du cycle de vie d'une tâche (une tâche pourrait en théorie être nettoyée plus tard, la révision appliquée reste tracée). Vide aussi pour une révision faite hors Briky ou une correction (lot B4) |
| nature | enum `revision_loyer_nature` : `indexation` \| `correction`, NOT NULL, défaut `indexation` | Migration 0083 (lot B4) ; lignes existantes = `indexation`. `correction` = « Corriger le loyer » (erreur de saisie) : ignorée par la sortie, le préavis et les règles de révision |
| motif | text, nullable | Migration 0083 (lot B4). Obligatoire (non vide) quand `tache_id` est vide |
| date_effet | date, NOT NULL | Date d'effet : la plus tardive de la date convenue et de la demande (révision par tâche), saisie (hors Briky), jour de la correction (correction) |
| loyer_avant, loyer_apres | decimal, NOT NULL (les deux) | Même précision que `baux.loyer_mensuel` (10,2) |
| trimestre_reference | integer, nullable (NOT NULL jusqu'à 0083) | Copie de `baux.trimestre_reference_revision` au moment de l'application — trace même si le bail change de trimestre de référence plus tard. Vide pour une révision hors Briky ou une correction |
| annee_reference | integer, nullable (NOT NULL jusqu'à 0083) | Année de l'indice de référence retenu — depuis le lot B2 (2026-12-11), dernier indice du trimestre publié à la date anniversaire, qui peut précéder l'année de l'anniversaire (avant : année de l'anniversaire). `indice_reference_valeur` porte sur cette année, `indice_precedent_valeur` sur `annee_reference - 1`, même trimestre |
| indice_reference_valeur, indice_precedent_valeur | decimal(6,2), nullable (NOT NULL jusqu'à 0083) | Valeurs IRL effectivement utilisées pour ce calcul, tracées même si `indices_irl` est corrigé rétroactivement plus tard |
| organisation_id | uuid, FK `organisations`, NOT NULL | |

Contraintes CHECK (migration 0083, lot B4) :
- `revision_loyer_indices_si_tache` : `tache_id` renseigné → les quatre
  colonnes d'indices renseignées ;
- `revision_loyer_motif_si_sans_tache` : `tache_id` vide → `motif` non vide
  (`btrim(motif) <> ''`) ;
- `revision_loyer_correction_sans_tache` : une `correction` n'a jamais de
  tâche.

Jamais de `update()` prévu sur cette table : une révision appliquée est un
fait historique, pas modifiable après coup (cohérent avec la règle CLAUDE.md
"jamais de suppression physique" — ici, jamais de correction physique non
plus).

## correction_provisions
Migration 0088 (lot 5, défaut D2 de l'audit du 2026-12-14, décision 13 ;
réponses de Jimmy du 2026-12-18). Historique de « Corriger les
provisions » (`POST /baux/:id/corriger-provisions`) : hors brouillon,
`baux.provisions_charges` ne change plus que par cette action. Une ligne
par correction, jamais réécrite ensuite. Table additive : aucune donnée
existante touchée (les changements de provisions antérieurs à 0088 ne sont
pas historisés).

| Champ | Type | Description |
|---|---|---|
| id, created_at, updated_at, updated_by, version, archived_at | colonnes d'audit | `updated_by` = auteur de la correction |
| bail_id | uuid, FK `baux`, NOT NULL | Index `correction_provisions_bail_id_idx` |
| date_effet | date, NOT NULL | Saisie : pas avant `baux.date_debut`, pas après aujourd'hui (Paris), pas avant la date d'effet de la dernière correction non archivée du bail (`messageRefusDateEffetProvisions`, packages/core) |
| provisions_avant | decimal(10,2), nullable | Valeur de `baux.provisions_charges` avant la correction ; NULL = le bail n'avait pas de provisions |
| provisions_apres | decimal(10,2), NOT NULL | Nouvelle valeur (≥ 0, différente de l'ancienne) |
| motif | text, NOT NULL | Obligatoire, enregistré sans espaces de début et de fin |
| organisation_id | uuid, FK `organisations`, NOT NULL | Organisation du bien du bail |

Contraintes CHECK : `correction_provisions_motif_non_vide`
(`btrim(motif) <> ''`) ; `correction_provisions_apres_non_negatif`
(`archived_at IS NOT NULL OR provisions_apres >= 0`, décision 44).

Effets d'une correction, dans une transaction sous le verrou du bail
(`SELECT … FOR UPDATE`) :
- `baux.provisions_charges` = `provisions_apres` ; trace `journal_audit`
  (`entite_type = 'correction_provisions'`, action `creation`, avant/après,
  date d'effet, motif, échéances recalculées) ;
- échéances `type = 'loyer'` non archivées datées à partir de la date
  d'effet (`planCorrectionProvisions`, packages/core) : **recalculées**
  (`charges` = nouvelles provisions, `montant` = `loyer_hors_charges` +
  nouvelles provisions, statut inchangé) si elles n'ont aucun versement
  actif, ont le détail loyer / charges, ne sont ni du mois d'entrée au
  prorata (bail qui ne commence pas le 1er) ni du mois de fin d'un bail en
  préavis ou résilié, ont `charges` égal aux anciennes provisions (mois
  plein) et `montant` = `loyer_hors_charges` + `charges` ; sinon **listées
  à revoir**, jamais modifiées (versement reçu, sans détail, mois d'entrée,
  mois de fin, charges ou montant différents) ;
- sans provisions (NULL) vers 0,00 € : refusé comme identique ;
- échéances générées ensuite par le job : nouvelle valeur du bail ;
- réalignement du préavis (corriger, annuler, réparer ; décision 53) :
  chaque mois recalculé ou recréé reçoit les provisions en vigueur à la
  date de son échéance, et non la valeur actuelle ; avertissement si une
  échéance payée change de statut ou de montant ;
- préremplissage de « dont charges » (`GET /paiements/loyer-prevu`) :
  provisions en vigueur à la date de l'échéance (`provisionsEnVigueur` :
  `provisions_avant` de la première correction dont la date d'effet est
  postérieure à cette date, à date égale la première enregistrée par son
  `id` UUID v7, généré après le verrou du bail — pas `created_at`, heure
  de début de la transaction —, sinon la valeur actuelle) ;
- régularisation des charges : inchangée dans son principe (provisions
  perçues = part `charges` figée des échéances, au prorata des versements
  datés dans la période). Une échéance recalculée compte donc avec ses
  nouvelles provisions dès qu'elle est payée ; une échéance déjà payée garde
  ses anciennes provisions tant qu'elle n'est pas corrigée à la main.

## Régularisation des charges, Sous-commit C — calcul + déclenchement (2026-10-01)
Compare, pour un bail et une période données, les provisions pour charges
perçues aux charges réelles imputables au logement. Pas encore la
répartition des charges communes d'immeuble (tantième/surface posé au
Sous-commit B, `appartements.tantieme`) — sous-commit séparé à venir.

**`packages/core/src/charges/calculerBilanRegularisation(provisionsRecues,
chargesReelles)`** : calcul en centimes (`montantEnCentimes`/
`centimesVersMontant`), retourne `{ solde, sens }`. `solde` est **toujours
positif** (ou `"0.00"`) — jamais signé, même convention que le trop-perçu de
`BauxService.resilier()` — c'est `sens` (`faveur_locataire` |
`faveur_proprietaire` | `equilibre`) qui porte la direction.

**`RegularisationChargesService.calculerBilanPourBail(bailId, periodeDebut,
periodeFin)`** (`apps/backend/src/regularisation-charges`) — service séparé
plutôt qu'ajouté à `TachesService` : ce calcul doit rester appelable en
lecture seule (affichage sans aucune écriture quand `faveur_locataire`),
même séparation calcul/action que `FiscaliteService`/`TableauDeBordService`.
Scoping par appartenance organisationnelle, même mécanique à double
jointure que `BauxService.findById` (skip si hors contexte HTTP, ex. appelé
depuis le job planifié).
- **Provisions perçues** : jamais ré-estimées depuis `baux.loyerMensuel`/
  `provisionsCharges` courants (contrairement à
  `TableauDeBordService.getRevenusLocatifs`, qui reste une ESTIMATION sur
  valeurs actuelles). Deux sources sommées sur les versements réellement
  encaissés dans la période (`versements.dateVersement`, non archivés) :
  `paiements.type='loyer'` → part provisions calculée via
  `calculerProvisionsRecuesEcheance` appliqué aux valeurs **figées** de
  l'échéance (`paiements.loyerHorsCharges`/`paiements.charges`, posées à la
  génération — jamais au bail courant) ; `paiements.type='charges'`
  (échéance autonome dédiée) → montant plein du versement, aucune part à
  exclure. `paiements.type='depot_garantie'` hors périmètre. Un versement
  sur une échéance `loyer` sans décomposition figée (échéances antérieures
  au 2026-08-31) est **exclu et journalisé** (`logger.warn`), jamais
  ré-estimé en silence.
- **Charges réelles** : somme de `depense.montant` où `appartementId`
  correspond à l'appartement du bail, `dateDepense` dans la période, non
  archivées, **ET `recuperable = true`** (Module Régularisation des
  charges, Sous-commit E, 2026-10-03 — correction du Sous-commit C :
  seule une charge récupérable auprès du locataire au sens du décret
  n° 87-713 du 26 août 1987 entre dans ce bilan, voir section `depense`
  plus haut). Un seul point de calcul (`calculerBilanPourBail`), consommé
  à la fois par le déclenchement automatique et par l'endpoint manuel —
  corriger ce filtre à cet unique endroit couvre les deux chemins.

**Déclenchement automatique annuel —
`TachesJobService.genererTachesRegularisationCharges(dateReference)`** :
même pattern "date anniversaire" que `genererTachesRevisionLoyer` (mois/jour
de `baux.dateDebut` comparé à `dateReference`, bail `actif` uniquement).
Calcule le bilan sur la période écoulée : de l'anniversaire précédent
(inclus) à la **veille** de l'anniversaire (incluse), bornes incluses des
deux côtés ; si un bilan déjà enregistré couvre une partie de cette année,
la période reprend au lendemain de sa fin, et rien n'est calculé si l'année
est déjà couverte (`7ecbca9`, jour frontière ; `periode_recurrence` au
format `2025-03-15_2026-03-14`). Le job relit le statut du bail sous son
verrou ; crée une tâche `type='regularisation_charges'`,
`origine='planifiee'` **uniquement si `sens='faveur_proprietaire'`** — rien
n'est créé si `faveur_locataire`/`equilibre` (affichage seul, décision
produit explicite). Résout la notification au moment de la génération (même
pattern que `construireMetadataQuittance`, jamais un second temps "appliquer"
contrairement à `revision_loyer`).

**Déclenchement manuel — `POST /baux/:id/regularisation-charges`**
(`RegularisationChargesController`, `periodeDebut`/`periodeFin` explicites
dans le corps, jamais calculés implicitement depuis la date du jour) :
calcule le bilan à la demande via le même service, applique la même règle
de création de tâche. Retourne toujours le bilan calculé, que la tâche ait
été créée ou non.

**Idempotence** : index unique partiel
`tache_bail_periode_regularisation_active_unique` (`bail_id`,
`periode_recurrence`) — même mécanique double (vérification applicative
avant écriture + contrainte SQL en filet de sécurité) que
`tache_bail_periode_revision_active_unique`. Le prédicat scope sur
`type <> 'revision_loyer' AND periode_recurrence IS NOT NULL` plutôt que
`type = 'regularisation_charges'` directement — **volontaire, pas une
simplification à faire** : sur une base neuve, cette migration s'exécute
dans la même transaction que tout l'historique (`drizzle-kit migrate`
regroupe toutes les migrations en attente), et Postgres interdit toute
comparaison typée enum avec une valeur ajoutée via `ALTER TYPE ... ADD
VALUE` n'importe où dans cette même transaction — y compris
`regularisation_charges` lui-même et `sinistre_stagnation`, ajouté
plusieurs migrations plus tôt (CI #36911645813, 2026-10-01, reproduit
uniquement sur base neuve). Seules les valeurs présentes dès le `CREATE
TYPE` initial de `tache_type` restent sûres à référencer ; `revision_loyer`
en fait partie, et c'est aujourd'hui le seul autre type qui renseigne
`periode_recurrence` (tous les autres, y compris `sinistre_stagnation`, le
laissent toujours `NULL`) — la combinaison des deux conditions équivaut
donc exactement à `type = 'regularisation_charges'`.
Différence volontaire avec `revision_loyer` : `periode_recurrence` porte ici
la **période exacte** (`"periodeDebut_periodeFin"`), pas une année civile —
une régularisation n'est jamais forcément alignée sur l'année civile
(déclenchement manuel possible à tout moment, ex. départ d'un locataire
avant la première année). Le déclenchement automatique et un déclenchement
manuel portant sur exactement la même période sont donc traités comme la
même régularisation (pas de doublon) ; deux périodes différentes, même
proches, génèrent chacune leur propre tâche.

Modèle de courrier `regularisation_charges` seedé — même pattern que
`revision_loyer`/`quittance_mensuelle` (voir section `modele_courrier`),
variables montant du complément et bail/locataire/bien.

Pas d'écran dans ce sous-commit — calcul, migration, modèle de courrier et
les deux déclencheurs uniquement. Écran et persistance du bilan lui-même :
voir section suivante, Sous-commit F.

## Écran Charges et persistance du bilan, Sous-commit F (2026-10-05)

Jusqu'ici, `calculerBilanPourBail` était un calcul pur, jamais écrit en
base : seule la tâche de rappel (`type='regularisation_charges'`) laissait
une trace, et uniquement quand `sens='faveur_proprietaire'`. Un bilan
`faveur_locataire`/`equilibre` était calculé, retourné une fois dans la
réponse HTTP, puis perdu — aucun moyen de retrouver « le bilan le plus
récent » d'un bail sans le recalculer à l'identique. Comblé ici, décision
actée avec Jimmy après audit explicite (persister plutôt que recalculer à
la volée, pour un historique réel couvrant tous les sens, pas seulement
ceux qui déclenchent une tâche).

**Table `bilan_regularisation_charges`** (`packages/db/src/schema/
bilan-regularisation-charges.ts`) : une ligne par calcul effectué (manuel
ou automatique), **quel que soit `sens`** — jamais réécrite ensuite, même
principe que `revision_loyer` (un calcul effectué est un fait historique,
pas de `update()` prévu). Colonnes : `bail_id` (FK, requis),
`periode_debut`/`periode_fin`, `provisions_recues`/`charges_reelles`/
`solde` (copie du résultat du calcul), `sens` (enum dédié
`sens_bilan_regularisation`, miroir de `SensBilanRegularisation` —
`packages/db` ne dépend jamais de `packages/core`, voir CLAUDE.md, donc
dupliqué plutôt qu'importé), `tache_id` (FK nullable — renseigné
UNIQUEMENT quand `sens='faveur_proprietaire'` et qu'une tâche existe pour
cette période, créée à l'instant ou déjà active ; jamais pour les deux
autres sens), `organisation_id`.

**`TachesJobService.genererTacheRegularisationSiNecessaire`** modifié :
persiste désormais TOUJOURS une ligne `bilan_regularisation_charges` en
fin d'exécution, après avoir résolu `tacheId` selon la logique inchangée
(création conditionnelle à `sens='faveur_proprietaire'`, idempotence par
période inchangée). Effet de bord : `resoudreDepuisBail` (résolution de
`organisationId`) est désormais appelé dans tous les cas, pas seulement
quand `sens='faveur_proprietaire'` — un bail non résolvable (appartement/
bien introuvable) est donc rejeté de façon uniforme quel que soit le sens,
là où il pouvait auparavant retourner silencieusement un résultat sans
tâche pour `faveur_locataire`/`equilibre`. Depuis `7ecbca9`
(2026-11-28), un déclenchement manuel dont la période **chevauche** un bilan
existant du même bail est refusé (409, message avec la période du bilan et
la date de reprise, lendemain du dernier bilan), ainsi qu'une fin qui
n'est pas au plus tard la veille (Paris) : « La fin de période doit être au
plus tard hier (JJ/MM/AAAA) : les versements et dépenses du jour peuvent
encore être saisis. » Ordre : 404 d'appartenance → refus → calcul. Dates
au format AAAA-MM-JJ strict (400 sinon).

**Règle « pas de trou »** (`29ba202`, décisions du 2026-12-02). C'est une
règle de cohérence de l'application, pas une interprétation de l'art. 23
de la loi n° 89-462. Packages/core, `charges/periode-regularisation.ts` :
- **premier bilan** d'un bail : il commence à n'importe quelle date à partir
  du début du bail ;
- **chaque bilan suivant** commence **exactement le lendemain** du dernier
  bilan (celui qui finit le plus tard) ;
- **un bilan placé avant le dernier** (avant le premier, ou dans un trou
  ancien) est refusé : la régularisation antérieure se fait sur papier ;
- **job anniversaire** (`periodeRegularisationAnnuelle`) : il reprend au
  lendemain du dernier bilan, même si celui-ci date de plus d'un an (la
  période dure alors plus d'un an ; prescription, voir docs/backlog.md).
  Sans bilan, il ne commence jamais avant le début du bail ;
- **fin de période bornée par `baux.date_fin`** seulement quand le bail
  est en préavis, résilié ou archivé (`dateFinBornanteRegularisation`).
  Cela vaut pour le job et pour le déclenchement manuel : le job borne sa
  période à cette date, puis ne calcule plus rien. Les dépenses sont
  rattachées au logement : au-delà de cette date, celles du bail suivant
  seraient comptées. **Sur un bail actif**, `date_fin` est la fin du
  contrat, reconduit tacitement : elle ne borne rien (choix (a) du
  2026-12-02, comme le job des échéances). Même règle pour l'écran
  Charges et la régularisation de sortie : une sortie restée active sur
  un bail redevenu actif (préavis annulé) ne signale aucune
  régularisation de sortie ;
- **les bilans existants ne sont pas modifiés** : la règle ne vaut que
  pour les nouveaux. La requête 12 du script de contrôle de production
  (lecture seule) liste les bilans existants qui ne la respectent pas ; la
  requête 13 contrôle leurs bornes par rapport aux dates du bail.

Contrôle au point d'enregistrement
(`TachesJobService.genererTacheRegularisationSiNecessaire`), seul chemin
d'écriture d'un bilan, manuel et job, sous le verrou du bail : 409 avant
tout calcul, 404 si le bail est introuvable. **Ordre des refus du
déclenchement manuel** (`refusPeriodeRegularisationManuelle`) :
1. date invalide (400) : « Date de début de période invalide : "…"
   (attendu AAAA-MM-JJ). », ou de même pour la fin ;
2. « La fin de période ne peut pas précéder le début de période. » ;
3. « La fin de période ne peut pas dépasser la fin du bail (JJ/MM/AAAA) :
   les charges du logement après cette date ne concernent plus ce bail. » ;
4. « La fin de période doit être au plus tard hier (JJ/MM/AAAA) : les
   versements et dépenses du jour peuvent encore être saisis. » (manuel
   seulement) ;
5. chevauchement : « Cette période chevauche le bilan déjà calculé du … au
   …. Un nouveau bilan peut commencer le …, lendemain du dernier bilan
   calculé. » ;
6. trou ou bilan antérieur : « Cette période laisse un trou après le
   dernier bilan calculé (du … au …) : un nouveau bilan doit commencer le
   …, lendemain du dernier bilan calculé. », ou « Cette période précède le
   dernier bilan calculé (du … au …) : un nouveau bilan doit commencer le
   …, lendemain du dernier bilan calculé. » ; sans bilan : « Le premier
   bilan ne peut pas commencer avant le début du bail (JJ/MM/AAAA). »

Les étapes 2 à 6 répondent 409. Au point d'enregistrement
(`refusContinuiteRegularisation`), le même ordre s'applique, sans
l'étape 4. La règle s'applique bail par bail, pas logement par logement :
le premier bilan d'un nouveau bail ne dépend pas des bilans de l'ancien.

**Limite levée le 2026-11-28 (`7ecbca9`)** : contrôle et enregistrement
(bilan et tâche) se font désormais sous la transaction du verrou du bail,
l'insertion de la tâche sous point de sauvegarde ; le déclenchement
automatique passe lui aussi sous ce verrou. Auteur du bilan : l'utilisateur
pour un déclenchement manuel, `null` pour le job (lot 1c, 2026-12-18). Limite d'origine (revue financial-logic-reviewer,
2026-10-05), pour mémoire : l'INSERT de la tâche et l'INSERT du bilan
n'étaient PAS enveloppés dans une transaction commune. Un `this.db.transaction(...)`
naïf casserait la récupération déjà en place sur l'INSERT concurrent
(`estViolationIndexRegularisationActiveUnique`) : Postgres passe toute la
transaction en état "aborted" après une violation de contrainte, ce qui
ferait aussi échouer le SELECT de récupération et l'INSERT du bilan qui
suivent — il faudrait un SAVEPOINT (transaction imbriquée), un pattern
sans aucun précédent ailleurs dans ce projet. Risque accepté en l'état :
fenêtre très courte entre les deux `await`, pas de changement de session
SQL entre eux — un crash exactement entre les deux laisserait une tâche
de rappel sans bilan persisté correspondant pour cette occurrence précise,
récupérable manuellement si constaté (relancer le calcul recrée le bilan
manquant, sans dupliquer la tâche).

**`RegularisationChargesService.obtenirHistoriquePourBail(bailId)`** —
lecture seule, ne déclenche jamais aucun calcul ni création de tâche
(contrairement à la méthode ci-dessus). Trié par `periode_fin` puis
`created_at` décroissants : « le plus récent » reflète la période la plus
proche d'aujourd'hui, pas forcément le dernier calcul effectué dans le
temps (depuis `7ecbca9`, un recalcul d'une période déjà couverte est refusé
s'il la chevauche).

**`GET /baux/:id/regularisation-charges/historique`**
(`BauxRegularisationChargesController.historique`, même contrôleur que
`POST /baux/:id/regularisation-charges`, `TachesModule`) — retourne le
tableau de `obtenirHistoriquePourBail`. Distinct de la route `POST` :
aucun effet de bord, sert l'écran Charges pour l'affichage initial.

**Écran Charges** (`apps/desktop/src/renderer/src/charges/ChargesView.tsx`,
nouvel onglet de navigation en position 6 — voir section 3bis,
docs/app-spec.md) :
- Sélecteur de bail : liste simple (pas de composant de sélection de bail
  réutilisable existant dans le projet — même pattern ad hoc que
  `FinancesListView`/`TransactionsView`), limitée aux statuts `actif`,
  `preavis` et `resilie` (jamais `brouillon`, sans mouvement possible), plus
  les baux `archive` qui ont une sortie du locataire active (`68997d2` :
  un bail résilié peut être archivé avant sa régularisation de sortie ;
  sorties lues par l'API, erreur affichée si une lecture échoue). Bail
  présélectionné par `/charges?bailId=…` (lien « Ouvrir l'écran Charges »)
  s'il est dans la liste — `resilie` reste inclus
  volontairement : un départ anticipé de locataire déclenche justement le
  calcul final APRÈS la résiliation. Libellés construits via
  `chargerContexteBail`/`creerCachesContexteBail` (réutilisés depuis
  `finances/contexte-bail.ts`, aucune modification de ce fichier).
- Affiche le bilan le plus récent (premier élément de l'historique) ou un
  état vide explicite si aucun bilan n'existe encore pour ce bail.
- Deux champs date (`periodeDebut`/`periodeFin`) **modifiables**,
  pré-remplis par une période par défaut mais jamais imposés — corrige un
  trou de la première version de cet écran, qui envoyait toujours la
  période par défaut sans possibilité de l'ajuster. Bouton « Calculer le
  bilan maintenant » → `POST /baux/:id/regularisation-charges` avec les
  valeurs courantes de ces deux champs (telles qu'éditées, pas forcément
  les valeurs par défaut).
  - `periodeDebut` par défaut : **lendemain** de la fin de la dernière
    période déjà couverte par un bilan (quel que soit son sens — une
    période en équilibre a quand même été réellement couverte), ou le
    début du bail si aucun bilan n'existe encore
    (`debutPeriodeRegularisationApres`, packages/core). Bornes incluses des
    deux côtés : avant `7ecbca9` (2026-11-28), la période reprenait LE jour
    de fin du bilan précédent, compté alors dans les deux bilans (voir
    `docs/error-log.md`). Si tout est déjà régularisé, un message remplace
    le formulaire.
  - `periodeFin` par défaut : `bail.dateFin` si elle est antérieure à hier,
    sinon hier (Paris) — le serveur refuse une fin à partir d'aujourd'hui. **Jamais "aujourd'hui" sans condition** : `calculerBilanPourBail`
    filtre les charges par `appartementId`, pas par `bailId` — si un
    nouveau locataire occupe déjà le même logement, couvrir jusqu'à
    aujourd'hui inclurait à tort ses propres charges dans la régularisation
    du bail parti. Les deux champs restent modifiables ensuite : un départ
    anticipé peut nécessiter une période qui ne correspond à aucune des
    deux bornes par défaut (ex. régularisation partielle demandée par le
    locataire avant même la résiliation effective).
- Si le bilan affiché est `faveur_proprietaire` et porte un `tacheId`,
  affiche une simple référence textuelle (lien vers l'onglet Tâches,
  sans filtre — `TachesListView` n'expose aucun mécanisme de deep-link
  par id de tâche, volontairement non ajouté ici, hors périmètre de ce
  sous-commit) plutôt que de dupliquer les montants déjà affichés.
- L'action « Répartir entre les lots » (Sous-commit D) reste exclusivement
  sur `DepensesListView` — décision actée avec Jimmy : c'est une action
  sur une dépense de niveau bien/immeuble (peut couvrir plusieurs baux à
  la fois), sans ancrage naturel dans un écran bail-centrique comme
  Charges.

## parametres_alertes
Une ligne par type d'alerte configurable, créée avec une valeur par défaut
au premier accès si absente (`AlertesConfigService`) — jamais par une
migration de données écrite à la main (CLAUDE.md).
| Champ | Type | Description |
|---|---|---|
| type | enum | Les 5 types configurables : `bail_fin_proche`, `document_expire_proche`, `entretien_equipement`, `impaye`, `sinistre_stagnation`. **`document_expire` n'a volontairement pas de ligne** : c'est un statut déjà calculé (`calculerStatutDocument`), pas une fenêtre d'anticipation — rien à configurer |
| seuil_jours_avant | integer | **Le sens dépend du type, tranché avec l'utilisateur** — voir ci-dessous |

**Décision produit (sens contextuel de `seuil_jours_avant`, tranchée avec
l'utilisateur)** : pour `bail_fin_proche`, `document_expire_proche` et
`entretien_equipement`, c'est un délai d'**anticipation avant** l'échéance
(ex. seuil=30 : l'alerte apparaît 30 jours avant `date_fin`/`date_expiration`/
la prochaine date d'entretien, et le reste indéfiniment tant que non
traitée). Pour `impaye`, la colonne change de sens : c'est un délai de
**grâce après** `date_echeance` (ex. seuil=5 : un loyer en retard n'est
signalé qu'à partir du 6e jour de retard, jamais le jour même de
l'échéance ni pendant le délai de grâce — même convention que
`calculerStatutDocument`, le dernier jour du délai est encore toléré).
Pour `sinistre_stagnation` (2026-09-16), encore un autre sens : délai
**écoulé depuis** `sinistre.dateChangementStatut`, **fixe et identique quel
que soit le statut du sinistre** (décision actée avec Jimmy — pas de seuil
différent pour `declare`/`expertise_planifiee`/etc.), voir section
`sinistre` ci-dessous. Valeurs par défaut : 30 jours (bail_fin_proche,
document_expire_proche, entretien_equipement), 5 jours (impaye), 15 jours
(sinistre_stagnation). **Un futur type d'alerte devra préciser
explicitement dans quel sens il utilise ce champ** — ne jamais supposer
"avant" par défaut.

## indices_irl
Table de référence (série INSEE BDM 001515333, "Indice de référence des
loyers") — pas de colonnes d'audit standard (created_at/updated_by/version/
archived_at), même principe que `journal_audit` : une valeur publiée n'est
jamais modifiée après coup, seule une nouvelle ligne (nouveau trimestre)
peut être ajoutée. Alimentée exclusivement par `IndicesIrlJobService`
(`apps/backend/src/indices-irl/`), jamais par saisie manuelle.
| Champ | Type | Description |
|---|---|---|
| annee, trimestre | integer | Contrainte d'unicité `(annee, trimestre)` — une seule ligne par trimestre publié, insertion idempotente (`onConflictDoNothing`) |
| valeur | decimal | Valeur de l'indice telle que publiée par l'INSEE |
| date_recuperation | timestamp with time zone | Date à laquelle la tâche planifiée a récupéré cette valeur — sert de signal de fraîcheur (`packages/core`, `irlEstPerime`) : la génération du bail bloque si la ligne la plus récente date de plus de 4 mois, ou si la table est vide. Jamais un texte "à compléter" inséré à la place (docs/backlog.md, section "Édition d'un bail") |
| date_publication | date, nullable | Migration 0081 (lot B1 du 2026-12-11). Date au Journal officiel (`DATE_JO` de l'INSEE). Choix du dernier indice publié à la date d'une révision (art. 17-1 I, `choisirIndicesRevision`). Nulle pour les lignes antérieures, complétée par la synchronisation suivante ; seule mise à jour permise sur une ligne existante, avec `date_derniere_verification` — la `valeur` n'est jamais réécrite |
| date_derniere_verification | timestamp with time zone, nullable | Migration 0081. Dernière synchronisation INSEE réussie ayant renvoyé ce trimestre. Le maximum de la table prouve que la base reflète l'INSEE à cette date ; une révision n'est proposée que si cette date (heure de Paris) est strictement postérieure à la date de la révision. Non synchronisée par PowerSync (le stream `indices_irl` liste ses colonnes), comme `date_publication` |

## sinistre (Module Suivi sinistre et assurance, 2026-09-16)

Objectif principal : **pas un simple journal de sinistres**, mais la
détection automatique de la stagnation d'un dossier (voir alerte
`sinistre_stagnation` ci-dessus) pour générer une **tâche de relance vers
l'assureur** — même mécanique qu'`entretien_equipement`, généralisée à un
domaine différent (assurance, pas maintenance).

| Champ | Type | Description |
|---|---|---|
| type | enum `sinistre_type` | `degat_eaux` \| `incendie` \| `vol` \| `bris_de_glace` \| `catastrophe_naturelle` \| `autre` |
| statut | enum `sinistre_statut`, défaut `declare` | `declare` \| `expertise_planifiee` \| `expertise_realisee` \| `indemnise` \| `clos`. Un sinistre naît toujours `declare` — `SinistresService.create()` n'accepte pas ce champ en entrée |
| date_changement_statut | timestamptz, NOT NULL, défaut `now()` | Mise à jour **uniquement si le statut soumis diffère réellement de l'actuel** (`SinistresService.update()`), jamais sur un `update()` qui laisse le statut inchangé (ex. correction d'un montant) — seule donnée que lit `calculerAlerteSinistreStagnation` (packages/core). Une écriture non conditionnelle la ferait dériver de son sens ("depuis quand ce statut n'a pas bougé") |
| bien_id | uuid, nullable, FK `bien` | |
| appartement_id | uuid, nullable, FK `appartements` | |
| contact_assureur_id | uuid, nullable, FK `contact` | Voir décision de conception ci-dessous |
| date_declaration | date, NOT NULL | |
| description | text, nullable | |
| montant_reclame | numeric(10,2), nullable | |
| montant_indemnise | numeric(10,2), nullable | **Purement informatif — voir non-objectif explicite ci-dessous** |
| franchise | numeric(10,2), nullable | |
| notes | text, nullable | |
| organisation_id | uuid, NOT NULL, FK `organisations` | |

**Décision de conception — `contact_assureur_id` (trou identifié pendant
l'audit préalable, résolu avec Jimmy avant d'écrire le schéma)** : la
spécification initiale du module ne prévoyait aucune référence vers un
interlocuteur, alors que l'objectif central est une relance **vers
l'assureur**. Plutôt que de deviner un destinataire, ajout explicite d'une
FK nullable vers `contact` (rôle `assureur` déjà présent sur
`contact.role` depuis le Carnet de contacts — aucun nouveau concept
introduit). **Nullable** : renseignable après la déclaration initiale ;
sans lui, la tâche de relance se crée quand même mais sans destinataire
résolu — signal explicite `notificationIndisponible` plutôt qu'un
blocage, même principe qu'un `document_expire` attaché à un bien sans
bail (`TachesJobService.construireMetadataNotification`).

**Non-objectifs explicites (2026-09-16, tranchés avec Jimmy avant tout
code)** :
- **Jamais de lien automatique vers Charges et fiscalité** (`depense`/
  revenu) : `montant_indemnise` reste purement informatif. Le traitement
  fiscal d'une indemnisation est incertain et ne doit jamais être deviné
  par l'application — une éventuelle écriture dans ce module reste un
  geste manuel séparé, comme la création d'un bail depuis un candidat
  converti.
- **Aucune messagerie réelle à ce stade** : la relance produite est une
  `tache` avec notification résolue en `metadata` (objet/corps), envoyable
  via le mécanisme Gmail déjà en place (`TachesService.envoyerNotification`)
  — aucun nouveau canal, aucun envoi automatique sans action de
  l'utilisateur.
- **Délai de stagnation fixe et identique quel que soit le statut** du
  sinistre — pas de seuil différencié par statut (`declare` vs
  `expertise_planifiee` vs...), configurable uniquement via
  `parametres_alertes` (voir ci-dessus), même principe que les 5 autres
  types d'alerte.

**Mécanisme de stagnation** (`AlertesJobService.genererAlertesSinistreStagnation`,
`calculerAlerteSinistreStagnation` — packages/core) : généralisation
directe de `calculerAlerteEntretienEquipement` (ancre + intervalle → date
cible, condition vraie dès que `dateReference >= cible`, reste vraie
indéfiniment), sans la notion de "avant" — ici l'ancre est
`date_changement_statut` et l'intervalle le seuil configuré
(`sinistre_stagnation`, défaut 15 jours). `statut='clos'` : **jamais de
condition vraie**, quel que soit le temps écoulé — un dossier clos ne
stagne pas par définition. Tous les sinistres (y compris archivés) sont
parcourus par le job, même principe que les 5 autres générateurs : un
sinistre archivé referme naturellement une alerte encore active.

**Résolution de la notification de relance**
(`TachesJobService.construireMetadataSinistreStagnation`) : mécanique
**séparée** de `construireMetadataNotification` (celle des 4 autres types
générés depuis une alerte) — le destinataire est un **contact** (l'assureur),
jamais un locataire titulaire d'un bail, donc le mécanisme tenant-centric
existant (bail → titulaire → `locataires.email`) ne s'applique pas ici.
Même discipline "jamais silencieux" : sinistre introuvable, aucun contact
assureur renseigné, contact introuvable, ou modèle de courrier
`sinistre_stagnation` introuvable produisent chacun un signal
`notificationIndisponible` explicite avec motif, jamais un envoi devinné.
Sur la tâche générée, `locataireId` reste toujours `null` et `sinistreId`
référence le sinistre (voir section `tache` ci-dessus) ; l'envoi
(`TachesService.envoyerNotification`) résout l'email destinataire via
`resoudreEmailAssureur(sinistreId)` — chemin parallèle à
`resoudreEmailLocataire`, jamais une extension du mécanisme existant.

**Rattachements polymorphes existants étendus** (aucun nouveau mécanisme,
extension d'un pattern déjà répété ~9 fois dans le projet) :
- `documents.entiteType` : nouvelle valeur `sinistre` (pièces jointes —
  devis, expertise, courrier assureur).
- `evenement_calendrier.type` : nouvelle valeur `expertise_sinistre` +
  colonne `sinistreId` (voir section `evenement_calendrier` ci-dessus).

**Desktop** : écran "Sinistres", entrée de sidebar dédiée (icône
`ShieldAlert`) — CRUD complet (liste, fiche, changement de statut,
montants, pièces jointes, création d'un événement d'expertise).

## Messagerie (module, 2026-09-16)

Niveau "boîte mail dédiée avec lecture + envoi", délibérément moins
ambitieux qu'un vrai portail externe (voir section "Portail externe" du
backlog, chantier différé). Une boîte Gmail séparée du compte personnel
de Jimmy, utilisée uniquement pour la gestion locative.

**Décision technique majeure (actée avec Jimmy après recherche,
2026-09-16) — révision explicite d'une décision antérieure** : la
feuille de route du 2026-08-24 ("Messagerie interne") documentait
initialement une messagerie interne à l'application, *sans*
synchronisation de boîte mail externe, jugée alors disproportionnée. Ce
module l'inverse en connaissance de cause, après recherche sur le coût
réel de l'alternative "API Gmail" : le scope OAuth `gmail.readonly`
(lecture) est classé "restreint" par Google, ce qui impose un audit de
sécurité **CASA** payant et annuel (500-4500 $/an) — disproportionné pour
un usage interne mono-utilisateur. **IMAP (lecture) + SMTP (envoi)**,
authentifiés par un **mot de passe d'application Gmail** (16 caractères,
généré côté compte Google, nécessite la validation en 2 étapes activée
sur ce compte), reste un mécanisme standard et stable, entièrement hors
du système OAuth/CASA de Google — c'est ce choix qui est implémenté ici,
pas une simple omission de la décision de 2026-08-24.

**Unification avec le Module Tâches** : les envois automatiques
(quittances, relances impayé/entretien/document expiré, révision de
loyer, relance sinistre) passent désormais par cette boîte dédiée
(`SmtpEnvoiService`), plus par le compte Gmail OAuth personnel
(`GoogleOAuthService`). `TachesService.envoyerNotification` n'a changé
que sur ce point précis — signature de `envoyerEmail` volontairement
identique (`organisationId, destinataire, objet, corps, pieceJointe?`),
toute la résolution de destinataire/modèle de courrier/génération PDF en
amont reste inchangée. **`GoogleOAuthService`/`connexion_gmail` sont
désormais désactivés** (2026-09-22 — voir section "Gmail" ci-dessus pour
le détail : `GoogleOAuthModule` retiré des imports d'`AppModule`,
`ConnexionGmailView` démontée de l'écran Paramètres, code/schéma/
variables d'environnement intacts) — suppression définitive laissée à
une décision future distincte.

### boite_mail_dediee

| Champ | Type | Description |
|---|---|---|
| email | text | Adresse de la boîte dédiée |
| mot_de_passe_app_chiffre | text | Chiffré via `EncryptionService` (AES-256-GCM), même mécanique que `comptes_bancaires_sci.iban_chiffre`/`connexion_gmail.access_token_chiffre` — jamais en clair en base, jamais journalisé, jamais déchiffré côté `apps/desktop` (CLAUDE.md) |
| dernier_uid_synchronise | integer, nullable | Progression de la synchronisation IMAP (`ImapSyncJobService`) : plus haut UID déjà importé. Les UID IMAP sont strictement croissants au sein d'une boîte (RFC 3501) — le job ne récupère que UID > dernier_uid_synchronise, jamais une fenêtre de dates (aucun fuseau horaire à négocier avec le serveur). `null` tant qu'aucune synchronisation n'a eu lieu (récupère tout l'historique disponible au premier passage) |
| organisation_id | uuid | Index unique partiel `WHERE archived_at IS NULL` — au plus une boîte active par organisation, une reconfiguration archive l'ancienne ligne avant d'en insérer une nouvelle (même principe que `connexion_gmail`) |

### message_communication

| Champ | Type | Description |
|---|---|---|
| direction | enum | `envoye` \| `recu` |
| objet | text, nullable | |
| corps_texte | text, nullable | Colonne SQL `corps` (nom historique conservé — un renommage de colonne n'est pas détectable de façon fiable par `drizzle-kit generate` en mode non interactif, aurait risqué un DROP+ADD sur tout l'historique ; seul le nom côté code a changé). Texte brut : `parsed.text` (mailparser) pour un message reçu, ou le texte tapé dans le formulaire de composition desktop pour un message envoyé — jamais de HTML à l'envoi, hors périmètre de cette itération |
| corps_html | text, nullable | Ajouté 2026-09-16 (bug corrigé : balises HTML brutes affichées telles quelles côté desktop — `corps` contenait auparavant `parsed.text ?? parsed.html`, sans jamais séparer ni nettoyer). **Toujours déjà nettoyé** avant l'écriture (`sanitize-html`, `ImapSyncJobService`, allowlist stricte — pas de `<script>`, pas de gestionnaires d'événements, pas d'`<img>` volontairement exclu cette itération, liens restreints aux schémas `http`/`https`/`mailto`) : jamais le HTML brut d'un email reçu, contenu externe non fiable (risque XSS réel). `null` pour les messages envoyés et pour les messages reçus sans partie HTML. Deuxième passe de nettoyage (`DOMPurify`) côté desktop juste avant le rendu dans le DOM — défense en profondeur, même discipline que la validation du montant négatif (front + back), jamais une seule ligne de défense pour du contenu externe |
| email_expediteur, email_destinataire | text | |
| date_message | timestamptz | |
| imap_message_id | text, nullable | En-tête RFC 5322/2822 `Message-ID`, exposé par `imapflow` — sert au dédoublonnage à la synchronisation. **Nullable + index unique partiel** (`WHERE imap_message_id IS NOT NULL`, sur `(organisation_id, imap_message_id)`) plutôt qu'un identifiant synthétique inventé pour les messages envoyés : l'identifiant renvoyé par le serveur SMTP n'est pas celui d'une synchronisation IMAP (`SmtpEnvoiService` journalise après l'envoi), et "imap message id" n'a de sens que pour un message reçu — ajustement au schéma cible initialement fourni, décision actée avec Jimmy après l'audit préalable |
| classification_type | enum, défaut `non_classe` | `contact` \| `locataire` \| `candidat` \| `garant` \| `non_classe` (`garant` ajouté 2026-09-16, voir "Extension — sélecteur de destinataire" plus bas) — résolu par correspondance EXACTE d'adresse email contre `contact.email`/`locataires.email`/`candidat.email`/`garants.email`, scopée à l'organisation (`ClassificationMessageService` + `resoudreClassificationEmail`, packages/core), sauf classification fournie explicitement à la composition (sélecteur de destinataire). Si l'adresse correspond à plusieurs entités distinctes (y compris deux lignes de la même table) ou à aucune, le message reste `non_classe` — jamais un choix arbitraire, même discipline que `suggererCategorie` (Charges et fiscalité) |
| classification_id | uuid, nullable | Id du contact/locataire/candidat selon `classification_type` — pas de FK possible (cible différente selon le type), même principe que `alertes.entite_id`/`documents.entite_id` |
| organisation_id | uuid | |

**Résolution de la classification** : pour un message **reçu**,
classifié sur `emailExpediteur` (l'expéditeur réel) ; pour un message
**envoyé**, classifié sur `emailDestinataire` — dans les deux cas,
l'adresse du correspondant, jamais celle de la boîte dédiée elle-même.

### Extension — rendu HTML sécurisé des messages reçus (2026-09-16)

Bug corrigé, remonté par test manuel : un message HTML reçu affichait ses
balises brutes (`<div>`, `&nbsp;`...) côté desktop. Audit préalable mené
avant correctif — décisions actées :

- mailparser expose `parsed.text` et `parsed.html` séparément ; l'ancien
  code (`corps: parsed.text ?? parsed.html`) perdait systématiquement l'un
  des deux et ne nettoyait jamais rien — le HTML brut d'un email HTML-only
  (cas fréquent, aucune partie texte alternative) finissait stocké tel
  quel. Confirmé aussi : aucune bibliothèque de nettoyage HTML n'existait
  dans le projet avant ce correctif.
- **`corps` → `corpsTexte` + `corpsHtml`** (voir table ci-dessus) plutôt
  qu'un champ unique — les deux versions existent indépendamment côté
  mailparser, les garder séparées lève toute ambiguïté sur ce qui a été
  nettoyé.
- **Défense en profondeur, deux passes** : `sanitize-html` (Node) nettoie
  une fois à la réception avant l'écriture en base (`ImapSyncJobService`)
  — rien de dangereux n'est jamais persisté ; `DOMPurify` (DOM) nettoie une
  seconde fois côté desktop juste avant `dangerouslySetInnerHTML`
  (`MessagerieView`, composant `CorpsMessage`) — dernier filet avant le
  rendu réel. Même discipline que la validation du montant négatif (front
  + back) : jamais une seule ligne de défense pour du contenu externe non
  fiable. Impossible de partager une seule implémentation via
  `packages/core`, qui doit rester "sans dépendance Node ni navigateur"
  (CLAUDE.md) — un sanitizer dépend forcément de l'un ou l'autre.
- **Allowlist stricte, pas les valeurs par défaut** des deux
  bibliothèques : mise en forme de base (gras, listes, tableaux,
  citations, titres) et liens `http`/`https`/`mailto` uniquement — jamais
  `javascript:`/`data:` en `href`. **`<img>` volontairement exclu** cette
  itération (pixels de suivi, images `cid:` déjà réencodées par
  mailparser en `data:` URI potentiellement lourdes) — non demandé,
  repli sur le visualiseur de pièce jointe existant pour toute image
  jointe.
- **Liens jamais ouverts dans la fenêtre Electron elle-même** : clic
  intercepté et routé vers `window.api.shell.openExternal` (même
  principe que `ConnexionGmailView`), jamais une navigation interne à
  l'app.
- **Messages historiques non rétro-nettoyés** : ceux déjà en base avec du
  HTML brut dans l'ancien champ `corps` (devenu `corpsTexte`) continuent
  d'afficher des balises littérales — `corpsHtml` reste `null` pour eux,
  aucun backfill. Même principe que le message mal classé du correctif
  précédent (2026-09-16) : laissé tel quel, un reclassement/nettoyage
  manuel ponctuel serait envisagé si un cas réel se présentait.

### piece_jointe_message

| Champ | Type | Description |
|---|---|---|
| message_id | uuid, FK `message_communication` | |
| nom_fichier | text | |
| chemin_stockage | text | `messages/<messageId>/<pieceJointeId>.enc`, même convention que `construireCheminStockage` (documents) — chiffré via `DocumentStorageService`/`StorageModule` |
| type_mime | text, nullable | |
| organisation_id | uuid | |

**Pièces jointes reçues : capturées et stockées, jamais classées
automatiquement dans `documents`** (décision actée avec Jimmy) — un
visualiseur intégré (`usePieceApercu`, PDF/image via blob: URL, même
mécanisme que l'aperçu de document) permet l'ouverture directe depuis le
fil de messagerie. Une action manuelle "Classer dans Documents"
(`MessagesCommunicationService.classerDansDocuments`) reste disponible :
elle **copie** le contenu déjà stocké vers une nouvelle ligne `documents`
sous une vraie catégorie choisie par l'utilisateur — jamais un partage de
`cheminStockage` entre les deux tables, les deux copies vivent leur vie
indépendamment. Proposée quand `classificationType` vaut `locataire`,
`garant` ou `candidat` (les seuls types qui correspondent à une vraie
valeur de `documentEntiteType` existante — `contact` ne peut être
rattaché à aucun document aujourd'hui, aucune régression introduite ici ;
`garant` ajouté 2026-09-16 en même temps que le sélecteur de destinataire,
`documentEntiteType` le supportait déjà).

**`StorageModule`** (extrait de `DocumentsModule`, 2026-09-16) :
`DocumentStorageService` était déjà utilisé par deux modules sans lien
avec Documents (`ReferencesModule`, `RemboursementsModule`), chacun le
redéclarant comme son propre provider (contournement documenté, la classe
ne dépend que d'`EncryptionService`/`ConfigService`, sans état partagé).
Un seul module partagé désormais, importé par `DocumentsModule`,
`ReferencesModule`, `RemboursementsModule` et `MessagerieModule` — pas un
changement de comportement, juste un déplacement.

**`SmtpEnvoiService`** : envoie via `nodemailer` (Gmail SMTP,
`smtp.gmail.com:587`, STARTTLS obligatoire : le port 465 est bloqué en sortie des Serverless Containers Scaleway, constaté par `GET /diagnostic/smtp` en production le 2026-11-01), journalise le message envoyé
dans `message_communication` (direction `envoye`) avec sa pièce jointe
éventuelle — symétrique à `ImapSyncJobService` côté réception, pour que
l'écran Messagerie affiche un fil unifié envoyé+reçu. Une fois le mail accepté par le serveur, un échec de journalisation n'est jamais renvoyé comme un échec d'envoi : il est journalisé côté serveur et `envoyerAvecAccuse` renvoie `messageCommunicationId: null`. Le message reste absent de la messagerie dans ce cas. Erreurs typées : `EnvoiSmtpEchoueException` (502, catégories `authentification`, `reseau`, `rejet`, `autre`) et `BoiteMailIllisibleException` (409, mot de passe indéchiffrable).

**`ImapSyncJobService`** : job planifié (`@Cron`, toutes les 10 minutes),
une boîte par organisation, dossier **INBOX uniquement** — les messages
envoyés depuis l'application sont déjà journalisés par `SmtpEnvoiService`
au moment de l'envoi, synchroniser aussi le dossier "Envoyés" IMAP
dupliquerait ces mêmes messages sous un autre chemin sans information
supplémentaire. Récupération par plage d'UID (`imapflow`), parsing MIME
via `mailparser`. Une boîte en échec (réseau, identifiants révoqués)
n'empêche jamais la synchronisation des autres organisations.

**Non-objectifs explicites (tranchés avec Jimmy avant tout code)** :
- Jamais l'API Gmail OAuth pour ce module (voir décision technique
  ci-dessus).
- Jamais de classement automatique des pièces jointes reçues dans
  `documents` — toujours un geste manuel.
- Aucun accès externe (portail locataire/candidat) — reste un outil
  interne, consulté uniquement par Jimmy.

### Extension — sélecteur de destinataire depuis le Carnet de contacts (2026-09-16)

Audit préalable mené avant implémentation (4 points posés par Jimmy) —
décisions actées :

- **`classification_type` gagne la valeur `garant`** (migration additive,
  `ALTER TYPE ... ADD VALUE`) — trou découvert pendant l'audit, absent du
  schéma cible initial du module Messagerie : le Carnet de contacts expose
  les garants comme destinataire possible, mais aucune valeur de
  classification ne pouvait les représenter jusqu'ici. `resoudreClassificationEmail`
  (packages/core) et `ClassificationMessageService.resoudre` (interroge
  désormais aussi `garants.email`, scopé organisation) étendus en
  conséquence — **symétrique à l'envoi et à la réception** : un message
  composé vers un garant choisi dans le carnet ET la réponse reçue de ce
  même garant se classent tous deux `garant`/même id, un seul fil.
- **`/contacts/unifie` étendu aux candidats** (`ContactsService.findAllUnifie`,
  `CandidatsModule` importé par `ContactsModule`) — réutilisation de
  l'endpoint déjà partagé par le Carnet de contacts plutôt qu'un endpoint
  dédié à Messagerie, décision prise après audit (aucune dépendance
  circulaire, même discipline de scoping organisation/archivage que
  locataires/garants). Exclut les candidats déjà `converti` (existent déjà
  comme locataire dans la même liste, doublon trompeur pour un sélecteur
  de destinataire).
- **Classification immédiate à la composition** : `ComposerMessageDto`
  accepte `classificationType`/`classificationId` optionnels (fournis
  ensemble ou pas du tout, vérifié par `MessagesCommunicationService.composer`
  — pas exprimable par `class-validator` seul dans les deux sens à la
  fois). Quand fournis, `SmtpEnvoiService.envoyerEmail` **bypass**
  entièrement `ClassificationMessageService.resoudre` — le message est
  classé sur l'entité choisie dans le carnet, jamais sur une correspondance
  d'adresse recalculée (utile en particulier si l'entité n'a pas d'email
  enregistré et que l'utilisateur saisit une adresse à la main : la
  classification reste celle de la personne choisie).
- **Personne sans email enregistré (locataire/garant/contact/candidat)** :
  reste sélectionnable dans le carnet (jamais exclue) — le champ
  destinataire se retrouve vide et attend une saisie manuelle, la
  classification choisie est conservée malgré tout.
- **Vue "par fils" déjà existante** : l'écran Messagerie (construit au
  Module Messagerie initial) groupait déjà les messages par
  `(classificationType, classificationId)` ou par adresse email brute pour
  les non classés — audité et confirmé conforme au besoin, aucune
  duplication de cet écran pour cette extension.

**Desktop** : écran "Messagerie" (nouvelle entrée de sidebar, icône
`Mail`) — fils groupés par classification (ou par adresse email pour les
messages non classés, aucune résolution de nom d'affichage à cette
itération), visualiseur de pièce jointe intégré, formulaire de
composition/réponse. Configuration de la boîte dédiée dans Paramètres
(`ConfigurationBoiteMailDedieeView`) : le mot de passe n'est jamais
renvoyé par le backend une fois enregistré, le formulaire de
reconfiguration repart toujours d'un champ vide.

### Extension — archivage d'un message (2026-09-17)

Audit préalable : `message_communication` porte déjà `archivedAt` (via
`auditColumns`, comme toute table métier) et le champ était déjà exposé
dans le DTO, mais **rien n'était encore branché dessus** — ni backend
(aucune méthode `archive()`, `findAll()` ne filtrait pas les archivés), ni
frontend. Une vraie fonctionnalité ajoutée ici, pas la découverte d'un
mécanisme à moitié fait.

- **Granularité : le message individuel, jamais un fil entier** — même
  discipline que `contact.archive()`/`candidat.archive()` (toujours
  l'unité la plus fine). Techniquement direct : les fils sont reconstruits
  côté desktop depuis la liste plate des messages, un message exclu par le
  backend disparaît naturellement du fil sans logique supplémentaire.
- `MessagesCommunicationService.archiver(id)` : même pattern exact que les
  autres `archive()` du projet (`mettreAJourAvecAudit`, pose `archivedAt`,
  jamais de `DELETE`). `findById` reste volontairement accessible pour un
  message archivé — jamais masqué sur sa propre fiche.
- **Ne touche jamais au vrai email sur Gmail** : aucun appel IMAP de
  suppression/déplacement, l'archivage masque uniquement côté app — une
  suppression réelle côté Gmail serait une action destructive sur une
  donnée externe, explicitement hors périmètre (décision actée avec
  Jimmy).
- **Desktop** : bouton "Archiver" sur chaque message d'un fil (`PATCH
  messagerie/messages/:id/archiver`), clic direct sans dialogue de
  confirmation — aucun bouton "Archiver" de l'app n'en utilise
  (`contact.archive`/`candidat.archive` non plus), cohérent avec le reste :
  l'action reste réversible en base (un flag, jamais une perte de
  données), contrairement à une vraie suppression.

### Extension — consulter et désarchiver un message (2026-09-17)

Audit préalable : le motif "afficher les archivés" existe déjà et est
largement réutilisé (`apps/desktop/src/renderer/src/components/
ArchiveFilter.tsx` — `ArchiveToggle`/`ArchiveBadge`/`ARCHIVED_ROW_CLASSNAME`,
utilisé par Documents, Locataires, Patrimoine, Baux, État des lieux,
Tableau de bord ; backend miroir `avecArchives?: boolean` sur
`FindAllDocumentsFiltres`, voir `documents.service.ts`) — repris ici à
l'identique, y compris le nom `avecArchives` (jamais `inclureArchives`,
pour rester cohérent). **Aucun précédent en revanche pour "désarchiver"** :
aucun autre module (contact/candidat/locataire/sci/bien/appartement/bail/
équipement) ne propose de retour en arrière — première action de ce type
du codebase.

- `FindAllMessagesFiltres.avecArchives` : absent/`false` = comportement
  par défaut inchangé (archivés exclus, `isNull(archivedAt)`) ; `true` =
  filtre levé — même mécanique que `FindAllDocumentsFiltres.avecArchives`.
- `MessagesCommunicationService.desarchiver(id)` : symétrique exact
  d'`archiver(id)` (`mettreAJourAvecAudit`, pose `archivedAt: null`).
- **Toggle global, pas par fil** — l'écran fait un seul `listMessages()`
  et reconstruit les fils côté client (`construireFils`) ; un message
  archivé réapparaît dans son fil existant une fois `avecArchives` activé,
  jamais dans une vue "Archivés" séparée. Placé dans l'en-tête "Fils"
  (`MessagerieView.tsx`), même emplacement que `ArchiveToggle` dans
  `DocumentsListView`.
- **Desktop** : `ArchiveBadge` + `ARCHIVED_ROW_CLASSNAME` sur un message
  archivé affiché ; le bouton "Archiver" devient "Désarchiver"
  (`PATCH messagerie/messages/:id/desarchiver`) sur ce message précis —
  jamais les deux boutons visibles en même temps.

## Tableau de bord (Module 7)

N'introduit aucune nouvelle table — uniquement des agrégations en lecture
sur les tables existantes. Décisions produit spécifiques à l'affichage,
tranchées avec l'utilisateur :

- **Carte "Documents expirés"** (jamais "Documents expirés/manquants") :
  n'affiche que les documents dont `calculerStatutDocument` renvoie
  `expire` — un champ déjà calculé, bien défini. "Manquants" impliquerait
  une checklist de catégories attendues par bail/appartement, absente du
  modèle actuel — voir `docs/backlog.md`, section Modules futurs, pour la
  checklist documentaire à concevoir séparément.
- **Carte "Échéances à venir"** : limitée aux paiements `impaye`/`partiel`
  dont `date_echeance` est **encore à venir** (`>= aujourd'hui`), séparation
  stricte avec la carte "Impayés" (`date_echeance < aujourd'hui`) — chaque
  échéance n'apparaît jamais dans les deux cartes à la fois. Comme le
  Module 6 ne génère jamais d'échéance à l'avance (seulement le mois
  courant), cette carte ne montre jamais qu'un rappel sur ce qui existe
  déjà en base pour le mois courant — jamais une projection des mois
  futurs qui n'existent pas encore.
- **En-tête** : "valeur locative des biens loués" = somme de
  `loyer_reference` (appartements) pour les appartements au statut `loue`
  uniquement — une estimation de référence, pas le loyer réellement
  contractualisé (`baux.loyer_mensuel` peut différer de `loyer_reference`,
  voir section `appartements`/`baux`).
- **Synthèse par SCI/immeuble/appartement** : "revenu total" est un revenu
  **brut** (loyer net, voir décision "Revenus locatifs" ci-dessus — jamais
  une "rentabilité nette", puisqu'aucune dépense n'est trackée dans le MVP
  actuel). Voir `docs/backlog.md`, dette technique, sur cette limite et le
  futur module qui la lèvera.
- **Les totaux SCI/immeuble n'excluent jamais un appartement archivé
  depuis** (corrigé après un premier écart identifié par
  financial-logic-reviewer, initialement documenté comme "divergence
  assumée" avant d'être reconnu comme une vraie erreur de calcul à
  corriger) : `getSynthese` (`apps/backend/src/tableau-de-bord`) n'applique
  **aucun** filtre `archived_at` sur `scis`/`immeubles`/`appartements` — le
  revenu perçu sur une période est un fait historique, jamais invalidé par
  un archivage survenu après coup (bien vendu, démoli, retiré du
  portefeuille). Sans cette règle, un appartement ayant perçu un loyer puis
  archivé disparaissait silencieusement de la ventilation SCI/immeuble tout
  en restant compté dans le total global "Revenus locatifs" — un écart de
  calcul, pas une différence de nature entre les deux écrans.
  Chaque niveau (SCI/immeuble/appartement) porte un champ `archive`
  (booléen) : le frontend l'utilise uniquement pour masquer par défaut la
  **ligne de détail** d'un appartement archivé (`ArchiveToggle`/
  `ArchiveBadge`, même convention que Patrimoine/Locataires/Finances) —
  masquer une ligne ne change **jamais** le total affiché au niveau
  immeuble ou SCI au-dessus. Testé explicitement
  (`tableau-de-bord.integration.spec.ts`, scénario "A102" : loyer perçu en
  juin, appartement archivé en juillet, tableau de bord consulté après
  coup — le graphique "Revenus locatifs" et la synthèse par immeuble
  affichent désormais exactement le même total pour juin).
- **Le taux d'occupation moyen d'un immeuble/SCI exclut un appartement
  archivé AVANT le début de la période interrogée** — nuance distincte de
  la règle sur le revenu ci-dessus, identifiée par financial-logic-reviewer
  lors de la revue du fix précédent : le revenu est une **somme** (un
  appartement hors périmètre y contribue naturellement 0 €, ce qui est
  correct), mais le taux d'occupation est une **moyenne divisée par un
  effectif**. Sans cette exclusion, un appartement archivé (vendu, démoli,
  retiré du portefeuille) continuerait à compter dans le dénominateur pour
  toute période future interrogée — où son occupation réelle est
  nécessairement 0 % puisqu'aucun bail ne peut plus s'y rattacher — tirant
  ainsi indéfiniment la moyenne de l'immeuble/SCI vers le bas alors que le
  bien n'appartient plus au parc à cette date. Concrètement :
  `appartement.archived_at` (converti en date, `YYYY-MM-DD`) comparé à
  `periodeDebut` ; si antérieur, l'appartement est retiré du dénominateur
  de la moyenne (immeuble et SCI) mais reste listé dans le détail par
  appartement (`archive: true`, `tauxOccupation: 0`) — seul l'agrégat
  change, jamais la liste. Un appartement archivé **pendant** la période
  (comme le scénario "A102" ci-dessus) reste inclus dans le dénominateur :
  son occupation réelle sur la partie de la période où il était encore
  actif est correctement calculée par `calculerJoursOccupes`, ce n'est que
  pour une période entièrement postérieure à l'archivage que l'exclusion
  s'applique. Testé explicitement (`tableau-de-bord.integration.spec.ts`) :
  un appartement témoin à 100 % d'occupation et un appartement archivé
  avant la période donnent un taux d'immeuble de 100 %, pas 50 %.

## Palette de commandes (Module 8)

Aucune nouvelle table : ce module est purement frontend, il réutilise les
endpoints de listing existants (`GET /scis`, `/immeubles`, `/appartements`,
`/locataires`, `/baux`, tous déjà capables de renvoyer la liste complète
sans filtre parent — `sciId`/`immeubleId` sont des query params optionnels
côté `ImmeublesController`/`AppartementsController`, inchangés).

- **Champs recherchés par entité** (vérifiés dans le schéma, pas supposés) :
  SCI → `nom` ; immeuble → `nom` **et** `adresse` (les deux existent) ;
  appartement → `numero` (il n'existe pas de champ `numero_lot` — libellé
  affiché avec le nom de l'immeuble parent pour désambiguïser deux
  appartements de même numéro dans des immeubles différents) ; locataire →
  `nom` + `prenom`. Les entités archivées (`statut === "archive"`) sont
  exclues de la recherche, comme partout ailleurs dans l'app.
- **Registre d'actions** volontairement limité à ce qui existe déjà :
  navigation vers les 6 écrans, plus deux actions contextuelles à
  recherche en 2 étapes ("Nouveau bail" cherche un appartement, "Nouveau
  paiement" cherche un bail actif/préavis — même filtre de statut que
  `NewPaiementForm`). Pas de "Nouvelle SCI"/"Nouveau locataire" autonomes :
  aucun des 5 parcours cibles de la Phase 6 (voir `docs/backlog.md`,
  Module 8) ne les requiert.
- **Contrat des query params de deep-link**, consommés au montage par les
  pages qui gèrent leur profondeur en état local (Patrimoine, Locataires —
  décision Phase 6/Module 2, jamais migrée en routes URL) :
  - `/patrimoine?sciId=...` / `?immeubleId=...` / `?appartementId=...`
    (le plus spécifique gagne) — `PatrimoinePage` résout la chaîne
    d'ancêtres manquante via `getAppartement`/`getImmeuble` avant
    d'initialiser son état de profondeur.
  - `/patrimoine?appartementId=...&nouveauBail=1` — ouvre en plus
    directement l'onglet "Bail actuel" avec le formulaire de création
    pré-ouvert (sans effet si un bail est déjà en cours : la fiche affiche
    alors simplement le bail actuel, comme d'habitude).
  - `/locataires?locataireId=...` — deep-link direct, pas de résolution
    d'ancêtres nécessaire (hiérarchie à un seul niveau).
  - `/finances?bailId=...` — filtre l'écran Finances sur ce bail
    uniquement (bandeau "Voir tous les paiements" pour lever le filtre) ;
    filtre purement d'affichage, ne modifie aucun total.
  Chaque page dépend de la représentation texte des query params
  (`searchParams.toString()`), jamais de l'objet `URLSearchParams` lui-même
  (recréé à chaque rendu) — même principe que le correctif du fil d'Ariane
  (`docs/error-log.md`, [2026-07-29]) : dépendre d'un objet recréé à chaque
  rendu quand seule sa valeur importe est la cause exacte de la boucle de
  rendu infinie corrigée ce jour-là.

## journal_audit
Table transverse, append-only — capture toute création/modification/archivage
sur n'importe quelle entité, ainsi que les événements de sécurité (connexions,
accès à un document sensible, exports). Ne porte pas les colonnes d'audit
standard (`updated_at`/`version`/`archived_at`) : une ligne de journal n'est
jamais modifiée après écriture.
| Champ | Type | Description |
|---|---|---|
| entite_type | text | Nom de la table concernée, ou `authentification` / `document_sensible` pour les événements de sécurité, ou `acte_cautionnement_genere` pour la génération d'un acte de cautionnement |
| entite_id | uuid, nullable | Identifiant de la ligne concernée ; nullable car certains événements de sécurité n'ont pas d'entité métier identifiable |
| action | enum | `creation` \| `modification` \| `archivage` \| `acces` — `acces` pour la consultation d'un document sensible (ex. déchiffrement d'IBAN/BIC, `GET /scis/:id/comptes-bancaires`) |
| donnees_avant / donnees_apres | jsonb | État avant/après, pour audit complet |
| utilisateur_id | uuid, nullable | Auteur de l'action ; nullable pour les événements non attribuables à un utilisateur résolu |
| created_at | timestamp | Horodatage de l'événement |

Usages ajoutés par le chantier garants (2026-11-11) :
- **Génération d'un acte de cautionnement** (commit `cdccf01`) : une ligne
  `entite_type = 'acte_cautionnement_genere'`, `entite_id` = le garant,
  action `acces` (`AuditService.logAccesDonneeSensible`), à chaque
  génération réussie. L'acte n'est pas archivé : cette ligne est la
  seule trace de sa génération.
- **Déclaration de la remise du bail à la caution** (commit `c7df5ff`) :
  une ligne `entite_type = 'garant_remise_bail'`, `entite_id` = la
  nouvelle déclaration, action `creation` (`AuditService.logCreation`),
  `donnees_avant` = la déclaration remplacée (ou `null`), `donnees_apres`
  = garant, date et mode. Écrite dans la même transaction que la
  déclaration : l'une n'existe jamais sans l'autre. C'est le premier
  usage de l'action `creation` ; il déroge à la règle « réservée aux
  accès » énoncée plus haut (« versements & remboursements », annulation
  d'un versement), par décision de Jimmy, parce que la déclaration a valeur
  de preuve. Cette règle reste valable pour les autres tables métier.

## utilisateurs
| Champ | Type | Description |
|---|---|---|
| organisation_id | uuid | Organisation de rattachement de l'utilisateur (modèle multi-tenant, app-spec §2) ; structurel — non lu par le flux d'authentification JWT actuel (`AuthService`), qui ne s'appuie que sur `email`/`mot_de_passe_hash`/`statut` |
| email | text, unique | Identifiant de connexion |
| nom / prenom | text | |
| mot_de_passe_hash | text | Argon2, jamais un autre algorithme |
| statut | enum | `actif` \| `archive` |

## Authentification et autorisation (backend)

**Décision produit (garde globale, tranchée avec l'utilisateur,
2026-08-11)** : `JwtAuthGuard` est enregistrée comme garde globale
(`APP_GUARD`, `apps/backend/src/auth/auth.module.ts`) — toute route
protège par défaut, échec sécurisé, plutôt que de compter sur l'ajout
manuel de `@UseGuards(JwtAuthGuard)` sur chaque nouveau controller. Même
principe que `JWT_SECRET`/`ENCRYPTION_KEY` qui bloquent le démarrage en
production plutôt que de se reposer sur la vigilance humaine (voir
docs/error-log.md). Seules les routes explicitement décorées `@Public()`
(`apps/backend/src/auth/public.decorator.ts`) échappent à la garde —
aujourd'hui uniquement `POST /auth/login`, seule route qui ne peut pas
exiger un JWT pour en délivrer un.

Vérifié empiriquement (pas seulement par lecture de code) : les 139 tests
d'intégration existants passent inchangés (aucun n'exerce la couche HTTP,
tous appellent les services directement — la garde n'y est donc jamais
sollicitée) ; en conditions réelles, `POST /auth/login` reste accessible
sans JWT (message `"Identifiants invalides"` renvoyé, preuve que la
requête atteint bien le controller) tandis qu'un accès sans JWT à
`/scis`, `/paiements`, `/documents` ou `/tableau-de-bord/en-tete` est
bloqué par la garde (`"Unauthorized"`, avant tout code applicatif) ; un
JWT valide donne bien accès à ces mêmes routes.

**Règle pour un futur endpoint `/health`** : s'il est ajouté un jour
(monitoring Scaleway Serverless Containers, qui ne peut pas envoyer de
JWT), il devra utiliser explicitement `@Public()`, comme
`POST /auth/login` aujourd'hui — jamais public par oubli. Son corps de
réponse doit rester un statut minimal (ex. `{ status: "ok" }` ou un
simple code HTTP), **jamais** de détail de connexion DB, de version
applicative, ou de stack trace : un endpoint volontairement non
authentifié est par nature accessible à quiconque atteint le conteneur.

### `organisationId` dans le JWT (chantier scoping multi-organisation, 2026-09-18)

Jusqu'ici, chaque service scopé (`TachesService`,
`MessagesCommunicationService`, `LocatairesService`...) refaisait le
même aller-retour à chaque requête :
`RequestContextService.getUtilisateurId()` → `UsersService.findById()` →
`utilisateur.organisationId`. Le JWT (`AuthService.login`) porte
désormais `organisationId` directement dans son payload
(`{ sub, email, organisationId }`), résolu une seule fois au login
(`utilisateurs.organisationId` est `NOT NULL` — toujours présent). Le
guard (`JwtAuthGuard`) décode déjà l'intégralité du payload dans
`request.user` sans changement de code — seule la déclaration de type
(`apps/backend/src/types/express.d.ts`) a été étendue pour refléter le
nouveau champ.

**Invalide toutes les sessions existantes** : un JWT émis avant ce
changement ne porte pas `organisationId` — reconnexion nécessaire pour
tous les utilisateurs, accepté et voulu (pas de mécanisme de migration de
session en douceur, la fenêtre d'impact est nulle en usage interne
actuel).

**Jeton PowerSync — mécanisme totalement séparé, non concerné.**
(Historique : endpoint et service supprimés le 2026-12-12, commit
`5c6a121`.)
`PowerSyncService.emettreCredentials` (`apps/backend/src/powersync/
powersync.service.ts`) signait avec `jose` (`SignJWT`), un secret dédié
(`POWERSYNC_JWT_SECRET`, distinct de `JWT_SECRET`), et un payload minimal
(`sub`/`iss`/`aud`, aucune claim `email`/`organisationId`) — vérifié en
lisant le code, pas supposé. Rien à changer ici : le scoping PowerSync
reposait sur les Sync Streams (filtrage côté dashboard PowerSync par
`request.user_id`), pas sur ce JWT applicatif.

### Mécanisme centralisé d'accès à `organisationId` (Commit 2, 2026-09-18)

**Audit préalable — comment les services actuels reçoivent leurs
paramètres**, avant de choisir entre un mécanisme contrôleur (decorator
→ paramètre explicite passé au service) et un mécanisme service
(provider/contexte interne) : dans les ~10 services déjà scopés
(`TachesService`, `MessagesCommunicationService`, `LocatairesService`,
`GarantsService`, `ContactsService`, `CandidatsService`,
`SinistresService`, `EvenementsCalendrierService`, `DepensesService`,
`ReglesCategorisationService`), **aucun controller ne passe
`utilisateurId`/`organisationId` en paramètre explicite à une méthode de
service** — chaque service le lit lui-même depuis
`RequestContextService` dans le corps de sa propre méthode. Les seuls
appels avec `organisationId` en paramètre explicite trouvés
(`ReglesCategorisationService.findAllActives(organisationId)`) sont des
appels **service → service** (ex. `DepensesService.parserCsv`, qui a
déjà résolu `organisationId` pour son propre compte et le transmet à
l'appel suivant) — jamais un controller qui l'extrairait d'abord pour le
redistribuer.

**Décision : mécanisme au niveau service, pas controller→service.**
`RequestContextService` (AsyncLocalStorage, déjà en place pour
`utilisateurId`) gagne un second champ `organisationId` et une méthode
`getOrganisationId()`, posés par `UserContextInterceptor` directement
depuis `request.user.organisationId` (JWT décodé par `JwtAuthGuard`,
Commit 1) — **aucun lookup DB**. C'est la continuité exacte du pattern
déjà répété dans les ~10 services scopés : ils appelleront
`this.requestContext.getOrganisationId()` au lieu de refaire
`getUtilisateurId()` + `UsersService.findById()` (migration prévue au
Commit 3, aucun service touché ici). Pas besoin d'un provider
`Scope.REQUEST` NestJS (plus lourd, invalide le cache singleton de tous
les providers qui en dépendent, transitivement) : AsyncLocalStorage
remplit déjà exactement ce rôle, sans ce coût.

**`@CurrentOrganisation()` — decorator contrôleur, construit en plus,
pas encore utilisé.** `apps/backend/src/common/current-organisation.
decorator.ts` : extrait `organisationId` directement depuis
`request.user`, échec explicite (`UnauthorizedException`) si absent
plutôt qu'un `undefined` silencieux qui filtrerait une requête sur
"undefined". Logique extraite dans `resoudreOrganisationCourante`
(fonction testable directement, `createParamDecorator` ne renvoie que le
décorateur, pas la logique — même principe que `JwtAuthGuard.
canActivate`/`jwt-auth.guard.spec.ts`). Fourni pour un futur controller
qui aurait besoin d'`organisationId` explicitement (aucun cas identifié
dans l'audit ci-dessus aujourd'hui) — pas câblé dans un controller réel
dans ce commit, conformément à la consigne "aucun service métier touché
ici". Testé unitairement (présent → valeur renvoyée ; absent → rejet
explicite), pas via un controller de test jetable.

### Migration des 10 services scopés vers le mécanisme centralisé (Commit 3, 2026-09-18)

`TachesService`, `MessagesCommunicationService`, `LocatairesService`,
`GarantsService`, `ContactsService`, `CandidatsService`,
`SinistresService`, `EvenementsCalendrierService`, `DepensesService`,
`ReglesCategorisationService` : le lookup manuel répété
(`getUtilisateurId()` → `usersService.findById()` →
`utilisateur.organisationId`) est remplacé par
`this.requestContext.getOrganisationId()`. Refactor de cohérence pur —
comportement fonctionnel inchangé, aucune nouvelle logique de filtrage.
`UsersService` retiré de l'injection de `TachesService` et
`GarantsService` (devenu inutilisé dans ces deux fichiers) ; conservé
partout où il sert encore une autre méthode (ex. `create(userId, ...)`
qui reçoit `userId` en paramètre explicite, sans rapport avec le
contexte de requête).

**Différence de fallback identifiée et acceptée** : un JWT émis avant le
Commit 1 (sans claim `organisationId`) mais pas encore expiré verrait
l'ancien mécanisme scoper correctement (résolution via DB depuis
`utilisateurId`) alors que le nouveau ne filtre pas du tout pour cette
requête précise (retourne toutes organisations), faute d'`organisationId`
dans le contexte. Fenêtre bornée à `JWT_EXPIRES_IN_SECONDS` (1h par
défaut) après déploiement, déjà couverte par la reconnexion imposée par
le Commit 1. Aucun autre écart de comportement identifié.

**Tests de scoping existants adaptés, pas de nouvelle logique testée** :
`taches.integration.spec.ts`, `sinistres.integration.spec.ts`,
`evenements-calendrier.integration.spec.ts`,
`contacts.integration.spec.ts` (variable `organisationId` ajoutée,
absente jusqu'ici), `candidats.integration.spec.ts`,
`baux/locataires-baux.integration.spec.ts` (Locataires + Garants) :
simulaient une requête HTTP via `executerAvecContexte({ utilisateurId })`
seul, ce qui suffisait quand le service résolvait lui-même
`organisationId` par lookup — désormais `UserContextInterceptor`
fournirait ce champ directement depuis le JWT pour toute vraie requête,
donc le fixture doit le fournir aussi pour rester représentatif.

**Mitigation de la fenêtre de fallback non filtré (même commit)** :
l'écart ci-dessus n'est pas qu'un inconfort — pendant la fenêtre de ~1h,
une vraie requête HTTP authentifiée avec un JWT pré-Commit-1 obtenait
silencieusement la liste **toutes organisations confondues** des services
migrés, faute d'`organisationId` en contexte. `UserContextInterceptor`
(`apps/backend/src/common/user-context.interceptor.ts`) rejette
désormais explicitement ce cas précis — `utilisateurId` présent (JWT
valide, `sub` décodé) mais `organisationId` absent — avec une
`UnauthorizedException`, avant même d'atteindre le handler. Le cas
légitime hors requête HTTP (jobs, tests appelant
`executerAvecContexte()` directement), où `utilisateurId` et
`organisationId` sont tous les deux absents, n'est pas concerné et
continue de fonctionner sans exception.

Volontairement placé dans `UserContextInterceptor`, pas dans
`RequestContextService.executerAvecContexte()` elle-même : cette
dernière est aussi appelée directement, en dehors de toute requête HTTP
réelle, par des dizaines de tests d'intégration sans rapport avec le
scoping par organisation (`bail-document-docx`,
`etat-des-lieux-document-docx`, `quittance-document-docx`, `documents`,
`paiements`, et les méthodes `create`/`update`/`archive`/`findAllUnifie`
des services déjà cités) — simuler `{ utilisateurId }` seul y reste
légitime, ces méthodes n'appellent jamais `getOrganisationId()`. Porter
l'invariante au niveau de `RequestContextService` aurait donc cassé ces
tests sans rapport avec le problème traité ici ; la porter au niveau de
l'interceptor la limite exactement à ce qui représente une vraie requête
HTTP.

### Scoping des findAll() de la chaîne patrimoniale (Commit 4, sous-commit 4a, 2026-09-18)

`ScisService.findAll()`, `BienService.findAll()`, `ImmeublesService.findAll()`
(table `immeubles_legacy`, lecture seule), `AppartementsService.findAll()`,
`BauxService.findAll()`, `EquipementsService.findAll()`,
`BailLocatairesService.findAll()` : ne filtraient jusqu'ici jamais par
organisation, contrairement aux 10 services migrés au Commit 3. Corrigé via
`this.requestContext.getOrganisationId()`, même mécanisme centralisé.

**Aucune de ces 7 tables n'a de colonne `organisationId` directe, sauf
`bien`** (colonne réelle, posée à la création — voir
`packages/db/src/schema/bien.ts`). Le chemin de scoping varie donc par
table, vérifié individuellement plutôt que généralisé à l'aveugle :

- `bien.organisationId` : condition directe, sans jointure.
- `scis` : aucune colonne, aucune FK directe vers une organisation — le
  seul chemin est la table de liaison `organisation_sci`
  (`organisation_sci.sciId` + `organisation_sci.organisationId`, voir
  `packages/db/src/schema/organisation-sci.ts`). Résolu en deux requêtes
  (liste des `sciId` rattachés, puis `inArray(scis.id, sciIds)`) plutôt
  qu'une jointure, pour éviter tout risque de ligne dupliquée si une même
  SCI avait plusieurs rattachements pour la même organisation. Le rôle du
  rattachement (`proprietaire`/`mandataire`) n'est volontairement pas
  filtré — les deux donnent un accès légitime. `organisation_sci.dateFin`
  n'est pas non plus filtré : la colonne existe pour un usage futur (fin de
  rattachement) mais aucun code ne la renseigne aujourd'hui
  (`creerRattachementProprietaire`, packages/core, la pose toujours à
  `null`) — à réévaluer si un mécanisme de transfert de SCI entre
  organisations est introduit.
- `immeubles_legacy` (table renommée, lecture seule depuis le 2026-08-27) :
  une seule FK directe vers `scis` (`sciId`, pas de table de liaison
  propre) — même chemin que `ScisService.findAll()`, une étape plus loin
  (`immeubles_legacy.sciId` -> `organisation_sci`). **Compatibilité avec le
  gel du 2026-08-27 vérifiée explicitement avant d'inclure cette table
  dans ce sous-commit** : le gel porte exclusivement sur les chemins
  d'écriture (`create`/`update`/`archive` retirés) — scoper `findAll()` ne
  touche aucune écriture, aucun schéma, aucune migration. Le mécanisme que
  le gel protège (documents historiques `entiteType='immeuble'`, résolus
  par `DocumentsService.verifierEntiteExiste`) interroge `immeubles_legacy`
  par une requête directe indépendante, jamais via `ImmeublesService`
  (`findAll()` ni `findById()`) — donc strictement aucune interaction entre
  ce changement et ce mécanisme. Vérifié aussi directement en base (Postgres
  de dev) : les 2 lignes existantes de `immeubles_legacy` ont chacune un
  `sciId` couvert par `organisation_sci` (aucune ligne orpheline qui
  disparaîtrait à tort de toutes les listes faute de rattachement) et 0
  document ne référence `entiteType='immeuble'` à ce jour. `GET /immeubles`
  est un endpoint HTTP réel, protégé par `JwtAuthGuard` (global) mais pas
  encore par le scoping — donc exposé à la même classe de fuite inter-
  organisations que le reste de ce chantier avant ce correctif.
- `appartements` : jointure vers `bien` (`appartements.bienId` ->
  `bien.id` -> `bien.organisationId`).
- `baux` : double jointure `baux` -> `appartements` -> `bien`, même chaîne
  que celle déjà utilisée par `GarantsService.create()` pour résoudre
  l'organisation d'un bail (voir section Commit 2/3 ci-dessus).
- `equipements` : double jointure `equipements` -> `appartements` -> `bien`.
- `bail_locataires` : triple jointure `bail_locataires` -> `baux` ->
  `appartements` -> `bien`, un niveau plus loin que `baux`.

Comme pour les 10 services du Commit 3, le pattern reste
`if (organisationId) { requête scopée } else { requête non scopée }` —
jamais un `organisationId` absent ne fait échouer une méthode utilisée
hors contexte HTTP (jobs, tests directs). Un `utilisateurId` authentifié
sans `organisationId` reste par ailleurs rejeté en amont par
`UserContextInterceptor` (voir section précédente) avant même d'atteindre
ces services.

**Tests d'isolation multi-organisation ajoutés** (aucun n'existait avant ce
sous-commit, ces `findAll()` n'étaient jamais scopés) :
`immeubles/patrimoine.integration.spec.ts` (un test couvrant Scis/Bien/
ImmeublesLegacy/Appartements/Equipements ensemble, toute la chaîne
d'un coup) et `baux/locataires-baux.integration.spec.ts` (deux tests,
Baux puis BailLocataires).

### Scoping des findAll() financiers + rapprocherCsv (Commit 4, sous-commit 4b, 2026-09-18)

`PaiementsService.findAll()`, `VersementsService.findAll()`,
`RemboursementsService.findAll()` : ne filtraient jusqu'ici jamais par
organisation. Aucune des trois tables n'a de colonne `organisationId`
directe — le scoping passe par une jointure jusqu'à `bien.organisationId`,
toujours via `bailId` (jamais le `paiementId` optionnel de
`remboursements` — l'ancre stable reste `bailId`, même principe que le
commentaire du schéma) :

- `paiements` : triple jointure `paiements -> baux -> appartements ->
  bien`.
- `versements` : quadruple jointure `versements -> paiements -> baux ->
  appartements -> bien` — la chaîne la plus longue de ce chantier.
- `remboursements` : triple jointure `remboursements -> baux ->
  appartements -> bien`.

**Cas prioritaire — `PaiementsService.rapprocherCsv()`** : identifié en
audit comme le seul cas de ce chantier où l'absence de scoping n'était pas
qu'une liste trop large affichée, mais un risque réel de mélange de
données financières entre organisations — une ligne de relevé bancaire
importée par une organisation pouvait être proposée en rapprochement
contre l'échéance impayée d'une AUTRE organisation. La requête
`paiementsCandidats` (sélection des paiements `impaye`/`partiel`
éligibles) est scopée avec la même chaîne de jointure que
`PaiementsService.findAll()`, avant tout calcul de solde restant ou appel
à `proposerRapprochements` (packages/core) — ces deux fonctions restent
inchangées, elles reçoivent simplement un ensemble de candidats déjà
filtré.

Toutes les FK de la chaîne (`paiements.bailId`, `baux.appartementId`,
`appartements.bienId`, `versements.paiementId`, `remboursements.bailId`,
`bien.organisationId`) sont `NOT NULL` en base (vérifié dans
`packages/db/src/schema`) : une jointure interne (`innerJoin`) ne peut
donc jamais exclure silencieusement une ligne qu'une jointure externe
aurait gardée — pas de risque de faux négatif pour `rapprocherCsv`.

Revue `financial-logic-reviewer` demandée explicitement avant ce
sous-commit malgré l'absence de changement de logique de calcul (WHERE/
jointures uniquement) : aucun point bloquant. Point identifié à surveiller
pour un sous-commit ultérieur (Commit 5, `findById()`/ownership checks) —
pas une régression de ce sous-commit : les écritures
(`VersementsService.ajouter/annuler`, `RemboursementsService.create/
archive`, `PaiementsService.create/update/archive`) acceptent toujours un
`paiementId`/`bailId` sans vérifier son appartenance à l'organisation
appelante.

**Tests d'isolation multi-organisation ajoutés** dans
`paiements.integration.spec.ts` (scoping `findAll` + `rapprocherCsv`,
avec un paiement leurre de même montant/échéance dans une autre
organisation) et `remboursements.integration.spec.ts` (scoping
`findAll`) — aucun n'existait avant ce sous-commit. `VersementsService`
n'avait jusqu'ici aucun test dédié à `findAll()` du tout (seulement des
usages indirects via `ajouter`/`annuler`) ; le test de scoping ajouté dans
`paiements.integration.spec.ts` en est la première couverture directe.

### Scoping de DocumentsService.findAll() — cas polymorphe, 11 entiteType (Commit 4, sous-commit 4c, 2026-09-18)

`documents.entiteId` est une référence polymorphe : le chemin de
résolution vers `bien.organisationId` dépend de `entiteType`
(`documentEntiteTypeEnum`, `packages/db/src/schema/documents.ts`).
**L'audit initial de ce chantier en comptait 7 — il y en a réellement
11** aujourd'hui (`bien`, `depense`, `candidat`, `sinistre` ajoutés par
des modules postérieurs à cet audit). Aucun des 11 ne pointe vers
`alertes` (table explicitement hors scope de ce chantier).

**6 cas à colonne `organisationId` propre** (aucune jointure) :
`locataire`, `garant`, `bien`, `depense`, `candidat`, `sinistre`.

**5 cas à chaîne de jointure**, vérifiés individuellement plutôt que
généralisés :
- `sci` : aucune colonne ni FK directe vers une organisation — résolu via
  `organisation_sci` (même mécanisme que `ScisService.findAll()`,
  Commit 4a).
- `immeuble` (`immeubles_legacy`) : `sciId` -> `scis.id`, puis via
  `organisation_sci` — une étape plus loin que `sci`.
- `appartement` : jointure simple `appartements.bienId -> bien.id`.
- `bail` : double jointure `baux.appartementId -> appartements.id ->
  bien.id`.
- `etat_des_lieux` : triple jointure `etats_des_lieux.bailId -> baux.id
  -> appartements.id -> bien.id` — la chaîne la plus profonde de ce
  sous-commit.

Chaque chemin est implémenté dans une méthode privée dédiée
(`resoudreEntiteIdsOrganisation`), un `case` par `entiteType` — jamais un
seul pattern de jointure appliqué à l'aveugle à toutes les lignes.

**Point de conception déterminant : `entiteType` est un filtre optionnel
réellement utilisé sans valeur.** `GET /documents` l'accepte en
paramètre de requête optionnel, et `DocumentsListView.tsx` (l'écran
"Documents" global du desktop) appelle `listDocuments({ avecArchives:
true })` **sans** `entiteType` — un usage réel qui liste tous les types
confondus. `findAll()` gère donc deux sous-chemins :
- `entiteType` fourni : résolution du seul chemin correspondant, puis
  `entiteId IN (idsValides)`.
- `entiteType` absent : résolution des 11 chemins séparément, combinés
  en `OR` — `(entiteType = X AND entiteId IN idsValidesDeX)` pour chaque
  `X` — jamais une jointure unique qui supposerait à tort un chemin
  commun à toutes les lignes.

**Échelle des listes `IN (...)` vérifiée avant de généraliser ce
pattern** (déjà utilisé en Commit 4a pour `scis`/`immeubles_legacy`) :
comptage réel en base de dev, au plus 4 lignes dans n'importe laquelle
des 11 tables cibles. À l'échelle réelle de l'application (~20
logements), quelques dizaines d'UUID par organisation au maximum — un
`IN (...)` de cette taille est un usage standard de Postgres, aucun
risque de requête démesurée.

**Tests d'isolation multi-organisation ajoutés** dans un fichier dédié,
`documents-scoping.integration.spec.ts` (aucun n'existait avant ce
sous-commit) : **un test par `entiteType`** (11 tests, chacun avec ses
propres fixtures Org A/Org B — pas un test générique unique qui aurait pu
masquer un chemin cassé individuellement), plus un test dédié au cas
`entiteType` absent, combinant 3 des 11 chemins (colonne directe,
jointure, `organisation_sci`) pour prouver que le `OR` ne fuit ni
n'omet aucun type.

### Scoping de TableauDeBordService, 7 méthodes (Commit 4, sous-commit 4d, 2026-09-18)

`getEnTete`, `getCartes`, `getRevenusLocatifs`, `getRemboursementsEnAttente`,
`getChecklistDocumentaire`, `getCompletudeDocumentaire`, `getSynthese` ne
filtraient jusqu'ici jamais par organisation. Service hétérogène — chaque
méthode a été auditée individuellement (table(s) source, chemin de
jointure) plutôt que de supposer un pattern commun :

- `getEnTete` : `appartements -> bien` (jointure simple).
- `getCartes` : `paiements -> baux -> appartements -> bien` (triple
  jointure) pour les impayés ; `documents` (polymorphe, 11 `entiteType`,
  Commit 4c) résolu en réutilisant directement
  `DocumentsService.findAll({})` plutôt que de dupliquer les 11 branches
  de résolution — `TableauDeBordModule` importe désormais `DocumentsModule`
  (aucune dépendance circulaire, pattern d'injection croisée déjà établi
  ailleurs dans ce backend) ; `alertes` reste **volontairement non
  scopée** (table hors périmètre de tout ce chantier, Étape 0).
- `getRevenusLocatifs` : scoping appliqué sur la requête source de
  l'agrégation par mois (`versements -> paiements -> baux -> appartements
  -> bien`), jamais sur le résultat déjà cumulé.
- `getRemboursementsEnAttente` : tout le calcul (paiements/versements/
  remboursements) est ancré sur `baux.id` — scoper la seule requête
  racine `bauxResilies` (même chaîne que ci-dessus) suffit.
- `getChecklistDocumentaire` : `appartements` via `bien` ; `locataires`
  et `garants` via leur colonne `organisationId` propre (Commit 3, une
  simple jointure ou condition, jamais besoin de remonter par bail) — les
  requêtes `documents` qui en découlent héritent du scoping sans
  modification propre, puisque `appartementIds`/`locataireIds`/`garantIds`
  sont déjà restreints à l'organisation courante.
- `getCompletudeDocumentaire` : **seule méthode à accesseur par un id
  unique fourni par l'appelant**, pas une liste à filtrer — traitée avec
  un contrôle d'appartenance explicite (404 `NotFoundException`, jamais
  403, même principe que prévu pour le Commit 5) plutôt qu'un filtrage de
  liste : `appartement` vérifié via `bien.organisationId` ; `locataire`/
  `garant`/`candidat` via leur colonne `organisationId` propre.
- `getSynthese` : 4 requêtes racines (`scis` via `organisation_sci`,
  `bien` direct, `appartements` via `bien`, `baux` via
  `appartements -> bien`) **toutes** scopées explicitement, plus la
  requête d'agrégation `versementsPeriode` — jamais en s'appuyant sur la
  seule restriction en cascade par clé étrangère qui découlerait du
  scoping de `scis`/`bien` seuls (une organisation B non scopée sur ses
  biens/appartements/baux resterait sinon repérable, ne serait-ce que par
  le nom de sa SCI apparaissant avec une liste de biens vide, dans la
  réponse d'une organisation A).

**Tests d'isolation multi-organisation ajoutés** dans un fichier dédié,
`tableau-de-bord-scoping.integration.spec.ts` (aucun n'existait avant ce
sous-commit) : un test par méthode, chacun avec des montants ET des
effectifs délibérément différents entre les deux organisations (jamais
seulement "présent vs absent") — une fuite de scoping se serait traduite
par un total identique aux deux organisations, un total fusionné (somme
des deux), ou un compte d'appartements vacants incohérent, ce qu'un test
vérifiant seulement "non vide" aurait laissé passer.

### Sécurité PowerSync — deux mécanismes de protection distincts, à ne jamais confondre

> Historique : PowerSync retiré le 2026-12-12. Section conservée pour une
> éventuelle reprise ; ces règles s'appliqueraient de nouveau telles
> quelles.

Découvert le 2026-08-13 en inspectant directement le fichier SQLite local
(`powersync.db`) après le premier test réel du Sync Stream `scis`, pas
supposé : **le schéma client PowerSync (`apps/desktop/src/main/powersync/
schema.ts`, `Table`/`column`) ne restreint que la *vue* exposée à
l'application** (la table SQL que l'app interroge, ex. `scis`). Il ne
restreint **jamais** ce qui est physiquement écrit sur le disque de
l'appareil. La table interne `ps_data__<nom_table>` contient le JSON
**complet** renvoyé par la requête du Sync Stream — inspecté directement :
`ps_data__scis` contenait `adresse`/`code_postal`/`ville`/`telephone`/
`nom_gerant` en clair, alors que le schéma client ne déclarait que
`nom`/`regime_fiscal`/`statut`. Sur cette table précise, sans gravité
(aucune de ces colonnes n'est sensible) — mais le mécanisme réel est à
retenir pour toute extension future.

**Règle absolue pour toute future table ajoutée à un Sync Stream** :
la requête du stream (dashboard PowerSync) ne doit **jamais** utiliser
`SELECT *` — toujours une liste de colonnes explicite, correspondant
exactement à ce qu'on accepte de voir stocké en clair sur l'appareil
local. Le stream `scis` a été corrigé selon cette règle dès sa
découverte (voir docs/backlog.md), pour servir de modèle correct plutôt
que de mauvais exemple copié-collé lors des extensions par domaine
(`indices_irl`, `locataires`, `paiements`...). Même principe que la
projection explicite déjà appliquée à `DocumentsService.versDto`
(voir docs/backlog.md, section Dette technique) : ne jamais laisser un
mécanisme bas niveau (spread de ligne de base, `SELECT *`) décider
implicitement de ce qui sort du système.

**Ce mécanisme est distinct — et strictement plus faible — que
l'exclusion de `journal_audit`.** `journal_audit` n'est protégée par
*aucune écriture prudente de requête* : elle est absente de
`CREATE PUBLICATION powersync FOR TABLE (...)` elle-même (voir
docs/integrations.md et docs/backlog.md). Conséquence structurelle :
PowerSync ne reçoit **jamais** la moindre ligne de `journal_audit` via
la réplication logique, quel que soit le contenu d'un futur Sync
Stream — il n'existe tout simplement aucune copie de cette table côté
PowerSync dans laquelle un `SELECT *` malencontreux pourrait puiser. Ce
n'est pas une question de requête bien ou mal écrite (comme pour
`scis`), c'est une impossibilité structurelle en amont. Complété par
`REVOKE SELECT ON journal_audit FROM powersync_role` (vérifié via
`has_table_privilege`) en défense supplémentaire — mais la publication
est la vraie barrière, le `REVOKE` n'est qu'une seconde ligne de
défense pour le cas où quelqu'un tenterait une requête ad hoc hors du
mécanisme normal de PowerSync.

En résumé : **`journal_audit` = protégée à la source (publication
Postgres), aucune vigilance de requête requise. Toute autre table
présente dans la publication = protégée uniquement par la rigueur de la
requête du Sync Stream (liste de colonnes explicite), vigilance requise
à chaque extension.**

---

## État des lieux (module, 2026-08-03)

Schéma en **modélisation littérale** (Option B, validée avec le propriétaire
après comparaison de trois approches) : une table par groupe de pièce du
modèle Word réel (`tmp/Modèle état des lieux.docx`), pas de catalogue de
types de pièces/éléments en base — le décret n° 2016-382 et le modèle du
propriétaire sont fixes, la flexibilité d'un catalogue générique ne serait
jamais exploitée et autoriserait structurellement des combinaisons
incohérentes (ex. "hotte" sur une "entrée").

Deux échelles distinctes, jamais harmonisées (décision assumée) :
`etat_des_lieux_element_etat` (M/P/B/TB, décret n° 2016-382 art. 2) pour les
pièces, `etat_des_lieux_inventaire_etat` (bon/dusage/mauvais) pour
l'inventaire meublé et pour "ÉQUIPEMENTS DIVERS".

### etats_des_lieux
Un seul enregistrement **actif** par bail : le même document couvre
l'entrée et la sortie (décret, art. 3, 2° — "document unique" permettant
la comparaison), jamais deux lignes séparées. Statut jamais stocké,
toujours dérivé de `date_entree`/`date_sortie`
(`calculerStatutEtatDesLieux`, packages/core), même principe que
`calculerStatutPaiement`.

**Abandon d'un brouillon** (migration 0074, 2026-11-05) : un état des lieux
dont aucune phase n'est signée peut être abandonné
(`POST /etats-des-lieux/:id/abandonner`, motif obligatoire, 200 caractères
maximum). Il est archivé (`archived_at` + `motif_abandon`, auteur dans
`updated_by`), jamais supprimé ; il reste lisible (`GET /etats-des-lieux/:id`,
liste `GET /etats-des-lieux/abandonnes?bailId=`) mais refuse toute écriture
(pièces, listes, en-tête, photos, signature : 409). Refusé dès qu'une phase
est signée. L'unicité par bail est portée par l'index unique partiel
`etats_des_lieux_bail_id_actif_unique (bail_id) WHERE archived_at IS NULL`
(remplace la contrainte `etats_des_lieux_bail_id_unique`) : un bail dont le
brouillon a été abandonné accepte un nouvel état des lieux. L'abandon et la
signature verrouillent la ligne d'en-tête (`FOR UPDATE`) : l'un exclut
l'autre.
| Champ | Type | Description |
|---|---|---|
| bail_id | uuid | Le bail concerné. Unique parmi les lignes non archivées (index partiel ci-dessus) |
| archived_at | timestamptz, nullable | Posé uniquement par l'abandon d'un brouillon |
| motif_abandon | text, nullable | Motif de l'abandon, obligatoire avec `archived_at` et jamais sans lui (CHECK `etats_des_lieux_motif_abandon_coherent`, motif non blanc). Colonne structurelle pour le verrou de signature (jamais écrite par un DTO de contenu). Hors Sync Stream : le desktop lit les états des lieux par l'API |
| date_entree, date_sortie | date, nullable | `date_sortie` reste `null` potentiellement des mois ou années après la création, jusqu'à la visite de sortie. **Plus de saisie libre** depuis le 2026-11-06 (décision 11) : `PATCH /etats-des-lieux/:id` refuse les deux champs (400, après le verrou : un champ déjà figé reste un 409). `date_entree` est posée par la signature d'entrée ou par la déclaration de l'entrée papier (date portée sur le papier, suit la déclaration active), `date_sortie` par la signature de sortie. Des lignes antérieures peuvent porter une date saisie à la main sans signature |
| lieu_entree, lieu_sortie | text, nullable | Lieu de signature de chaque phase (décret, art. 2 — mention "Fait à ..."). Posé par `EtatsDesLieuxSignatureService` au moment de la signature bailleur : valeur fournie par le signataire, sinon la ville du logement par défaut. Ajouté le 2026-10-25 (chantier Signatures, migration 0067). Pour une entrée papier, `lieu_entree` est le lieu porté sur le papier, posé par la déclaration |
| observations_bailleur_entree, reserves_locataire_entree | text, nullable | Observations du bailleur et réserves du locataire à l'entrée (décret n° 2016-382, art. 2, 1° h), 2 000 caractères maximum. Deux champs pour que chaque texte reste attribuable à son auteur. Saisis sur l'écran de signature, avant les tracés, reçus par `SignerEtatDesLieuxDto`, nettoyés (`nettoyerTexteObservation`) et écrits dans la même transaction que les signatures, figés ensuite. Le texte de l'autre phase est refusé (400). Classés `entree`, migration 0071 |
| observations_bailleur_sortie, reserves_locataire_sortie | text, nullable | Mêmes règles pour la sortie. Classés `sortie`, migration 0071 |
| nouvelle_adresse_locataire | text, nullable | Seul champ "domicile" du locataire porté par ce document (décret, art. 2, 2° a) — connu uniquement à la sortie. Texte libre, décision assumée. **Obligatoire pour signer la sortie** : `EtatsDesLieuxSignatureService` refuse une signature sans adresse et l'écrit dans la même transaction que les signatures ; saisie sur l'écran de signature mobile, 500 caractères maximum, une seule valeur pour tous les colocataires (nom devant chaque adresse), mention du type « Non communiquée par le locataire » acceptée. Imprimé dans le document de sortie via la balise `{nouvelleAdresseSortie}`, jamais dans le document d'entrée (`viderChampsSortie`) |

**Observations de sortie par pièce** : les 7 tables de pièces portent `observations_sortie` (text, nullable, 500 caractères maximum, classé `sortie`, migration 0071), pour les évolutions de la pièce constatées à la sortie (décret n° 2016-382, art. 2, 2° c). Comme les états de sortie, ce champ et les `commentaire_sortie` restent modifiables jusqu'à la signature de sortie, y compris avant celle d'entrée ; le document d'entrée ne les imprime jamais. Une par pièce plutôt qu'une par élément : les `*_description` décrivent l'entrée et se figent avec elle.

**Pièce ajoutée après l'entrée** : `ajoutee_apres_signature_entree` (boolean, défaut `false`) sur `etat_des_lieux_pieces_autre` (migration 0072), `etat_des_lieux_pieces_chambre`, `etat_des_lieux_pieces_salle_de_bain` et `etat_des_lieux_pieces_wc` (migration 0073), posée à l'écriture, jamais déduite. Après l'entrée signée, une pièce absente se crée avec ses seuls champs de sortie, plus son libellé pour une autre pièce, comme une ligne de clé. Elle reste absente du document d'entrée, et celui de sortie la signale (`mentionPieceAjoutee`). Plus aucun ajout une fois la sortie signée.

**Phases signées, lues par l'API (jamais stockées)** : un seul résolveur,
`resoudrePhasesEtatDesLieux` (`packages/core`), alimenté par
`resoudrePhasesSigneesEtatDesLieux` (backend : signatures bailleur non
archivées, déclaration papier active). Le DTO d'un état des lieux porte :

| Champ du DTO | Sens |
|---|---|
| `entreeSigneeParTous` | Entrée acquise : signée numériquement **ou** établie sur papier |
| `entreePapier` | `null`, ou `{ dateSignature, lieu, nomsSignataires }` pour une entrée établie sur papier (déclaration active de `etat_des_lieux_entree_papier`) |
| `sortieSigneeParTous` | Sortie signée (toujours numériquement) |

Deux familles d'usages, à ne jamais confondre :
- **A, le verrou** (`entreeSigneeParTous`) : champs d'entrée et photos
  d'entrée figés, phase des nouvelles photos, sortie autorisée, abandon
  refusé, figement des cartes desktop, badge « Entrée signée ».
- **B, les artefacts de la signature numérique**
  (`phaseSigneeNumeriquement`, `core` : pour l'entrée,
  `entreeSigneeParTous && entreePapier === null`) : bloc de signatures du
  document, PDF figé et sa relance, envoi au locataire, cartes Signatures
  et Documents PDF, bouton d'envoi mobile. Une entrée papier n'en a aucun :
  le document de sortie porte à la place une mention papier, et le mail de
  sortie joint le scan.

### etat_des_lieux_compteurs (1:1 avec etats_des_lieux)
Relevés (décret, art. 2, 1° f — "le cas échéant"). Colonne Internet
retirée du modèle réel par le propriétaire (aucun champ structuré
derrière). Pas de numéro de compteur pour l'eau, absent du modèle réel.
Champs `electricite_*`/`gaz_*`/`eau_*`, chacun doublé `_entree`/`_sortie` —
voir `packages/db/src/schema/etat-des-lieux-compteurs.ts` pour le détail
complet (numéro de compteur, relève HP/HC, ancien occupant pour
l'électricité ; numéro + relève pour le gaz ; relève froide/chaude pour
l'eau).

### etat_des_lieux_cles
Une ligne par type de clé, pas des colonnes répétées.
| Champ | Type | Description |
|---|---|---|
| type_cle | enum | `immeuble` \| `porte_entree` \| `boite_lettres` \| `cave` \| `badge_portail` \| `parking` \| `autre` (2 emplacements libres dans le modèle réel, distingués par une ligne chacun) |
| libelle_autre | text, nullable | Renseigné uniquement si `type_cle = "autre"` |
| nombre_entree, nombre_sortie | integer, nullable | |
| commentaire | text, nullable | Classé `commune` : figé dès la signature d'entrée |
| commentaire_sortie | text, nullable | Commentaire constaté à la sortie, 500 caractères maximum. Classé `sortie`, migration 0071 |
| ajoutee_apres_signature_entree | boolean, défaut `false` | Posée par l'application à l'insertion d'une ligne NEUVE alors que l'entrée est déjà signée — voir note ci-dessous |

**Écriture (`etat_des_lieux_cles`, `etat_des_lieux_equipements_divers`,
`etat_des_lieux_inventaire`) — upsert par id explicite, jamais un
remplacement en bloc.** Décision revue le 2026-08-06 après relecture
critique : un simple `DELETE` puis `INSERT` de la liste entière à chaque
soumission (approche initiale) suppose que le client renvoie toujours
l'état complet de la section — hypothèse jamais garantie côté serveur, et
fausse par construction dès que l'entrée et la sortie sont soumises à des
mois d'écart via deux écrans distincts. Une soumission de sortie qui ne
renverrait que les champs `*_sortie` aurait silencieusement effacé les
valeurs d'entrée. Corrigé par `EtatsDesLieuxService.upsertEtArchiverParId`
(clés, équipements divers — pas de clé naturelle stable côté client) et
`upsertEtArchiverParElementId` (inventaire — `element_id` sert déjà de
clé naturelle, contrainte d'unicité `(etat_des_lieux_id, element_id)`) :
une ligne avec `id` mais introuvable est rejetée (id périmé/étranger),
une ligne existante non mentionnée dans la soumission n'est **jamais**
modifiée, et la suppression n'est **jamais** implicite — seuls les ids
listés explicitement dans `idsASupprimer` (`elementsASupprimer` pour
l'inventaire) sont archivés (`archived_at`, jamais de `DELETE` sur une
table métier — CLAUDE.md). Les lectures (`findById`/`findByBailId`)
filtrent `archived_at IS NULL` par défaut, sauf paramètre `avecArchives`
(ajouté le 2026-08-06 pour que la vue de relecture desktop puisse
réafficher ces lignes via le composant `ArchiveToggle`/`ArchiveBadge`
partagé — sans lui, une ligne archivée devenait invisible pour de bon,
faute de tout moyen de la revoir). Vérifié par un test d'intégration réel
reproduisant exactement ce scénario (entrée préservée après une
soumission de sortie qui ne la mentionne pas) et un test dédié pour
`avecArchives`.

**Id d'une ligne neuve fourni par le téléphone (clés, équipements divers ;
2026-12-12, chantier hors connexion, option A de Jimmy).** Sans id, une
ligne est toujours insérée : rejouer un envoi dont la réponse s'est
perdue la doublait. Le mobile donne donc à chaque nouvelle ligne un UUID
v7 dès sa création, et `upsertEtArchiverParId` accepte comme ligne neuve
un id **v7 jamais vu dans toute la table** : la ligne est insérée sous cet
id, avec exactement les règles d'une ligne neuve (verrous de signature,
`ajoutee_apres_signature_entree`). Rejouer le même envoi met ensuite à
jour cette ligne, sans doublon. Restent refusés (404, comme avant) : un id
qui n'est pas un UUID v7, l'id d'une ligne d'un autre état des lieux,
l'id d'une ligne archivée (jamais ressuscitée par un rejeu). Deux lignes
neuves avec le même id dans un envoi : 400. Le desktop n'envoie toujours
un id que pour une ligne existante. Aucun changement de schéma.
Tests : `verrou-signature-etat-des-lieux.integration.spec.ts`, « identifiant
de ligne créé par le téléphone — rejeu sans doublon ».

**`ajoutee_apres_signature_entree`** (colonne ajoutée le 2026-10-26,
présente aussi sur `etat_des_lieux_equipements_divers` et
`etat_des_lieux_inventaire`) : une ligne qui existait déjà à la signature
d'entrée ne peut plus être archivée ensuite (verrou de signature), mais
une ligne ajoutée APRÈS cette signature (ex. une clé remise en cours de
bail) ne décrit rien qui ait été constaté à l'entrée — la retirer reste
donc autorisé tant que la sortie n'est pas signée. Distingué par ce
booléen, posé par l'application au moment de l'insertion (jamais déduit
après coup) : une tentative antérieure de comparer un horodatage
(`created_at` vs `signe_le`) ou l'id (UUID v7) de la ligne à celui de la
signature s'est révélée non fiable en test d'intégration — `now()`
Postgres renvoie l'heure de **début de transaction**, pas celle de
l'instruction (toutes les lignes insérées dans une même transaction de
test obtiennent la même valeur), et deux UUID v7 générés à quelques
dizaines de microsecondes d'écart peuvent tomber dans la même
milliseconde, rendant leur ordre lexicographique non significatif à ce
niveau de résolution.

### Pièces (etat_des_lieux_piece_entree / _sejour / _cuisine / _pieces_chambre / _pieces_salle_de_bain / _pieces_wc / _pieces_autre)
Chaque élément porte trois colonnes : `..._description` (texte libre,
colonne "Description / détails" à part entière du modèle réel, distincte
de la lettre), `..._etat_entree`, `..._etat_sortie` (M/P/B/TB). Socle
commun à toutes les pièces : mur, sol, **vitrage_volets** (uniforme sur
toutes les pièces y compris le séjour — l'incohérence du modèle initial,
"Vitrage" sans volets sur le séjour, a été corrigée par le propriétaire),
plafond, eclairage, prises (+ `prises_nombre`, integer, non doublé
entrée/sortie — un comptage physique, pas un état).

Spécifiques par pièce :
- `etat_des_lieux_piece_entree` (1:1, `etat_des_lieux_id` unique) : + porte, sonnette
- `etat_des_lieux_piece_sejour` (1:1) : socle seul
- `etat_des_lieux_piece_cuisine` (1:1) : + placards, evier, plaques_cuisson, hotte, + `electromenager_description` (texte libre, sans échelle d'état — ligne "Électroménager : ……" du modèle réel, distincte de l'inventaire meublé : un four/des plaques encastrés existent même en bail vide, décision assumée)
- `etat_des_lieux_pieces_chambre` (jusqu'à 3 lignes, `numero` 1-3, contrainte d'unicité `(etat_des_lieux_id, numero)`) : socle seul
- `etat_des_lieux_pieces_salle_de_bain` (jusqu'à 2 lignes, même contrainte) : + lavabo, baignoire
- `etat_des_lieux_pieces_wc` (jusqu'à 2 lignes, même contrainte) : + lavabo, wc (la cuvette elle-même, élément distinct du lavabo)
- `etat_des_lieux_pieces_autre` (jusqu'à 2 lignes, même contrainte + `libelle` texte libre) : socle seul — 2 emplacements libres, utilisés soit pour un dépassement (ex. "Chambre 4"), soit pour une pièce non standard

### etat_des_lieux_equipements_divers
Liste extensible, libellé saisi librement — pas de catalogue fixe
(décision du propriétaire). Section "ÉQUIPEMENTS DIVERS" du modèle réel,
placée **hors** du bloc `{#meublé}` : applicable à tout bail, vide ou
meublé. Échelle bon/dusage/mauvais (comme l'inventaire meublé), pas
M/P/B/TB.
| Champ | Type | Description |
|---|---|---|
| libelle | text | Saisi librement |
| nombre_entree, etat_entree, nombre_sortie, etat_sortie | nullable | |
| commentaire | text, nullable | Classé `commune` : figé dès la signature d'entrée |
| commentaire_sortie | text, nullable | Commentaire constaté à la sortie, 500 caractères maximum. Classé `sortie`, migration 0071 |
| ajoutee_apres_signature_entree | boolean, défaut `false` | Voir `etat_des_lieux_cles` ci-dessus |

### elements_inventaire_meuble (catalogue de référence)
88 postes fixes du modèle réel (section inventaire du bail meublé, bloc
`{#meublé}` : MEUBLES, ÉLECTRO-MÉNAGER, et les colonnes d'impression
"ÉQUIPEMENT 1"/"ÉQUIPEMENT 2" fusionnées dans `vaisselle_linge` — 21 + 17
+ 50), table seed — non modifiable en usage courant. Seedé par
`apps/backend/scripts/seed-inventaire-meuble.ts` (`pnpm seed:inventaire-meuble`),
idempotent (`onConflictDoUpdate` sur `code`).
| Champ | Type | Description |
|---|---|---|
| code | text, unique | |
| libelle | text | |
| categorie | enum | `meuble` \| `electromenager` \| `vaisselle_linge` — cette dernière regroupe les colonnes d'impression "ÉQUIPEMENT 1"/"ÉQUIPEMENT 2" du modèle réel, qui n'ont aucune signification métier (mise en page uniquement) |
| ordre_affichage | integer | Reproduit l'ordre du modèle réel plutôt qu'un tri alphabétique |

### etat_des_lieux_inventaire
Pertinent uniquement pour un bail meublé (`bail.type_bail = "meuble"`,
bloc `{#meublé}` du modèle Word) — règle applicative, aucune contrainte
de schéma ne l'impose. Contrainte d'unicité `(etat_des_lieux_id,
element_id)`. Échelle bon/dusage/mauvais, volontairement **non
harmonisée** avec l'échelle M/P/B/TB des pièces — décision assumée avec
le propriétaire (trop complexe à détailler pour du mobilier, la colonne
commentaires compense).
| Champ | Type | Description |
|---|---|---|
| element_id | uuid | FK vers `elements_inventaire_meuble` |
| nombre_entree, etat_entree, nombre_sortie, etat_sortie | nullable | |
| commentaire | text, nullable | Classé `commune` : figé dès la signature d'entrée |
| commentaire_sortie | text, nullable | Commentaire constaté à la sortie, 500 caractères maximum. Classé `sortie`, migration 0071 |
| ajoutee_apres_signature_entree | boolean, défaut `false` | Voir `etat_des_lieux_cles` ci-dessus |

### etat_des_lieux_signature
Signature tactile du bailleur et de chaque locataire, en deux temps
(décret n° 2016-382, art. 3, 2°) : la signature d'entrée fige la partie
entrée, la signature de sortie fige le tout. Table dédiée plutôt qu'une
simple catégorie de `documents` — décision actée après audit (2026-10-24) :
permet d'interroger directement "la phase X est-elle signée par tout le
monde ?" (jointure avec les `bail_locataires` actifs au moment de la
signature), ce qu'une catégorie polymorphe rendrait pénible. L'image
elle-même reste stockée comme les photos — une ligne `documents`
(`categorie = 'signature'`, voir ci-dessus), chiffrée via
`DocumentStorageService`, référencée ici par `document_id`.
| Champ | Type | Description |
|---|---|---|
| etat_des_lieux_id | uuid, FK `etats_des_lieux` | |
| phase | enum | `entree` \| `sortie` (`etat_des_lieux_phase`, même enum que `documents.etat_des_lieux_phase` ci-dessus) |
| role | enum | `bailleur` \| `locataire` (`etat_des_lieux_signature_role`) — un seul signataire côté bailleur par phase (SCI représentée par son gérant, ou propriétaire personne physique), un signataire par `bail_locataires` actif côté locataire (colocation) |
| locataire_id | uuid, FK `locataires`, nullable | `NULL` si `role = 'bailleur'`, requis sinon — contrainte `etat_des_lieux_signature_locataire_coherent` |
| nom_affiche | text | Saisi au moment de signer, **jamais relu dynamiquement** depuis `scis.nom_gerant`/`bien.nom_proprietaire` ou la fiche locataire après signature — permet le cas du mandataire côté bailleur (nom différent du gérant déclaré) ; le nom imprimé sur le document reste celui effectivement présenté à la signature même si la fiche change ensuite |
| document_id | uuid, FK `documents` | Image de la signature (`categorie = 'signature'`) |
| lu_et_approuve | boolean | Trace la case "Lu et approuvé" cochée avant signature — jamais du texte libre imprimé au document. Doit être à `true` avant que la ligne existe, imposé applicativement (pas de contrainte CHECK : la colonne porte la preuve de la donnée écrite, indépendamment de la logique applicative du jour) |
| signe_le | timestamp with time zone | Horodatage de la signature — distinct de `created_at` par principe (même ligne créée et signée au même instant en pratique aujourd'hui, mais la colonne a un sens métier propre) |

**Unicité** : au plus une signature bailleur par phase
(`etat_des_lieux_signature_bailleur_phase_unique`, index partiel sur
`role = 'bailleur' AND archived_at IS NULL`) ; au plus une signature par
locataire et par phase (`etat_des_lieux_signature_locataire_phase_unique`,
même principe sur `role = 'locataire'`). Partiel sur `archived_at` par
cohérence avec le reste du schéma (CLAUDE.md, jamais de `DELETE`), mais
aucun flux applicatif ne doit jamais archiver une signature posée — une
signature est définitive, pas corrigible après coup.

**Signataires locataires résolus en direct, jamais stockés à part** :
tous les `bail_locataires` actifs (`archived_at IS NULL`) au moment de la
signature de la phase concernée, même filtre que
`BailDocumentDocxService`/`QuittanceDocumentDocxService`. Un colocataire
dont la ligne `bail_locataires` est archivée avant la sortie ne signe plus
la sortie (plus partie au bail). **Limite connue, assumée** : un
colocataire ajouté après la signature d'entrée mais avant la sortie n'aura
jamais signé l'entrée — aucun garde-fou bloquant prévu, rien dans le
schéma actuel (un seul état des lieux par bail, une seule signature
d'entrée) ne permet de documenter une signature d'entrée rétroactive
proprement.

**Taille maximale d'une image de signature : 512 Ko (524 288 octets)**,
appliquée côté serveur à l'upload — bien plus restrictif que la limite
générique de `/documents` (`TAILLE_MAX_OCTETS`, 20 Mo, pensée pour des
photos/scans) : un PNG de signature tactile (`signature_pad`, trait fin
sur fond uni) pèse normalement quelques dizaines de Ko.

**PowerSync** : table **non publiée, non synchronisée** pour l'instant —
décision explicite (voir `docs/backlog.md`, section "PowerSync — suite",
liste "à traiter avec (a)"), pas un oubli.

### etat_des_lieux_envoi
Preuve de remise de l'état des lieux par mail (décret n° 2016-382, art. 3,
3°), étape 5, migration 0070. Une ligne par tentative et par destinataire.
Les valeurs sont copiées au moment de l'envoi, jamais relues : la preuve reste
juste si la fiche locataire change ensuite.
| Champ | Type | Description |
|---|---|---|
| etat_des_lieux_id | uuid, FK `etats_des_lieux` | |
| phase | enum | `entree` \| `sortie` (`etat_des_lieux_phase`) |
| locataire_id | uuid, FK `locataires` | Destinataire, signataire de la phase |
| document_id | uuid, FK `documents` | PDF figé exact de la phase |
| pdf_sha256 | text | Empreinte du PDF envoyé, pour prouver quel contenu est parti |
| scan_document_id | uuid, FK `documents`, nullable | Sortie après une entrée papier (migration 0076) : le scan de l'entrée joint au même mail. `NULL` pour tout autre envoi |
| scan_sha256 | text, nullable | Empreinte des octets exacts du scan joint. Renseigné si et seulement si `scan_document_id` l'est (CHECK `etat_des_lieux_envoi_scan_coherent`) |
| demande_id | uuid | Une par confirmation à l'écran. La rejouer renvoie le résultat existant plutôt qu'un second mail (double clic, réponse réseau perdue) |
| nom_destinataire | text | Copie au moment de l'envoi |
| adresse_utilisee | text | **Donnée personnelle**, copie de l'adresse utilisée. Voir "Conservation" ci-dessous |
| adresse_expediteur | text, nullable | Boîte dédiée, connue une fois ses identifiants lus |
| objet | text | Objet du mail |
| statut | enum | `en_cours` \| `envoye` \| `echec` \| `indetermine` (`etat_des_lieux_envoi_statut`). `en_cours` est écrit avant l'appel SMTP, `indetermine` marque une ligne `en_cours` abandonnée : le mail a pu partir ou non. **`envoye` signifie accepté par le serveur SMTP, pas reçu par le destinataire** |
| tente_le | timestamp with time zone | Début de la tentative |
| envoye_le | timestamp with time zone, nullable | Renseigné si et seulement si `statut = 'envoye'` (contrainte `etat_des_lieux_envoi_envoye_coherent`) |
| smtp_message_id | text, nullable | `Message-ID` renvoyé par le serveur |
| smtp_reponse | text, nullable | Réponse brute du serveur à l'acceptation |
| code_erreur | text, nullable | Requis si `statut = 'echec'` (contrainte `etat_des_lieux_envoi_echec_coherent`) |
| message_erreur | text, nullable | Message français affiché, jamais le texte du serveur |
| message_communication_id | uuid, FK `message_communication`, nullable | `NULL` si le mail est parti sans pouvoir être journalisé dans la messagerie |
| organisation_id | uuid, FK `organisations` | |

**Unicité** : `(demande_id, locataire_id)`, et au plus une ligne `en_cours`
par `(etat_des_lieux_id, phase, locataire_id)`, tous appareils confondus. Un
renvoi volontaire crée une nouvelle ligne.

**Jamais de suppression** : `archived_at` n'est pas utilisé. Les triggers
`etat_des_lieux_envoi_sans_suppression` et `etat_des_lieux_envoi_sans_vidage`
refusent `DELETE` et `TRUNCATE` dans la base elle-même (`23001`), quel que
soit le code appelant. Ils sont posés à la main dans la migration, drizzle-kit
ne les voit pas. Les clés étrangères empêchent aussi de supprimer un locataire,
un document ou un état des lieux référencé.

**Conservation (RGPD)** : `adresse_utilisee` et `nom_destinataire` conservent
des données personnelles, y compris après le départ du locataire. Durée de
conservation et anonymisation restent à décider au chantier RGPD (voir
docs/backlog.md) ; `UPDATE` reste permis pour cela.

**Envoi** (`EtatDesLieuxEnvoiService`, toujours sur action explicite) :
`POST /etats-des-lieux/:id/envois/:phase`, avec `GET .../envois` (historique)
et `GET .../envois/:phase/destinataires` (écran de confirmation). Contrôle
d'organisation fail-closed sur les trois routes. Refus avant tout mail, pour
tous les destinataires, si la phase n'est pas signée, si le PDF figé manque ou
dépasse 18 Mo, si un destinataire n'a pas signé cette phase, si une adresse est
invalide (une seule adresse, ni virgule ni point-virgule) ou diffère de la
fiche. Rejouer un `demande_id` renvoie les résultats existants sans aucun
mail. Une panne d'envoi est tracée en `echec` et n'empêche pas d'essayer les
autres destinataires. Écrans : `RemiseEtatDesLieuxPanel` (mobile, avec saisie
ou modification confirmée de l'adresse dans la fiche) et
`EnvoiEtatDesLieuxPanel` avec `HistoriqueEnvoisEtatDesLieux` (desktop), sur les
règles communes de `packages/core` (`remise-etat-des-lieux.ts`). Texte du mail : `construireMailRemiseEtatDesLieux`
(`packages/core`).

**Après une entrée papier** (2026-11-06) : l'envoi de l'entrée est refusé
(409, aucun document d'entrée n'existe), et le mail de sortie joint, après le
PDF de sortie, le scan de l'entrée papier active
(`etat-des-lieux-entree-papier-scan.pdf`), avec une phrase qui l'annonce. Le
plafond de 18 Mo porte sur l'ensemble des pièces jointes. La ligne
d'`etat_des_lieux_envoi` trace le PDF de sortie (`document_id`,
`pdf_sha256`) et le scan joint (`scan_document_id`, `scan_sha256`, calculé
sur les octets exacts de la pièce jointe) ; les deux pièces sont aussi
copiées dans la messagerie (`piece_jointe_message`).

**Envois abandonnés** : une ligne `en_cours` de plus de 10 minutes passe à
`indetermine`, à chaque lecture ou envoi de cet état des lieux, et par un job
toutes les 10 minutes pour toutes les organisations, soit entre 10 et 20
minutes après la tentative. Elle libère alors l'index `en_cours`, donc un
nouvel envoi. Le mail a pu partir ou non.

**PowerSync** : table **hors publication et hors Sync Streams**, décision
explicite. Lecture REST uniquement via `apps/backend`.

### etat_des_lieux_entree_papier
Entrée d'état des lieux établie et signée **sur papier** (2026-11-06,
migration 0075), à la place de la signature numérique d'entrée. La sortie se
signe ensuite numériquement, comme d'habitude.
| Champ | Type | Description |
|---|---|---|
| etat_des_lieux_id | uuid, FK `etats_des_lieux` | |
| date_signature | date | Date portée sur le papier, jamais dans le futur (date du jour à Paris) |
| lieu | text | Lieu porté sur le papier, non blanc (CHECK `etat_des_lieux_entree_papier_lieu_non_vide`) |
| document_id | uuid, FK `documents` | Partagé par plusieurs lignes quand une correction reprend le scan précédent. Scan PDF (`documents.categorie = 'etat_des_lieux_entree_papier'`, `etat_des_lieux_phase = 'entree'`) |
| signataires | jsonb | `[{ role, locataireId, nomAffiche }]` : le bailleur (`locataireId` null, nom saisi) puis les locataires cochés, actifs sur le bail, noms copiés à la déclaration. Au moins deux entrées (CHECK `etat_des_lieux_entree_papier_signataires_coherent`) |
| declaree_le | timestamptz | |
| declaree_par | uuid, FK `utilisateurs` | Auteur de la déclaration |
| archived_at | timestamptz, nullable | Posé quand une correction remplace la ligne |

**Déclaration** (`POST /etats-des-lieux/:id/entree-papier`, multipart : champs
`dateSignature`, `lieu`, `bailleurNom`, `locataireIds` et fichier `scan`) :
`EtatDesLieuxEntreePapierService`. Contrôle d'organisation fail-closed. Refus,
sans rien écrire : scan absent à la première déclaration, scan vide, qui n'est pas un PDF (en-tête `%PDF-` lu
sur le contenu) ou de plus de 10 Mo ; date invalide ou future ; lieu ou nom du
bailleur blancs ; aucun locataire coché, ou un locataire qui n'est pas partie
active au bail ; bail sans locataire actif ; photo d'entrée non archivée
(phase `entree` ou sans phase, message listant les pièces) ; brouillon
abandonné ; entrée signée numériquement ; sortie signée. Un écart de plus d'un
mois avec le début du bail renvoie un avertissement non bloquant
(`avertissement` dans la réponse). Une seule transaction, sous le verrou
`FOR UPDATE` de l'en-tête (le même que la signature et l'abandon) : document
du scan, ligne papier, `date_entree` et `lieu_entree`.

**Correction** : la même route, tant que la sortie n'est pas signée. La ligne
active est archivée, une nouvelle est écrite. Le scan y est facultatif : sans
nouveau scan, la nouvelle ligne reprend le même `document_id` (rien n'est
dupliqué) ; avec un nouveau scan, l'ancien reste stocké et référencé par la
ligne archivée, jamais effacé.
`GET /etats-des-lieux/:id/entree-papier` renvoie l'historique complet, le plus
récent en premier.

**Effets** : le résolveur des phases (`resoudrePhasesEtatDesLieux`, core)
renseigne `entreePapier` ; `entreeSigneeParTous` vaut vrai (verrou des champs
et des photos d'entrée, phase des nouvelles photos, signature de sortie
permise). `phaseSigneeNumeriquement(…, "entree")` reste faux : pas de bloc de
signatures, de PDF figé ni d'envoi d'entrée. `signerEntree` refuse (409).

**Garanties portées par la base** (triggers posés à la main dans la
migration) : aucun `DELETE` ni `TRUNCATE` (`23001`) ; une ligne ne change
jamais, sauf pour être archivée une seule fois (`23001`) ; aucune déclaration
si une signature d'entrée ou de sortie non archivée existe, et aucune
signature d'entrée si une déclaration active existe (`23P01`, trigger
`etat_des_lieux_signature_entree_sans_papier` sur `etat_des_lieux_signature`).
Index unique partiel : une seule déclaration active par état des lieux.

**PowerSync** : table hors publication et hors Sync Streams. La valeur
`etat_des_lieux_entree_papier` de `documents.categorie` est une catégorie
réservée (ni upload générique, ni modification, ni archivage).

**Accès mobile** : page web légère, API REST directe sur `apps/backend`,
pas de SDK PowerSync web — voir `docs/app-spec.md`, section 3, pour le
raisonnement complet. Chaque pièce se soumet indépendamment à la
validation, jamais un envoi global en fin de visite : en cas d'échec
réseau, blocage explicite avec message clair et bouton "Réessayer",
aucune colonne de statut de synchronisation nécessaire sur les tables
ci-dessus.

---

## Tables prévues mais non modélisées en détail (post-MVP)

Points d'ancrage déjà identifiés pour ne pas casser le schéma existant :
- `charges_annuelles` (liée à `baux` et `appartements`)
- `travaux` (liée à `appartements`)

`revisions_loyer` a été retiré de cette liste le 2026-08-30 : implémenté
sous le nom `revision_loyer` (singulier, cohérent avec les autres tables du
schéma) — voir section "Révision de loyer" ci-dessus.

## Modules à venir

Feuille de route et ordre de priorité des modules post-MVP (Tâches,
Charges et fiscalité, Messagerie interne, Suivi sinistre et assurance,
Carnet de contacts, Modèles de courriers/lettres) : voir `docs/backlog.md`,
section "Modules futurs — feuille de route" — pas dupliquée ici, ce
document reste focalisé sur le schéma existant, pas sur la planification.
