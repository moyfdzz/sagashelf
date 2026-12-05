# ADR-004: Search strategy: local first, parallel typed fan-out, fallbacks, caching

- **Status:** Accepted
- **Date:** 2026-10-20
- **Implementation:** Partial (SAG-15): movies, series and anime through TMDB. Books and manga wait for SAG-14, and the "search more sources" button for a second provider. See "How it was built" at the end.
- **Tickets:** SAG-15, SAG-13, SAG-14, SAG-16, SAG-17, SAG-49, SAG-288, SAG-318, SAG-67 (the Google Books fallback, [ADR-073](073-google-books-fallback.md))

## Context

A purely sequential search (provider A, then B, then C) adds every provider's latency together and fails slowly. Providers also differ in coverage, limits and terms (ADR-005). The app runs on the Workers Free plan, which has a limit of **50 subrequests per invocation** (calls to the Cache API count too), so a search cannot call everything for every keystroke.

## Decision

The pipeline, in order:

1. **Normalize** the query (trim, Unicode NFKC, lowercase, remove accents) and read the selected type (all, anime, movies, series, books, manga).
2. **Search our own database first** (`tsvector` plus `pg_trgm` similarity, with a popularity boost). If there are enough good hits, answer immediately. Target: p95 under 150 ms.
3. **Cache.** An edge cache keyed by query, type and language (about 24 hours) and a negative cache for empty results (about 1 hour).
4. **On a miss, fan out in parallel, only to the providers that cover the chosen type**, each with its own timeout (about 2.5 s) and a circuit breaker. Return what arrived when the overall deadline (about 3 s) is reached.
   - movies, series, anime go to TMDB,
   - books go to Open Library, with Google Books as a sequential fallback,
   - manga goes to MangaDex plus the book providers.
5. **Merge, de-duplicate and rank.** Identity comes from external ids, ISBN and Wikidata QIDs, then title and year similarity. Ranking is exact title, then similarity, then popularity, then the user's language.
6. **Persist only what a user opens or adds**, never by harvesting, and only as far as each provider's terms allow (see the constraints below).
7. An optional "search more sources" action replaces calling every provider every time.

Around the pipeline: per-user and per-IP rate limits, a query length limit, partial-result states in the UI ("some sources did not answer"), and per-provider latency metrics that feed the admin dashboard.

### Constraints that come from the providers' terms

These were read on 2026-10-20 (details and sources in ADR-005) and shape step 6 and step 4:

- **Google Books:** its terms forbid building databases or keeping permanent copies of returned content beyond what the cache headers allow. Google Books is therefore a **display-time fallback**; its content is not persisted as catalog data. Persisted book records come from sources without that restriction.
- **MangaDex:** the API cannot be hotlinked or called from a browser. Images and requests must go through our own proxy, and the request must carry a real `User-Agent`.
- **Rate limits are per IP, and Workers share egress addresses.** TVmaze allows at least 20 calls per 10 seconds per IP, Open Library 1 request per second (3 when identified with a `User-Agent` and an email), MangaDex about 5 per second. Each provider needs its own limiter and breaker.
- **Open Library** asks not to be used for bulk downloads or as a high-traffic backend, which also rules out pre-filling the catalog from it.

## Alternatives considered

- **Sequential fallback across all providers.** Simple, but latencies add up and one slow provider delays everything. Kept only inside one type, where a source backs up another.
- **Always fan out to every provider.** Wastes the subrequest budget, hits rate limits, and shows irrelevant results. Rejected.
- **Copy provider catalogs into our database ahead of time.** Fast searches, but most providers' terms forbid bulk collection or storage (ADR-005), and it would make us a mirror. Rejected.
- **Call providers from the browser.** Would expose keys, and MangaDex does not allow it. Rejected.

## Consequences

**Good**

- Repeated searches are served from the database or cache. A slow or failing provider never blocks the others.
- Provider cost, rate limits and terms are contained behind the adapter layer.

**Costs and risks**

- Several moving parts (cache, breakers, merging) must be tested together: timeouts, an open breaker, and partial results.
- The subrequest limit bounds how many providers and cache calls one search can make, so fan-out stays small and the cache layer should be cheap.

## Open questions

- **Does the Cache API work on `*.workers.dev`?** Cloudflare's documentation says it works on custom domains and does not mention `workers.dev`. Test it on a deployed Worker, or wait for the custom domain (SAG-7), before relying on the edge cache. Without it, the database acts as the cache.
- **Resolved: the Workers Rate Limiting binding works on the Free plan** (SAG-7, checked on a preview), but it is approximate and per Cloudflare location, so it slows abuse down and is not an exact quota ([ADR-011](011-edge-security-and-domain.md)).
- The exact persistence rule per provider, once the TMDB terms page has been read in full (see ADR-005).

## References

