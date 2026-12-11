CREATE TYPE "public"."revision_loyer_nature" AS ENUM('indexation', 'correction');--> statement-breakpoint
ALTER TABLE "revision_loyer" ALTER COLUMN "trimestre_reference" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "revision_loyer" ALTER COLUMN "annee_reference" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "revision_loyer" ALTER COLUMN "indice_reference_valeur" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "revision_loyer" ALTER COLUMN "indice_precedent_valeur" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "revision_loyer" ADD COLUMN "nature" "revision_loyer_nature" DEFAULT 'indexation' NOT NULL;--> statement-breakpoint
ALTER TABLE "revision_loyer" ADD COLUMN "motif" text;--> statement-breakpoint
ALTER TABLE "revision_loyer" ADD CONSTRAINT "revision_loyer_indices_si_tache" CHECK ("revision_loyer"."tache_id" IS NULL OR ("revision_loyer"."trimestre_reference" IS NOT NULL AND "revision_loyer"."annee_reference" IS NOT NULL AND "revision_loyer"."indice_reference_valeur" IS NOT NULL AND "revision_loyer"."indice_precedent_valeur" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "revision_loyer" ADD CONSTRAINT "revision_loyer_motif_si_sans_tache" CHECK ("revision_loyer"."tache_id" IS NOT NULL OR ("revision_loyer"."motif" IS NOT NULL AND btrim("revision_loyer"."motif") <> ''));--> statement-breakpoint
ALTER TABLE "revision_loyer" ADD CONSTRAINT "revision_loyer_correction_sans_tache" CHECK ("revision_loyer"."nature" <> 'correction' OR "revision_loyer"."tache_id" IS NULL);