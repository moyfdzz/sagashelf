ALTER TABLE "users" ADD COLUMN "imports_day" date;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "imports_count" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "import_busy_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "import_served_at" timestamp with time zone;