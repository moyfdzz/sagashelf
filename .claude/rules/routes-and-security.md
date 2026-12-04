---
paths:
  - "app/routes/**"
  - "app/routes.ts"
  - "app/root.tsx"
  - "app/entry.server.tsx"
  - "server/http/**"
  - "server/auth/**"
  - "server/security-headers.ts"
  - "server/env.ts"
  - "server/runtime-env.ts"
  - "server/trending/**"
  - "public/_headers"
  - "workers/**"
  - "performance-budgets.json"
---

# Routes and security rules

## Every route

- A route reads, calls and answers (ADR-033): parse with Zod (`strictObject` for forms), check, call one function of `server/`, answer.
- **Write endpoints** ask the size and the `Origin` with `checkWrite`, rate limit with `rateLimit(getWriteLimiter(), ...)` keyed by the person, and read bodies with `server/http/body.ts`. The administration uses `readAdminWrite`. Saving a title by opening it (`/media/open`) needs a session and has its own limiter (ADR-035).
- **A body too big with no `Content-Length`** (sent in chunks) passes `checkWrite` and is only stopped while it is read (SAG-176). A route reads with `readFormWithin` / `readBodyWithin` (`server/http/body.ts`), which give null instead of throwing a 413, and answers null exactly as its `too_large` branch of `checkWrite` does; `readForm` / `readBody` throw the generic 413 (`payload_too_large`) and are only for a route whose own `too_large` answer is that same 413 (`library.add`, `lists.add`, `api.locale`, the administration). A route that ignores its body still reads it with a limit, never `request.arrayBuffer()`. `write-actions.test.ts` sends every route a chunked body over its limit and compares the answer with the one to a `Content-Length` over it.
- A form that sends a file's text back (a confirm step) uses `encType="multipart/form-data"`: URL-encoded, the text can grow two or three times and pass the size limit the file passed (SAG-270's review).
- **A long text of a form** (SAG-175) is limited twice. Its schema turns `\r\n` into `\n` and counts code points (`server/http/form-text.ts`), as `char_length` and `CountedTextarea` do (a native `maxlength` counts an emoji as 2, so it is only stricter). A text given back after a refusal has its new lines normalized too (`typedText` when it is also cut). The byte limit counts the URL-encoded body, 12 bytes for each character (an emoji): write it with `formBytesFor(longest length, room for the other fields)` of `server/http/form-text.ts`, so it follows the length and leaves a quarter more, since the page does not stop a text over the length and a 413 gives nothing back while the field error keeps the text. Test the action with its costliest form: the long texts in emoji, every other field at its costliest too, sent with `contentLengthOf` of `server/testing/form-size.ts` so the header is checked as a browser sends it (SAG-290: a fixed 2,048 refused the longest moderation note; SAG-299: a valid address of 254 `+`, three bytes each once encoded, pushed the contact form over a fixed 24 KiB). A `.max()` or a pattern without the `u` flag counts UTF-16 units, where an emoji is two.
- **Every free text that is stored goes through `cleanLine` (a name or a title others read) or `cleanLongText` (notes, messages, reviews) of `server/http/form-text.ts`** (SAG-191; since SAG-192 a line also loses what it would not draw, the soft hyphen and the Hangul fillers among them, so two names cannot differ only by them; the direction marks stay, since they order Hebrew or Arabic next to digits), from a form or from a file, before it is counted or checked for being empty: Postgres refuses a null character, and half a surrogate pair inside `jsonb`. A cut with `slice` can leave half an emoji: clean after it. A long text keeps the zero width joiners, so a rule that reads words (links, duplicates) removes `\p{Default_Ignorable_Code_Point}` first. A new field gets a row in `server/http/free-text-fields.test.ts`. The titles, creators and synopses of the catalogs have their own rule (`.claude/rules/crons-and-providers.md`).
- **A name others read that would pass for the site or its team is refused with `passesForTheSite`** (`server/account/impersonation.ts`, SAG-192, ADR-003): the username (through `isReservedUsername`) and the name shown already use it; a new kind of name (a list title shown as an author, a group) asks it too.
- Answers with a person's data are `private, no-store` through `server/http/cache.ts`. **A route that answers by itself (`.ts`: `api.*`, a POST-only action, `media.open`) refuses with `refusal(body, status)`**, never a bare `data()` (SAG-129), since React Router does not call the `headers` export of a resource route; a page (`.tsx`) gets the rule on every answer, errors included, from its `headers` export. `rateLimit`'s 429 carries it too, and `write-actions.test.ts` checks the 403, 413 and 429 of every route. A route that must answer a real `Response` (`api.locale`) adds `headers: privateHeaders` itself. **A helper of `server/` that throws or returns a refusal for those routes follows the same rule** (`readBody`/`readForm`, `requireUser`/`requireRole`, `spendOpenUnit`): SAG-129 first fixed only the route files, and its review found those three still public.
- **`app/routes/write-actions.test.ts` and `read-loaders.test.ts` list every route by who may call it**: a new route goes in the right table.
- Env variables are read only through `server/env.ts` and `server/runtime-env.ts`.
- A route that logs a failure uses `logUnhandled`, never `console.error(error)` (`app/architecture.test.ts` fails on the second; an error can carry the values of a statement).
- **Anything that reads the session goes through `requireUser`, `requireRole` or `getOptionalUser`** (all three send a restricted person to `/account-restricted`); never trust `getAuth` alone. A session with no account here is sent to `/account-incomplete` by the first two (SAG-317); that page alone reads only the Clerk id, with `requireClerkSession`, since the person has no row yet. The one exception is an answer read in the background, where a redirect would only break it (the suggestions of the search box), and the language switch, which must change the language for everybody (SAG-215): `getOptionalUserQuietly` reads the same row and answers a restricted person as a visitor (ADR-059). A Clerk lock expires and neither it nor a ban ends open sessions: the app asks `users.moderation_status` on every request (ADR-040).
- **React Router answers a cross-site POST to a page route with a 400 before the action runs** ("The request.url origin does not match origin header"); a resource route reaches its own check (403). An e2e test of a page route accepts 400 or more.
- **A value from the address that must be exactly four digits needs an anchored pattern** (`/^\d{4}$/`) next to the allow list: `Number("2026 ")` is 2026 (SAG-23).
- **A way back taken from a request (`redirectTo`) goes through `safeRedirectPath`** (`server/http/redirect-path.ts`, SAG-190), never a pattern of its own. Two traps it covers: browsers drop tabs and new lines from an address, and a path the URL parser rewrites can gain two slashes at the start (`/.//host` becomes `//host`), so check the answer too, not only the input.
- **A form route that sends the person back to the page it came from uses `cameFrom(request, fallback)`** (`server/http/came-from.ts`, SAG-291), never the raw `Referer`: a malformed one made `signInPath` throw. The fallback is a real page, because the address of a POST-only route answers a GET with a 405, so it is never a way back. A POST-only action behind `requireUser` passes the same way back: `requireUser(args, { back: cameFrom(request, fallback) })` (SAG-294); a page leaves it out, its own address is right. There is no `/settings` page: the fallback of a settings form is `/settings/profile`, where the forms live.
- **A list kept at the edge goes through `withEdgeCopy`** (`server/trending/edge-copy.ts`): the key carries every part that changes the answer. A public copy lags a privacy change by its time to live: say so in `/privacy` and the ADR.
- `app/lib` and `server/` cannot import each other, so a limit used by both is a copy plus a test that compares them (`app/routes/analytics-limits.test.ts`). A component cannot import `server/`: the route re-exports the type.
- **`/api/health` never opens the database** (Playwright waits for it, the CI has no database, and a monitor calling it would keep Neon awake). The database check is `/api/health/database`, which a second uptime monitor calls once a day (`docs/edge-setup.md`, section 17, SAG-260).

