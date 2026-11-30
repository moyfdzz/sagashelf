# ADR-073: Google Books answers the book search only when Open Library cannot, and nothing of it is kept

- **Status:** Accepted
- **Date:** 2026-11-30
- **Implementation:** Done (SAG-67); the key is set by the owner (edge setup, section 20)
- **Tickets:** SAG-67

## Context

Books come from Open Library ([ADR-021](021-books-open-library.md)). When it is down, or does not know a book, the Books tab of the search shows nothing. [ADR-004](004-search-strategy.md) planned Google Books as a sequential fallback and [ADR-005](005-providers-and-licensing.md) recorded that its terms forbid keeping its content. The terms were read again on 2026-11-30, before building:

- **Google APIs Terms of Service** (last modified 2021-11-09), section 5.e: content returned by the APIs may not be used to "build databases" or "otherwise create permanent copies", and cached copies may not be kept "longer than permitted by the cache header". Section 8.b: cached or stored content is deleted when the terms end.
- **Google Books API terms** (last modified 2012-04-25): no fee to users without Google's permission; content alleged to infringe is removed on request, and rights holders get a way to ask. SagaShelf is free, and the contact and report pages are that way.
- **Google Books branding guidelines** (last updated 2011-05-09; read 2026-11-30): "Google attribution is required"; "the 'powered by Google' logo must appear adjacent to these results"; results may not be reordered or altered, nor mixed with results of other sources; every result needs "a prominent link" to its page at Google Books (or a preview page of our own).
- **The same page, last bullet of "Additional branding requirements"**: a Google Book Search trademark is never shown on a site that "contains or displays adult content", nor one that promotes gambling, violence or hate speech, among others. **Google's general trademark guidelines** (the Partner Marketing Hub, read 2026-11-30) say the same of every Google brand feature, logos included. Neither page defines "adult content", and no forum thread or answer from Google that explains it was found (searched 2026-11-30). **Google Play Books' content policy** allows sexually explicit books "with educational, artistic, historical, or documentary value" marked for mature audiences and forbids pornography: the line SagaShelf draws too ([ADR-059](059-no-pornography.md)).
- **Maturity**: the reference pages of the Books API (read 2026-11-30) list no maturity rating, but its discovery document does: `volumeInfo.maturityRating` (`MATURE` or `NOT_MATURE`) and the parameter `maxAllowedMaturityRating` of the volume search (`MATURE` or `not-mature`), described as "Books with a higher maturity rating are filtered out".
- **Quota**: no number is published. Without a key Google answered `429` "Quota exceeded ... limit 'Queries per day'" with a quota of 0 (tried 2026-11-30), so a key is needed; the daily cap is set per project in Google Cloud.
- **Covers**: `books.google.com/books/content?id=<id>&printsec=frontcover&img=1&zoom=1` answered `200` with `Cache-Control: private, max-age=86400` (a 128 x 192 JPEG, tried 2026-11-30).

## Decision

Decided with the owner on 2026-11-30.

