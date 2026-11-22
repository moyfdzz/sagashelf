ALTER TABLE "media_items" ADD COLUMN "adult" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "adult_content_at" timestamp with time zone;