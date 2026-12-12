import { sql } from "drizzle-orm";
import { boolean, check, date, integer, pgEnum, pgTable, text, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { auditColumns } from "./columns.helpers";
import { etatDesLieuxPhaseEnum } from "./etats-des-lieux";

export const documentEntiteTypeEnum = pgEnum("document_entite_type", [
  "sci",
  "immeuble",
  "appartement",
  "locataire",
  "bail",
  // Photos prises pendant la saisie numérique de l'état des lieux
  // (module État des lieux, 2026-08-03) — réutilise le lien polymorphe
  // existant plutôt qu'un nouveau mécanisme de stockage.
  "etat_des_lieux",
  // Checklist documentaire (2026-08-24, docs/backlog.md) : aucun moyen
  // d'attacher un document à un garant n'existait jusqu'ici. Rejoint le
  // même mécanisme que locataire/bail plutôt qu'un système dédié — un
  // garant peut légitimement avoir plus qu'une pièce d'identité un jour
  // (RIB, attestation Visale...).
  "garant",
  // Migration bien (2026-08-26, docs/backlog.md) : sans cette valeur, aucun
  // document ne peut se rattacher à un bien non-immeuble (maison, parking,
  // bureau, local_commercial) dès sa création — 'immeuble' reste utilisé
  // tel quel pour les documents déjà rattachés à une ligne immeubles
  // existante (table conservée, voir bien.ts), 'bien' est le SEUL chemin
  // possible pour les nouveaux biens créés via BienService.
  "bien",
  // Module Charges et fiscalité, Étape 1 (2026-09-06, docs/backlog.md) :
  // permet de rattacher un document à une dépense, même mécanisme
  // polymorphe que les 3 précédents. Aucun flux d'upload de document pour
  // une dépense n'existe encore à ce jour (Étape 1 = create/findAll de
  // depense uniquement) — cette valeur seule ne suffirait pas à insérer une
  // ligne `documents` avec categorie appropriée (voir documentCategorieEnum
  // ci-dessous, aucune valeur ajoutée pour ce cas tant qu'aucun flux réel
  // n'en a besoin).
  "depense",
  // Module Calendrier/Candidats (2026-09-15) : pièces jointes d'un
  // candidat locataire (pièce d'identité, justificatifs de revenu...),
  // même mécanisme polymorphe que les précédents.
  "candidat",
  // Module Suivi sinistre et assurance (2026-09-16) : photos, rapport
  // d'expertise, courriers assureur — même mécanisme polymorphe.
  "sinistre"
]);

export const documentCategorieEnum = pgEnum("document_categorie", [
  "bail",
  "assurance",
  "etat_des_lieux",
  // "diagnostic" reste le seau générique pour tout diagnostic non encore
  // distingué (ex. amiante — hors périmètre à ce jour, docs/backlog.md,
  // section "Édition d'un bail"). dpe/elec_gaz/crep_plomb/erp existent en
  // valeurs dédiées uniquement pour permettre à BailDocumentDocxService de
  // détecter leur présence en pièce annexée (section PIECES ANNEXEES) —
  // aucun résultat structuré n'est stocké ici (voir la table `diagnostics`,
  // 1:1 avec documents, pour ça — encore non reliée à aucun module/UI à ce
  // jour, docs/backlog.md).
  "diagnostic",
  "dpe",
  "elec_gaz",
  "crep_plomb",
  "erp",
  "piece_identite",
  "rib",
  "caf",
  "quittance",
  "courrier",
  "photo",
  // Checklist documentaire du candidat locataire (module Calendrier/
  // Candidats, extension 2026-09-15) : pièces attendues pour le candidat
  // ET pour son garant (voir documentCandidatRoleEnum ci-dessous) —
  // fiche_de_paie peut apparaître plusieurs fois pour la même entité
  // (3 attendues), aucune contrainte d'unicité ne l'empêche.
  "fiche_de_paie",
  "contrat_travail",
  "avis_imposition",
  // Image de signature tactile de l'état des lieux (chantier signatures,
  // voir etat-des-lieux-signature.ts) — toujours entiteType='etat_des_lieux',
  // référencée par etat_des_lieux_signature.document_id, jamais affichée
  // en dehors de ce mécanisme (pas de carte "Documents" dédiée côté desktop
  // pour cette catégorie).
  "signature",
  // Chantier PDF de l'état des lieux (étape 4, 2026-10-27) : le .docx FIGÉ
  // généré juste après le commit de signerEntree/signerSortie (jamais
  // régénéré depuis l'état courant par la suite) et le PDF converti à
  // partir de ce .docx figé — toujours entiteType='etat_des_lieux',
  // etat_des_lieux_phase renseignée, jamais affichés en dehors de ce
  // mécanisme (pas de carte "Documents" dédiée). Au plus une ligne par
  // (entite_id, categorie, etat_des_lieux_phase) — voir l'index unique
  // partiel ci-dessous.
  "etat_des_lieux_docx",
  "etat_des_lieux_pdf",
  // Scan PDF d'une entrée d'état des lieux établie et signée sur papier
  // (2026-11-06) — toujours entiteType='etat_des_lieux',
  // etat_des_lieux_phase='entree', référencé par
  // etat_des_lieux_entree_papier.document_id. Catégorie réservée : jamais
  // créé, modifié ni archivé par les routes génériques, jamais effacé
  // (une correction de la déclaration garde l'ancien scan).
  "etat_des_lieux_entree_papier",
  // Chantier garants (2026-11-08, migration 0078), pièces du garant
  // (entite_type='garant') déposées par la route générique : PDF du
  // contrat de cautionnement Visale, et scan de l'acte de cautionnement
  // signé (mention manuscrite de la caution personne physique).
  "contrat_cautionnement_visale",
  "acte_cautionnement_signe"
]);

// 'valide'/'expire' sont calculés à la lecture (packages/core,
// calculerStatutDocument) tant que le job du Module 6 n'existe pas — voir
// docs/data-dictionary.md, section documents. 'archive' est la seule valeur
// réellement écrite par ce module (archiver()).
export const documentStatutEnum = pgEnum("document_statut", ["valide", "expire", "archive"]);

// Sous-classification de la pièce concernée, valable uniquement quand
// entiteType = 'etat_des_lieux' (photos prises depuis le parcours mobile
// pas-à-pas, un bouton "+ Photo" par pièce) — voir docs/error-log.md,
// [2026-08-07] Photos état des lieux non rattachées aux pièces. Les 7
// valeurs correspondent exactement aux étapes "piece-*" du parcours
// mobile (apps/mobile-web/src/etat-des-lieux/stepper-config.ts), sans le
// préfixe "piece-".
export const documentEtatDesLieuxPieceTypeEnum = pgEnum("document_etat_des_lieux_piece_type", [
  "entree",
  "sejour",
  "cuisine",
  "chambre",
  "salle_de_bain",
  "wc",
  "autre"
]);

// Distingue un document du candidat lui-même de celui de son garant,
// valable uniquement quand entiteType = 'candidat' — le garant d'un
// candidat n'est pas une entité `garant` réelle (juste garant_nom/
// garant_revenu_mensuel_net en texte sur `candidat`), donc entiteType/
// entiteId seuls ne suffisent pas à savoir à qui appartient le document
// (extension checklist candidat, 2026-09-15).
export const documentCandidatRoleEnum = pgEnum("document_candidat_role", ["candidat", "garant"]);

export const documents = pgTable(
  "documents",
  {
    ...auditColumns,
    // Lien polymorphe : pas de contrainte de clé étrangère possible (5 tables
    // cibles), la cohérence entiteType/entiteId est vérifiée applicativement
    // (DocumentsService) à la création.
    entiteType: documentEntiteTypeEnum("entite_type").notNull(),
    entiteId: uuid("entite_id").notNull(),
    categorie: documentCategorieEnum("categorie").notNull(),
    statut: documentStatutEnum("statut").notNull().default("valide"),
    dateExpiration: date("date_expiration"),
    nomFichier: text("nom_fichier").notNull(),
    mimeType: text("mime_type").notNull(),
    tailleOctets: integer("taille_octets").notNull(),
    // Clé/chemin du blob chiffré sur disque (repli local temporaire, voir
    // docs/data-dictionary.md) — jamais exposé au frontend.
    cheminStockage: text("chemin_stockage").notNull(),
    // Nullables : identifient la pièce précise pour une photo d'état des
    // lieux (numero seulement pour chambre/salle_de_bain/wc/autre, null pour
    // entrée/séjour/cuisine à instance unique) — jamais renseignés pour les
    // 5 autres entiteType.
    etatDesLieuxPieceType: documentEtatDesLieuxPieceTypeEnum("etat_des_lieux_piece_type"),
    etatDesLieuxPieceNumero: integer("etat_des_lieux_piece_numero"),
    // Chantier signatures (2026-10-24) : distingue une photo prise pendant
    // la visite d'entrée de celle prise à la sortie — nécessaire pour que le
    // verrou posé par la signature d'entrée (EtatsDesLieuxService) puisse
    // bloquer l'ajout/la suppression des photos de la partie entrée sans
    // bloquer celles de la sortie, alors qu'aucune des deux n'était
    // distinguée avant ce chantier (toutes les photos d'une pièce étaient
    // mélangées dans la même balise {#photos}, quelle que soit leur phase
    // de prise — voir EtatDesLieuxDocumentDocxService.idsPhotos). Posée
    // automatiquement à l'upload selon la phase en cours (jamais transmise
    // par le client) ; nullable pour les lignes historiques déjà en base
    // (aucune migration de données rétroactive) et pour les 10 autres
    // entiteType, où elle n'a pas de sens. Également renseignée pour le
    // .docx figé et le PDF (categorie='etat_des_lieux_docx'/'etat_des_lieux_pdf',
    // chantier PDF étape 4, 2026-10-27) — voir l'index unique partiel
    // ci-dessous.
    etatDesLieuxPhase: etatDesLieuxPhaseEnum("etat_des_lieux_phase"),
    // Nullable, exigé uniquement quand entiteType = 'candidat' (vérifié
    // applicativement, voir DocumentsService.verifierPieceValideSelonEntiteType) —
    // jamais renseigné pour les 6 autres entiteType.
    candidatRole: documentCandidatRoleEnum("candidat_role"),
    // Versioning (docs/backlog.md, dette technique) : auto-référence vers la
    // ligne que ce document remplace. La version courante d'une chaîne est
    // celle qu'aucune autre ligne ne référence ici. DocumentsService
    // .remplacerDocument() archive automatiquement l'ancienne version dans
    // la même transaction que la création de la nouvelle — jamais de
    // suppression physique (CLAUDE.md), jamais deux versions 'valide'
    // simultanées dans une même chaîne.
    documentPrecedentId: uuid("document_precedent_id").references((): AnyPgColumn => documents.id),
    // Chantier PDF étape 4 (2026-10-27) : posé par l'application (jamais
    // dérivé de `categorie` dans l'index ci-dessous) — `true` uniquement
    // pour categorie='etat_des_lieux_docx'/'etat_des_lieux_pdf'. Nécessaire
    // parce que Postgres interdit toute comparaison typée (même ::text)
    // sur une valeur d'enum ajoutée dans la même migration qui l'a créée
    // ("unsafe use of new value"/"functions in index predicate must be
    // marked IMMUTABLE", constaté en lançant la suite d'intégration) — un
    // prédicat d'index partiel ne peut donc pas comparer directement
    // `categorie` à ces 2 valeurs tout juste ajoutées. Un booléen simple
    // n'a pas ce problème.
    estEtatDesLieuxFige: boolean("est_etat_des_lieux_fige").notNull().default(false),
    // Brouillon local du téléphone (décision 12, 2026-12-12) : UUID v7 créé
    // par le téléphone au moment de la prise de photo. Un envoi rejoué
    // (réponse perdue, file d'envoi) avec le même identifiant pour la même
    // entité rend le document déjà créé, jamais un doublon. Null pour tout
    // document envoyé sans (desktop, lignes antérieures).
    identifiantClient: uuid("identifiant_client")
  },
  (table) => [
    // Chantier PDF étape 4 (2026-10-27) : au plus UNE ligne par (état des
    // lieux, phase) pour le .docx figé et pour le PDF — la génération
    // immédiate (après signature), la relance (job + lecture GET) et le
    // bouton manuel peuvent courir en concurrence ; c'est cet index qui
    // tranche (violation = conflit = no-op applicatif), jamais un SELECT
    // préalable (fenêtre de course sinon). Partiel : ne contraint que ces
    // deux catégories, aucun effet sur les 15 autres valeurs de
    // document_categorie. Prédicat sur le booléen est_etat_des_lieux_fige
    // (voir sa définition ci-dessus), jamais sur categorie directement —
    // voir son commentaire pour la contrainte Postgres qui impose ce
    // détour.
    uniqueIndex("documents_etat_des_lieux_fige_unique")
      .on(table.entiteId, table.categorie, table.etatDesLieuxPhase)
      .where(sql`${table.estEtatDesLieuxFige}`),
    // Décision 12 : un identifiant client au plus une fois par entité. C'est
    // cet index qui tranche deux envois simultanés du même identifiant
    // (insert ... on conflict do nothing), jamais un SELECT préalable seul.
    uniqueIndex("documents_identifiant_client_unique")
      .on(table.entiteType, table.entiteId, table.identifiantClient)
      .where(sql`${table.identifiantClient} IS NOT NULL`),
    // Garantit par la base, pas seulement par applicatif, que le booléen
    // ci-dessus reste cohérent avec categorie — sans cette CHECK, un bug
    // futur pourrait poser est_etat_des_lieux_fige=true sur une catégorie
    // quelconque (contournant l'index unique partiel pour n'importe quelle
    // catégorie) ou l'inverse (deux docx figés pour la même phase passant
    // sous le radar de l'index parce que le booléen n'a pas été posé).
    // Comparaison en texte (categorie::text), jamais une comparaison typée
    // sur l'enum : seule forme qui passe dans la même transaction que les
    // deux ALTER TYPE ADD VALUE ci-dessus (une CHECK n'exige pas
    // IMMUTABLE, contrairement à un prédicat d'index — vérifié par la
    // suite d'intégration, migrations rejouées de zéro).
    check(
      "documents_est_etat_des_lieux_fige_coherent",
      sql`${table.estEtatDesLieuxFige} = (${table.categorie}::text IN ('etat_des_lieux_docx', 'etat_des_lieux_pdf'))`
    )
  ]
);
