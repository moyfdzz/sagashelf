---
paths:
  - "workers/**"
  - "server/jobs/**"
  - "server/providers/**"
  - "server/webhooks/**"
  - "server/db/episode-alerts.ts"
  - "server/db/import-queue.ts"
  - "server/db/next-episodes.ts"
  - "wrangler.jsonc"
---

# Crons, jobs and providers

## Subrequest budget (read before adding a job)

A scheduled invocation shares **50 subrequests** (every database statement and every outgoing call); each Cron Trigger is its own invocation. The CPU limit is 10 ms on the Free plan. Keep the **Neon compute hours** in mind (100 CU-hours a month, a pause after 5 minutes without a query).

- **First (`0 */6 * * *`):** the refresh of titles (the list and up to 40; a TMDB title asks once for both languages, so 3 for a movie and 5 for a series, SAG-307), Wikidata (4), the sagas sync (1 idle, 4 the first time), the saga drafts (1). An invocation that called a provider also writes the count of those calls (`flushProviderCalls`, ADR-052): 1 more, so `refreshSubrequestBudget` is **40** and the first one is at most **49 of 50**. Nothing else may be added without lowering that budget.
- **Second (`30 */6 * * *`):** deletes old picture upload records, old contact messages and finished import jobs, rolls up the analytics of the days that are over and deletes raw events past 13 months (1 each, always), then the next episodes (at most 23): 28, plus the provider count: 29.
- **Third (`15 * * * *`):** `announceNewEpisodes` (1), then webhook delivery (claim 1, each event 2, clean-up 1; 20 events are 42): **43 of 50**, never measured under a full load. With the webhooks off it does not open the database. It calls no provider, so no count.
- **Fourth (`5,20,35,50 * * * *`, ADR-047):** the import queue, at most **46** (claim, budget, providers, the lookups and writes of two people, finish), and **47** with the count. A movie or a series looked up by name and year (ADR-049) costs up to 8 requests more and takes 3 of the 5 places of a run (`matchRowWeight`); a book or a manga (SAG-297) costs at most 2 and 1 and takes one place: mind both before raising `rowsPerRun`.

A new job that needs more goes in an invocation of its own (the Free plan allows 5 Cron Triggers; **4 are used**) or cuts something; fold database work into an existing statement as a CTE when you can.

## Jobs

- **`announceNewEpisodes`** (`server/db/episode-alerts.ts`, ADR-030) is ONE statement with data-modifying CTEs: it marks episodes whose `air_stamp` passed, queues one digest per endpoint, writes the notifications and prunes after 30 days. Who hears: an entry `in_progress` with the title's switch on and an endpoint that is on and asked for `episode.aired`. In-app notifications stop with `WEBHOOKS_ENABLED=false` (SAG-183).
- **In a queue job, mark a row done only after its write succeeded, and catch the failure per person** (SAG-241): each person's work has its own try/catch that counts a try on the rows, so one error does not stop the others and a row that always throws reaches `failed`. Units of a daily budget taken for a call that was never made go back.
- **A refused request is not a try** (SAG-301): the import queue asks `isRefusal` (`server/providers/http.ts`) before it counts a try, and lists a row the provider refused (a 400, a 422) at once as not found, its budget unit spent like a 404, since the same request would be refused again. `refresh-stale-media` counts a refused language like one the provider does not know (SAG-302): a TMDB title refused in both has TMDB's data removed only past 180 days (`expired`), not 150 like a 404, because a fault of our own request refuses every title at once (ADR-016); any other waits a day as `media.refresh_refused`. A title that answers in one language only is saved in that one and marked fresh, and for TMDB the synopsis of the other is emptied (`forgetSynopsisOf`, SAG-303) unless the answer brought it in its translations (SAG-307); when the other language was refused, not unknown, only past 180 days, for the same reason, unless the answer carried its name and synopsis (SAG-309). TMDB's 404 by id is the same in every language (asked 2026-12-01), so a Spanish 404 is a title gone, with no English request. A new queue job should ask it too. 401, 403, 408, 425 and 429 speak of our key, a ban or a busy provider, and stay a try: one bad key must not list every row of a file.
- **A test of a pause asserts the exact time**, not only that the row waits: a claimed row is leased 15 minutes, so a row paused until midnight also "waits" (compare `retry_at` with the midnight expression).

