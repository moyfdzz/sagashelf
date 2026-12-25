# ADR-091: A visitor's public pages are drawn from a copy of their data kept at the edge

- **Status:** Accepted
- **Date:** 2026-12-25
- **Implementation:** Done (SAG-355), except the copy of a title seen working on a deployed Worker and the numbers of the first week in production (see Open questions)
- **Tickets:** SAG-355
- **Related:** [ADR-051](051-site-favorites-on-request.md) (the first copies at the edge, `withEdgeCopy`), [ADR-074](074-search-engines-one-address.md) (no shared cache for the HTML of a page: it still holds), [ADR-011](011-edge-security-and-domain.md) (the CSP nonce of each page), [ADR-075](075-one-address-per-language.md) (the language of a public page comes from its address), [ADR-016](016-provider-layer-and-tmdb.md) (how long TMDB data may be kept), [ADR-090](090-cron-window.md) (the other half of the compute hours), [ADR-002](002-data-postgres-neon-drizzle.md) and [ADR-012](012-neon-over-supabase.md) (Neon and its Free plan)

## Context

A request with no session for the page of a title ran 4 or 5 statements, and nothing kept the answer. The Neon Free plan pauses the compute 5 minutes after the last statement, so a crawler that asks for one page every few minutes keeps the database awake all day. The project passed the 100 compute hours of the plan on 2026-12-24, and the owner stays on the Free plan (ADR-090 has the other cause, the Cron Triggers).

The pages that read the database for a visitor are the page of a title, the page of a saga, the list of sagas and the files of the sitemap. All of them take their language from the address (ADR-075), so an address says everything that changes the answer for a visitor.

Two things shape the answer:

- **The Worker runs before Cloudflare's cache.** A `Cache-Control: public` on a page would not stop the Worker from running, and the sitemap files, which already carried `public, max-age=3600`, opened the database on every request.
- **Every page carries a CSP nonce of its own** (ADR-011), which is why ADR-074 decided that no shared cache keeps the HTML of a page.

## Decision

**The copy holds the data a loader read, not the page.** What the loader of a public page reads from the database for a visitor is kept as JSON in the Workers Cache API, through `withEdgeCopy` (ADR-051). The page is drawn on every request from that data, with no statement. So the headers of a page are those of a fresh one: `private, no-store`, the security headers and a nonce of its own. ADR-074 and ADR-011 do not change, and the request for the data of a page (`<address>.data`, a move inside the site) is answered by the same loader from the same copy.

**Only for a request with no session.** A loader asks `isSignedIn` first, which reads what the auth middleware already verified and opens nothing. With a session the loader reads the database as before, through `getOptionalUser`, and neither reads a copy nor leaves one. That includes a session with no account here yet. The files of the sitemap have no reader to tell apart and are copied for everybody.

**How long a copy lives:**

| What                                                 | Lives    | Key                                                          |
| ---------------------------------------------------- | -------- | ------------------------------------------------------------ |
| A title with no review a visitor may see             | 24 hours | the id, the language, the order and the page of the reviews  |
| A title with at least one such review                | 1 hour   | the same                                                     |
| A saga                                               | 1 hour   | the slug (the language and the order are applied afterwards) |
| The list of sagas                                    | 1 hour   | the text searched and the language                           |
| The sitemap: the count of files, and each file's XML | 1 hour   | the part                                                     |

A parameter the loader does not read (`utm_source` and the like) is not in the key, so it cannot multiply the copies.

**What is never kept:** a 404 (a new title or saga shows at once), and a title that still lacks the language of the visit, so the next visit asks its provider again.

**No early removal.** The Cache API is local to one data center and `cache.put` is not compatible with tiered caching (Cloudflare, see References), so a removal from one place would leave the copies of the others. The lifetime is therefore the longest any change can lag for a visitor:

- A review taken down by a moderator, deleted, or of a profile that turned private stays up to **1 hour** on the page of a visitor. `/privacy` says so in both languages.
- The first review of a title, and a change to a title with no review (a refresh from its provider, a title an administrator marked adult or removed), can take up to **24 hours** to reach a visitor.
- A saga published, edited or taken back shows to a visitor within the hour.
- A signed-in person always sees the database.

**The next episode is checked again when a copy is read**: the query hides an episode whose date is more than a day old, and a copy of a day would show it a day longer, so the same rule is applied to the copy.

