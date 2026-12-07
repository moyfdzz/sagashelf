ALTER TYPE "public"."external_provider" ADD VALUE 'mangaupdates';--> statement-breakpoint
CREATE TABLE "media_mangaupdates" (
	"media_id" uuid PRIMARY KEY NOT NULL,
	"series_id" bigint NOT NULL,
	"volume_count" smallint,
	"final" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_check_at" timestamp with time zone NOT NULL,
	CONSTRAINT "media_mangaupdates_volume_count_check" CHECK ("media_mangaupdates"."volume_count" is null or "media_mangaupdates"."volume_count" between 1 and 1000),
	CONSTRAINT "media_mangaupdates_series_id_check" CHECK ("media_mangaupdates"."series_id" > 0)
);
--> statement-breakpoint
ALTER TABLE "media_wikidata" ADD COLUMN "volume_count" smallint;--> statement-breakpoint
ALTER TABLE "media_wikidata" ADD COLUMN "volumes_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "media_mangaupdates" ADD CONSTRAINT "media_mangaupdates_media_id_media_items_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_mangaupdates_check_idx" ON "media_mangaupdates" USING btree ("next_check_at");--> statement-breakpoint
ALTER TABLE "media_wikidata" ADD CONSTRAINT "media_wikidata_volume_count_check" CHECK ("media_wikidata"."volume_count" is null or "media_wikidata"."volume_count" between 1 and 1000);