# ADR-071: A person adds the titles no catalog has; others read one only after a moderator approves it

- **Status:** Accepted
- **Date:** 2026-11-28
- **Implementation:** Done (SAG-19)
- **Tickets:** SAG-19 (and SAG-237, folded in)
- **Builds on:** [ADR-040](040-warn-suspend-ban.md) to [ADR-043](043-report-again-after-an-answer.md) (the moderation panel and the audit log), [ADR-045](045-lists.md) (soft limits counted in the statement)

## Context

A person could not track a niche title that no provider has. The schema had room for it since SAG-9 (a row of `media_items` with the type `custom`, and a row of `custom_entries` with its owner, visibility and moderation state), but nothing wrote it. SAG-196 made "a custom title never comes out of a query that shows titles to somebody else" one rule (`sharedTitleSql`), waiting for this writer.

## Decision

Decided with the owner on 2026-11-27, every point as recommended:

- **A form at `/library/custom/new`**: title (up to 200 characters, `cleanLine`), kind (anime, movie, series, book or manga), year (1000 to 2200, optional), number of parts (1 to 2,000, optional), and a box "suggest it to the catalog". It is private by default. A person may have **100** custom titles; like the lists (ADR-045) the limit is counted in the statement that inserts and is **soft** (two forms at the same moment can pass it by one). The write limiter is keyed `custom:<person>`.
- **The kind lives in `custom_entries.kind`** (a migration; never `custom`), because the library decides by the kind what the progress counts. `kindSql` in `server/db/titles.ts` is the one place that reads it: the owner's library labels, files under a tab and counts a custom title as its kind.
- **The parts the owner gave are `custom_entries.parts`** (what the form shows), and the library keeps its own copy where it already reads one: episodes as rows of `media_parts` (season 1 and its episodes), pages (book) and chapters (manga) as the total of the owner's library entry, none for a movie. The "+1", the end of a title and the progress bar need no new rule. A save keeps the entry consistent: episodes past a lower end go, progress never passes the end, a completed entry stays complete at the new end, progress starts again from 0 when the kind now counts something else, and a manga its reader counts by volume in the editor keeps its volumes (the form counts chapters).
- **Creating a custom title puts it in the owner's library as "planned".** A title taken out of the library keeps its parts and can be put back from its page (`addEntry` takes only catalog titles). Editing and deleting are the owner's only; a delete of a title that is still in their library or in a list asks first.
- **Two visibilities, no "friends"** (a check constraint): private, or public, which means "suggested". A suggested title waits (`pending`) in a new tab of the administration, **Títulos sugeridos** (`/admin/moderation/titles`). Approving or rejecting writes the audit log in the same statement, and only applies to the text the moderator read (the `updated_at` they saw): a title its owner changed meanwhile is not decided. A save that changes nothing a moderator reads (only the parts, or nothing) keeps the state and the version, so it never sends a decision back.
- **What an approval allows: its text only, where a profile shows it.** `titleShownSql` (the sections of a profile and its lists) lets another viewer see a custom title that is public and approved, drawn as text with no link (it has no page). `sharedTitleSql` stays strict: the search, the feed, the favorites of the site, the reviews, the recommendations and every other shared page never show a custom title, approved or not. Nobody else can add it to their library.
- **A rejected title is private again** (state `rejected`), stays in its owner's library, and can be edited and suggested again. Any change of its text or kind, or suggesting it again, sends it back to `pending`.
- **No cover in this ticket.** A cover is a picture people upload and needs its own moderation; it is a ticket of its own.
- **A custom title cannot be reviewed**, and the card of a profile no longer links a custom title to a page that does not exist (SAG-237, which this change would have made visible to others).

## Alternatives considered

- **Show an approved custom title everywhere** (search, feed, others' libraries): it would need a page, a slug and a way to merge it with a catalog title that appears later. Rejected for now: the ticket only asks that a person can track it and that nothing is public without moderation.
- **Keep the parts only in the library** (no column): a book or a manga taken out of the library lost its number of pages or chapters with no word, and could never come back (found by the review of SAG-19). The column is the owner's number; the library's copy keeps the rules of progress in one place.
- **A new kind in the existing moderation panel**: the panel route is near its size limit (ADR-033) and has its own form schema. A sibling route with its own tab was simpler.
- **Lock the person's row so the limit of 100 is exact**: the HTTP driver has no transaction (one statement), and an extra title costs nothing. Rejected, as for the lists.

## Consequences

- Production and staging need migration `0047` before the merge (ADR-070). It gives the one demo row of the synthetic data (staging) the kind "book".
- Every new reader of `custom_entries` that shows titles to others must go through `titleShownSql`; the guard `server/db/custom-title-rule.test.ts` lists `custom-entries.ts` (the owner's rows) and `custom-moderation.ts` (the administration).
- The keys of the new pages are in the locale files that every page loads: the base of every page grew by about 1.4 KB gzipped, and 14 budgets were raised to the next whole KB.
- The owner is not told when a moderator decides; the state shows on `/library/custom`. A notification can be added later.