- Ticket SAG-15 (Linear)
- Cloudflare Workers limits, <https://developers.cloudflare.com/workers/platform/limits/> (read 2026-10-20)
- Cloudflare Cache API, <https://developers.cloudflare.com/workers/runtime-apis/cache/> (read 2026-10-20)
- Cloudflare Rate Limiting binding, <https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/> (read 2026-10-20)
- Provider pages listed in ADR-005

## How it was built (SAG-15, 2026-10-25)

- **The pipeline** is `server/search/pipeline.ts`: normalize, the database (`server/db/search-local.ts`), the cache (`server/search/cache.ts`), then `searchAll` to the providers (`server/providers/search-all.ts`), merge and rank (`server/search/merge.ts`). Each part that fails (the database, the cache, one provider) is skipped and the others still answer.
- **Local search** uses the `simple` full-text document, with the last word allowed to be unfinished (`one pie` finds `One Piece`), and `pg_trgm` similarity (`pokemn` finds `Pokémon`), on titles and original titles without accents. Titles of type `custom` never come out of it. "Enough good hits" means five titles that are exact or at least 0.6 similar; fewer than that, and the providers are asked too.
- **The cache** keeps what the providers answered for one query, type and language: one day, and one hour when the answer was empty. A partial answer (some provider failed) is not kept, because it would hide the titles of the one that failed. It is the Workers Cache API behind a wrapper that never throws, so a host without it just has no cache.
- **The deadline** is 3 s for the whole search, passed to every provider as a signal and also raced against it, so a provider that ignores the signal cannot hold the search. Each provider keeps its own timeout and circuit breaker (ADR-016).
- **Metrics** are one JSON line per provider and search (`search.provider`, with the provider, milliseconds, whether it answered, the type and the length of the query). The text that was searched is never logged. The admin dashboard (SAG-26) will read them from Workers Logs.
- **The page** `/search` works without JavaScript (a plain GET form). With it, suggestions come from the same page after 350 ms without typing and from two characters, in a combobox with a list: arrows, Enter, Escape. A result links to its title and shows a poster through the image proxy (SAG-17, [ADR-017](017-media-pages-and-image-proxy.md)).
- **Limits:** the query is 2 to 100 characters, `SEARCH_LIMITER` allows 60 searches a minute per caller (only a real search counts, not the empty page), and the page is never kept by a shared cache.
- **Checked against the real TMDB** on 2026-10-25 from a local preview with the owner's token: `dune` returned 40 titles in Spanish, with years, original titles and synopses.

### Still open

- **The Cache API on `sagashelf.app`** (and on `workers.dev`) has not been checked in production. The code works either way; to see whether it caches, search the same term twice and compare the `search.provider` lines in Workers Logs: the second search should write none.
- **Persisting what a person opens** (step 6) is done by the detail page (SAG-17, ADR-017): a title is saved when it is opened. Adding it to a library is SAG-18.
- **Load tests** (k6) are left to SAG-30, when there are several providers and real data.

## Amendment (SAG-80, 2026-10-29): adding a result from the search

Step 6 says a title is persisted only when a person opens or adds it. A result of the search now has an "Add" button for a signed-in person, so a title that only a provider knows can be saved by adding it, without opening its page first.

- **Still not a search saving things.** The search itself saves nothing; the person presses a button for one title. `POST /library/add-external` does what `/media/open` does (`importMedia`) and then adds the title as planned, so it costs the same 2 to 6 calls to the provider as opening it, once per press, and counts against the same limits: the limiter of the search for the call to the provider (not for a title we already hold) and the one of the writes.
- **The page that asks does not save anything else.** A visitor sees no button. The search page reads the session only for a real search, never for the suggestions of the search box (`suggest=1`), and asks the database one question for the titles of the page that we hold.
- **The search is not run again after adding** (`shouldRevalidate`): the result already shows what changed, and running it again would ask the providers and the database for everything for nothing.

## Amendment (SAG-286, 2026-11-26): marks of other writing systems

Step 1 removed every combining mark. That is right for Latin accents, but in most writing systems the mark is part of the letter or of the word, and the text stayed decomposed. Typing a title exactly found it as exact in the database for 42 of 25,746 Korean originals of TMDB, 87 of 4,949 in Devanagari and 402 of 6,508 in Thai.

- **Compared** (`normalizeQuery`): NFKC, lowercase, without the accents that the database also ignores (Latin and Greek letters, the dots of "ё", a stress mark on its own) and without emoji variation selectors, put together again (NFC). Merging repeats and ranking use it. Ranking also ignores the Arabic and Hebrew marks, which are often left out.
- **Database** (`localQueryForms`, for titles and saga names): the query and the stored text are folded by the same function, `immutable_unaccent(lower(...))`. A title is stored as its source wrote it, so the query is looked for in several forms: the compared one; the typed text (a Thai vowel that NFKC splits, a space of full width); the decomposed one (titles stored that way); without Arabic and Hebrew marks; and without joiners. Full text keeps marks and joiners.
- **Providers** (`providerQuery`): lowercase and without Latin accents. A query in Latin letters goes through NFKC as before, so its text is the same as before. In other writing systems only half and full width and the shapes of Arabic letters are made plain, separate letters are put together, and a character that NFC would rewrite stays as typed. The cache is keyed by this text.

