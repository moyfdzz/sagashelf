# ADR-059: Pornography never comes in; the adult switch covers erotica a source rates

- **Status:** Accepted
- **Date:** 2026-11-21
- **Implementation:** Done (SAG-70)
- **Tickets:** SAG-70
- **Amends:** [ADR-058](058-adult-content-setting.md) (which sources set `media_items.adult`, and the local search)

## Context

[ADR-058](058-adult-content-setting.md) planned to flag a title as adult from TMDB `adult` and from the MangaDex ratings `erotica` and `pornographic`, and to read the terms of the providers before any adult title was saved. They were read on 2026-11-21, and they change the plan.

- **TMDB** forbids using its API "in connection with any Application that, in TMDB's sole discretion, constitutes, promotes, or is used in connection with materials that constitute, promote, or are used primarily for … obscene, pornographic … content" (API Terms of Use, section 1.C, last updated 2023-10-20). Its developer FAQ says: "You are prohibited from using the images and/or data in connection with … pornographic content."
- **What TMDB flags `adult`** is set by its contribution bible: "In general, the adult flag is to be used for hardcore pornography", and "18+ erotic movies should not be flagged as adult movies (e.g. Fifty Shades of Grey, Nymphomaniac)". Erotic films carry a separate "softcore" flag that the API does not expose (the reference pages of movie details, series details, movie search and discover list only the boolean `adult` and the `include_adult` parameter). So `include_adult=false`, which SagaShelf has always sent, already shows every 18+ film that is not hardcore pornography, and turning it on would add only what section 1.C names.
- **TMDB's forum** shows its founder (2018) and a moderator (2022) helping developers turn `include_adult` on, with no mention of the terms. No answer that could be read says showing adult items is allowed or forbidden, and no key was found revoked for it. A toggle that exists is not a written permission.
- **MangaDex** API docs (v5.13.1) rate every manga `safe`, `suggestive`, `erotica` or `pornographic` and set no rule for apps about them; the site's own terms page could not be read (it needs JavaScript).
- **Cloudflare** (Self-Serve Subscription Agreement, last updated 2025-09-12; Developer Platform terms, last updated 2026-09-28) forbids unlawful content, child sexual abuse material and trafficking, and may remove what it judges "illegal or harmful". Nothing names lawful adult material or the Cache API.
- **Open Library** has no rating at all.

## Decision

Decided with the owner on 2026-11-21.

- **Pornography never comes into SagaShelf, from any source, whatever the setting.** TMDB is asked with `include_adult=false` as before, and a title it flags `adult` is dropped from a search, from trending and when opened by its id (`notPornography` in `server/providers/tmdb/index.ts`). MangaDex is never asked for `pornographic`, and a manga with that rating (or one it does not know) is not mapped. Reasons: TMDB's section 1.C covers the whole application, so pornography from any source could put the TMDB key that carries movies and series at risk; several places now require real age verification for pornography, which a checkbox is not; it is the owner's portfolio; and a tracker of stories needs none of it.
- **The switch covers what a source rates as erotic, below pornography.** Today that is only MangaDex `erotica`: it is asked for when the person who searches has the setting on, and saved with `media_items.adult = true`. The level matches TMDB's own line: TMDB shows softcore by default and keeps `adult` for hardcore pornography; MangaDex `erotica` sits where softcore does, and `pornographic` where TMDB's `adult` does.
- **A source without a usable rating is shown as it shows itself.** TMDB's erotic films (no API flag) and Open Library's books (no rating) are seen by everybody, as on TMDB and Open Library. A future provider that rates its titles joins the switch.
- **The source decides the flag both ways.** `saveMedia` writes `adult` when the source says it (MangaDex always does), so a manga that stops being rated erotica is shown again; a source with no rating keeps what we hold.
- **The search follows the person who searches.** The local search takes the id of who searches (`adultShownSql("m", viewerId)`): its answer was never kept in a shared cache. The cache of provider answers keys on the setting (`v5`, `adult=0|1`), so an answer asked with erotica is never served to a person with it off, and the pipeline drops a title rated adult that a provider sends to a person with it off. The suggestions of the search box follow the setting too: they read the session through `getOptionalUserQuietly`, which answers a suspended or banned person as a visitor instead of a redirect that would break the box.
- **The setting lives at `/settings/content`**, with a checkbox "I confirm I am 18 or older" required to turn it on (the moment is stored, and kept while it stays on) and one button to turn it off (the date is cleared, so turning it on again stores a new moment and the age is confirmed again). The setting is read with the session row (`SessionUser.adultContent`), so a search costs no extra query.
- **An adult title page** (seen only by a person with it on) has `noindex, nofollow` and no Open Graph, Twitter card or JSON-LD, so a shared link shows nothing of it.
- **Opening or adding a new adult title** through `/media/open` or `/library/add-external` with the setting off saves it, hidden, and answers 404, as for a held one. The unit of the open limit stays spent: the provider was called, and giving it back would let a person with the setting off call MangaDex without limit.
- **The search cache keeps two answers only where they can differ**: the key carries `adult=1` only when a provider that covers the search rates its titles (`capabilities.adultRatings`, today only MangaDex), so a movie search shares one answer whatever the setting.

