# ADR-017: Title pages, saving on open, and the image proxy

- **Status:** Accepted. The choice that anyone may save a title by opening it is superseded by [ADR-035](035-saving-a-title-needs-a-session.md); the rest stands.
- **Date:** 2026-10-25
- **Implementation:** Done (SAG-17), for TMDB. "Add to library" and the saga link wait for SAG-18 and the sagas tickets.
- **Tickets:** SAG-17, SAG-15, SAG-13, SAG-18
- **Related:** [ADR-035](035-saving-a-title-needs-a-session.md), [ADR-004](004-search-strategy.md), [ADR-005](005-providers-and-licensing.md), [ADR-006](006-security-model.md), [ADR-016](016-provider-layer-and-tmdb.md)

## Context

The search (SAG-15) finds titles but a result opens nothing and shows no poster, and the database is empty on purpose: a search saves nothing (ADR-004). SAG-17 gives every title a page and a way to show its poster. Two rules from earlier ADRs shape it:

- TMDB lets us keep what it sends for 6 months at most, and does **not** let us use it as an image host (ADR-016, terms read 2026-10-25).
- The CSP allows only our own images (`img-src 'self' data:`), and a browser must never call a provider (ADR-016).

## Decision

**A title is saved when somebody opens it, not when somebody searches.**