**Measured on 2026-11-26**, in a local Postgres 18 holding 1.5 million original titles of the TMDB daily export (movies and series, `https://files.tmdb.org/p/exports/`, read that day), before and after, with the real functions:

- Typing the exact title, 3,579 titles of other writing systems: found 1,987 before and 3,578 after; exact 1,398 and 3,578. 600 Latin titles: found 600 and 600; exact 578 and 600.
- With capitals, extra spaces, missing letters and no accents, no sampled search that found its title stopped finding it. The statement kept using the three indexes. A Latin query with doubled spaces is slower (median 82 ms before, 152 ms after, at that size), because it looks for two forms.
- TMDB, Open Library and MangaDex were asked both ways, in Spanish, 89 searches. No exact title that was first stopped being first.

**Left as it is:**

- **No migration.** The database could apply NFKC to both sides, but that rebuilds a generated column and two indexes. What it would add are titles stored in an unusual form and typed in another one.
- **The text exactly as typed is not sent to the providers.** TMDB answered fewer movies for a Latin word with its accent (2 instead of 7).
- **TMDB compares characters as it holds them** (asked on 2026-11-26): 24 movies whose Bengali or Devanagari original uses a letter that NFC splits were found typed that way, and 1 of them when split; 24 written with two signs were found typed so, and none when joined. Half width kana found movies only after NFKC.
- **The words of the full text match are not folded by the database**, so the start of a word with `ł` or `ß` does not find a longer title there (the exact and similarity matches are folded). This is older than the change. _Corrected by SAG-288 (see the amendment below): whole words were missed too, and the words are now folded._
- **More answers can come from the database alone**, now that it matches more: with five good hits the providers are not asked (step 2).
- Checked on the UTF-8 locales of Postgres (libc `en_US.utf8` and `C.UTF-8`, builtin, ICU), which agree; the plain `C` locale does not fold capitals outside Latin.

## Amendment (SAG-49, 2026-11-28): a title found by its name in the other language

A person who remembers a title only in the other language of the site can type it and still find it, and the result says why it came out.