## Alternatives considered

- **TMDB `include_adult=true` behind the switch.** It adds only hardcore pornography, which section 1.C forbids.
- **MangaDex `pornographic` behind the switch** (option A of the owner). Explicit material inside an app that uses TMDB is what section 1.C reaches, and a checkbox is not the age verification several places require for it.
- **Putting TMDB's erotic films behind the switch** through age certifications (Mexico "D", US "NC-17"). They mix violence with sex, are missing on many titles and on most series, and cost a call per title. No reliable line exists, so the films stay as TMDB shows them.
- **Postponing the switch** (option C). The motivating case, well-known manga that MangaDex rates erotica, has a safe answer now.
- **Asking TMDB on its forum first.** Days of waiting for an answer that binds nothing; the decision does not depend on it, since pornography stays out either way.

## Consequences

- The switch changes manga only, today; the settings page says so, and that films and books follow their sources.
- A held TMDB title that TMDB flags `adult` later is "not known" to the refresh job: it is tried again every day and its TMDB data is removed when the six months its terms allow run out (SAG-180), as for a title TMDB deleted. A manga MangaDex moves to `pornographic` behaves the same way and keeps the flag it had.
- A suggestion of the search box for a signed-in person costs one indexed lookup of `users` (none for a visitor).
- Erotic films of TMDB and erotic books are visible to visitors and to people with the setting off. This is the line TMDB itself draws; changing it needs a source that rates them.

## Open questions

- The legal review of the checkbox (ADR-058) stays open; with pornography out, the question is only about erotica.
- MangaDex's site terms (`mangadex.org/terms`) could not be read; read them in a browser when someone can.
- Four TMDB forum threads on `include_adult` could not be opened (the connection was reset): 5b21854d9251416e0b00e1a7, 53bfd1f7c3a3684cdf004a96, 59c5036bc3a368140302a6f6, 67a336117c860960298a70cf.

## References

All read on 2026-11-21.

- TMDB API Terms of Use: <https://www.themoviedb.org/api-terms-of-use> (last updated 2023-10-20).
- TMDB developer FAQ: <https://developer.themoviedb.org/docs/faq>.
- TMDB Terms of Use: <https://www.themoviedb.org/terms-of-use> (last updated 2024-05-10; rules for contributions and a minimum age of 13, nothing about apps).
- TMDB contribution bible, "Adult Movie?": <https://www.themoviedb.org/bible/movie#59f73b759251416e71000004>.
- TMDB API reference: <https://developer.themoviedb.org/reference/movie-details>, <https://developer.themoviedb.org/reference/tv-series-details>, <https://developer.themoviedb.org/reference/search-movie>, <https://developer.themoviedb.org/reference/discover-movie>.
- TMDB forum: <https://www.themoviedb.org/talk/5b582a409251416dcf0487ae> (staff, 2018), <https://www.themoviedb.org/talk/63302833387651007b518f83> (moderator, 2022), <https://www.themoviedb.org/talk/61275e7c32cc2b0044a1a834>.
- MangaDex API documentation: <https://api.mangadex.org/docs/> and <https://api.mangadex.org/docs/3-enumerations/>.
- Cloudflare: <https://www.cloudflare.com/terms/> and <https://www.cloudflare.com/service-specific-terms-developer-platform/>.
