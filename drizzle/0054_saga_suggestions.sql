CREATE TABLE "saga_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"saga_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"work" text NOT NULL,
	"qid" text,
	"note" text,
	"state" "moderation_state" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saga_suggestions_work_length_check" CHECK (char_length("saga_suggestions"."work") between 1 and 200),
	CONSTRAINT "saga_suggestions_note_length_check" CHECK (char_length("saga_suggestions"."note") <= 500),
	CONSTRAINT "saga_suggestions_qid_check" CHECK ("saga_suggestions"."qid" ~ '^Q[0-9]{1,12}$')
);
--> statement-breakpoint
ALTER TABLE "saga_suggestions" ADD CONSTRAINT "saga_suggestions_saga_id_sagas_id_fk" FOREIGN KEY ("saga_id") REFERENCES "public"."sagas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saga_suggestions" ADD CONSTRAINT "saga_suggestions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "saga_suggestions_author_idx" ON "saga_suggestions" USING btree ("author_id");--> statement-breakpoint
CREATE INDEX "saga_suggestions_pending_idx" ON "saga_suggestions" USING btree ("created_at") WHERE "saga_suggestions"."state" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "saga_suggestions_pending_unique" ON "saga_suggestions" USING btree ("saga_id","author_id",lower("work")) WHERE "saga_suggestions"."state" = 'pending';