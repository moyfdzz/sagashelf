-- SAG-202 (ADR-026): two works of one saga never share a place. First the sagas that already have
-- two works in the same place are numbered again from 0, in the order they show today (place, then
-- the Wikidata code); every other saga is left as it is, gaps included. Then a constraint, not a
-- unique index, so it can be DEFERRABLE: it is checked at the end of each statement, so a move or
-- the sync of the curated file, which change several places in one UPDATE, do not fail half way.
WITH tied AS (
  SELECT saga_id FROM saga_wikidata_members GROUP BY saga_id, position HAVING count(*) > 1
),
renumbered AS (
  SELECT m.saga_id, m.qid,
         (row_number() OVER (PARTITION BY m.saga_id ORDER BY m.position, m.qid) - 1)::int AS place
  FROM saga_wikidata_members m
  WHERE m.saga_id IN (SELECT saga_id FROM tied)
)
UPDATE saga_wikidata_members m SET position = r.place, updated_at = now()
FROM renumbered r
WHERE m.saga_id = r.saga_id AND m.qid = r.qid AND m.position <> r.place;
--> statement-breakpoint
ALTER TABLE "saga_wikidata_members" ADD CONSTRAINT "saga_wikidata_members_saga_position_unique" UNIQUE ("saga_id", "position") DEFERRABLE INITIALLY IMMEDIATE;
