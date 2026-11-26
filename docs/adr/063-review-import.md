# ADR-063: Reviews are exported and imported on their own, one import a day

- **Status:** Accepted
- **Date:** 2026-11-22
- **Implementation:** Done (SAG-270)
- **Tickets:** SAG-270
- **Builds on:** [ADR-020](020-library-import.md) (the library import), [ADR-053](053-review-anti-abuse.md) (the rules of a review), [ADR-055](055-feed-and-likes.md) (the feed and likes), [ADR-056](056-review-likes-and-order.md) (the event of a review carries its likes), [ADR-057](057-review-reports.md) (removed reviews)

## Context

Reviews went into the full copy of "My data" ([ADR-053](053-review-anti-abuse.md)), but nothing read them back: the library import reads only library entries. A person who deleted their reviews, or wants to move them, had no way back. An import of reviews could also be used to get around the rules of a written review (the hourly limit, links, duplicates), to flood the feed of the people who follow the author, or to bring back a review a moderator removed.

## Decision

Decided with the owner on 2026-11-20 (scope) and 2026-11-22 (the five decisions of the ticket and four more of the plan).

- **Buttons of their own in "My data".** "Download only my reviews (JSON)" posts to `/settings/export` with `format=reviews` and gives `sagashelf-reviews-<day>.json` (`{ schemaVersion: 1, kind: "reviews", exportedAt, reviews }`). "Import my reviews from a file" opens `/settings/import-reviews`. The library import and export stay as they were.
- **The title is matched by its catalog id.** Each exported review carries `source` (provider and id), the same one the library entries of the export carry; the full copy has it too now. A review without it (a file from before SAG-270, or a title with no catalog id) is listed as "no catalog id".
- **Only the SagaShelf format**: the reviews-only file or the full copy, of which only `reviews` is read. Each outside service gets its own ticket after its terms are read.
- **Every rule of a written review.** 500 to 5000 characters and no links (`bodyProblem`, before the database); the title is one we hold that the person may see (never a custom title, and an adult title only with the setting on), in their library in a status that allows a review, with no review of theirs yet, and the text is not the text of another of their reviews. The rules that need the database are ONE fragment, `judgedSql` in `server/db/review-import.ts`, which the preview and the import both read. Two reviews of the file for one title go in once; two with one text are decided in the same fragment among the ones that may go in, so a first copy refused for another reason never takes a good one with it.
- **A title that already has a review is skipped and counted**, never overwritten.
- **A review a moderator removed** is not in the reviews-only file (the full copy keeps it as a record), and the import skips one the file marks as removed. The file is the person's, so this does not stop an author who deletes a removed review and edits the mark: that author could write the same text by hand too (`deleteReview` deletes a removed review), so the import adds no new way. A record of removed texts that outlives the review would close both; it is not built.
- **One import a day, at most 200 reviews a file.** `users.reviews_imported_at` (migration `0042`) is taken in the same statement that writes the reviews, only when it writes at least one, so a file where everything is skipped does not cost the day. The import does not take the hourly counter of new reviews (an import of 50 would fail almost whole). The page says, in whole hours counted by the server, when the next import may run.
- **Private unless the person keeps the levels**, the same checkbox as the library import.
- **The original dates stay**: the review's `created_at` and `updated_at` come from the file (a date in the future is refused; an edit date before the review or in the future reads as the review's own). A person moving reviews from an earlier account has dates older than the new one, so a date before the account is allowed. The only lower limit is the year 2000 in UTC (SAG-274): an earlier `createdAt` is invalid, since no review of the app is that old.
- **Likeable, never in the feed.** Each imported review gets its `reviewed` event, with the original date and the payload `{ "imported": true }`. `shownEvents` leaves those events out of both tabs of the feed (there is no other reader of profile activity yet), and the title page still lists the review, so `likeableEvents` (which includes the reviews of a title page) lets others like it, and the like notice of [ADR-061](061-like-notices.md) works as for any review.
- **Two steps**, like the library import: the preview reads the file and writes nothing; the confirmation sends the file again, as multipart (URL-encoded, the text could be two or three times its size and pass the limit the file passed), and it is read again.

## Alternatives considered

- **Counting each imported review in the hourly counter.** No migration, but an import of more than 10 reviews would fail. Rejected.
- **No event for an imported review.** Simpler, but two kinds of review that behave differently (one cannot be liked). Rejected.
- **Overwriting a review that already exists.** Useful to restore a backup over newer text, but it can silently replace something written later. Rejected.
- **Taking the day even when nothing is written.** Simpler, but a file with only mistakes would cost a day. Rejected.

## Consequences

- The marker is in `activity.payload`, so no new column; a future reader of activity (a profile activity page) must leave out `imported` events too, or decide otherwise in its own ADR.
- A review imported into an account less than a day old is held like any other ([ADR-053](053-review-anti-abuse.md)).
- `reviews_imported_at` is cleared by the erasure and is not in the export, like the hourly counter.
- The day is taken when a review may go in. If a review of the same title is written by hand in the same instant, that row is not written and the summary lists it as existing; the day is still taken, which is rare enough to accept.
- The rules shared with a written review are the fragments `startedEntrySql` and `sameTextSql` of `server/db/reviews.ts`, used by `saveReview` and by the import.
- The library import confirms with a URL-encoded form and can refuse a large file on the second step; that is not changed here.
