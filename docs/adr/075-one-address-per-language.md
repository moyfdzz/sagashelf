# ADR-075: Every public page has one address per language: English bare, Spanish under `/es`

- **Status:** Accepted
- **Date:** 2026-12-02
- **Implementation:** Partial (SAG-311). First PR: the addresses, the language read from them, the links, the language switch, the home that follows the person, and a canonical address per language. Second PR: `hreflang`, and the sitemap with both languages as a sitemap index.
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

**Sitemap and `hreflang` (second PR).** Every public page gets `rel="alternate" hreflang` for `es`, `en` and `x-default` (the English address), each version listing both. The sitemap lists both languages with `xhtml:link` alternates and becomes a sitemap index, since two addresses per title would pass the 50,000 addresses of one file. Until that PR, the sitemap lists the English addresses only.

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
- The sitemap doubles and needs a sitemap index (second PR).
- A visit in a language a title was never saved in waits for the provider once ([ADR-017](017-media-pages-and-image-proxy.md)); crawlers reaching both languages make that happen more often for titles saved before SAG-295.
- A new public page must be added to `app/lib/site-paths.ts`, to `publicPages` in `app/routes.ts`, and to `performance-budgets.json` twice; its links go through `useLocalizedPath` or the server helpers.

## Open questions

- Whether the sitemap index and the `hreflang` pairs are read as intended: Search Console will tell, once the owner adds the domain property and sends the sitemap after the second PR.