- **What TMDB already did** (asked on 2026-11-28 from a local preview): its search matches translated names and answers in the language asked, so `Intensamente` with the site in English found _Inside Out_ and `Money Heist` in Spanish found _La casa de papel_. What was missing was our own database, which is asked first and answers alone with five good hits, and any sign of why a result came out.
- **The names are saved in both languages.** A TMDB title opened by its id asks `append_to_response=translations` in the same request, and keeps the name of `es-MX` or `en-US` for the other language (an empty name is the original title, as TMDB's own answer in that language gives it; the Spanish of Spain is not used). A MangaDex manga keeps the name a visitor in the other language would get. Details in [ADR-017](017-media-pages-and-image-proxy.md).
- **The database matches them** (migration `0048`): the generated `search_vector` also holds `titles->>'es'` and `titles->>'en'`, changed in place with `ALTER COLUMN ... SET EXPRESSION` (Postgres 17 and later), which rewrites the table and rebuilds its index. Drizzle wrote a `DROP` and an `ADD` instead, which would have lost the index. Two trigram indexes cover each name, and `searchLocal` repeats their expressions for the exact, similarity and fuzzy matches.
- **The planner now uses the indexes.** It took `immutable_unaccent` for cheap and read the whole table: on Postgres 18 with 1,000 to 50,000 synthetic titles, 16 to 267 ms against 2 to 11 ms with the indexes forced. `main` did it too (5,000 titles: 40 ms against 3), and the two new names made it worse. The migration sets the function's `COST` to 1000; then the plan used the indexes at every size tried, up to 300,000, at the times of the forced plan. The `EXPLAIN` test uses 5,000 titles, a size where the old cost read the table. The cost is the function's, so it also reaches the other queries that call it (the saga search, the title filter of the library): they can only lean more toward an index, and their tests pass, but their plans were not measured.
- **The parentheses.** A title from our database carries its name in the other language when that is the one the query matched (`matchedOtherTitle`): the same text, every word starting a word of the name, or a trigram similarity of 0.3 or more, and better than the title shown and the original title. It is not shown when it equals the original title, which is already under the title. The title shown stays the one of the visitor's language: _Inside Out (Intensa-Mente)_. A title that only a provider sent has no name in the other language, so it shows none.
- **The empty name is the original title**, as TMDB's own answer gives it: for 41 titles (the trending ones and 18 first made in Korean, French, Japanese, Italian, German, Danish or Hindi), the name taken from the translations equalled the title TMDB answers in that language in 80 of 82 cases; the other 2 had no entry for `es-MX` and keep no name, so the first visit in Spanish fills it (read 2026-11-28).
- **Checked on real data** (2026-11-28): 28 TMDB titles (fixed ones and the week's trending) and 12 MangaDex manga, opened half in each language into a local Postgres, then searched by the name of the other language. All 40 came first. The name differed from the title shown and the original title in 10, and those 10 showed it in parentheses.
- Titles saved before keep one name until the refresh job fills the language they lack, which it already did (ADR-017).

## Amendment (SAG-318, 2026-12-05): a provider's title carries its name in the other language too

The SAG-49 amendment left a title that only a provider sent with no name in the other language. In production, `Money Heist` with the site in Spanish brought _La casa de papel_ from TMDB (the series was not saved), with no "(Money Heist)" and ranked by its Spanish name only: nothing in it looked like the query, so it fell behind closer names (_Tower Heist_, books whose title holds "Money Heist"). The English page had it first.

- **TMDB's search is asked in both languages at once**, with the same query, and each title keeps the name it has in the answer of the other language (`titles`, matched by id). That answer already puts the original title where TMDB has no name, as the translations do (SAG-49). It is a help: when it fails, the search answers in the language asked; when the language asked fails, the search fails as before.
- **Then the name counts like one of ours.** After the cache, `withOtherTitle` gives a provider's title the same `otherTitle` as a title of our database (`matchedOtherTitle`, the same rules), and the order reads it as a name of the title: exact, or as close as the name shown and the original. A name in the other language that the query did not match changes nothing.
- **It never holds up the answer.** The second question has an HTTP client of its own: 10 requests a second with a burst of 20, on top of the 30 of the first (40 at most, the rate TMDB documents), no wait for a free place (it is skipped instead), no retry, a timeout of 1.5 s and a circuit of its own, so its failures never stop the calls that matter. Once the answer in the language asked is in, it is waited for at most 300 ms, and cancelled when it is late or when that answer failed (found by the review of this change). A first rate of 5 a second ran out under the search box, which asks after every pause of 350 ms (up to about 3 searches a second, each with two of these): measured locally, a burst of searches lost the names.
- **Cost:** every search that reaches TMDB makes 4 requests instead of 2 (2 for a type of one endpoint). The suggestions of the search box use the same page and cache, so they pay it too; keeping both the same avoids a box and a page that disagree. TMDB has no daily limit (about 40 a second, ADR-016), and a search stays far under the 50 subrequests of a request. The cache key went to `v6`, since answers of the old shape have no names.
- **A name the reader cannot read gives way in a search too** (SAG-325): a title TMDB names only in another writing system in the language asked shows its readable name of the other language, the original staying under it. Trending lists still have no second answer, so they still show the original.
- **Checked on real data** (2026-12-05, a local server with the real TMDB and no local database answering): 12 queries in each language. _Money Heist_ in Spanish came first as _La casa de papel (Money Heist)_, _Intensa-Mente_ in English as _Inside Out (Intensa-Mente)_, _El resplandor_ in English as _The Shining (El resplandor)_, _El padrino_ in English as _The Godfather (El Padrino)_; exact searches in the visitor's language did not change. The one loss seen: in Spanish, _Breaking Bad_ moved _El Camino_ from fourth to below the first five, behind two titles whose readable names came with this change.

## Amendment (SAG-288, 2026-11-29): the words of the full text match are folded

The SAG-286 amendment said that only the start of a word with a letter such as `ł` or `ß` was missed. Whole words were missed too: `search_vector` holds the titles folded (`Łódź` as `lodz`, `Straße` as `strasse`), but the words of the query went to `to_tsquery` as typed. On a long title the similarity is under 0.3, so only the full text match could find it.

- **Seen in production on 2026-11-29**, with two TMDB titles saved there: `lodz` and `strasse` found them in our database; `łodz`, `Łódź` and `straße` brought them only from TMDB; `łó` and `straß` did not bring them at all.
- **Each word is now folded by the database** with the same function as `search_vector` (`immutable_unaccent`), so both sides agree, and the last word stays unfinished. 9,317 of 1,516,891 original titles of TMDB (0.61%) have one of the letters `ł`, `ß`, `ø`, `æ`, `œ`, `đ`, `ħ` or `ŧ` (counted on 2026-11-27).
- **The folded word goes in quotes** inside `to_tsquery`, with an apostrophe and a backslash escaped: folding turns some letters into an apostrophe (`ʼ`), which is syntax there. JavaScript still keeps only letters, marks, digits and joiners, so no sign of the query becomes an operator.
- No migration, and the statement keeps using its indexes (the `EXPLAIN` test).
