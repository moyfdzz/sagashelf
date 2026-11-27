# ADR-069: A person pins up to 12 favorites to their profile, in the order they choose

- **Status:** Accepted
- **Date:** 2026-11-27
- **Implementation:** Done (SAG-275), not tried in production yet
- **Tickets:** SAG-275
- **Builds on:** [ADR-064](064-favorites.md) (favorites are a time on the library entry; its Consequences described this follow-up), [ADR-020](020-library-import.md) and [ADR-047](047-import-queue.md) (the import and its queue)

## Context

The profile showed the 12 favorites marked most recently (ADR-064). A person could not choose which ones, or in what order. A favorite has no limit, so a "top 12" has to be a choice made among them, not a cap on marking.

## Decision

Decided with the owner on 2026-11-27.

- **A place on the entry.** `library_entries.favorite_rank smallint NULL` (migration `0045`), from 0 to 11, null for a favorite that is not pinned. A check allows a place only on a favorite (`favorited_at IS NOT NULL`), and unmarking a favorite drops its place in the same statement.
- **One place per person, checked at the end of the statement.** `UNIQUE (user_id, favorite_rank) DEFERRABLE INITIALLY IMMEDIATE` (migration `0046`, a custom migration because Drizzle cannot write a deferrable constraint). A unique index is checked row by row, so a move that swaps two places in one `UPDATE` could fail half way; the deferrable constraint is checked when the statement ends. Nulls are distinct, so every favorite that is not pinned is free.
- **Pinning adds at the end, and a thirteenth is refused.** "Pin to my profile" on the entry page puts the favorite after the ones already pinned; with 12 pinned it says to unpin one first. The owner preferred refusing to dropping the last one without a word.
- **Every write numbers the places again from 0** (by place, then id), like `moveListItem` (SAG-113), so a gap left by an unmarked or removed favorite closes with the next pin, unpin or move. Two writes of one person at the same moment can collide: on the constraint (both renumbered from what they read), on the check (a pin met an unmark of the same title) or in a deadlock (two renumberings locked the rows in another order). The later one answers "it changed, try again" instead of an error page. No write moves `updated_at`.
- **The page that orders them is `/library/favorites/order`**: the pinned favorites in order, with "Move up", "Move down" and "Unpin", each a plain form that works without JavaScript. The favorites section of the library and the owner's own profile link to it. It lists every pinned favorite, since each one takes a place: an adult title the person has turned off (SAG-70) keeps its row and its buttons as "Hidden adult title", with nothing of the title sent, or a move would swap with a row the page does not show. A form of an old page for a favorite that is no longer pinned says so, and saves nothing.
- **One order everywhere.** `sectionOrderSql` (`server/db/favorites.ts`) is the order of a section: in the favorites, the pinned ones first in their places, then the rest by `favorited_at`, newest first; in a status, by `updated_at`. The profile, its "See all" page and the library sorted by "Recent" (the sort it opens with) all use it. The other sorts of the library (title, score, year) order the favorites by what they name. Before this ADR the favorites of the library by "Recent" followed `updated_at`, not `favorited_at`.
- **Who sees it.** Unchanged: a pinned entry follows the rule of every entry (`visibleLevels`, `titleShownSql`, `adultShownSql`). A pinned entry the viewer may not see is left out and the next one takes its turn, so a visitor never learns that something is pinned there.
- **No switch between "my order" and "newest".** A person who pins nothing has the profile of ADR-064; unpinning every favorite goes back to it.
- **Export and import.** The entry carries `favoriteRank`, from 1 to 12 so the file reads like the profile (null when not pinned). An import keeps the places of the file only for a person who has pinned nothing when the file is sent, such as a backup restored into a new account; otherwise they are dropped and the titles stay favorites. That is decided once, when the file is sent, because the titles of the queue are written later in several statements (ADR-047). Even then a new entry takes its place only while no entry of the person holds it, and a place given twice by a file edited by hand goes to one new entry (an entry the person already has takes no turn). An entry the person already has keeps its own place, also when the import replaces its fields. Any other value reads as "not pinned".

## Alternatives considered

- **A unique partial index**, as the ticket proposed. Simpler, but a swap in one statement can fail, and the Worker has no transaction to run two statements in (Neon over HTTPS).
- **Places from 1.** `row_number()` starts at 1, but the lists store their position from 0, and the database rules say to number from 0. The export writes them from 1 for a person reading the file.
- **Drop the last pinned one when a thirteenth is pinned.** No refusal, but the person loses a choice without being told.
- **A switch "my order / newest first".** One more setting for something pinning nothing already gives.
- **Always take the places of the file, or never.** "Always" mixes two orders; "never" loses the order of a backup.

## Consequences

- One statement more on the import upload (whether the person pinned anything), none on the queue.
- The favorites of the library by "Recent" now follow the order of the profile; a person who marked a title long ago and changed it lately sees it lower than before.
- Erasing the account erases the entries, and the places with them. Nothing new to erase.

## Open questions

None.

## References

None outside the repository.
