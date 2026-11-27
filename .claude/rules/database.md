---
paths:
  - "server/db/**"
  - "server/social/**"
  - "server/account/**"
  - "db/**"
  - "drizzle/**"
  - "drizzle.config.ts"
  - "tsconfig.node.json"
---

# Database rules

Read before touching a query, the schema, a migration or an integration test. A migration in production is the `apply-migration` skill.

## The runtime shapes every query

- **A statement is the only atomic unit.** The Worker uses Neon over HTTPS (`drizzle-orm/neon-http`): no interactive transaction. Changes that must go together are ONE statement with data-modifying CTEs; each statement is a subrequest of the 50 of an invocation. A boolean that changes the SQL is written as SQL words, not a bound parameter (the Neon driver cannot be tried locally).
- **A statement with data-modifying CTEs cannot see its own changes, and a row cannot be updated twice in one** (the second `UPDATE` is silently ignored). In SAG-242 "nothing is left waiting" is the waiting rows of the snapshot minus the ids the same statement resolves, and the counters and `finished_at` of `import_jobs` are written by one `UPDATE`.
- **Two rows that point at each other can be written by one statement**: a foreign key without `DEFERRABLE` is still checked at the end of the statement, so a CTE can insert a review whose `activity_id` is an id made in JavaScript and a later CTE the event with that id (`saveReview`, ADR-056). The same end-of-statement check lets one statement delete both, and makes a statement that deletes only the referenced row fail.
- **A data-modifying CTE that cleans up another table cannot see rows committed while the statement waited for a lock** (the snapshot is taken when the statement starts): a save that commits while `removeEntry` waits leaves its event (#255, ADR-054). Read through the row that owns the data (the feed joins every event to its current library entry, ADR-055).
- A data function is one statement with the user id **of the session** in its `WHERE`, and takes the database as a parameter (ADR-033).
- **A date from outside (a file, a form) that is written to Postgres** is read with `storableDay` or `storableInstant` of `server/db/storable-dates.ts` (SAG-274): Postgres has no year 0, and Zod's `z.iso.datetime` accepts offsets of 16 hours or more and very long fractions that Postgres refuses, so the time is handed on in UTC, never as written. An import is one statement: one such value fails the whole file. A time (a review, a favorite) starts at the year 2000, a day at the year 1. Never take a time before the year 100: `new Date` reads its text from the database as another year.
- **A query uses an expression index only when it repeats the index expression exactly.** The trigram indexes of `media_items` are on `immutable_unaccent(lower(title))` and `immutable_unaccent(lower(original_title))`; a `coalesce` in the `WHERE` of `searchLocal` made a full scan (SAG-187). `db/search-local.integration.test.ts` reads the `EXPLAIN` and fails on a `Seq Scan`; do the same for any new indexed search.
- **A search compares the query and the stored text through the same database function** (SAG-286): `immutable_unaccent(lower(...))` on both sides of an exact, similarity or substring match. It ignores the accents of Latin and Greek letters and keeps other marks, and it does not apply NFKC or NFC, while a title is stored as its source wrote it (decomposed Korean, a space of full width, joiners). So the search of titles and of sagas looks for several forms of one query (`localQueryForms`); before changing a form, compare old and new on real titles, because each form removed lost some. The words of the `tsquery` are not folded by the database.
- **A backtick inside a `sql` template ends the JavaScript string**, even in a `--` comment. Write SQL comments without backticks, or put the comment above the template.
- Drizzle's `$onUpdate` stamps `updated_at` on every update; a setter that must not move an entry up the "changed lately" list sets `updatedAt: sql` of the column itself.
- **Ids are UUID v7: the first 12 hex digits are the time in milliseconds.** A unique value made from part of an id takes the end (the random part), never the start: the erased username used the start and two accounts made in the same millisecond could not both be erased (found by SAG-271's CI).
- **`LEAST` and `GREATEST` skip a null**: `least(NULL, now())` is `now()`. Capping a nullable value is a `CASE` (`CASE WHEN x > now() THEN now() ELSE x END`); `least` marked every imported entry as a favorite until a test caught it (SAG-112).
- **Renumbering in SQL:** `row_number()` starts at 1, a stored `position` at 0 (`moveListItem`, SAG-113). Number from 0 and assert that an edge move writes nothing.

## Rules written once (guard tests fail on a copy)

- **Titles a person made for themselves** (`media_items.type = 'custom'`) never come out of a query that shows titles to somebody else. Use `sharedTitleSql` (or `titleShownSql` on a profile page) from `server/db/titles.ts`, even to count (`NOT sharedTitleSql("m")`). `server/db/custom-title-rule.test.ts` reads all of `server/`: a new reader of `media_items` is listed in `showTitlesToOthers` with its number of uses, each `FROM`/`JOIN media_items` matched by one; never raise `readsWithoutTheRule` to pass. **A type guard must keep `custom`** (not a `MediaKind` or `LibraryType`, still listed under "all"): `listTitleView` is the pattern. When `custom_entries` gets its writer (SAG-19), the one fragment changes to `visibility` and `moderation_state`.
- **Adult titles** (`media_items.adult`) come out of a query only for a person who turned them on, and the setting of **the person who looks** decides, never the owner's: use `adultShownSql(alias, viewerId)` from `server/db/titles.ts` (null for a visitor and for a page that is the same for everybody, such as the site favorites; the local search takes the id of who searches, ADR-059; a SQL expression for the column, such as `u.id`, in a job where each row has its own person). The guard in `server/db/custom-title-rule.test.ts` lists the readers that may show every title (the administration, the export, the erasure, the catalog jobs) and fails on any other reader without the rule; `db/adult-title-rule.integration.test.ts` proves the answers (ADR-058).
- **Who a viewer may be shown:** `listedToViewer` and `reachableByViewer` (`server/db/person-visibility.ts`), `listedPeople` (`server/db/people-lists.ts`), `requesterCardShown` for follow requests (SAG-167: the list, the header count, `acceptRequest` and the export). `visibleLevels` and the pure policies `canView`, `canSeeCard`, `canFollow`, `canRequest` live in `server/social/can-view.ts`; in SQL use `levelAllowed`. `db/people-lists-rule.integration.test.ts` ties the SQL to `canView`: change one and the other must follow. A viewer's own block rows are never filtered by the other person's privacy (or the block could not be undone); blocking also drops the viewer's own mute.
- **Never write a block check by hand: `blockedBetween`.** Only `blocks-mutes.ts` and `account/export.ts` may read `blocks` (`server/db/block-check.test.ts` guards it).
- **No user enumeration:** a missing username, an erased account, a Total privacy profile, a block either way and a profile that may not be seen all answer the same 404 / `null` / `unavailable` (ADR-031).
- **Every reader of `notifications` goes through `readableByOwner`** (`server/db/notifications.ts`, SAG-177): inbox, unread count, header count, export. A new admin-only type is added to that one function. A notification whose payload names another person stores their id (`targetId`) and `erasureCtes` in `server/db/erase-user.ts` deletes it (`erase_report_alerts` is the model). A grouped notice that names several people keeps a list of ids and the erasure takes the one id out (`erase_like_notice_ids`, SAG-271); its names are read when the inbox is drawn, never stored.
- **A "who may be shown" rule is not finished until every reader of the table uses it**: `grep` the list, count, export, erasure and notifications (SAG-167's review found the export still naming a hidden person).

## Every new table or column

- A table or column with a person's data is in the erasure (`server/db/erase-user.ts`) and in the export (`server/account/export.ts`); the integration test of the erasure reads every foreign key to `users` and fails otherwise.
- The list of tables in `db/constraints.integration.test.ts` grows with each new table.
- A file under `server/` that a test of `db/` imports must be in the `include` of `tsconfig.node.json`; `npm run typecheck` writes it there (`scripts/sync-tsconfig-node.mjs`), so commit the change. That project cannot type Worker-only code (`cloudflare:workers`), so a `db/` test must not import it, even through another module.
- Schema change: edit `server/db/schema`, `npm run db:generate`, read the SQL, rename the generated file and its `tag` in `drizzle/meta/_journal.json`, add a test for each new constraint in `db/`. Extensions and indexes Drizzle cannot express go in a custom migration.
- **Every migration file has its SHA-256 in `drizzle/applied-sha256.json`** (`server/migrations/migration-files.test.ts` fails and prints the line to add). Add the line with the new file; never change the line of a migration that is on `main`, and the migration workflow refuses a branch that edits one (ADR-066).
- **A migration can be edited until the owner applies it** (the test database is rebuilt from the files on every run), but then the local development database and the snapshot in `drizzle/meta` must be aligned by hand. Ask whether it was applied before editing. After it is applied, any change is a new migration.

## Integration tests

- They run on the local Docker Postgres 18 and refuse any database not local and named `*_test`. A second run while one is going is refused by an advisory lock (`db/global-setup.ts`). The integration config has no `~` aliases: test a loader with mocks in `app/routes/*.test.ts` and the data layer against the real Postgres.
- **Write the expected table by hand**; do not ask the function under test.
- Docker Postgres's clock is about 0.15 s ahead of Node's: do not mix `now()` with `Date.now()`.
- **`newUser` makes an account of now**, and the 24-hour hold on new accounts (ADR-053) hides it from the reviews of others and from the tab Everyone of the feed: a test of those makes the account older (`person(privacy, 48)` in `db/feed-fixtures.ts` or `db/review-fixtures.ts`), or it passes for the wrong reason.
- **An `EXPLAIN` test needs a table big enough for the planner to care**: tens of thousands of rows, then `ANALYZE` (`db/feed-everyone.integration.test.ts`, `db/search-local.integration.test.ts`). Postgres already uses a row comparison such as `(a.created_at, a.id) < (x, y)` as an index condition on the leading column; a separate `a.created_at <= x` adds nothing (SAG-272 checked the plan).
- **A test that drops or changes a shared object (an index, a constraint) restores it from the database, not from a copy**: read `pg_get_indexdef(...)` before dropping. The old-index test of `db/reports.integration.test.ts` put back a stale copy without `review_id`, and only CI's file order showed it (SAG-22). A test that passes alone and fails in CI: run the files of CI's order together against a fresh `postgres:18`.
- **A race test with `Promise.all` proves little** (two statements through one local pool rarely overlap). Interleave on purpose: let the function run a write of its own between its read and its write (`db/library-concurrency.integration.test.ts`).
- With `noUncheckedIndexedAccess` a destructured item may be undefined and the lint forbids `!`: use a helper that throws (`pick` in `db/list-items.integration.test.ts`).
- `db/seed.ts` refuses a database that is not local and starts with a `TRUNCATE`: never work around it.
