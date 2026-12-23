# ADR-080: The number of volumes of a manga, from MangaUpdates and Wikidata

- **Status:** Accepted. MangaUpdates as the source of the number is superseded by [ADR-089](089-mangaupdates-off.md) (it refuses the Worker, so it is switched off and Wikidata is the only source); the rest stands.
- **Date:** 2026-12-07
- **Implementation:** Done (SAG-327): the MangaUpdates client (`server/providers/mangaupdates`), the id of the series from MangaDex, the job of the second Cron Trigger, the number of Wikidata in its lookup, and the table `media_mangaupdates` (migration `0055_volume_counts`). Showing the volumes is SAG-68 ([ADR-081](081-manga-volumes.md)).
- **Tickets:** SAG-327, SAG-68
- **Related:** [ADR-005](005-providers-and-licensing.md) (providers and their terms), [ADR-022](022-manga-mangadex.md) (manga through MangaDex), [ADR-021](021-books-open-library.md) (Open Library), [ADR-025](025-wikidata.md) (Wikidata), [ADR-027](027-tvmaze-next-episode.md) (the second Cron Trigger)

## Context

SAG-68 lists the volumes of a manga on its page. Open Library has one work per volume and the titles of some of them, but with gaps: on 2026-12-07 it had Chainsaw Man 1 to 11 of 24 and five volumes of Frieren of 15. To show every volume (1 to N) the page needs the number of volumes, and no source we used had it:

- MangaDex leaves `lastVolume` empty (Chainsaw Man, Frieren and One Piece, read 2026-12-07) and has no ISBN.
- Wikidata has it as "number of parts of this work" (`P2635`) on 5,436 of its 18,668 manga series (29%), and it lags: One Piece said 111 when 116 were out.
- AniList and MyAnimeList stay rejected for the reasons in ADR-005.

MangaUpdates (Baka-Updates Manga) had the right number on the three series checked, and the owner chose it as a provider with credit on `/credits` (2026-12-07).

## Decision

**MangaUpdates gives the number, Wikidata is the fallback.** Both are kept, each in its own place, and the page that shows the volumes (SAG-68) prefers MangaUpdates.

**The id of the series comes from MangaDex.** The manga record of MangaDex has the link `mu`: the id of the series in base 36, seven characters (`njeqwry` is 51239621230, the id the API takes). The staff of MangaUpdates confirmed that the seven-character strings are the base 36 of the new id. 299 of the 300 manga MangaDex follows most had one (2026-12-07). So there is no search by name and no guess: a manga without the link has no number from MangaUpdates. The id is kept in `media_items.cross_ids` as `mangaupdates`, with the AniList and MyAnimeList ids, in decimal. An id of up to six digits is the old numbering of MangaUpdates and is left out. Wikidata also has the id (`P11149`, on 3,650 series), but MangaDex covers more and comes in the call we already make, so it is not read.

**The number is read from the text of `status`.** `GET /v1/series/<id>` has no field for it. Editors write it in `status`, for example `116 Volumes (Ongoing)`, or `24 Volumes (Complete)` followed by a blank line and one line per part, or `200 Chapters + Prologue (Complete)` with `15 Volumes (Complete)` on the next line. The rule: in the first block of the text (before its first blank line), the first line that starts with a number and "Volume" or "Volumes". The number must be a whole number from 1 to 1,000, or it is not kept. A webtoon counts chapters only and gets no number. On the 40 manga MangaDex follows most (2026-12-07) the rule read a number for all 40, among them lines such as `4 Volumes // 124 Chapters (Ongoing)` and `17 Volumes | 94b Chapters (Ongoing)`, and 10 were complete. The field `completed` is about the scanlation, not the volumes (a series of two volumes that are out said `false`), so "all out" is `(Complete)` on that same line.

**A job of the second Cron Trigger asks 8 series a run** (`refreshVolumeCounts`): the list, one call per series and one save are 10 subrequests, so that invocation goes from 30 to 40 of its 50. The client does not retry, and the job takes only the series that fit in what the jobs before it spent (`seriesWithinBudget`): on a bad day TVmaze's retries can take 43, and then no series is asked (`volumes.budget_spent`). That is 32 series a day; those in somebody's library go first. A series is asked again in 30 days while it is coming out, never once its volumes are all out, and at once when MangaDex gives another id. A failure keeps what we knew and waits a day. A 429 stops the run, since the staff banned an app that asked the same series every few seconds.

**The manga saved before** get the id from the refresh job, which asks MangaDex once more for a manga fetched before `mangaupdatesIdsSince` (2027-01-01) that has none. A manga saved after the change without a link is asked once a day until that day; none is left out if the change is deployed before it.

**Wikidata's number comes with the lookup** that already runs (`P2635`, in the same query, so no new subrequest; `wdt:` gives only the statements of the best rank, and of several the largest is kept) and is kept in `media_wikidata.volume_count` for a manga only. A manga found before is looked up once more (`volumes_checked_at`), like the TVmaze id of SAG-90; a lookup that misses keeps the item we held, and the sagas built on it.

**Switched on by `MANGAUPDATES_ENABLED=true`**, a plain Workers variable like the other providers, unset in CI and in previews. No new origin in the CSP: only the server calls it.