- A result we already hold links to its canonical page `/media/:type/:slug-:id`. The id is our own UUID at the end; the words before it are for people, and a wrong or old slug or type gets a `301` to the canonical address. Slugs use only `a-z`, `0-9` and hyphens, so the address needs no escaping.
- A result that only a provider knows links to `/media/open?provider=tmdb&id=movie%2F603`. That address looks the id up first; if it is not there, it asks the provider (in the visitor's language), saves the title and its seasons with `saveMedia` and `saveParts`, and answers `302` to the canonical page. The provider and the id are validated with Zod (the id may only hold letters, digits and `_ / . -`, 64 characters at most). Asking the provider counts against `SEARCH_LIMITER` (scope `media-open`); finding a title we already hold does not. The address is `Disallow`ed in `robots.txt` and answers `Cache-Control: private, no-store`.
- A `GET` that writes is a deliberate exception: a crawler or a prefetch can save a title by following a link. The damage is bounded, because it saves only a real title from a fixed provider, once, under a rate limit. **Superseded by ADR-035 (SAG-130):** only a person with a session saves, with a limit of their own; a visitor is sent to sign in. A `POST` would have broken results opened without JavaScript.

**The page** is rendered on the server: poster, title and original title, year, kind and status, synopsis, seasons with their episodes (in `<details>`), a link to the source and a link to the credits. The synopsis is shown in the visitor's language, or in the other one when that is all we hold (with a `lang` attribute). The meta tags carry the canonical link, Open Graph (`og:type` by kind, `og:image` through the proxy at `w500`) and a `twitter:card`. JSON-LD (`Movie`, `TVSeries` or `Book`) goes in as a `script:ld+json` meta entry; it is a data block, not executable, so the CSP needs no change. The `Movie`/`TVSeries` choice for anime comes from the source id (`movie/…` or `tv/…`).

**Refreshing.** When a title is older than 150 days (30 days before the 6 months TMDB allows), or has no synopsis in the visitor's language and is more than a day old, the loader asks the provider again with `waitUntil`, after answering. The visitor sees what we hold; the next visit sees the fresh data. A failure is logged as `media.refresh_failed` and tried again on a later visit. Refreshing on a visit does not reach a title nobody opens; the cron job of SAG-54 ([ADR-007](007-background-work-cron-and-outbox.md)) does. Removing the provider data of a title that could not be refreshed is still to do.

**The image proxy** is `/img/:provider/:size/:file`, served from our own origin, so the CSP does not change and no browser talks to a provider.

- The host is written in `server/images/sources.ts` (`image.tmdb.org`), never taken from the request. The provider must be on the list, the size one of `w92 w185 w342 w500 w780`, and the file name `[A-Za-z0-9_-]{1,64}.(jpg|png)`. Anything else is a `404` before any call. There is no way to make it fetch another host (no SSRF).
- Pages never carry a provider URL: `imageSrc()` turns the stored address into `/img/tmdb/w342/<file>`, or into nothing for a host that is not on the list.
- The call to the provider sends no cookies and no custom headers, does not follow a redirect (a `3xx` is refused, unless the provider lists the hosts it may go to: Open Library covers go to `archive.org`, up to 3 hops, ADR-021). A provider can also ask the proxy to send the shared `User-Agent` (MangaDex answers `400` without one) and to space its calls to a rate (MangaDex, 4 a second: a call that would wait more than 3 seconds answers `429`), and a title on the removal list (`server/providers/removed.ts`) shows no cover (ADR-022), times out at 3 s, and the answer must be `image/jpeg`, `image/png` or `image/webp`, not empty and at most 2 MB. A failure is a `404` (the provider has no such image) or a `502`, with `Cache-Control: no-store`.
- It keeps a copy in the Workers **Cache API for one day**, in the browser for one day too. A day is far inside the 6 months TMDB allows. We keep **no** copy in our database, R2 or anywhere else, so SagaShelf is not an image host in the sense of its terms. This is our reading of those terms (they say little about images beyond the ban); asking TMDB support is the only way to be sure.
- `IMAGE_LIMITER` (300 a minute per caller and location, namespaces 1003 and 2003) counts only a call to the provider, not an image served from the cache, because one page of results loads about twenty images.
- A response out of the Cache API has immutable headers, and the Worker adds the security headers to every response, so the proxy sends a copy (`new Response(hit.body, hit)`). This was found by trying it against the real TMDB: the first request worked and the second answered `500`.

**The search** now carries `imageUrl` in every result (from the database or the provider) and shows a poster and a link. The search cache key moved from `v1` to `v2` for this, so answers kept before the change (which have no `imageUrl`) are not read. They are not deleted: they expire on their own within a day.

## Alternatives considered

- **Save every title a search returns.** The database would fill with titles nobody opened and every one would have to be refreshed every 6 months. Rejected (ADR-004).
- **Link a search result straight to the canonical page.** It needs our id, which a new title does not have yet. Opening through `/media/open` keeps the canonical address as the only one that is indexed.
- **Let the browser load posters from `image.tmdb.org`** by adding the host to `img-src`. Simpler, but the provider then sees every visitor (their IP and what they look at), which ADR-016 forbids.
- **No edge cache for images.** Zero risk about "hosting", but every poster would cost a call to TMDB on every visit and load. A one-day cache was chosen; the owner decided it on 2026-10-25.
- **Refresh with a cron job only.** Refreshing on open is simple and covers the titles people look at; the cron job (SAG-54) covers the rest.

## Consequences

**Good**

- A title link shows a rich preview, and a title is stored only after a person showed interest in it.
- Posters load from our origin, with a one-day cache, and a provider never sees a visitor.
- The only way to fetch from outside is a list of one host, with the checks above in front of it.

**Costs and risks**

- The first visit to a new title waits for TMDB (one call for a movie, up to three for a long series) before it is redirected.
- A stale row that cannot be refreshed is not removed: the cron job (SAG-54) only logs it.
- ~~The title in the row is that of the last language that saved it, so the title of a page can change with the language of the last person to refresh it.~~ Superseded by the amendment below (SAG-47): the title is kept per language.
- The pages and the proxy were tried against the real TMDB only for the poster and the search. The saving path (`/media/open` and the page) was covered by unit and integration tests and not run against a real database from the app, because the Worker's database client talks to Neon over HTTPS and the local Postgres is not reachable that way. It must be tried on a preview.

## Amendment: titles and synopses by language (SAG-47, 2026-10-26)

A movie first opened in Spanish showed its Spanish title and synopsis to a visitor in English, and the search results showed the Spanish title too.

- `media_items.titles` (migration `0007`, additive, `jsonb` default `{}`) holds the title per language, as `synopsis` already did. `title` stays: the full-text and trigram search read it, and it is the fallback when a language is missing.
- `saveMedia` takes the language the provider was asked for and merges `{[locale]: title}` into `titles`. A source with no synopsis in that language is stored as `""` (key present). A missing key means "not asked yet", an empty text means "asked, nothing there", and an empty text never replaces a synopsis we hold. Every reader treats `""` as no synopsis. (Since SAG-308 an empty text of TMDB does replace it: update in ADR-016.)
- The first visit to a title in a language it was not saved in waits for the provider, up to 2.5 seconds, and shows the result. If it fails or is slow, that visit shows what we hold and a later one tries again. The refresh near the 6 months stays in the background. Titles saved before this change fill in the first time each is opened in each language.
- The title page, its address and the share tags, the search results from our own database, the library (list, order by title and entry page) and the data export (`titles`) use the title in the language of the visitor, then `title`. The page address follows the language, so the canonical URL of a title can differ between Spanish and English (the old address redirects with a `301`). **Changed on 2026-12-01 (SAG-236):** the address a visitor reads still follows the language, but the canonical address is always the Spanish one, on the apex domain ([ADR-074](074-search-engines-one-address.md)). **Changed on 2026-12-02 (SAG-311, [ADR-075](075-one-address-per-language.md)):** the slug follows the language of the address (English bare, Spanish under `/es`), and each language is its own canonical address.
- Follow-up (SAG-50): the source sends no original title when it equals the title of the language asked, so `saveMedia` keeps the stored one instead of writing null. A title from our database also carries how it matched in the query, and the ranking uses it, because the title shown can be in another language than the one that matched.
- Not changed: the search still matches `title` and `original_title` only. Finding a title by its name in the other language, and showing that name in parentheses, is SAG-49 (it needs the full-text column and its index rebuilt).
- **Done in SAG-49 (2026-11-28):** a TMDB title opened by its id brings its name in the other language in the same request (`append_to_response=translations`), and a MangaDex manga keeps the name a visitor in the other language would get, so `titles` holds both as soon as a title is saved. The refresh job already filled the language a title lacked, so titles saved before fill in there. How the search uses them is in [ADR-004](004-search-strategy.md).
- **Done in SAG-295 (2026-12-01):** the same answer carries each language's synopsis (`translations[].data.overview`), so a TMDB title opened by its id saves its synopsis in both languages. Checked against TMDB on 2026-12-01 on 97 titles: popular and top-rated movies and series, older and lesser-known ones, with original languages including English, Japanese, Polish and German. That is 194 comparisons of `es-MX` and `en-US`, with no difference: the synopsis in the translations is exactly the text TMDB answers when asked in that language. The entry of the original language carries its synopsis, though its name is empty. An entry has no synopsis only when TMDB's own answer has none either. Spanish is read from `es-MX`, then `es-ES`, which TMDB often holds alone. A synopsis does not change between those regions the way a name does, so titles keep reading `es-MX` only. The language asked takes TMDB's own answer first, then the translations. An entry with no synopsis is saved as `""` ("asked, nothing there", through `noSynopsisIn`, which never replaces a text we hold). With no entry for the other language, that language stays "not asked yet", and its first visit asks TMDB as before.
- **The rule "no synopsis in the visitor's language" (SAG-295 checked it):** it is kept unchanged. The first visit in a missing language waits for the provider, and the refresh job picks up a title that lacks a language (retried after 24 hours). A TMDB title saved from now on rarely has a missing language, so both ask TMDB much less often without any change. They are still needed for titles saved before, and for titles TMDB has no translation for. The refresh job still asks TMDB in each language. Asking once for both would save half its TMDB requests, but it changes the subrequest budget and the one-language case of SAG-303, so it is left for its own ticket. That ticket would also decide whether a title that answers in one language only keeps the other language's synopsis from the translations. Today `forgetSynopsisOf` still empties it.
- **Done in SAG-307 (2026-12-01):** the refresh asks TMDB once, in Spanish, and asks English only when that answer lacks it. A title that answers in one language only keeps the other language's synopsis from the translations; `forgetSynopsisOf` empties it only when none came (ADR-016, update of SAG-307).

## Amendment: a link back to the search (SAG-79, 2026-10-29)

A title page opened from the search shows "Back to the results" as the first thing on the page.

- **Where it comes from:** the `Referer` of the visit. It was checked on production on 2026-10-29: a move inside the site (the request for `<address>.data`) and a new page both carry the full address of the search. That the browser keeps the original `Referer` through the `/media/open` redirect, for a title that is saved on opening, follows from the Fetch standard and was **not** tried, because trying it saves a title.
- **What is read:** `searchBackPath` (`server/search/path.ts`) accepts only an address of this site whose path is exactly `/search`, reads the text and the tab with the rules of the search itself (2 to 100 characters, a known tab) and builds the address again with `searchPath`, the function the search tabs use. Nothing else of the `Referer` is kept, so the link can only be `/search?q=...&type=...`.
- **No link** for a bookmark, a shared link, another site, the library or a search that would not have run.
- **Cache:** the page already answers `private, no-store`, so depending on where the visit started adds nothing.
- **From an entry (SAG-81):** a title page opened from the "View the title page" link of an entry shows "Back to my entry" instead, with the same place and rules (`entryBackPath`, ADR-018). The `Referer` decides, so only one of the two links shows.

## Open questions

- **Lighthouse budgets for a detail page** were not set: Lighthouse is informational in CI, so numbers would only be documentation. A page is one image (about 25 KB at `w342`) and a short list; measure it on the preview.
- **Whether a one-day edge copy of an image is "hosting"** for TMDB (see above).
- **Removing the provider data** of a title that cannot be refreshed before 180 days. The cron job that refreshes titles exists (SAG-54); this part does not.

## References

- Ticket SAG-17 (Linear)
- TMDB API terms of use, <https://www.themoviedb.org/api-terms-of-use> (read 2026-10-25)
- Cloudflare Cache API, <https://developers.cloudflare.com/workers/runtime-apis/cache/> (read 2026-10-20)
- Cloudflare `waitUntil`, <https://developers.cloudflare.com/workers/runtime-apis/context/> (read 2026-10-25)

## Update (SAG-186, 2026-11-10)

**The proxy stays open to any well-formed file name.** It does not check that the image belongs to a title we hold. A lookup in the database before each call would cost a query for every image, wake the Neon compute that the cache is there to leave asleep (ADR-012), and a signed path would need every page to be rendered with signatures that expire. What bounds the cost today is the limit of 300 calls a minute per address (`IMAGE_LIMITER`), the spacing of MangaDex, and the checks on the host, the size, the file name and the type. The risk (the site is used as an image proxy beyond our catalog, or fills the turns of a provider) was not seen in production. If it is, the next step is a lookup that is itself cached, in its own ticket.

**A miss is remembered for 5 minutes.** A `404` from the provider is kept in the Cache API with `Cache-Control: public, max-age=300` (`missCacheSeconds`), so asking again for a name that does not exist makes no call to the provider and does not use the limit. A `502` or a `429` is still never kept.