**An old title is still refreshed from its provider**, but only on a visit that finds no copy, since the refresh starts from the read.

**TMDB's terms** allow its data to be kept up to 6 months (ADR-016). A copy of a day at most is far inside that, and it holds what the database already holds.

**Crawlers are also asked to stay out of what gives them nothing**: `robots.txt` disallows `/sign-in`, `/sign-up` and `/search`, and the links that send a visitor to sign in (the header, the page of a title and of a saga, a profile, the report link of a review) carry `rel="nofollow"`. One crawler made 6,090 requests for `/sign-in` in a day by following them (zone analytics, read 2026-12-24).

## Alternatives considered

- **Keep the HTML of the page.** One read instead of a render, but every visitor would get the same nonce until the copy expired, or the policy of the stored pages would have to be hash-based. Rejected: it reopens ADR-074 for a saving the render does not justify.
- **A copy for signed-in people too.** A person expects to see at once what they just did (a review, an entry), and an adult title depends on who looks (SAG-70). Rejected.
- **Purge on change** (an edit, a removed review). The copies live in each data center and the Worker can only reach its own. Whether a zone purge reaches a copy keyed by a made-up host was not checked. Rejected; the lifetimes above are the answer.
- **One short lifetime for every title.** A crawler walks thousands of different titles, and an hour would save almost nothing on a title asked for a few times a day. A day for a title with no review costs only the lag of its first review.
- **Public profiles** (`/u/...`). They change with everything a person does and have three privacy levels. Left out.
- **A Managed Challenge on these pages.** On hold (the reasons are in `docs/agent-notes.md`): it breaks the `.data` requests and exempts the verified crawlers too.

## Consequences

- A second visit to the same public page within its lifetime, from the same data center, opens no database: with no other traffic the compute can pause.
- A copy only saves repeat visits. A crawler that walks thousands of different pages still opens the database once for each, in each data center it reaches.
- The lags listed above are new. They are stated in `/privacy` for the reviews.
- A redirect to the right words of an address now comes after the whole read (it needs the title), which costs a few statements more on a miss and none on a hit.
- `/api/collect` is untouched: with the analytics on, a real visit still writes a row, so a page drawn from a copy can still wake the database.
- The tests prove the rules against doubles of the Cache API. That Cloudflare keeps the copies was seen on staging for a saga, the list and the sitemap, not for a title (see Open questions).

## Open questions

- **The copy of a title on a deployed Worker.** Tried on staging on 2026-12-25 (the branch deployed to `sagashelf-staging`, on its `workers.dev` address, with temporary log lines read through `wrangler tail`): a second request for a saga, the list of sagas and a sitemap file found its copy and opened no database (the list answered in about 97 ms repeated and 175 ms with a new text; the home, which reads nothing, about 100 ms). So the Cache API works there, also without a custom domain. A title was never kept, and rightly: every title of staging was seeded on 2026-11-22 with no name per language, so each one lacks the language of the visit, and staging has no provider to complete it. The copy of a title goes through the same `withEdgeCopy`, but it was not seen working on a deployed Worker: read it in production after the merge (a title asked twice with no session; the second request is fast), or on staging after `npm run db:seed:staging`.
- **A title that keeps lacking a language.** It is never kept, so each visit asks its provider and reads the database, as before this change. If a provider stays down or no longer knows a title, a crawler on that page still wakes the database. A short copy for such an answer (minutes) would cap it, at the price of showing the other language that long. Not decided.
- **The numbers.** After a week in production, the Neon console should show the compute paused for part of each day. They go in the ticket.
- Whether `/api/collect` should stop waking the database for a visit served from a copy. Looked at apart, if the numbers ask for it.

## References

- Cloudflare, "Cache" (Workers runtime APIs) and "How the Cache works", read 2026-12-25: the contents of the cache "do not replicate outside of the originating data center"; "The `cache.put` method is not compatible with tiered caching"; Workers on custom domains "have access to functional `cache` operations", and the dashboard editor and the Playground do not. <https://developers.cloudflare.com/workers/runtime-apis/cache/>, <https://developers.cloudflare.com/workers/reference/how-the-cache-works/>
- Neon, the Free plan's pause after 5 minutes: as cited in ADR-090.
