# ADR-026: Sagas, curated in code and built on Wikidata

- **Status:** Accepted
- **Date:** 2026-10-31
- **Implementation:** Partial. The page, the badge and the 21 curated sagas are done (SAG-25), and so are the curation screen and the drafts that Wikidata suggests (SAG-92) and its link in the account menu (SAG-95). The list and search of sagas and their sitemap are done (SAG-245). The quick actions of the list (publish and delete) are done (SAG-312). The suggestions of missing works by people are not (SAG-93).
- **Tickets:** SAG-25, SAG-92, SAG-93, SAG-95, SAG-245, SAG-312, SAG-16, SAG-87
- **Related:** [ADR-025](025-wikidata.md), [ADR-007](007-background-work-cron-and-outbox.md), [ADR-018](018-personal-library.md)

## Context

A saga is one story in every format: the manga, the anime, the films and the games of _Attack on Titan_. The tables `sagas` and `saga_members` existed since SAG-9 but were empty, and the "other formats" of a title (ADR-025) was only a list at the end of one page. SAG-25 asks for a page per saga with the works in order and the person's progress in each, a badge on the pages of titles, automatic suggestions from Wikidata that are never published without review, manual curation by an administrator, suggestions of missing works by people (through moderation), and at least 20 well-known sagas at launch.

Two facts decided the design (read from the SPARQL endpoint on 2026-10-31, one read-only query each):

- **The franchises of Wikidata are very uneven in size.** Members of the media franchise (`P8345`): Star Wars 3183, One Piece 1320, Dune 235, Dragon Ball 210, Evangelion 184, Bleach 143, Naruto 94, Attack on Titan 23, Death Note 13. A page that lists a whole franchise is useless for the large ones, and the members query of ADR-025 cuts at 400 rows.
- **A franchise lists more than the story**: toys, spoofs, fan films, video games and children's shorts. The ones a catalog knows (a TMDB, MyAnimeList, AniList or Open Library id) are mostly the real works.
- **There is no administrator** (the open decision of ADR-003), so there is nobody to review a suggestion.

## Decision

**The sagas are curated in code**, in `server/sagas/curated.ts`: for each saga a slug, its name in both languages and its works as Wikidata items in the order of the story. 21 sagas were written on 2026-10-31: Attack on Titan, Death Note, Demon Slayer, Jujutsu Kaisen, My Hero Academia, Chainsaw Man, Spy × Family, Vinland Saga, Berserk, Cowboy Bebop, Neon Genesis Evangelion, Fullmetal Alchemist, Naruto, Bleach, One Piece, Dragon Ball, Breaking Bad, The Matrix, Dune, Harry Potter and Star Wars. Each list was taken from the members of the franchise that are a film, a series, an anime, a manga or a book **and** have an id in a catalog we use, minus what is not part of the story (a test checks the shape: at least 20 sagas, unique slugs, valid item ids, no work twice). A change to a saga is a pull request, so it is reviewed like code and needs no administrator. The order of the story is the order of the list; the release order comes from the year. For Star Wars the list follows the chronology of the story (written from general knowledge, not from Wikidata: Wikidata has no in-universe date), which is the one place the two orders differ. A page offers both orders only when they differ.

**Tables** (migration `0014`, additive):

- `saga_wikidata_members (saga_id, qid, position)`: the works of a saga by their Wikidata item. A work may be a title the catalog holds or only a name Wikidata knows, so it is matched to the catalog when a page is read (`mediaMatchesItem`, the same rule as the "other formats" of ADR-025: the item it was looked up as, or the same TMDB, Open Library, MyAnimeList or AniList id). The old `saga_members` (a foreign key to a catalog title) stays for titles added by hand later. Since SAG-202 (migration `0051`) two works of one saga never share a `position`: a unique constraint checked at the end of each statement (`DEFERRABLE INITIALLY IMMEDIATE`, as the favorites of ADR-069), so a move or the sync can change several places in one `UPDATE`. A move numbers the works again from 0 with the two neighbours swapped and writes only the rows whose place changes; an add that clashes with another add made at the same moment is tried once more.
- `sagas.titles` (the name per language) and `sagas.source_hash` (a fingerprint of the curated entry, so a saga is saved again only when its entry changes).
- `wikidata_items.year` and `details_at`: the members query now also asks for the publication or start date (`P577`, `P580`), and `details_at` says the item was described by it.

