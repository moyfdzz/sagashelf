CREATE TABLE "deleted_sagas" (
	"slug" text PRIMARY KEY NOT NULL,
	"origin" text NOT NULL,
	"franchise_qid" text,
	"member_qids" text[] DEFAULT '{}'::text[] NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deleted_sagas_origin_check" CHECK ("deleted_sagas"."origin" in ('file', 'admin', 'wikidata')),
	CONSTRAINT "deleted_sagas_franchise_qid_check" CHECK ("deleted_sagas"."franchise_qid" ~ '^Q[0-9]{1,12}$'),
	CONSTRAINT "deleted_sagas_member_qids_check" CHECK (array_to_string("deleted_sagas"."member_qids", ',') ~ '^(Q[0-9]{1,12}(,Q[0-9]{1,12})*)?$')
);
--> statement-breakpoint
CREATE INDEX "deleted_sagas_franchise_qid_idx" ON "deleted_sagas" USING btree ("franchise_qid");