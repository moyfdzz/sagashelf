# Architecture decision records

An ADR records one significant decision: what was decided, why, what else was considered, and what it costs. The system overview with diagrams is in [`../architecture.md`](../architecture.md).

## Index

| ADR                                                | Decision                                                                                         | Status   | Implementation                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------- | ------------------------------------- |
| [001](001-runtime-react-router-on-workers.md)      | React Router v8 SSR on Cloudflare Workers (superseded: Node minimum by ADR-078, plan by ADR-088) | Accepted | Done (SAG-3)                          |
| [002](002-data-postgres-neon-drizzle.md)           | Postgres on Neon with Drizzle (migrations by hand superseded by ADR-066)                         | Accepted | Done (SAG-9)                          |
| [003](003-auth-clerk.md)                           | Clerk for accounts, local `users` mirror                                                         | Accepted | Done (SAG-10, SAG-11, SAG-12)         |
| [004](004-search-strategy.md)                      | Search: local first, parallel typed fan-out, fallback chains, caching                            | Accepted | Partial (SAG-15)                      |
| [005](005-providers-and-licensing.md)              | Data providers, their terms, and the ones we do not use                                          | Accepted | Partial (SAG-13, 17, 31; 14, 16 next) |
| [006](006-security-model.md)                       | Threat model, controls and where they live                                                       | Accepted | Partial (see the ADR)                 |
| [007](007-background-work-cron-and-outbox.md)      | One Cron Trigger handler plus a transactional outbox                                             | Accepted | Partly done (SAG-54); outbox planned  |
| [008](008-i18n-spanish-default.md)                 | Spanish by default, English selectable (UTC dates superseded by ADR-068)                         | Accepted | Done (SAG-8)                          |
| [009](009-analytics-cookieless.md)                 | Cookieless first-party analytics with daily rollups                                              | Accepted | Done (SAG-24)                         |
| [010](010-ci-cd-and-repository-rules.md)           | CI, security scans, previews and the `main` ruleset                                              | Accepted | Done (SAG-5)                          |
| [011](011-edge-security-and-domain.md)             | Domain, security headers, CSP with nonces, rate limiting and crawler policy                      | Accepted | Partial (SAG-7, plus dashboard steps) |
| [012](012-neon-over-supabase.md)                   | Neon for the database, compared with Supabase on the Free plan                                   | Accepted | Done (SAG-9)                          |
| [013](013-color-palette-and-theme.md)              | Color palette "Marino y ámbar", and light or dark mode with the system as the fallback           | Accepted | Done (SAG-12)                         |
| [014](014-account-deletion-erases-everything.md)   | Deleting an account erases it completely (supersedes the deletion rule of ADR-003)               | Accepted | Done (SAG-12)                         |
| [015](015-username-change.md)                      | Changing the username: once every 30 days, through Clerk                                         | Accepted | Done (SAG-37)                         |
| [016](016-provider-layer-and-tmdb.md)              | The provider layer and TMDB: the interface, the HTTP client and the 6-month cache rule           | Accepted | Done (SAG-13)                         |
| [017](017-media-pages-and-image-proxy.md)          | Title pages, saving a title when it is opened, and the image proxy                               | Accepted | Done (SAG-17)                         |
| [018](018-personal-library.md)                     | The personal library: statuses, progress, scores, and who may change an entry                    | Accepted | Partial (SAG-18, SAG-43)              |
| [019](019-library-viewings.md)                     | A history of the times a title was watched (supersedes "Watching again" of ADR-018)              | Accepted | Done (SAG-48)                         |
| [022](022-manga-mangadex.md)                       | Manga through MangaDex: never banned, covers spaced, removals honored                            | Accepted | Done (SAG-66)                         |
| [023](023-statistics.md)                           | Statistics of a person, worked out when the page opens; one length per title                     | Accepted | Done (SAG-61, SAG-85, SAG-86, SAG-91) |
| [024](024-genres.md)                               | Genres of a title, in a list of our own that every provider maps to                              | Accepted | Done (SAG-71, SAG-86)                 |
| [025](025-wikidata.md)                             | Other formats of a story through Wikidata, found in the 6-hourly cron                            | Accepted | Done (SAG-16)                         |
| [026](026-sagas.md)                                | Sagas, curated in code and built on Wikidata, with a page, a badge and your progress             | Accepted | Partial (SAG-25, SAG-92, SAG-245)     |
| [027](027-tvmaze-next-episode.md)                  | The next episode of a series through TVmaze, in a Cron Trigger of its own                        | Accepted | Done (SAG-90)                         |
| [028](028-recommendations.md)                      | Recommendations from the genres a person likes and the sagas they started                        | Accepted | Done (SAG-87)                         |
| [029](029-discord-webhooks.md)                     | Outgoing webhooks to Discord: the outbox, the delivery and the settings page                     | Accepted | Done (SAG-27)                         |
| [030](030-new-episode-alerts.md)                   | Alerts of new episodes, through the outbox to Discord                                            | Accepted | Done (SAG-28)                         |
| [031](031-social-graph.md)                         | The social graph: follows, blocks, mutes and one policy for who may see what                     | Accepted | Partial (SAG-21; pages in SAG-107)    |
| [032](032-follow-requests.md)                      | Follow requests, and the names of the profile levels (Public, Private, Total privacy)            | Accepted | Done (SAG-108)                        |
| [033](033-design-rules.md)                         | Design rules for routes, data functions and helpers                                              | Accepted | Partial (SAG-116)                     |
| [034](034-cancel-a-declined-request.md)            | Cancelling a declined follow request, and no wait to ask again                                   | Accepted | Done (SAG-123)                        |
| [035](035-saving-a-title-needs-a-session.md)       | Only a person with a session saves a title                                                       | Accepted | Done (SAG-130)                        |
| [036](036-daily-encrypted-database-copy.md)        | A daily encrypted copy of the database, kept outside Neon                                        | Accepted | Done (SAG-135)                        |
| [037](037-profile-pictures.md)                     | Uploading a profile picture, stored in Clerk and checked first (storage superseded by 084)       | Accepted | Done (SAG-109)                        |
| [038](038-reports-and-picture-records.md)          | Reports of a picture or a person, and a record of uploads                                        | Accepted | Done (SAG-142)                        |
| [039](039-moderation-panel.md)                     | The moderation panel, and a hidden picture that stays hidden                                     | Accepted | Done (SAG-143)                        |
| [040](040-warn-suspend-ban.md)                     | Warning, suspending and banning an account                                                       | Accepted | Done (SAG-143)                        |
| [041](041-ban-when-clerk-plan-has-no-ban.md)       | A ban carries on when Clerk's plan has no ban                                                    | Accepted | Done (SAG-153)                        |
| [042](042-moderation-panel-time-zone.md)           | The moderation panel shows times in Monterrey (superseded by ADR-068)                            | Accepted | Done (SAG-154)                        |
| [043](043-report-again-after-an-answer.md)         | A person can report the same thing again after an answer                                         | Accepted | Done (SAG-147)                        |
| [044](044-contact-page.md)                         | A contact page, with the messages kept in the database                                           | Accepted | Done (SAG-110)                        |
| [045](045-lists.md)                                | Lists of titles, with a soft limit and the strictest level                                       | Accepted | Complete (SAG-113)                    |
| [046](046-tickets-on-github.md)                    | Tickets in a private GitHub repository, not in Linear                                            | Accepted | Done (SAG-216)                        |
| [047](047-import-queue.md)                         | Big libraries are imported in the background, through a queue                                    | Accepted | Done (SAG-241)                        |
| [048](048-simkl-backup-import.md)                  | A Simkl JSON backup is imported through its TMDB ids, not its API                                | Accepted | Done (SAG-242)                        |
| [049](049-match-anime-by-name-and-year.md)         | An anime with no TMDB id is looked up by name and year, in the queue                             | Accepted | Done (SAG-243)                        |
| [050](050-analytics-collector.md)                  | The analytics collector writes straight to Postgres, with a daily salt                           | Accepted | Done (SAG-24, SAG-254)                |
| [051](051-site-favorites-on-request.md)            | The favorites of SagaShelf are computed on request, from public things only                      | Accepted | Done (SAG-23)                         |
| [052](052-provider-call-counts.md)                 | The calls to the providers are counted by day, in memory first and written once                  | Accepted | Done (SAG-26)                         |
| [053](053-review-anti-abuse.md)                    | Reviews: length, visibility and the anti-abuse numbers                                           | Accepted | Done (SAG-22)                         |
| [054](054-library-activity-events.md)              | The library writes its activity in the same statement, one event per kind, title and day         | Accepted | Done (SAG-44)                         |
| [055](055-feed-and-likes.md)                       | The feed reads every event through one rule, and a like is only a count                          | Accepted | Done (SAG-22)                         |
| [056](056-review-likes-and-order.md)               | A review carries its likes on its feed event, and the title page orders reviews by them          | Accepted | Done (SAG-22)                         |
| [057](057-review-reports.md)                       | Reports on a review keep its author, and a moderator can remove it or ask for a spoiler mark     | Accepted | Done (SAG-22)                         |
| [058](058-adult-content-setting.md)                | Adult titles are shown only to a person who turned them on, by the setting of who looks          | Accepted | Done (SAG-70)                         |
| [059](059-no-pornography.md)                       | Pornography never comes in; the adult switch covers only erotica a source rates                  | Accepted | Done (SAG-70)                         |
| [060](060-follow-notices.md)                       | A follow and an accepted request are told in the inbox, always, by the other person's id         | Accepted | Done (SAG-160)                        |
| [061](061-like-notices.md)                         | A like is told to the author, one notice per event, names read when drawn                        | Accepted | Done (SAG-271)                        |
| [062](062-feed-tabs.md)                            | The feed has a tab of everyone, which shows only what a stranger may see                         | Accepted | Done (SAG-272)                        |
| [063](063-review-import.md)                        | Reviews are exported and imported on their own, one import a day                                 | Accepted | Done (SAG-270)                        |
| [064](064-favorites.md)                            | Favorites are a time on the library entry, shown first in the library and on the profile         | Accepted | Done (SAG-112)                        |
| [065](065-staging.md)                              | A fixed staging Worker with its own Neon branch and the Clerk development instance               | Accepted | Partial (SAG-268)                     |
| [066](066-migration-workflow.md)                   | Migrations through a GitHub workflow: staging first, production after the owner's approval       | Accepted | Partial (SAG-267)                     |
| [067](067-saved-day-zone.md)                       | A saved day (start, finish) uses the person's time zone, Mexico City when none is chosen         | Accepted | Done (SAG-214)                        |
| [068](068-viewer-time-zone.md)                     | Times are shown in the zone of the person who is looking; calendar days stay                     | Accepted | Done (SAG-281)                        |
| [069](069-pinned-favorites.md)                     | A person pins up to 12 favorites to their profile, in the order they choose                      | Accepted | Done (SAG-275)                        |
| [070](070-merge-waits-for-migration.md)            | A pull request with a migration cannot be merged before the migration is in production           | Accepted | Partial (SAG-293)                     |
| [071](071-custom-titles.md)                        | A person adds titles no catalog has; others read one only once a moderator approves it           | Accepted | Done (SAG-19)                         |
| [072](072-csv-import.md)                           | A CSV from another tracker is imported by name and year, through the same queue                  | Accepted | Partial (SAG-52; books, SAG-297)      |
| [073](073-google-books-fallback.md)                | Google Books answers a book search Open Library cannot; nothing of it is kept                    | Accepted | Done (SAG-67)                         |
| [074](074-search-engines-one-address.md)           | One canonical address per page, on the apex domain; every public page in the sitemap             | Accepted | Done (SAG-236)                        |
| [075](075-one-address-per-language.md)             | Every public page has one address per language: English bare, Spanish under `/es`                | Accepted | Done (SAG-311)                        |
| [076](076-append-only-audit-log.md)                | The audit log is append-only, enforced by the database                                           | Accepted | Done (SAG-203)                        |
| [077](077-knip-in-the-checks.md)                   | knip blocks dead code in `npm run check`                                                         | Accepted | Done (SAG-199)                        |
| [078](078-node-24-minimum.md)                      | Node 24 is the minimum, written once in `.nvmrc`                                                 | Accepted | Done (SAG-208)                        |
| [079](079-suggested-saga-works.md)                 | A person suggests a missing work of a saga, and an administrator adds it                         | Accepted | Done (SAG-93)                         |
| [080](080-mangaupdates.md)                         | The number of volumes of a manga, from MangaUpdates and Wikidata                                 | Accepted | Done (SAG-327)                        |
| [081](081-manga-volumes.md)                        | The volumes of a manga are numbers only, with no titles from Open Library                        | Accepted | Done (SAG-68)                         |
| [082](082-volume-alerts.md)                        | Alerts of new volumes of manga, from the count of MangaUpdates                                   | Accepted | Done (SAG-103)                        |
| [083](083-lighthouse-pages-with-data.md)           | Lighthouse on the pages with data, from a throwaway Postgres in CI                               | Accepted | Done (SAG-255)                        |
| [084](084-profile-pictures-in-r2.md)               | Uploaded profile pictures in R2 on our domain, compared with known CSAM by Cloudflare            | Accepted | Done (SAG-329)                        |
| [085](085-reports-after-erasure.md)                | An erasure clears the text and picture of the reports about the person, and closes them          | Accepted | Done (SAG-235)                        |
| [086](086-hold-the-records-of-a-confirmed-case.md) | A confirmed case of minors holds the upload records of the account for a year                    | Accepted | Done (SAG-330)                        |
| [087](087-error-capture-with-sentry.md)            | Errors go to Sentry through the Worker, without their message                                    | Accepted | Done in code (SAG-260)                |
| [088](088-workers-paid.md)                         | Workers Paid, with an account spending limit and no per-request CPU guard                        | Accepted | Done (SAG-321)                        |
| [089](089-mangaupdates-off.md)                     | MangaUpdates is switched off, and Wikidata gives the number of volumes                           | Accepted | Partial (SAG-349)                     |
| [090](090-cron-window.md)                          | The Cron Triggers fire in one window an hour; the import queue is hourly with bigger runs        | Accepted | Done (SAG-331)                        |
| [091](091-visitor-copy.md)                         | A visitor's public pages are drawn from a copy of their data kept at the edge                    | Accepted | Partial (SAG-355)                     |
| [021](021-books-open-library.md)                   | Books through Open Library: authors column, covers by redirect, switched on by a variable        | Accepted | Done (SAG-14)                         |
| [020](020-library-import.md)                       | Restoring the library from the data export (the CSV import is ADR-072)                           | Accepted | Done (SAG-41, SAG-52)                 |

"Accepted" means the decision is made. "Planned" means it is not built yet, so the ADR describes the intended design and may be refined by its ticket without a new ADR as long as the decision itself does not change.

## How to write one

1. Copy [`template.md`](template.md) to the next number, for example `011-short-title.md`, and add it to the index above.
2. Fill every section. Write what was verified and where (with the date), and list what could not be verified as an open question instead of guessing.
3. Open a PR with the ticket in the title. The PR is where the decision is discussed.

An accepted ADR is not rewritten when the decision changes. Write a new ADR, set the old one to `Superseded by ADR-NNN`, and link both ways. Typos and factual corrections are fine to edit in place.

## Facts that were checked

Several ADRs rely on limits and terms published by third parties (Cloudflare and the data providers). They were read from the official pages on 2026-10-20 and each ADR lists its sources. These pages change, so treat a limit or a license term as true only until the next time someone reads the page. Anything an ADR marks as _not verified_ must be checked before the code that depends on it is built.