**A job in the cron** (`server/jobs/sync-sagas.ts`, after the Wikidata job): one query says which curated sagas changed and which work items have not been described yet; the changed sagas are saved in one statement, and the missing items are asked from Wikidata in one members query (up to 300 per run) and saved. With nothing to do it costs **one subrequest**; the first run costs four (the query, the save of the sagas, one call to Wikidata and its save). With the refresh job (about 41) and the Wikidata job (4) that is at most 49 of the 50 a scheduled invocation shares. **This is tight and was not measured against the real runtime.** If Wikidata fails, the sagas are already saved and the items are asked again on the next run; a saga page lists only the works that are described.

**The page** `/sagas/<slug>` is public and server rendered, with a title, a description, a canonical address and Open Graph data. It lists the works grouped by format (the group order is fixed, the order inside a group is the one chosen), links the ones the catalog holds and names the others as plain text. A signed-in person also sees, for each work they hold, its status and how far they are, an overall percent and where to start. The page is `private, no-store` like the title page, because it shows what the person has done. It is not a session page (no Clerk script): it reads the session like the title page does.

**Progress.** A work is 1 when completed, 0 when planned or when it has no total, and progress over total otherwise (the total is the episodes of the catalog without specials, or the edition total of a book or manga). The overall percent is the mean over the works **the catalog holds**; a work only Wikidata knows cannot be tracked and does not pull it down; a held work the person does not have counts as 0. "Where to start" is the first work of the chosen order when the person has nothing in the saga, and the first held work not yet finished otherwise.

**The badge** "Part of the X saga" on a title page links to the saga. The query that finds a title's sagas hides its failure: the page shows without the badge.

## The curation screen and the drafts (SAG-92)

The administrator was decided on 2026-10-31: **Google with 2-step verification** (the guard `requireRole('admin')`, which also asks Clerk for a verified Google login). The first administrator gets the role by hand in the database, and the first visit to the screen is the first test of that guard against a real account.

**The screen** is `/admin/sagas` (the list, and a form that creates a draft) and `/admin/sagas/<id>` (publish or unpublish, the two names, the works in order with buttons to move or remove each one, and a form to add one by its Wikidata code or address). Every change is a form with a POST and an answer that redirects back, so it works without JavaScript; the buttons that move a work are small forms, not drag and drop. The pages are not indexed and `private, no-store`. `/admin` is a session page (`isSessionPage`): it gets the same policy as `/settings` and `/library`, so no new origin is added, and it loads Clerk's script to renew the session of a form that stays open.

**Every write goes through `readAdminWrite`** (`server/auth/admin-write.ts`): the size from the header, the `Origin`, the role, the rate limit keyed by the person (`admin:sagas:<id>`), and then the form with its own limit of 2 KB, validated with a Zod `strictObject` (a code that is not `Q` and digits is refused, and a pasted address is read down to its code). The administrator is the one of the verified session, never a field. Each change is **one statement that also writes its row to `audit_log`** (who, what, which saga, the address of the saga or the code of the work; never a token or an email), so the change and its record are kept together or not at all. Since SAG-203 a rename also keeps both names in each language, before and after (`fromEs`, `fromEn`, `toEs`, `toEn`; names are public text), so a rename can be read and undone from the log.

**Who owns a saga.** Migration `0015` adds `status` (`draft` or `published`; the 21 that exist stay published), `origin` (`file`, `admin` or `wikidata`) and `franchise_qid`. The curated file still **seeds** the launch sagas and its sync still keeps them up to date, **until an administrator edits one**: any edit on the screen makes the saga the screen's (`origin = 'admin'`), and the sync never saves a saga that is not `file` over again (the `ON CONFLICT` update has `WHERE origin = 'file'`, and the query that says what changed skips it too). A saga that an administrator made with an address that the file also has is never overwritten. The works of every saga are described by the cron (the query that finds the items with no year now reads the members of all the sagas), so a work added by hand appears on the page when Wikidata has described it, in a few hours, and never in the request.