## Links

- **Links to a session page** (`/library`, `/settings`, `/sign-out`, `/admin`, `/notifications`) from any other page are plain `<a href>`, never the router's `Link` (ADR-018); also a link **from** a session page to `/u/...`. `/u/...`, `/social`, `/stats`, `/recommendations` and `/sagas` are not session pages.
- **A link to a public page keeps the language of the page it is on** (SAG-311, ADR-075): English bare, Spanish under `/es`. A component writes it with `useLocalizedPath()` (`lp("/privacy")`), the server with `mediaPath`, `sagaPath`, `trendingPath` or `inLanguage`, which take the `Locale`. A literal `to="/sagas"` sends a Spanish reader to the English page, and the language switches on the next page. A new public page goes in `isPublicPage` (`app/lib/site-paths.ts`), in `publicPages` of `app/routes.ts` (which also makes its `es/...` route), twice in `performance-budgets.json`, and in the sitemap (`server/sitemap.ts`); its loader builds the canonical address and the `hreflang` alternates with one `pageAddresses` call (`server/locale-path.ts`), and its `meta` writes them through `shareMeta` or `languageAlternates`.
- **A loader that compares its address must not compare `url.pathname`** of a public page: the Spanish one has `/es` in front, and a move inside the site asks for `<path>.data`. Compare the params through `localizePath` (the title page does).
- **A link to `/media/open` is a plain `<a href>`** (it only redirects). `PosterGrid` has `wholePage` for that; in a render test only a `Link` carries `data-discover="true"`.

