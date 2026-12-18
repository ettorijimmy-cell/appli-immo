import { createDbClient, DEFAULT_DEV_DATABASE_URL } from "db";
import { afterAll, describe, expect, it } from "vitest";

// Lot 1b, migration 0087 (décisions 44 et 45 du 2026-12-18) : 23 contraintes
// CHECK des montants, lignes ACTIVES seulement. Pour chaque règle : une ligne
// active hors bornes est refusée par la base, la même ligne archivée est
// acceptée, la valeur limite permise est acceptée.
//
// Lignes minimales écrites dans une transaction annulée à la fin, clés
// étrangères suspendues pour elle seule (session_replication_role = replica :
// les CHECK restent vérifiées). Serveur jetable seulement (droits de
// superutilisateur), jamais la base de dev.
//
// Le message affiché à l'écran reste celui de l'application : les contrôles
// de saisie (MontantSaisi) refusent avant la base, voir les e2e encaissement
// (0 et négatif refusés avec le message de l'API) et plafond-depot. La
// répartition entre lots (dépense source remise à 0,00 €) reste couverte par
// depenses.integration.spec.ts, qui tourne sur la base migrée.
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";

// Colonnes obligatoires de chaque table, valeurs neutres (autres CHECK
// respectées : bien de SCI sans nom de propriétaire, dépense rattachée à une
// SCI, révision avec un motif).
const LIGNE_MINIMALE: Record<string, Record<string, string>> = {
  versements: { paiement_id: "gen_random_uuid()", montant: "10", date_versement: "'2025-01-05'", mode: "'virement'" },
  paiements: { bail_id: "gen_random_uuid()", type: "'loyer'", montant: "10", date_echeance: "'2025-01-01'" },
  remboursements: {
    bail_id: "gen_random_uuid()",
    type: "'depot_garantie'",
    montant_origine: "10",
    montant_rembourse: "5",
    date_remboursement: "'2025-01-05'",
    mode: "'virement'"
  },
  // Bail actif : un brouillon est exempté de la règle du loyer (voir le
  // dernier test).
  baux: { appartement_id: "gen_random_uuid()", type_bail: "'vide'", date_debut: "'2025-01-01'", statut: "'actif'" },
  depense: {
    categorie: "'autre'",
    montant: "10",
    date_depense: "'2025-01-05'",
    libelle: "'essai'",
    sci_id: "gen_random_uuid()",
    organisation_id: "gen_random_uuid()"
  },
  appartements: { numero: "'1'", bien_id: "gen_random_uuid()" },
  bien: {
    type: "'maison'",
    proprietaire_type: "'sci'",
    sci_id: "gen_random_uuid()",
    organisation_id: "gen_random_uuid()",
    adresse: "'1 rue'",
    code_postal: "'69001'",
    ville: "'Lyon'"
  },
  bien_immeuble_detail: { bien_id: "gen_random_uuid()" },
  sinistre: { type: "'autre'", date_declaration: "'2025-01-05'", organisation_id: "gen_random_uuid()" },
  candidat: { nom: "'Essai'", organisation_id: "gen_random_uuid()" },
  annexe1_saisie_manuelle: { bien_id: "gen_random_uuid()", annee: "2025", organisation_id: "gen_random_uuid()" },
  revision_loyer: {
    bail_id: "gen_random_uuid()",
    date_effet: "'2025-07-01'",
    loyer_avant: "650",
    loyer_apres: "660",
    motif: "'essai'",
    organisation_id: "gen_random_uuid()"
  }
};

// [table, colonne, contrainte, borne] : « positif » = > 0, « non_negatif » = >= 0.
const REGLES: Array<[string, string, string, "positif" | "non_negatif"]> = [
  ["versements", "montant", "versements_montant_positif", "positif"],
  ["paiements", "montant", "paiements_montant_positif", "positif"],
  ["remboursements", "montant_origine", "remboursements_montant_origine_positif", "positif"],
  ["remboursements", "montant_rembourse", "remboursements_montant_rembourse_non_negatif", "non_negatif"],
  ["baux", "loyer_mensuel", "baux_loyer_mensuel_positif", "positif"],
  ["baux", "provisions_charges", "baux_provisions_charges_non_negatif", "non_negatif"],
  ["baux", "depot_garantie", "baux_depot_garantie_non_negatif", "non_negatif"],
  ["baux", "honoraires_bailleur", "baux_honoraires_bailleur_non_negatif", "non_negatif"],
  ["baux", "honoraires_locataire", "baux_honoraires_locataire_non_negatif", "non_negatif"],
  ["depense", "montant", "depense_montant_non_negatif", "non_negatif"],
  ["appartements", "loyer_reference", "appartements_loyer_reference_non_negatif", "non_negatif"],
  ["appartements", "depenses_energie_min", "appartements_depenses_energie_min_non_negatif", "non_negatif"],
  ["appartements", "depenses_energie_max", "appartements_depenses_energie_max_non_negatif", "non_negatif"],
  ["bien", "valeur_acquisition", "bien_valeur_acquisition_non_negatif", "non_negatif"],
  ["bien_immeuble_detail", "charges_copro_annuelles", "bien_immeuble_detail_charges_copro_annuelles_non_negatif", "non_negatif"],
  ["sinistre", "montant_reclame", "sinistre_montant_reclame_non_negatif", "non_negatif"],
  ["sinistre", "montant_indemnise", "sinistre_montant_indemnise_non_negatif", "non_negatif"],
  ["sinistre", "franchise", "sinistre_franchise_non_negatif", "non_negatif"],
  ["candidat", "revenu_mensuel_net", "candidat_revenu_mensuel_net_non_negatif", "non_negatif"],
  ["candidat", "loyer_vise", "candidat_loyer_vise_non_negatif", "non_negatif"],
  ["candidat", "garant_revenu_mensuel_net", "candidat_garant_revenu_mensuel_net_non_negatif", "non_negatif"],
  // Une règle pour les 11 lignes de l'annexe 1 : essayée sur la ligne 10.
  ["annexe1_saisie_manuelle", "ligne_10", "annexe1_saisie_manuelle_lignes_non_negatives", "non_negatif"],
  ["revision_loyer", "loyer_apres", "revision_loyer_loyer_apres_positif", "positif"]
];