**Drafts from Wikidata.** After the sync, in a run where the sync had nothing to do, one statement (`proposeSagaDrafts`) looks for the media franchises that have at least **two titles of our catalog** (the titles the Wikidata job matched), when none of the franchise's works is in a saga already and no saga came from it before. It makes up to three drafts a run, each named from the franchise's name in Wikidata, with an address from the English name (the franchise's code is added when that address is taken) and the franchise's works of the main formats, the oldest first, up to 60. A draft is `status = 'draft'`, `origin = 'wikidata'`: **it is never visible to a visitor** (the page of a saga and the badge of a title read only `published`), and only an administrator publishes it, after which it is the screen's. The statement reads what the job saved and calls nobody. It waits for a quiet run because the first run of the sync costs four subrequests: with the refresh (about 41) and the Wikidata job (4) the 50 of a scheduled invocation would be passed.

**The link in the account menu (SAG-95).** An administrator finds "Administration" in the account menu, above "Sign out"; nobody else gets it, in the page or in its data. The loader of the root reads the role of a person with a session and gives the header a yes or no, `isAdmin`, next to `signedIn` (since SAG-114 it is one read, `findHeaderFacts`, that also gives the username and the count of unread notifications, and nothing for a visitor); a failure of the database says no and is logged by name. It is a **convenience, not a check**: the pages and the changes of the administration still refuse anyone who is not an administrator with a verified Google login, and the link does not ask Clerk for that login because it would be a call on every page. The link is a plain anchor, like the others of the menu, because `/admin` has a policy of its own. Checking the menu on a 390 px screen found an older fault: the header wraps, the button of the account menu sits at the left, and its panel (opened to the left of the button) left the screen, so the links could not be read by anyone with a session. The panel now hangs from the edge of the button that leaves room (`menuAlign` in `app/lib/menu.ts`, decided when the menu opens), and it was checked in a browser at 320, 390, 768, 1280 and 1920 px.

## The list, the search and the sitemap (SAG-245)

A saga used to be reached only from the badge on the page of a title, so a title nobody had opened hid its saga. **`/sagas`** is a public page that lists the published sagas with the number of works and their formats, and a search form (`?q=`, a plain GET form that also works without JavaScript). It never shows a person's progress, so it is the same for everybody and does not ask who is reading; the progress stays on the page of each saga.

- **One rule for "which sagas exist".** `listSagas` (`server/db/sagas.ts`) is the only reader of the list. It keeps the rule of `getSagaBySlug`: a saga is listed only when it is `published` and has at least one **described** work, so a card never leads to a 404. A draft is never listed and never found by a search. The search is `immutable_unaccent(lower(...)) LIKE` over the English name and the name of each language, with `%`, `_` and `\` escaped, and the text is cut at the 100 characters of the title search. With about 20 sagas an index is not worth it; the list is cut at 500 rows as a ceiling.
- **The sitemap** is `/sitemap.xml`, built by `server/sitemap.ts` from the same list: `/sagas` and each published saga, always on the apex domain (`sagashelf.app`), with no `lastmod`. It lists **only the sagas**; the rest of the site is not in it. It is the same for everybody and may be cached for an hour. `public/robots.txt` announces it with a `Sitemap:` line. **Changed on 2026-12-01 (SAG-236):** the sitemap now lists every public page, the trending list of each type and the titles too ([ADR-074](074-search-engines-one-address.md)).
- **Navigation:** "Sagas" is in the header for visitors and for signed-in people.
- **Not measured, not tried:** the page with real data in production. The CI has no database, so there is no end-to-end test of `/sagas`; it is covered by tests of the query on the real Postgres (`db/sagas-list.integration.test.ts`), of the loader and of the render.
- **Left out on purpose:** searching sagas from the search of titles, and paging (a ceiling of 500 is far above the 21 published sagas).

## Quick actions and deleting a saga (SAG-312)

Decided with the owner on 2026-12-02. Each row of `/admin/sagas` has a link to edit the saga (published ones too), a button to publish a draft and one to delete any saga, published or not. Both ask first in the shared modal (`ConfirmDialog`, SAG-125) that names the saga; the address opens it (`?confirm=<id>&do=publish|delete`), so it works without JavaScript, and the form posts and comes back with a notice. Publishing keeps the rule of the page of a saga: a draft whose works Wikidata has not described yet can be published, and the public page shows once one is. The link "Administration" of the account menu now opens the first tab, `/admin/stats`.

**A delete is final and does not come back by itself.** One statement deletes the saga (its works go with it by the foreign keys), writes a row to `deleted_sagas` (migration `0049`: the address, who owned the saga, the franchise of a draft and the Wikidata items of its works) and its row to `audit_log` (`saga.delete`, with the address and the franchise). Without that row a saga would come back: the sync of the curated file creates any address it does not find, and `proposeSagaDrafts` remembered a refused franchise only through `sagas.franchise_qid` and the works in a saga, which go with the saga. So the sync skips the address of a deleted saga of the file or of the screen (in the query that finds the changes and again in the save), and the drafts skip the franchise of a deleted draft and every franchise of the works a deleted saga had, the same ones those works kept out while it existed. The address of a deleted draft of Wikidata does not block the file, which never had it; the review of the ticket found both gaps (a deleted saga of the file let Wikidata propose its franchise, and a deleted draft would have hidden a later entry of the file with no message). There is no undo: an administrator creates the saga again by hand, and such a saga is the screen's (`origin = 'admin'`), which the file never saves over. The row of `deleted_sagas` stays, and a second delete of the same address keeps what the first remembered (the works of both, the franchise, and the file or the screen as the owner over a draft). To let the file bring back a saga it lost, delete its row of `deleted_sagas` by hand. The alternatives were refusing to delete a saga of the file (it would need a pull request to the file, and a draft of Wikidata could never be deleted) and a `deleted` status on `sagas` (every reader of sagas would need to skip it).

## What is not in this ticket, and why

- **Automatic suggestions as drafts, and the curation screen** were left out of SAG-25 for want of an administrator, and are SAG-92 (above).
- **Suggestions of a missing work by a person** (goes to moderation). It needs a place to review it, the same missing screen, and a new target type in `reports`.
- **A list of all sagas** (`/sagas`) and a sitemap. They were left out of SAG-25 and are SAG-245 (below).

## Alternatives considered

- **Build the sagas automatically from the franchises.** The sizes above show it does not work for the large ones, and the results would need review that nobody can do yet.
- **Curate in a web screen.** The right answer in the end, but it needs the administrator decision first.
- **Store the works in `saga_members`.** It needs a catalog title, and a saga must name works the catalog does not hold yet.
- **A column for the order of the story and another for the release order.** The release order is the year, which Wikidata already gives, so only the story order needs to be curated.

## Consequences

**Good**

- A person sees the whole story in order and where they are in it; the badge connects the pages of titles.
- Reviewing a saga is reviewing a diff.

**To watch**

- **Completeness depends on Wikidata and on the catalog's ids.** _Berserk_ has two works (the manga and the 1997 anime); a work Wikidata lacks, or has no catalog id for, is not in the list.
- **The works only appear as links when the catalog holds them**, which today means the titles that have been opened. The pages become richer as the catalog grows.
- **A work whose date Wikidata lacks goes last** in the release order.
- **Not measured:** the subrequests and the CPU time of the job in the real runtime, and the real size of the first run (about 160 items). The Cloudflare logs show `sagas.sync` and `job.failed` after the first runs.
- **Not tried in production:** the pages with real data and a real library.

## Facts that were checked

Sizes of the franchises and the lists of members, read on 2026-10-31 from <https://query.wikidata.org/sparql> (a handful of read-only queries); the properties and classes as in ADR-025. **Not verified:** the chronology of Star Wars against a source (it is written from general knowledge and is the first thing a reviewer should read), and how the first run behaves against the real endpoint.
