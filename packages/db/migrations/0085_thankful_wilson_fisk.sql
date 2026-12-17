CREATE TYPE "public"."proprietaire_statut" AS ENUM('actif', 'archive');--> statement-breakpoint
CREATE TABLE "proprietaire" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"organisation_id" uuid NOT NULL,
	"prenom" text,
	"nom" text NOT NULL,
	"adresse" text,
	"code_postal" text,
	"ville" text,
	"email" text,
	"telephone" text,
	"statut" "proprietaire_statut" DEFAULT 'actif' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bien" ADD COLUMN "proprietaire_id" uuid;--> statement-breakpoint
ALTER TABLE "proprietaire" ADD CONSTRAINT "proprietaire_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bien" ADD CONSTRAINT "bien_proprietaire_id_proprietaire_id_fk" FOREIGN KEY ("proprietaire_id") REFERENCES "public"."proprietaire"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Ajout manuel (C6, décisions 26 et 28) : reprise des biens en nom propre,
-- archivés compris. Une fiche par couple (organisation, nom_proprietaire),
-- nom exact ; nom complet dans "nom", prénom et adresse vides, à compléter à
-- la main. Identifiant UUID v7 comme le reste de la base (Postgres 17 n'a pas
-- uuidv7()) : 48 bits de date en ms, version 7, le reste aléatoire.
INSERT INTO "proprietaire" ("id", "organisation_id", "nom")
SELECT
	encode(
		set_bit(
			set_bit(
				overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6),
				52, 1
			),
			53, 1
		),
		'hex'
	)::uuid,
	"distincts"."organisation_id",
	"distincts"."nom_proprietaire"
FROM (
	SELECT DISTINCT "organisation_id", "nom_proprietaire"
	FROM "bien"
	WHERE "proprietaire_type" = 'personne_physique'
) AS "distincts";--> statement-breakpoint
UPDATE "bien" SET "proprietaire_id" = "proprietaire"."id"
FROM "proprietaire"
WHERE "bien"."proprietaire_type" = 'personne_physique'
	AND "proprietaire"."organisation_id" = "bien"."organisation_id"
	AND "proprietaire"."nom" = "bien"."nom_proprietaire";--> statement-breakpoint
ALTER TABLE "bien" ADD CONSTRAINT "bien_proprietaire_coherent" CHECK (("bien"."proprietaire_type" = 'sci' AND "bien"."proprietaire_id" IS NULL) OR ("bien"."proprietaire_type" = 'personne_physique' AND "bien"."proprietaire_id" IS NOT NULL));