### The terms of MangaUpdates (read 2026-12-07)

There are no terms of service: `https://www.mangaupdates.com/terms.html` answers 404. The rules are the Acceptable Use Policy of its API, at <https://api.mangaupdates.com/>:

- "You will credit MangaUpdates when using data provided by this API." The credits page does.
- "You will use reasonable spacing between requests so as not to overwhelm the MangaUpdates servers, and employ caching mechanisms when accessing data." One call a second, a few series every six hours, and the number is kept.
- It forbids using its data to deceive or defraud users, assist an illegal action, create spam or damage the database. "We reserve the right to change this policy at any time." It warrants neither availability nor correctness.
- "Most API functions are public and do not require an account." The series record answered without a token.

Nothing in it is about commercial use, storing data or building another tracker. In the official forum thread of the API, the staff said reads (GETs and most searches) are not limited beyond the protection against floods, which answers 429, and that the API was designed to be used by a backend service. No number of calls is published.

### Kitsu is not used

Its terms of use (version 1.0 of 2016-12-01, at <https://kitsu.app/terms>, pasted by the owner on 2026-12-07 because the page refused an automated read) forbid copying or using its content apart from its own services and creating derivative works (1.3), say that the compilation of its content is its exclusive property, put its API under "a separate set of terms available upon request", and forbid data mining without written consent (4). Its data was also the poorest: a number of volumes for Chainsaw Man only, and an old one (11).

## Alternatives considered

- **Open Library alone.** Its gaps would show as missing volumes, and an alert of a new volume (SAG-103) would have nothing to compare with.
- **Wikidata alone.** It knows 29% of the series and lags on the long ones.
- **A search of MangaUpdates by name, year and author** for a manga without the id. Not needed: MangaDex gave the id for 299 of 300.
- **Wikipedia's lists of chapters**, which have each volume with its date and ISBN (CC BY-SA). Reading the tables of each page breaks easily; left for later if the dates are ever needed.
- **A column of the source on `media_items`.** A table per source keeps both numbers and their dates, and the page chooses.

## Consequences

- MangaUpdates is a new dependency that can change its policy at any time. If it says 429, the job stops for the run; if it changed its terms, setting the variable to `false` stops every call and the numbers already kept stay.
- The number is what editors type in a free text. A new way of writing it gives no number, never a wrong one, as long as it does not start a line with a number and "Volumes".
- A row of `media_mangaupdates` stays when MangaDex drops the `mu` link of a manga. The page of SAG-68 shows its count only while `series_id` is the id that `cross_ids` holds.
- A finished webtoon (no number of volumes) is asked again every month, like a series coming out: the status gives nothing to tell it apart. Watch `noCount` in `volumes.batch`.
- A manga MangaDex gives without a `mu` link is asked of MangaDex once a day until `mangaupdatesIdsSince`, a few weeks; the titles past their time go first, so it delays no refresh.
- The number of MangaUpdates is the one of the original edition (Japanese for a manga). A Spanish or English edition can have fewer volumes out.

## Open questions

- Whether to write to the contacts of MangaUpdates (on the API page) to confirm the use. Offered to the owner; it does not block this.
- How many of the manga of production get a number, **not measured** until the first runs: the query is in the edge setup, section 21.

## References

- MangaUpdates API and its Acceptable Use Policy, <https://api.mangaupdates.com/> (read 2026-12-07)
- MangaUpdates forum, "MangaUpdates API Comments/Suggestions/Bugs", <https://www.mangaupdates.com/topic/4sw0ahm/mangaupdates-api-comments-suggestions-bugs> (pages 1 to 4 read 2026-12-07)
- MangaUpdates forum, "Tachiyomi users please read this", <https://www.mangaupdates.com/topic/ug4qow5/tachiyomi-users-please-read-this> (read 2026-12-07)
- Kitsu terms of use, <https://kitsu.app/terms> (version 1.0, 2016-12-01; read 2026-12-07)
- Wikidata properties `P2635` (number of parts of this work) and `P11149` (MangaUpdates manga ID), read through the query service on 2026-12-07

## Update (SAG-339, bigger runs on Workers Paid, 2026-12-16)

Workers Paid (ADR-088) took away the 50 subrequests the second Cron Trigger shared, so `seriesWithinBudget` and `volumes.budget_spent` are gone and a run asks **50 series** (`seriesPerRun`), 200 a day, about a minute at one call a second. The owner chose 50 and not more (2026-12-16): MangaUpdates publishes no limit and banned apps that asked too often, so going higher is the owner's call.

- **One retry** on a 5xx, a timeout or a network failure (`retries: 1` in the client). Before, a failed series waited a day to save a subrequest. A 429 is still never retried: it opens the circuit at once (`stopOnStatus`) and stops the run.
- **A time limit of 3 minutes** (`volumesTimeLimitMs`): a series starts only while its timeout is left (23 s, `mangaupdatesCallMs`: two tries of 10 s, the pause and the waits for a place, so a MangaUpdates that hangs still opens the circuit), and the series not asked keep their turn (`volumes.time` in the log).