## Providers (sources and dates are in the ADRs)

Open Library about 3 requests a second; MangaDex about 5 a second, credit required, never called from the browser; TMDB data kept at most 6 months; Wikidata is CC0, stop on a 429; TVmaze is CC BY-SA, at least 20 calls every 10 seconds, credited; **Discord** (ADR-029): content up to 2000 characters, a 429 has `retry_after`, and a webhook that answers 404 must not be used again. Outgoing calls go to fixed hosts and never follow a redirect blindly.

- **Nothing of Google Books is ever saved or cached by us** (ADR-073): it is a fallback of the book search (`server/search/fallback.ts`), not a `MediaProvider`; `saveMedia` throws for `google_books` and the forms refuse it. Its results stay a section of their own, in Google's order, next to the "powered by Google" logo and each with a link to Google Books (its branding rules); a book Google rates mature follows the adult switch, asked through `maxAllowedMaturityRating` so Google cuts its own list. An image of a source whose terms bind it to its cache headers sets `followCacheHeaders` in `server/images/sources.ts`.
- **A catalog compares the characters of a query as it holds them** (SAG-286): TMDB found a Bengali or Devanagari title only with the same writing, split or joined, and no Thai title after NFKC. `providerQuery` (`server/search/normalize.ts`) is the one text the providers get; ask the real catalog before changing it.
- **Check in the mapper what a provider says before it is written** (SAG-282): many rows go in one statement, so one value Postgres refuses stops them all. A year is `titleYear` (1000 to 2200, as the tables take; books and early films are old), an air date is `airDay` or `airMoment` of `server/db/storable-dates.ts` (1900 to 2200, owner 2026-11-26), and a text is cut with `firstCharacters`, never `slice`. JavaScript reads 30 February as 2 March: check a day against the calendar.
- **A number of a provider is checked like its dates** (SAG-284, tried on the real Postgres 2026-11-27): the number of a season or an episode goes through `partNumber` (a whole number from 0 that an `int` takes), a number said twice keeps its first part, because `ON CONFLICT DO UPDATE` cannot touch a row twice in one statement, and a length over 100,000 minutes is "not said". A schema of an answer that requires a field of each item of a list refuses the whole list for one bad item: leave the item out in the mapper instead.
- **An empty synopsis of TMDB replaces the one we hold; another source's never does** (SAG-308, `saveMedia`): TMDB's answer by its id is the truth in both languages and its data lasts 6 months, while an empty description of another source can be a gap of one answer. A language TMDB did not send at all stays "not asked" and keeps its text.
- **A picture address is stored only when the image proxy would serve its file name** (SAG-287, `isServedFile` of `server/images/sources.ts`), asked about the name before the address is built. Do not check the finished address with `imageSrc`: `new URL` drops new lines and a null character at the end, and leaves a query out of the path, so a string Postgres refuses would pass (tried 2026-11-27).
- **A title, a creator or the name of a season or episode from a catalog goes through `providerLineOrNull`, a synopsis through `providerTextOrNull`** (SAG-285 and SAG-287, `server/http/form-text.ts`), not `cleanLine`: that rule is for what people type. On the 1.5 million original titles of TMDB it changes 1,333, against 155 for this one (counted 2026-11-26), mostly by taking out joiners that Persian and several scripts of India are written with, so a title typed correctly matches worse. In a title or a creator a control code becomes a space; a synopsis follows `cleanLongText`, which takes it out. A file name or an address is not cleaned as a text. An empty title never replaces the one the database holds (`saveMedia`).
