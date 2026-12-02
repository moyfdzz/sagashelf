# ADR-075: Every public page has one address per language: English bare, Spanish under `/es`

- **Status:** Accepted
- **Date:** 2026-12-02
- **Implementation:** Done (SAG-311), in two PRs: the addresses, the language read from them, the links, the language switch, the home that follows the person, and a canonical address per language (#327); `hreflang` on every public page and the sitemap of both languages as a sitemap index (the second).
- **Tickets:** SAG-311
- **Supersedes:** the address part of [ADR-008](008-i18n-spanish-default.md) ("URLs do not change") and the "one address per title: the Spanish one" part of [ADR-074](074-search-engines-one-address.md). The slug that follows the language of the visit ([ADR-017](017-media-pages-and-image-proxy.md)) now follows the language of the address.
- **Related:** [ADR-008](008-i18n-spanish-default.md), [ADR-017](017-media-pages-and-image-proxy.md), [ADR-074](074-search-engines-one-address.md)

## Context

The language of every page came from the person: the `locale` cookie, then `Accept-Language`, then Spanish ([ADR-008](008-i18n-spanish-default.md)). Googlebot sends no `Accept-Language` ([ADR-074](074-search-engines-one-address.md)), so search engines saw only Spanish, and a search in English found Spanish pages. A shared link also opened in the language of whoever opened it, not of whoever shared it. The owner wants English searches to find the site (its name is in English) and chose this over only making English the fallback (SAG-313, closed without doing it, 2026-12-02).

The site was not in Google Search Console yet on 2026-12-02, so nothing indexed is known to be lost by moving addresses now.

Google's pages, read on 2026-12-02 (no date of change shown):

- On localized versions (https://developers.google.com/search/docs/specialty/international/localized-versions): "The reserved `x-default` value is used when no other language/region matches the user's browser setting", to be considered "especially on language/country selectors or auto-redirecting home pages". "Each language version must list itself as well as all other language versions"; "If two pages don't both point to each other, the tags will be ignored." Link tags, HTTP headers and the sitemap "are equivalent from Google's perspective." "Google doesn't use `hreflang` or the HTML `lang` attribute to detect the language of a page; instead, we use algorithms."
- On multi-regional sites (https://developers.google.com/search/docs/specialty/international/managing-multi-regional-sites): "Avoid automatically redirecting users from one language version of a site to a different language version of a site", and "don't redirect based on what you think the user's language may be."

## Decision

**Which pages.** The public pages that are the same for everybody: the home, `/privacy`, `/terms`, `/community`, `/credits`, `/trending`, `/sagas`, each saga and each title. The list is written once, in `app/lib/site-paths.ts`. Every other page (the search, `/contact`, the profiles, the session pages, the administration, `/media/open`) keeps one address, and its language still comes from the cookie, then the browser, then Spanish.

**The shape.** English at the bare address and Spanish under `/es`: `/trending` and `/es/trending`, `/media/movie/the-matrix-<id>` and `/es/media/movie/matrix-<id>`. The words of a path stay the same in both (only a title's slug is translated, as before); translating them (`/tendencias`) would double every route name for no gain a search engine needs. English is bare because the name of the app and the words of the paths are English, and `x-default` should be the language most useful to someone from anywhere.

**The address wins.** A public page answers in the language of its address, whatever the cookie or the browser say (`findLocale` of `app/middleware/i18next.ts`, first in the order). A shared link keeps its language, and a search engine reads each language at its own address. A request for the data of a page (`<path>.data`, and `/_root.data` for the home) is read like its page.

**The one exception: the bare home.** `/` is English and the `x-default`. A person who chose Spanish with the switch (the cookie), or whose browser asks for Spanish before English (`Accept-Language`, by its weights), is sent to `/es` with a `302`, `private, no-store` and `Vary: Cookie, Accept-Language`. Only the document is sent on: a move inside the site already goes to the home of its own language. Google names this case ("auto-redirecting home pages"); every other address is fixed, as Google asks. A person who chose English is never sent anywhere.

**The links keep the language of the page.** The server writes the address of a title, a saga or the trending list in a language (`mediaPath`, `sagaPath`, `trendingPath` take the `Locale`; the prefix is `inLanguage` in `server/locale-path.ts`). A component writes a link to a public page through `useLocalizedPath` (`app/lib/use-localized-path.ts`). A page with one address, such as the library, links to the public pages in the language it is read in. `app/routes/site-paths.test.ts` checks that the addresses the server writes are the ones the app reads, since `app/lib` and `server/` cannot import each other.

**The language switch moves to the other address.** It is one plain form per language (no JavaScript needed). On a public page its way back is the address in that language; a title gives both addresses (`alternates`), because its slug changes. On any other page it is the same page, as before. It still saves the cookie, which the session pages and the home read.

**Titles.** A wrong or old slug goes with one `301` to the right slug **of the language of the address**. An old Spanish slug at a bare address therefore opens the English page, not the Spanish one: `/media/open` and other inner redirects build an address from the name stored last, which may be Spanish for an English visit, and sending those to `/es` would put an English reader on the Spanish page. Each language of a title has its own canonical address.

**Canonical addresses.** Each language of each public page names itself (on the apex domain, [ADR-074](074-search-engines-one-address.md)), never the other language: the two are translations, not duplicates.

**`hreflang`.** Every public page gives `rel="alternate" hreflang` for `es`, `en` and `x-default` (the English address), so each version lists itself and the other, as Google asks. A loader builds the canonical address and both alternates with one call (`pageAddresses` of `server/locale-path.ts`, from the path of the page in a language), and `shareMeta` (or `languageAlternates` of `app/lib/meta.ts` for the two pages without a card) writes the tags. A title gives each language its own slug. A page that answered an error, and an adult title, give none. The `en` alternate of the home is `/`, which sends a Spanish browser to `/es`: accepted, since it is the one address Google lets adapt (`x-default`, "auto-redirecting home pages"), a crawler sends no language and gets English, and there is no other English home to name. The tags of a page and the alternates of the sitemap are written on both sides of the `app/lib`–`server/` line; `app/routes/site-paths.test.ts` keeps them equal.

**Sitemap index.** `/sitemap.xml` (the address `robots.txt` names) is now an index of files: `/sitemap/pages.xml` (the fixed pages, the trending list of each type and each published saga) and `/sitemap/titles-N.xml`, 20,000 titles a file. Each page is two `url` entries, English first, each with the same three `xhtml:link` alternates as the page's tags; a title carries the name of each language in its address. Two addresses per title would pass the 50,000 addresses of one file at 25,000 titles; 20,000 a file keeps 40,000 addresses and 21.5 MB (29.5 MB if every name were 450 characters; a slug keeps 60), under the 50 MB a file may weigh: "no more than 50,000 URLs and must be no larger than 50MB (52,428,800 bytes)" (https://www.sitemaps.org/protocol.html, read on 2026-12-02). The catalog had 1,528 listed titles in production on 2026-12-02 (counted from the sitemap of that day), so one file of titles for now; the cut at 49,000 titles of [ADR-074](074-search-engines-one-address.md) is gone. The files of titles are counted by the same two rules as the titles listed, in the order of their ids (UUID v7, the order they were saved), so a title stays in its file while the popularity moves; a file past the last answers 404 after a `count`, before the query that would sort the catalog to skip to it, and the first always exists. Each file is cached for an hour, as before; the index costs one `count` of the catalog an hour. A title never saved in one language is listed there with the name it has; the first visit to that address fetches the provider ([ADR-017](017-media-pages-and-image-proxy.md)) and may answer a `301` to the right slug, and the next sitemap lists the new one. Accepted: it touches titles saved before SAG-295 and heals itself, while leaving them out of a language would hide them until someone opened them in it.

**Each Spanish route is a route of its own** in `app/routes.ts`, with an id (`es/...`) and the same module, and a line in `performance-budgets.json` equal to its English twin.

## Alternatives considered

- **English as the fallback only** (SAG-313). One small PR: search engines would get English. Given up: a search in Spanish would show English results, and a link would still not keep its language. The owner chose the full change.
- **Spanish bare, English under `/en`.** Nothing indexed would move. Rejected because the paths are English words and `x-default` is better in English, and nothing was indexed yet.
- **Both languages prefixed (`/es`, `/en`).** Every address would move, and the bare home would be only a redirect.
- **Translate the words of the paths.** Coherent, but every route and the switch would need a table of names, for little gain.
- **Redirect by the cookie on every page.** Google advises against it, and a shared link would lose its language for the person who opens it.

## Consequences

- A search engine can index each language; a search in English can find English pages.
- A shared link opens in its own language. The cookie now decides only the session pages and the bare home.
- A person who chose Spanish and opens an English link reads it in English, and uses the switch to change; the site never moves them.
- The sitemap doubles, so it is an index of files. Search Console must be given `/sitemap.xml` (the index), not one of its files.
- A visit in a language a title was never saved in waits for the provider once ([ADR-017](017-media-pages-and-image-proxy.md)); crawlers reaching both languages make that happen more often for titles saved before SAG-295.
- A new public page must be added to `app/lib/site-paths.ts`, to `publicPages` in `app/routes.ts`, and to `performance-budgets.json` twice; its links go through `useLocalizedPath` or the server helpers.

## Open questions

- Whether the sitemap index and the `hreflang` pairs are read as intended: Search Console will tell, once the owner adds the domain property and sends `/sitemap.xml`.