- **Google Books is a fallback, not a provider.** It is not a `MediaProvider` and has no `getById`: `server/providers/google-books/` has only `search`. The book search asks it when Open Library failed, or when the search found nothing else (from our database, the cache or Open Library). Never in the All tab or another tab, and never for the suggestions of the search box, which ask on every pause in typing. It gets 1.5 seconds, after the providers.
- **Nothing of it is kept.** Its answer is not put in the search cache; it has no add button; `externalTitleSchema` does not take `google_books`, so `/media/open` and `/library/add-external` refuse it with a 400; and `saveMedia` throws for a title of `google_books` before any statement (a test against the real Postgres shows nothing is written). Covers go through the image proxy with `followCacheHeaders`: the browser of the visitor keeps one no longer than Google's `Cache-Control` allows (never more than a day, nothing without a `max-age`), and the shared edge cache never keeps one, whatever Google says.
- **A book of Google opens the same book of Open Library.** One more request asks Open Library for the works of all the ISBNs Google gave (`isbn:(a OR b)`, `fields=key,isbn`; every work lists the ISBNs of its editions, tried 2026-11-30). A book whose ISBNs point to exactly one work links to `/media/open` for that work, which saves Open Library's data, not Google's. Otherwise it is shown without a page here, and the line says why: no ISBN, not on Open Library (also when this deployment has Open Library off), or Open Library did not answer. Open Library is not asked again when it failed the search.
- **Google's branding rules**: the books are their own section, "Resultados de búsqueda de Google Books", below every other result, in Google's order, with the "powered by Google" logo next to the heading and a link "Ver en Google Books" on every book. The logo is the unmodified file Google publishes (`books.google.com/googlebooks/images/poweredby.png`, 62 x 30), served from `public/`: no new origin in the CSP, and the browser of a visitor does not call Google. It sits on a white box, because it is dark on a clear background. Every address on the page is built from the volume id; nothing Google sends is followed as a link.
- **Books Google rates mature join the adult switch** ([ADR-059](059-no-pornography.md): a source that rates its titles joins it). For a person with it off, and for a visitor, Google is asked with `maxAllowedMaturityRating=not-mature`, so Google cuts its own list and the page it gives is not altered by us; a volume rated `MATURE` that comes anyway is dropped. With the switch on it is asked with `MATURE`.
- **The section is shown to everybody, whatever the adult setting** (the owner's decision). SagaShelf is not a site about adult content: pornography never comes in, from any source (ADR-059); the adult switch adds only what a source rates below pornography (manga MangaDex rates erotica, books Google rates mature), for a person who turned it on; and the line drawn is the one Google Play Books draws. The rule's literal words cannot be met by showing Google only to people with the switch off either, since it speaks of the site, and it also names violence, which most films have. The risk accepted is that Google reads it otherwise and revokes the key: the search then answers from Open Library alone, and nothing else depends on Google.
- **Quota**: the key is the Workers secret `GOOGLE_BOOKS_API_KEY`, sent in the `X-Goog-Api-Key` header, never in an address. The owner caps "Queries per day" in Google Cloud; the calls are counted with the other providers (ADR-052, `/admin/stats/providers`). A `429`, or a `403` (how some Google APIs say a quota ran out, and how they refuse a key), is logged as `search.google_books_quota` with its status, opens the circuit for 15 minutes and is never retried. The client gives up after 1.2 seconds by itself, under the search's 1.5, so a slow Google counts as a failure and opens the circuit too. Without the key nothing changes.

## Alternatives considered

- **Asking Google in parallel with Open Library.** Faster when Open Library is down, but every book search would spend quota for an answer that is thrown away.
- **Using Google for the cover of an Open Library book that has none** (in the ticket). It costs a call per coverless book, also on its page, and the cover could not be saved with the title. Left out with the owner's OK (comment on the ticket).
- **Showing Google's section only to people with the adult switch off.** Recommended first; the owner chose to show it always, for the reasons above. The books Google itself rates mature still follow the switch.
- **Loading the logo from `books.google.com`.** Needs a new origin in `img-src` and lets Google see every visitor of the search.
- **Mixing Google's books into the ranked list, or removing the ones Open Library also has.** The branding guidelines forbid both. Duplicates are rare, because Google is asked only when Open Library found nothing or failed.

## Consequences

- If Open Library is down, a book search still answers; a book found only by Google can be read about at Google but not tracked until Open Library has it.
- A book search with no result costs up to two more requests (Google, then Open Library for the ISBNs) and up to 3 more seconds in the worst case.
- Google's covers are fetched again for each visitor whose browser does not hold them, since the edge cache does not keep them.
- `/credits` and `/privacy` name Google Books (the privacy policy's date moved to 2026-11-30).

## Open questions

- Google's daily quota with a key is not stated; the owner sets the cap and `/admin/stats/providers` shows the use.
- The answers in the tests follow the API reference and its discovery document, not a recorded answer: none could be recorded without a key. Once the key is set, compare a real answer (the fields, `maturityRating`, and that `maxAllowedMaturityRating` is accepted) and the status of a quota that ran out (SAG-265).
- Whether Google would read the adult-content rule as covering a site like this one is not known; nothing found explains it.

## References

All read on 2026-11-30.

- Google APIs Terms of Service: <https://developers.google.com/terms>
- Google Books APIs Terms of Service: <https://developers.google.com/books/terms>
- Google Books branding guidelines: <https://developers.google.com/books/branding>
- Google trademark guidelines: <https://partnermarketinghub.withgoogle.com/brands/google/trademarks-and-terms/trademark-guidelines-for-proper-usage/>
- Google brand guidance for books and media: <https://partnermarketinghub.withgoogle.com/brands/google/use-cases/books-and-media/>
- Google Play Books content policies: <https://support.google.com/books/partner/answer/1067634>
- Books API, using the API and the volumes reference: <https://developers.google.com/books/docs/v1/using>, <https://developers.google.com/books/docs/v1/reference/volumes>
- Books API discovery document: <https://www.googleapis.com/discovery/v1/apis/books/v1/rest>
