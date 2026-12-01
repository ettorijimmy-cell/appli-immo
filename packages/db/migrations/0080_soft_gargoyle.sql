CREATE TYPE "public"."bail_sortie_etat_des_lieux" AS ENUM('conforme', 'non_conforme', 'non_renseigne');--> statement-breakpoint
CREATE TYPE "public"."bail_sortie_mode_remise_cles" AS ENUM('main_propre', 'lrar');--> statement-breakpoint
ALTER TYPE "public"."remboursement_motif_retenue" ADD VALUE 'provision_immeuble_collectif';--> statement-breakpoint
CREATE TABLE "bail_sortie" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"bail_id" uuid NOT NULL,
	"organisation_id" uuid NOT NULL,
	"date_remise_cles" date NOT NULL,
	"mode_remise_cles" "bail_sortie_mode_remise_cles" NOT NULL,
	"nouvelle_adresse_locataire" text,
	"adresse_transmise_le" date,
	"etat_des_lieux_sortie" "bail_sortie_etat_des_lieux" DEFAULT 'non_renseigne' NOT NULL,
	"provision_conservee" numeric(10, 2),
	"date_approbation_comptes_immeuble" date,
	"solde_immediat_convenu" boolean DEFAULT false NOT NULL,
	CONSTRAINT "bail_sortie_provision_positive" CHECK ("bail_sortie"."provision_conservee" IS NULL OR "bail_sortie"."provision_conservee" >= 0),
	CONSTRAINT "bail_sortie_solde_immediat_sans_provision" CHECK (NOT "bail_sortie"."solde_immediat_convenu" OR "bail_sortie"."provision_conservee" IS NULL OR "bail_sortie"."provision_conservee" = 0),
	CONSTRAINT "bail_sortie_adresse_transmise_avec_adresse" CHECK ("bail_sortie"."adresse_transmise_le" IS NULL OR "bail_sortie"."nouvelle_adresse_locataire" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "bail_sortie" ADD CONSTRAINT "bail_sortie_bail_id_baux_id_fk" FOREIGN KEY ("bail_id") REFERENCES "public"."baux"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bail_sortie" ADD CONSTRAINT "bail_sortie_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bail_sortie_active_unique" ON "bail_sortie" USING btree ("bail_id") WHERE "bail_sortie"."archived_at" IS NULL;--> statement-breakpoint
CREATE INDEX "bail_sortie_historique_idx" ON "bail_sortie" USING btree ("bail_id");--> statement-breakpoint
-- Ajouté à la main, drizzle-kit ne gère pas les triggers. Jamais de DELETE
-- sur une table métier (CLAUDE.md) : la sortie du locataire fixe le point de
-- départ du délai de restitution du dépôt (loi n° 89-462, art. 22), son
-- historique sert de preuve. Une ligne se corrige ou s'archive, jamais ne
-- se supprime, quel que soit le code appelant.
CREATE FUNCTION "public"."bail_sortie_interdire_suppression"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Suppression interdite : bail_sortie conserve l''historique des sorties.'
    USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "bail_sortie_sans_suppression" BEFORE DELETE ON "bail_sortie" FOR EACH ROW EXECUTE FUNCTION "public"."bail_sortie_interdire_suppression"();--> statement-breakpoint
CREATE TRIGGER "bail_sortie_sans_vidage" BEFORE TRUNCATE ON "bail_sortie" FOR EACH STATEMENT EXECUTE FUNCTION "public"."bail_sortie_interdire_suppression"();
