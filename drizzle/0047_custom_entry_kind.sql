-- The demo row of the synthetic data (staging) has no kind yet: it gets "book" once, then the default goes away.
ALTER TABLE "custom_entries" ADD COLUMN "kind" "media_type" DEFAULT 'book' NOT NULL;--> statement-breakpoint
ALTER TABLE "custom_entries" ALTER COLUMN "kind" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "custom_entries" ADD COLUMN "parts" integer;--> statement-breakpoint
ALTER TABLE "custom_entries" ADD CONSTRAINT "custom_entries_kind_check" CHECK ("custom_entries"."kind" <> 'custom');--> statement-breakpoint
ALTER TABLE "custom_entries" ADD CONSTRAINT "custom_entries_parts_check" CHECK ("custom_entries"."parts" is null or "custom_entries"."parts" > 0);--> statement-breakpoint
ALTER TABLE "custom_entries" ADD CONSTRAINT "custom_entries_visibility_check" CHECK ("custom_entries"."visibility" in ('private', 'public'));
