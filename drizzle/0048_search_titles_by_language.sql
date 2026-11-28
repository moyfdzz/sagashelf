-- SAG-49: a title is found by its Spanish and English names too, not only by the last one saved.
-- The planner took immutable_unaccent for cheap and read the whole table instead of the indexes
-- (measured on Postgres 18, 2026-11-28: 1,000 to 50,000 titles, 16 to 267 ms against 2 to 11 ms
-- with the indexes; main did it too, at 5,000 titles 40 ms against 3). At this cost it uses the
-- indexes at every size tried, up to 300,000. The function is ours (0000_extensions).
ALTER FUNCTION immutable_unaccent(text) COST 1000;
--> statement-breakpoint
-- Postgres 17 and later change the expression of a generated column in place: the table is
-- rewritten and its index rebuilt. Drizzle writes a DROP and an ADD instead, which would lose the
-- index media_items_search_vector_idx.
ALTER TABLE "media_items" ALTER COLUMN "search_vector" SET EXPRESSION AS (to_tsvector('simple', immutable_unaccent(coalesce(title, '') || ' ' || coalesce(original_title, '') || ' ' || coalesce(titles->>'es', '') || ' ' || coalesce(titles->>'en', ''))));
--> statement-breakpoint
-- The fuzzy search of each name, with the expressions searchLocal repeats (see 0002_search_indexes).
CREATE INDEX "media_items_title_es_trgm_idx" ON "media_items" USING gin (immutable_unaccent(lower("titles"->>'es')) gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "media_items_title_en_trgm_idx" ON "media_items" USING gin (immutable_unaccent(lower("titles"->>'en')) gin_trgm_ops);
