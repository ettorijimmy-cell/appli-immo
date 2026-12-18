import { createDbClient, DEFAULT_DEV_DATABASE_URL } from "db";
import {
  baux,
  bilanRegularisationCharges,
  depense,
  paiements,
  remboursements,
  revisionLoyer,
  sinistre,
  versements
} from "db";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

// Montants et dates de chaque table d'argent, relus côté JavaScript :
// valeurs ET types exacts (chantier « passage à postgres 4 », décision 25,
// option C). Le même test passe avant et après le changement de version.
//
// Lignes écrites dans une transaction annulée à la fin, clés étrangères
// suspendues pour elle seule (session_replication_role = replica, SET LOCAL).
// Serveur jetable seulement (droits de superutilisateur, jamais la base de
// dev).
const URL_SERVEUR = new URL(process.env["DATABASE_URL"] ?? DEFAULT_DEV_DATABASE_URL);
const SERVEUR_JETABLE = URL_SERVEUR.hostname === "localhost" && URL_SERVEUR.pathname === "/appli_immo_test";

const ID = (n: number) => `01a20000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const ORGANISATION = ID(1);
const BAIL = ID(2);
const PAIEMENT = ID(3);
// Instant fixe, pris près de minuit pour qu'un décalage de fuseau se voie.
const INSTANT = "2026-12-31T23:30:00.000Z";

class Annulation extends Error {}

describe.skipIf(!SERVEUR_JETABLE)("Montants et dates relus côté JavaScript (valeurs et types)", () => {
  const db = createDbClient(URL_SERVEUR.toString(), { max: 1 });

  afterAll(async () => {
    await db.$client.end({ timeout: 5 });
  });

  it("chaque table d'argent : montants en chaînes à deux décimales, dates en AAAA-MM-JJ, instants exacts", async () => {
    const lu: Record<string, unknown> = {};
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('session_replication_role', 'replica', true)`);
        await tx.execute(sql`select set_config('TimeZone', 'Europe/Paris', true)`);
        const audit = { createdAt: new Date(INSTANT), updatedAt: new Date(INSTANT) };

        await tx.insert(baux).values({
          ...audit,
          id: BAIL,
          appartementId: ID(4),
          typeBail: "vide",
          dateDebut: "2026-02-28",
          dateFin: "2029-02-27",
          loyerMensuel: "1234.50",
          provisionsCharges: "0.01",
          depotGarantie: "99999999.99",
          dateResiliation: new Date(INSTANT)
        });
        await tx.insert(paiements).values({
          ...audit,
          id: PAIEMENT,
          bailId: BAIL,
          type: "loyer",
          montant: "680",
          loyerHorsCharges: "649.99",
          charges: "30.01",
          dateEcheance: "2026-12-31"
        });
        await tx.insert(versements).values({ ...audit, id: ID(5), paiementId: PAIEMENT, montant: "0.10", dateVersement: "2000-01-01", mode: "virement" });
        await tx.insert(remboursements).values({
          ...audit,
          id: ID(6),
          bailId: BAIL,
          paiementId: PAIEMENT,
          type: "depot_garantie",
          montantOrigine: "1500.00",
          montantRembourse: "1499.99",
          dateRemboursement: "2026-03-01",
          mode: "cheque"
        });
        await tx.insert(depense).values({
          ...audit,
          id: ID(7),
          categorie: "autre",
          montant: "12345678.90",
          dateDepense: "1999-12-31",
          libelle: "essai",
          sciId: ID(8),
          organisationId: ORGANISATION
        });
        await tx.insert(bilanRegularisationCharges).values({
          ...audit,
          id: ID(9),
          bailId: BAIL,
          periodeDebut: "2026-01-01",
          periodeFin: "2026-12-31",
          provisionsRecues: "360.00",
          chargesReelles: "372.30",
          solde: "-12.30",
          sens: "faveur_proprietaire",
          organisationId: ORGANISATION
        });
        await tx.insert(revisionLoyer).values({
          ...audit,
          id: ID(10),
          bailId: BAIL,
          nature: "correction",
          motif: "essai",
          dateEffet: "2026-07-01",
          loyerAvant: "650.00",
          loyerApres: "661.05",
          indiceReferenceValeur: "148.37",
          indicePrecedentValeur: "145.17",
          organisationId: ORGANISATION
        });
        await tx.insert(sinistre).values({
          ...audit,
          id: ID(11),
          type: "autre",
          dateChangementStatut: new Date(INSTANT),
          dateDeclaration: "2026-06-15",
          montantReclame: "2500.00",
          montantIndemnise: "0.00",
          franchise: null,
          organisationId: ORGANISATION
        });

        // Par Drizzle (colonnes typées du schéma).
        const [bail] = await tx.select().from(baux).where(eq(baux.id, BAIL));
        const [paiement] = await tx.select().from(paiements).where(eq(paiements.id, PAIEMENT));
        lu["bail"] = bail && {
          loyerMensuel: bail.loyerMensuel,
          provisionsCharges: bail.provisionsCharges,
          depotGarantie: bail.depotGarantie,
          dateDebut: bail.dateDebut,
          dateFin: bail.dateFin,
          dateResiliation: bail.dateResiliation?.toISOString(),
          createdAt: bail.createdAt.toISOString()
        };
        lu["paiement"] = paiement && {
          montant: paiement.montant,
          loyerHorsCharges: paiement.loyerHorsCharges,
          charges: paiement.charges,
          dateEcheance: paiement.dateEcheance
        };
        lu["versement"] = (await tx.select({ m: versements.montant, d: versements.dateVersement }).from(versements).where(eq(versements.id, ID(5))))[0];
        lu["remboursement"] = (
          await tx
            .select({ o: remboursements.montantOrigine, r: remboursements.montantRembourse, d: remboursements.dateRemboursement })
            .from(remboursements)
            .where(eq(remboursements.id, ID(6)))
        )[0];
        lu["depense"] = (await tx.select({ m: depense.montant, d: depense.dateDepense }).from(depense).where(eq(depense.id, ID(7))))[0];
        lu["bilan"] = (
          await tx
            .select({
              p: bilanRegularisationCharges.provisionsRecues,
              c: bilanRegularisationCharges.chargesReelles,
              s: bilanRegularisationCharges.solde,
              debut: bilanRegularisationCharges.periodeDebut,
              fin: bilanRegularisationCharges.periodeFin
            })
            .from(bilanRegularisationCharges)
            .where(eq(bilanRegularisationCharges.id, ID(9)))
        )[0];
        lu["revision"] = (
          await tx
            .select({ a: revisionLoyer.loyerAvant, b: revisionLoyer.loyerApres, i: revisionLoyer.indiceReferenceValeur, d: revisionLoyer.dateEffet })
            .from(revisionLoyer)
            .where(eq(revisionLoyer.id, ID(10)))
        )[0];
        const [sin] = await tx.select().from(sinistre).where(eq(sinistre.id, ID(11)));
        lu["sinistre"] = sin && {
          reclame: sin.montantReclame,
          indemnise: sin.montantIndemnise,
          franchise: sin.franchise,
          declaration: sin.dateDeclaration,
          changement: sin.dateChangementStatut.toISOString()
        };

        // Par SQL brut (types rendus par la bibliothèque elle-même).
        lu["brut"] = (
          await tx.execute(sql`
            select p.montant, p.date_echeance, p.created_at, b.date_resiliation,
                   (select count(*) from versements where paiement_id = p.id) as nombre,
                   (select sum(montant) from versements where paiement_id = p.id) as total,
                   (select count(*)::int from versements where paiement_id = p.id) as nombre_entier,
                   p.montant * 2 as double, p.date_echeance + 1 as lendemain
            from paiements p join baux b on b.id = p.bail_id
            where p.id = ${PAIEMENT}`)
        )[0];
        // Paramètres sans type explicite, comparés à des colonnes typées.
        lu["filtres"] = (
          await tx.execute(sql`
            select count(*)::int as n from paiements
            where id = ${PAIEMENT} and montant = ${"680.00"} and date_echeance = ${"2026-12-31"}
              and created_at = ${INSTANT} and montant > ${679.99}`)
        )[0];
        throw new Annulation();
      })
    ).rejects.toBeInstanceOf(Annulation);

    expect(lu).toEqual({
      bail: {
        loyerMensuel: "1234.50",
        provisionsCharges: "0.01",
        depotGarantie: "99999999.99",
        dateDebut: "2026-02-28",
        dateFin: "2029-02-27",
        dateResiliation: INSTANT,
        createdAt: INSTANT
      },
      paiement: { montant: "680.00", loyerHorsCharges: "649.99", charges: "30.01", dateEcheance: "2026-12-31" },
      versement: { m: "0.10", d: "2000-01-01" },
      remboursement: { o: "1500.00", r: "1499.99", d: "2026-03-01" },
      depense: { m: "12345678.90", d: "1999-12-31" },
      bilan: { p: "360.00", c: "372.30", s: "-12.30", debut: "2026-01-01", fin: "2026-12-31" },
      revision: { a: "650.00", b: "661.05", i: "148.37", d: "2026-07-01" },
      sinistre: { reclame: "2500.00", indemnise: "0.00", franchise: null, declaration: "2026-06-15", changement: INSTANT },
      brut: {
        montant: "680.00",
        date_echeance: "2026-12-31",
        // Texte du serveur, à l'heure de la session (Europe/Paris).
        created_at: "2027-01-01 00:30:00+01",
        date_resiliation: "2027-01-01 00:30:00+01",
        nombre: "1",
        total: "0.10",
        nombre_entier: 1,
        double: "1360.00",
        lendemain: "2027-01-01"
      },
      filtres: { n: 1 }
    });
    // toEqual ne distingue pas "1" de 1 dans tous les cas : types vérifiés à part.
    const brut = lu["brut"] as Record<string, unknown>;
    expect(Object.fromEntries(Object.entries(brut).map(([cle, valeur]) => [cle, typeof valeur]))).toEqual({
      montant: "string",
      date_echeance: "string",
      created_at: "string",
      date_resiliation: "string",
      nombre: "string",
      total: "string",
      nombre_entier: "number",
      double: "string",
      lendemain: "string"
    });
  });
});