class Annulation extends Error {}

describe.skipIf(!SERVEUR_JETABLE)("Contraintes CHECK des montants (0087), lignes actives seulement", () => {
  const sql = createDbClient(URL_SERVEUR.toString(), { max: 1 }).$client;

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("23 règles, toutes présentes en base", async () => {
    const noms = REGLES.map(([, , contrainte]) => contrainte);
    expect(new Set(noms).size).toBe(23);
    expect(noms.every((nom) => nom.length <= 63)).toBe(true);
    const presentes = await sql.unsafe<{ conname: string }[]>(
      "select conname from pg_constraint where contype = 'c' and conname = any($1::text[])",
      [noms]
    );
    expect(presentes.map((ligne) => ligne.conname).sort()).toEqual([...noms].sort());
  });

  it.each(REGLES)("%s.%s : active hors bornes refusée, archivée acceptée, limite permise acceptée", async (table, colonne, contrainte, borne) => {
    const inserer = (tx: Pick<typeof sql, "unsafe">, valeur: string, archivee: boolean) => {
      const ligne = { id: "gen_random_uuid()", ...LIGNE_MINIMALE[table], [colonne]: valeur, ...(archivee && { archived_at: "now()" }) };
      return tx.unsafe(`insert into ${table} (${Object.keys(ligne).join(", ")}) values (${Object.values(ligne).join(", ")})`);
    };
    const horsBornes = borne === "positif" ? ["0", "-0.01"] : ["-0.01"];
    const limite = borne === "positif" ? "0.01" : "0";
    const issues: Array<{ valeur: string; archivee: boolean; code: string | null; contrainte: string | null }> = [];

    await expect(
      sql.begin(async (tx) => {
        await tx.unsafe("select set_config('session_replication_role', 'replica', true)");
        for (const valeur of horsBornes) {
          for (const archivee of [false, true]) {
            const erreur = await tx
              .savepoint((sp) => inserer(sp, valeur, archivee))
              .then(() => null)
              .catch((e: { code?: string; constraint_name?: string }) => e);
            issues.push({ valeur, archivee, code: erreur?.code ?? null, contrainte: erreur?.constraint_name ?? null });
          }
        }
        await inserer(tx, limite, false);
        throw new Annulation();
      })
    ).rejects.toBeInstanceOf(Annulation);

    expect(issues).toEqual(
      horsBornes.flatMap((valeur) => [
        { valeur, archivee: false, code: "23514", contrainte },
        { valeur, archivee: true, code: null, contrainte: null }
      ])
    );
  });

  it("un bail brouillon à 0,00 € est accepté (loyer prérempli depuis un loyer de référence à 0 ; l'activation le refuse)", async () => {
    await expect(
      sql.begin(async (tx) => {
        await tx.unsafe("select set_config('session_replication_role', 'replica', true)");
        await tx.unsafe(
          "insert into baux (id, appartement_id, type_bail, date_debut, statut, loyer_mensuel) values (gen_random_uuid(), gen_random_uuid(), 'vide', '2025-01-01', 'brouillon', 0.00)"
        );
        throw new Annulation();
      })
    ).rejects.toBeInstanceOf(Annulation);
  });

  it("une dépense active à 0,00 € est acceptée (dépense source d'une répartition entre lots, décision 45)", async () => {
    await expect(
      sql.begin(async (tx) => {
        await tx.unsafe("select set_config('session_replication_role', 'replica', true)");
        await tx.unsafe(
          "insert into depense (id, categorie, montant, date_depense, libelle, sci_id, organisation_id) values (gen_random_uuid(), 'autre', 0.00, '2025-01-05', 'réparti entre les lots', gen_random_uuid(), gen_random_uuid())"
        );
        throw new Annulation();
      })
    ).rejects.toBeInstanceOf(Annulation);
  });
});