## Pages

- The profile page `/u/:username` is public, `private, no-store`, `noindex`, not a session page; its buttons are plain forms with `reloadDocument` posting to its own `action` and ending in a redirect with `?notice=<a known word>`. Lists of people: 50 a page, `?page=` up to 100.
- **What a page tells search engines is written once** (`app/lib/meta.ts`, SAG-236, ADR-074): a public page builds its tags with `shareMeta` and an absolute address from `absoluteUrl` (`server/host.ts`), never from the host of the request; a page that must stay out uses `noindexMeta` (or `noindexFollowMeta`), never its own robots tag (`app/lib/meta.test.ts` fails on one). **A page that answered an error runs only the `meta` of `app/root.tsx`**, the route whose boundary draws it (the router files the error there, not under the route that threw it), and that one returns `noindexMeta`; a `meta` of the route that threw never runs, so it cannot fix that page. A data block (`script:ld+json`) carries no nonce and needs none: it never runs.
- **A new route with a view needs a line in `performance-budgets.json`** (its size plus 3 KB, rounded up, since SAG-306), or `check:budgets` fails. Raise a limit only in the PR that adds the weight, and say why.
- **A new admin statistics page also needs:** a row in `read-loaders.test.ts`, its table in `db/constraints.integration.test.ts`, and `max-w-3xl` like the other admin pages (a wider one makes the tabs jump).

## Headers and the CSP

- Every Worker response gets the headers of `server/security-headers.ts`, static files those of `public/_headers` (a test keeps both equal); pages get a CSP with a per-page nonce in the production build only. **No inline styles** (`style-src 'self'`).
- **Anything a page loads from another origin needs a test in a real browser under the production CSP.** Pictures from `img.clerk.com` passed every test and were blocked in production (SAG-138). `e2e/security.spec.ts` has the pattern (`page.route` answers for the origin, an `Image` says whether it loaded); run it with `CI=1` and show it fails with the old policy. A new origin goes in one directive, in its own ticket, with a test.

## Worker runtime

- `fetch` init `redirect: "error"` and `credentials` do not exist on Workers.
- `workers/app.ts` wraps the handler in `answerAndDrain` (`server/http/drain-after.ts`): a route never drains its own body (`docs/architecture.md`, end-to-end section).
