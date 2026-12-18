CREATE TABLE "correction_provisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"bail_id" uuid NOT NULL,
	"date_effet" date NOT NULL,
	"provisions_avant" numeric(10, 2),
	"provisions_apres" numeric(10, 2) NOT NULL,
	"motif" text NOT NULL,
	"organisation_id" uuid NOT NULL,
	CONSTRAINT "correction_provisions_motif_non_vide" CHECK (btrim("correction_provisions"."motif") <> ''),
	CONSTRAINT "correction_provisions_apres_non_negatif" CHECK ("correction_provisions"."archived_at" IS NOT NULL OR ("correction_provisions"."provisions_apres" >= 0))
);
--> statement-breakpoint
ALTER TABLE "correction_provisions" ADD CONSTRAINT "correction_provisions_bail_id_baux_id_fk" FOREIGN KEY ("bail_id") REFERENCES "public"."baux"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "correction_provisions" ADD CONSTRAINT "correction_provisions_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "correction_provisions_bail_id_idx" ON "correction_provisions" USING btree ("bail_id");