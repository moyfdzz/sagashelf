# ADR-074: Search engines get one address per page, on the apex domain, and every public page in the sitemap

- **Status:** Accepted. "One address per title: the Spanish one" and "No `hreflang`" are superseded by [ADR-075](075-one-address-per-language.md) (SAG-311); the rest stands.
- **Date:** 2026-12-01
- **Implementation:** Done (SAG-236), in two PRs: the public origin, the Spanish canonical address of a title and the full sitemap (#324); the share tags of every public page, one `noindex`, and the structured data and share image of a saga (the second).
- **Tickets:** SAG-236, SAG-311
- **Related:** [ADR-008](008-i18n-spanish-default.md), [ADR-011](011-edge-security-and-domain.md), [ADR-017](017-media-pages-and-image-proxy.md), [ADR-026](026-sagas.md), [ADR-051](051-site-favorites-on-request.md), [ADR-058](058-adult-content-setting.md), [ADR-065](065-staging.md)

## Context

SAG-236 reviewed what search engines are given. Three things stood out:

- **The canonical address, `og:url` and the JSON-LD were built from the host of the request.** The same page served from `www.`, from a `workers.dev` preview or from `localhost` named itself on that host. The sitemap and the `www` redirect already used the apex domain (`apexHost` in `server/host.ts`).
- **The canonical address of a title followed the language of the visit** ([ADR-017](017-media-pages-and-image-proxy.md)): the Spanish and the English slug each said they were the one. The language of a page comes from the person, not from the address ([ADR-008](008-i18n-spanish-default.md)), so a crawler sees only one of them.
- **The sitemap listed only the sagas and `/trending`** ([ADR-026](026-sagas.md)): no home, no static page, no title.

Google's page on locale-adaptive pages (read on 2026-12-01, https://developers.google.com/search/docs/specialty/international/locale-adaptive-pages, no date of change shown) says that Googlebot "sends HTTP requests without setting `Accept-Language`", that its default addresses "appear to be based in the USA", and that it recommends "separate locale URL configurations" with `hreflang`.

## Decision

**One public origin, a constant.** `publicOrigin` (`https://sagashelf.app`) and `absoluteUrl(path)` in `server/host.ts` build every address given to search engines and shared links: the canonical address, `og:url`, `og:image`, the JSON-LD and the sitemap. Never the host of the request. It is a constant and not an environment variable: the site has one public domain, a change of domain is a deploy anyway (`robots.txt`, Clerk and Cloudflare name it), and a variable is one more setting that can be wrong in one environment. Staging and `localhost` therefore name the apex domain too, which is right for a canonical address; staging asks search engines to stay out ([ADR-065](065-staging.md)). A test ties the `Sitemap:` line of `public/robots.txt` to the constant. If the same code ever serves two public domains, `absoluteUrl` is the one place to change.

**One address per title: the Spanish one.** The canonical address of a title is the slug of its Spanish name (`titles.es`, or the name saved last), whatever language the visit reads. A visitor still reads the page in their language at the slug of that language (the 301 of [ADR-017](017-media-pages-and-image-proxy.md) stays). Googlebot sends no `Accept-Language`, so it gets Spanish, the default ([ADR-008](008-i18n-spanish-default.md)), at the Spanish address with no redirect. What is given up: a search in English finds the Spanish page. **No `hreflang`**: it needs one address per language, and here the language follows the person, not the address. The owner wants that redesign (SAG-311, Google's own recommendation); when it is made, the Spanish address stays and the English one is added, so nothing indexed is lost.

**The sitemap lists every public page that is the same for everybody** (`server/sitemap.ts`): the home, `/sagas`, `/community`, `/credits`, `/privacy`, `/terms`, the trending list of each type (each has its own canonical address, [ADR-051](051-site-favorites-on-request.md)), each published saga and each title a visitor may open. The titles use the same two rules as the page of a title, so none answers 404: never a title a person made for themselves (`sharedTitleSql`) and never an adult one (`adultShownSql` for a visitor, [ADR-058](058-adult-content-setting.md)). One statement, the most popular first, cut at 49,000 titles so the file stays under the 50,000 addresses of the protocol; past that, the least known are left out until the sitemap is split into an index. **No `lastmod`**: the refresh of a title rewrites its row without telling whether anything a reader sees changed, and a date that is often wrong is worse than none. `/contact`, `/search`, the session pages, the profiles and `/media/open` are never listed. The answer is cached for an hour, as before.

**No shared cache for the HTML of a page.** Every page carries a CSP nonce of its own ([ADR-011](011-edge-security-and-domain.md)), and a copy kept by a shared cache would give the next visitor a nonce that is not theirs. The header of every page also shows whether a session exists. Title and saga pages stay `private, no-store`; the sitemap and the images are the parts a shared cache keeps.

**Every public page tells the same things, written once** (`app/lib/meta.ts`). `shareMeta` gives the title, the description, the canonical address, the Open Graph tags and the Twitter card: a large card only with a picture. The title page, the saga page, the home, `/privacy`, `/terms`, `/community` and `/credits` use it. The home has no picture for now (the owner's decision, 2026-12-01), so its card is the small one.

**One `noindex`.** `noindexMeta` (`noindex, nofollow`) and `noindexFollowMeta` (`noindex, follow`, for the search and the sign-in pages, whose links lead to public pages) replace about fifty hand copies; a test fails on a route that writes its own robots tag. A page that answered an error carries `noindexMeta` too, from the `meta` of the root: the root's boundary draws every error page, and the router then runs only the root's `meta`, never that of the route that threw (checked in the built HTML of `/does-not-exist`, a saga and a title that do not exist). A 404 status is already left out by search engines; the tag says the same to any that reads only the HTML.

**Structured data of the site and of a saga** (`server/seo/json-ld.ts`). The home gives a `WebSite` with its name and address. A saga gives a `CreativeWorkSeries` with its name, address, description and the picture of its card. That picture is the cover of the first work that came out and has a title of ours with a cover, read through the same rules as the rest of the saga page (never a custom title) and never the cover of an adult title, even for a person who sees it, since a shared card reaches anyone (an adult title's own page has no card), and served through the image proxy at `w500`, like a title's.

**No breadcrumbs.** Google asks that structured data describe what the page shows, and a title has no real page above it (there is no page "Movies"; a title is not inside the trending list). A visible trail and a `BreadcrumbList` would describe a hierarchy that does not exist.

## Consequences

- One canonical address per page, whatever host or language served it; the duplicates through `www.` and the previews are gone.
- Search engines learn every title and saga page from the sitemap, not only by following links.
- English searches land on Spanish pages until SAG-311.
- The sitemap grows with the catalog. When the titles near the cut, split it into a sitemap index (a ticket then). Done with both languages by [ADR-075](075-one-address-per-language.md) (SAG-311): there is no cut now.
- The owner verifies the domain in Google Search Console and sends the sitemap; that is not code.
