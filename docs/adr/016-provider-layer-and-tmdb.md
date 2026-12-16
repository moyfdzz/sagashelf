# ADR-016: The provider layer and TMDB

- **Status:** Accepted (refines [ADR-005](005-providers-and-licensing.md) for TMDB)
- **Date:** 2026-10-25
- **Implementation:** Done for the interface, the HTTP client and the TMDB adapter (SAG-13). The search (SAG-15) and the detail pages (SAG-17) call it.
- **Tickets:** SAG-13, SAG-15, SAG-17, SAG-23, SAG-31
- **Related:** [ADR-004](004-search-strategy.md), [ADR-005](005-providers-and-licensing.md)

## Context

ADR-005 chose the sources and left one thing open: TMDB's terms page could not be read, so its rules on caching and storage were unknown. They were read on 2026-10-25 (<https://www.themoviedb.org/api-terms-of-use>), and one of them changes the design.

## What TMDB's terms say (read 2026-10-25)

- **Non-commercial use only.** A paid app is commercial. The project stays free and without ads (ADR-005).
- **Attribution:** the TMDB logo, less prominent than ours, and the notice that the product "uses TMDB and the TMDB APIs" and "is not endorsed, certified, or otherwise approved by TMDB". It goes on the credits page (SAG-31).
- **Caching is limited to 6 months.** The terms forbid keeping any information obtained from TMDB longer than that. After the end of the license, all of it, cached copies included, must be deleted.
- **Not allowed:** using TMDB as an image host, making "derivatives" of its content, and using its content to train or validate ML or AI systems.
- **Rate limit:** the developer documentation says about 40 requests per second, not fixed, and asks clients to handle 429 (<https://developer.themoviedb.org/docs/rate-limiting>, read 2026-10-25).

The terms say they can change at any time. This record is true only until the next time somebody reads them.

## Decision

- **One interface, `MediaProvider`** (`server/providers/types.ts`): `search`, `getById`, `getParts`, optional `trending`, the types it covers and the attribution it owes. A source is added or replaced without touching the app. Every provider returns the same `NormalizedMedia`, with its id in the source as `(provider, id)`.
- **A shared HTTP client** (`server/providers/http.ts`): a 2.5 s timeout, up to two retries of a GET with a random pause (200 ms, then 400 ms), a token bucket per provider, a circuit breaker (five transient failures in a row open it for 30 s, then one call tests it), and a `User-Agent` with the app and `contact@sagashelf.app`. Only timeouts, network errors, 429 and 5xx are retried and count against a provider: a 404 or a 401 does not. The state lives in each Worker instance, because instances share no memory, so the limit slows a provider down and is not an exact quota. Errors carry the provider and the kind, never a URL, a header or a body.
- **TMDB** (`server/providers/tmdb/`): movies and series from its two endpoints. **Anime is a classification, not an endpoint:** a movie or series with the Animation genre that was made in Japan (`origin_country` on series, `original_language` `ja` on movies). The external id keeps the kind, `movie/603` or `tv/1396`, because TMDB numbers movies and series separately. Seasons and episodes use `append_to_response` (20 seasons per call), so a long series costs a few calls and not one per season (a Free-plan Worker may make 50 subrequests per invocation). Language is `es-MX` or `en-US`. The token is the **API Read Access Token** and goes in an `Authorization` header, never in the URL, so it cannot end up in an error or a log.
- **The secret** is `TMDB_READ_ACCESS_TOKEN`, a Workers secret, optional in `server/env.ts`. Without it no provider exists and the search answers from the database.
- **An outage degrades, it does not break.** `searchAll` asks every provider that covers the type at once and lists the ones that failed; the others still answer. TMDB asks for movies and series separately, and if one of the two fails the other still answers.
- **The 6-month rule.** `media_items.fetched_at` (migration `0006`) holds when a provider last gave us the row, and `saveMedia` sets it on every refresh. `findStaleMedia` lists the titles older than 150 days (30 days before the limit) so a job can refresh them. The job that does it runs from the Cron Trigger (SAG-54, [ADR-007](007-background-work-cron-and-outbox.md)). A title that a person has in their library is refreshed, never deleted, because deleting it would delete the entries that point to it.
- **Saving is atomic and safe under concurrency.** `saveMedia` is one statement that claims the external id first (the unique index makes a second request wait and then update), so the same new title arriving together makes one row. `saveParts` is one statement too.
- **Posters** are stored as the TMDB image URL (size w500). They are shown only through the image proxy of SAG-17 ([ADR-017](017-media-pages-and-image-proxy.md)), which serves them from our own origin, so the CSP did not need another origin. Nothing in a browser calls TMDB.

## Alternatives considered

- **Keep TMDB data forever.** Simpler, but it breaks the 6-month rule. Rejected.
- **Store only ids and fetch every time.** It keeps no TMDB data, but the search and the library would depend on TMDB for every page and would go down with it. Rejected: the 6-month cache is allowed.
- **The v3 API key in the query string.** TMDB accepts it, but a key in a URL ends up in logs and error messages. The read access token in a header avoids that.
- **One request per season.** Simpler, and it would break the subrequest limit on a long series.

## Consequences

- Everything TMDB gave us has an age, and something has to refresh it before 6 months. The Cron Trigger refreshes the titles older than 150 days, and a visit to a title page refreshes it too (ADR-017).
- If the TMDB license ended, all rows from TMDB would have to be removed or have their TMDB fields cleared. The external ids make them easy to find.
- The breaker and the limiter are per instance. If TMDB ever answers 429 in practice, a shared counter (a Durable Object or KV) is the next step.
- A title is stored in the language it was fetched in (`title`) and its synopsis is kept per language. Fetching it in the other language later adds that synopsis and replaces the title with the newer one.

## Open questions

- Whether TMDB treats a search engine of our own over a cache as a "derivative". The terms do not say; the cache is within the 6 months.
- Posters: the terms do not address images beyond the ban on using TMDB as an image host. The proxy of SAG-17 must not store them.
- The credits page and the logo are SAG-31. Until it exists, the notice is not shown anywhere, and nothing calls TMDB yet.

## Update (SAG-185, 2026-11-10)

The shared client reads an answer with a byte limit (5 MB by default, `maxBodyBytes`): a body over it is refused as `invalid` without being read to the end, and the image proxy does the same with its 2 MB. A call can pass a Zod `schema` with the fields that are read; an answer that does not fit it is a `ProviderError` of kind `invalid`, is not retried and does not count against the circuit. TMDB uses it (a title needs an `id`, a list of results must be a list). The other clients are not validated yet. TMDB allows 15 MB, because the seasons of a long series come with their episodes. An `invalid` answer closes the circuit like a 404 does: the provider answered. Wikidata labels are cut at 300 characters.

## Update (SAG-180, 2026-11-11)

Capacity of the 6-month rule, measured on the production database on 2026-11-11: 252 titles have TMDB data, all fetched less than 30 days ago, and the oldest `fetched_at` is 2026-10-31. The refresh job takes 5 titles per run and the first cron runs 4 times a day, so at most 20 titles a day. A title is a candidate at 150 days, which leaves 30 days before the 180 day limit: about 600 titles. 252 titles are refreshed in about 13 days, so the rule is met today without a code change. The first titles reach 150 days around 2027-03-30.

Two gaps remain, and SAG-180 stays open for them. If many more titles are saved (the open question of 300 new titles a day in ADR-035), the 600 title margin is passed within days and the batch size or the order of candidates must change first. A title TMDB no longer has (a 404) is retried every 24 hours with no limit and keeps its TMDB data past 180 days; the rule for it is not written yet.

## Update (SAG-180, rule for a title TMDB no longer has, 2026-11-11)

When the refresh job asks TMDB for a title that is past 150 days (`refreshAfterDays`) and TMDB answers 404, the job removes what TMDB sent (`removeProviderData`) instead of retrying it every 24 hours for ever. The synopsis, authors, length, genres, poster and popularity are emptied, and the titles and air dates of its seasons and episodes too. The row, its names in both languages and its parts stay, so the library entries that point to it, including those of people who hold it, are not lost. This holds for a title in a library as well: the 6 months rule goes first.

The row is left as "asked, nothing known" and `fetched_at` is set to now, so it leaves the batch and is asked again only after another 150 days; if TMDB has it back by then, it is filled again. A title younger than 150 days that TMDB answers 404 is still retried every 24 hours, and an error that is not a 404 never removes anything. Sizing the batch for the 300 titles a day of ADR-035 is not part of this rule and stays open.

## Update (SAG-180, sizing of the refresh, 2026-11-11)

What the refresh can carry, from the code as it is today. The refresh runs in the first Cron Trigger (`0 */6 * * *`, 4 times a day) with 5 titles a run, so **20 titles a day**. Four of the 5 Cron Triggers the Free plan allows are in use, and each invocation has its own 50 subrequests (limits read in ADR-001 on 2026-10-20; read them again before relying on them).

A title is refreshed again every 150 days, so the refresh must carry as many titles a day as are first saved a day, once the first ones reach 150 days (the first TMDB titles do around 2027-03-30):

| Titles saved a day | Refreshes needed a day, from day 150 | Against 20 a day |
| ------------------ | ------------------------------------ | ---------------- |
| 20                 | 20                                   | no margin        |
| 50                 | 50                                   | 2.5 times short  |
| 100                | 100                                  | 5 times short    |
| 300                | 300                                  | 15 times short   |

300 is the daily cap of one person (ADR-035), not the expected total. Today 252 titles are held. The other limit is a burst: titles saved together become due together, and in the 30 days between day 150 and day 180 the refresh carries 600, so a single import of more than 600 TMDB titles passes the 6 months for the rest.

What happens past the limit is not silent any more: a title TMDB still has but that was not refreshed in time keeps its data past 180 days (the gap this update does not close), and a title TMDB no longer has is emptied by the rule above.

Levers, in the order they cost least; none is chosen:

1. A fifth Cron Trigger for the refresh alone (the last one the Free plan allows): it has its own 50 subrequests, so as many titles a run as the first one, and every 30 minutes would carry about 240 a day. It keeps the Neon compute awake more often (ADR-012).
2. The paid Workers plan: more subrequests per invocation, so a bigger batch. Read its limits when it is decided.
3. Fewer provider calls a title: each title asks TMDB twice (one a language). One call with both languages would nearly halve the cost; the answer of TMDB for that has to be checked. **Done in SAG-307** (update below).
4. Refresh only the titles that are in a library or were visited, and empty the rest as the 404 rule does. It needs a decision on what a catalog title nobody holds should show.

The decision stays with the owner, and no code changes until the real rate of new titles is known. `server/db/title-budget.ts` already says how many titles each person saved a day, so the rate can be read after some weeks of use.

## Update (SAG-302, a request TMDB refuses, 2026-11-30)

The rule of SAG-180 said that an error that is not a 404 never removes anything. A request TMDB refuses (a 400 or a 422, `isRefusal`) is now read like a title it does not know, since the same request would be refused again: it is logged as `media.refresh_refused` with its status, and tried again after 24 hours. A 401, 403, 408, 425, 429, a 5xx, a timeout or a network error are unchanged (`media.refresh_failed`).

A refusal can also come from a fault of our own request (a parameter TMDB stops taking, a client change), which would refuse every title at once. So a title TMDB refuses in both languages has its TMDB data removed only once it is past the **180 days** TMDB allows (`providerDataMaxAgeDays`), not from 150 as a 404 is: a fault of ours then removes only data that had to go anyway, and a real refusal does not keep TMDB's data past its limit (owner, 2026-11-30). A title TMDB does not know in one language and refuses in the other is held to the 180 days of a refusal, the safer of the two. The line of the removal (`media.refresh_removed`) carries the status when a refusal caused it.

## Update (SAG-304, a write that fails after TMDB answered, 2026-12-01)

When TMDB does not know or refuses a title, the job writes once: it removes the data or notes the try. If that write fails, the line is `media.refresh_write_failed` with what was attempted (`remove` or `note`), the reason (`missing` or `refused`), whether the note after a failed removal was saved (`noted`), the status of a refusal and the error's name, not `media.refresh_failed`, which stays for a provider that did not answer. A failed removal still notes the try (SAG-180), so a title whose removal keeps failing waits a day instead of taking a place in every run; a failed note is not tried a second time. Every write is counted against the subrequest budget.

## Update (SAG-303, a title TMDB knows in one language only, 2026-12-01)

Until now a title TMDB answered in one language and did not know (or refused) in the other was only noted as tried: the answer that arrived was thrown away, so a stale title in that state was never refreshed nor removed and kept TMDB's data past 180 days. The owner chose (2026-12-01) to save the language that answered:

- The answer is saved with `saveMedia` and the title is marked fresh, so it is not asked again every day. Everything that does not depend on the language (poster, genres, length, popularity, status, seasons) is refreshed with it. The line is `media.refresh_one_language` with the language that did not answer (`missing`), the reason (`missing` or `refused`) and the status of a refusal; the title counts as refreshed.
- The language that did not answer keeps its name, as the removal of SAG-180 keeps the names. For TMDB its synopsis is emptied in the same statement (`forgetSynopsisOf`), since it could not be refreshed and would otherwise stay past the 6 months. The next refresh, 150 days later, asks both languages again and fills it if TMDB answers.
- When the language that did not answer was refused (a 400 or a 422), not unknown, this happens only once the title is past the **180 days** (`expired`); before that the try is noted as `media.refresh_refused`, as before. A fault of our own request in one language (TMDB stops taking `es-MX`, say) would otherwise empty the synopsis of that language in every title the job reaches and stop asking for 150 days: the reason SAG-302 holds a refusal to 180 days (found in the review of SAG-303).
- Other sources follow the same rule but keep the synopsis of the other language: they set no time limit.

A title TMDB does not know or refuses in both languages is unchanged (the rules of SAG-180 and SAG-302).

## Update (SAG-307, one request a title for both languages, 2026-12-01)

Lever 3 of the sizing above is done. Since SAG-49 and SAG-295 a TMDB title opened by its id carries the name and the synopsis of the other language in `translations`, the same text TMDB answers in that language (SAG-295 compared 97 titles). So the refresh asks TMDB in Spanish only, and saves both languages from that one answer (`bothLanguagesById`, `askLanguages` in `server/jobs/refresh-stale-media.ts`). Status, genres, length, popularity and seasons do not depend on the language. The poster does: TMDB picks it by the language asked. Before, the Spanish answer was saved last and its poster won, so the poster kept is the same.

- English is asked too only when the Spanish answer lacks its name or its synopsis (no `en-US` entry in `translations`), when Spanish is not known (until SAG-309: a Spanish 404 is now a title gone), or when it is refused. Without that second request a title with no English entry would stay "not asked" in English, and the job would pick it every day. A failure that is not a refusal (our key, a busy TMDB) fails the title at once: English is not asked after it.
- The one-language case of SAG-303: the language that did not answer keeps the synopsis that came in the other answer's `translations`. That text was just sent by TMDB, so it is fresh for another 6 months. `forgetSynopsisOf` empties the synopsis only when no text for that language arrived. An entry that only says "no synopsis" does not count: that empty text never replaces one we hold, so the old text would stay past the 6 months (found in the review). (Since SAG-308 it does replace it: update below.) A refusal before 180 days still saves nothing, as SAG-302 decided (since SAG-309, unless the other answer carries the refused language: update below).
- Cost of a title: 1 request and 1 save for the details, instead of 2 and 2. A movie spends 3 subrequests and a series 5. `refreshBatchSize` is 10, and the budget check stops the run. That check now holds the real worst case of a title (`titleCost` 15: every request of a series of up to 20 seasons tried 3 times), not 12, so a run that ends on a title whose calls are all retried no longer passes the 40. Within the same 40 of `refreshSubrequestBudget` a run asks about up to 9 movies or 5 series, instead of 5 movies or 4 series: about 20 to 36 titles a day instead of 16 to 20. The test of the budget counts the requests and statements of a full run. The other levers of the sizing stay open.
- Other providers are unchanged: they are asked in both languages at once.
- Each request of a title has its own 20 seconds (`requestTimeoutMs`), not one 20 seconds for the whole title, because the two TMDB requests now go one after the other.

## Update (SAG-308, an empty synopsis of TMDB, 2026-12-01)

Since SAG-47 an empty synopsis (`""`, "asked, nothing there") never replaced a text we hold (ADR-017). For TMDB that broke the 6 months: when TMDB removed or emptied a synopsis, the old text stayed, the row was marked fresh, and every later answer was empty too, so the text was never refreshed nor removed (found in SAG-307).

The owner chose (2026-12-01):

- **TMDB only.** `saveMedia` puts the empty text of a TMDB answer after the synopsis we hold, so it replaces it, in the language asked and in the other one (`noSynopsisIn`). Only when TMDB sent a synopsis field that is empty: the schema of an answer requires only its `id`, and an answer that left `overview` out, or a translation with no readable texts, says nothing and empties nothing (found in the review). TMDB's answer by its id is the truth in both languages, and its data has the 6-month limit. A new text still wins over an empty one, and a language TMDB did not send (no entry in `translations`) is still "not asked" and keeps its text.
- **Other sources keep the old rule:** they have no time limit, and an empty description of MangaDex or Open Library can be a gap of one answer.
- **No clean-up of production:** the oldest TMDB data was saved in October 2026, so none is past the 6 months, and the refresh at 150 days applies the new rule first.

The search never saves a title, so only the visit (`importMedia`) and the refresh go through this. Tested on the real Postgres in `db/media-store-synopsis.integration.test.ts`.

## Update (SAG-309, fewer requests for a refused or unknown title, 2026-12-01)

Two trade-offs that SAG-307 kept on purpose. The owner chose (2026-12-01):

- **A refused language that the other answer carries is saved at once.** When TMDB refuses the Spanish request (a 400 or a 422) and the English answer carries the Spanish name and synopsis (a text, or an entry that says there is none) in its `translations`, the title is saved like one that answers in one language, before the 180 days too, and marked fresh. The reason of SAG-302 (a fault of our own request would empty the synopsis of every title) does not hold, since nothing is emptied that TMDB did not just send. The line is still `media.refresh_one_language` with `reason: "refused"` and the status, so a refusal can be seen. When the other answer lacks the name or the synopsis, the title is held to the 180 days, as before. Such a title cost 2 requests and 1 statement every day from day 150 to day 180; now it costs them once.
- **A Spanish 404 is a title gone, with no English request.** TMDB's 404 by id does not depend on the language: asked on 2026-12-01 with the app's token, three unknown ids (`movie/1`, `movie/999999999`, `tv/999999999`) answered 404 (`status_code` 34) in `es-MX`, `en-US` and a made-up `xx-XX`, and three known titles answered 200 in all three. The other cases where `getById` gives nothing (an id we cannot read, a title TMDB flags adult) do not depend on it either. So a title gone costs 1 request, not 2, and follows the rule of SAG-180 (removed from 150 days). A title TMDB refuses in Spanish and does not know in English is still held to the 180 days of a refusal. The risk accepted: a false 404 of one request (a fault of TMDB's cache, say) now removes a stale title's data, where before an English answer saved it; a 404 in both languages already did, and the next visit of the title (`importMedia`) asks TMDB again (found in the review).
- Both rules are TMDB's only (`bothLanguagesById`): another source asks both languages at once and keeps the hold of a refusal, as before.

## Update (SAG-332, a bigger refresh on Workers Paid, 2026-12-16)

The account moved to Workers Paid on 2026-12-15 ([ADR-088](088-workers-paid.md)), so a scheduled run has 10,000 subrequests instead of 50. The refresh was sized for 50: 20 to 36 titles a day, 600 to 1,080 in the 30 days between 150 and 180 days, while one person may save 300 titles a day (ADR-035). From about 2027-03-30, when the first titles reach 150 days, an import bigger than that would pass the 6 months for the rest.

- `refreshBatchSize` is **100** a run, four runs a day: about **400 a day**, 12,000 in the 30 days. The test of the budget asks a full batch of movies and of series and checks that four runs carry at least 300.
- `refreshSubrequestBudget` is **1,600**, a guard and no longer the size: a full batch of the worst titles (`titleCost` 15) fits. It is still read from the clients' count, so retries are counted (SAG-182).
- A run has **5 minutes** (`refreshTimeLimitMs`) and starts a title only when a minute, its worst case (three steps of 20 s), is left. Wikidata, the sagas sync and the drafts run after it in the same trigger.
- When a provider's circuit is open, or its client gives up waiting for a place (`rate_limited`), the run **skips the rest of that provider's titles without noting them**: each would otherwise wait a day for a fault of the provider. Each provider has its own circuit, so the titles of the others go on. The titles that failed before the circuit opened are noted as before. The rules of SAG-180, SAG-302 and SAG-309 for removing data are unchanged.
- A title costs about 1 s (estimated: 1 or 2 requests for the details, 2 for the seasons of a series, 2 or 3 statements one after another), so a full run is about 2 minutes; the first runs are to be read in Observability (`media.refresh_batch`: wall time, CPU, outcome) and written here.
- If the account went back to Workers Free, these runs would pass its 50 subrequests.
- Production on 2026-12-16 (`/admin/stats`): 1,511 distinct titles in libraries, almost all from TMDB (1,136 movies, 258 series, 114 anime in the owner's library), most of them saved by imports in a few days. At the old 20 to 36 a day they would take 42 to 75 days to refresh, more than the 30 days between 150 and 180; at 400 a day, about 4.
