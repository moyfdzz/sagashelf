# ADR-058: Adult titles are shown only to a person who turned them on

- **Status:** Accepted
- **Date:** 2026-11-21
- **Implementation:** Done (SAG-70). First part: the flag on each title, the setting on each person and one rule in every reader, with nothing flagged yet. Second part: the switch in the settings, the providers, the search cache, the title page headers and the legal texts.
- **Tickets:** SAG-70
- **Amended by:** [ADR-059](059-no-pornography.md) (pornography never comes in, so TMDB `adult` and MangaDex `pornographic` are dropped instead of flagged; the local search follows the person who searches)

## Context

Today no adult material reaches SagaShelf: TMDB is asked with `include_adult=false` and MangaDex only for the ratings `safe` and `suggestive` ([ADR-022](022-manga-mangadex.md)). MangaDex rates some well-known series as adult, and those cannot be found. The owner asked on 2026-10-28 for an account setting so a person can choose to see adult material, for every provider.

Titles are shared rows of `media_items`: a title one person saves appears on their profile, in their lists, in the feed of their followers, in reviews, in sagas and in recommendations. So a switch alone is not enough: every query that shows a title to somebody must know whether that somebody may see it.

## Decision

Decided with the owner on 2026-11-21.

- **A flag on each title**, `media_items.adult`, false by default, set from what the source says (TMDB `adult`, MangaDex `erotica` or `pornographic`; Open Library and TVmaze have no such rating, so their titles stay false).
- **A setting on each person**, `users.adult_content_at`: when they confirmed they are 18 or older and turned it on, null while it is off (the default). A visitor never sees adult material.
- **The setting of the person who looks decides, always.** An adult title in somebody's library or list is not shown, nor counted, to a visitor of their profile who has it off. A person who turns it off sees their own adult titles disappear from their library, lists, statistics, recommendations and episode alerts; nothing is deleted, and they come back when it is turned on again.
- **One rule written once**, `adultShownSql` in `server/db/titles.ts`, used by every reader of `media_items` that shows a title to a person. It reads the setting from `users` in the query itself, so a loader never passes it and it is never stale. `server/db/custom-title-rule.test.ts` fails on a copy of the rule and on a new reader that does not use it; `db/adult-title-rule.integration.test.ts` proves the answers.
- **Pages that are the same for everybody never show an adult title**: the local search (its answer goes into a cache shared by everybody) and the favorites of the site (kept at the edge). **Amended by ADR-059:** the local search answer was never kept in a shared cache, so it follows the person who searches.
- **The administration and the person's own data are not filtered**: the moderation panel (a moderator must see what was reported), the copy of "My data" and the erasure.
- **Covers are not blurred** for a person who turned it on: they chose to see them.
- **Age:** a checkbox "I am 18 or older", with the moment stored. Clerk holds no date of birth, so nothing can be verified.
- **Two pull requests.** The first adds the columns and the rule everywhere, with nothing flagged, so no page changes. The second adds the switch, the providers and the rest. Building the switch first would let an adult title saved by one person appear on their profile for others until the readers were done.

## Alternatives considered

- **The setting of the owner of the profile or list decides.** Simpler to explain, but a visitor who never chose to see adult material would see it on somebody else's profile.
- **Passing the setting from each loader.** Every route would have to read it and pass it down, and a forgotten one would show adult titles. Reading it in the query from the id of who looks needs nothing new in the routes that already know who is looking.
- **Deleting or detaching adult titles when the setting is turned off.** It loses the person's data; hiding is enough.
- **Blurring covers with a button to show them.** More accessibility work for a person who already opted in.
- **Folding the rule into `sharedTitleSql`.** That rule is about custom titles and does not depend on who looks; the person's own library needs the adult rule but not the custom one.

## Consequences

- Every query that shows titles carries one more condition; the setting is read by a subquery that Postgres evaluates once per statement.
- A new reader of `media_items` must use the rule or be listed in the guard test with its reason.
- In a person's own list with hidden titles, moving a title up or down can look like it did nothing when it passes over a hidden one, and a hidden title still takes a place under the limit of titles of a list (its row is kept); the counts the person sees leave it out.
- An alert of a new episode written before the person turned the setting off stays in their inbox, and its link answers 404 until they turn it on again. Alerts are deleted after 30 days, so this was left as it is instead of making every reader of `notifications` read the titles.
- The import of a person's own file matches an adult title we hold even while they have the setting off: the provider is not asked again and the entry is written, hidden like the others. `/media/open` and adding a title from the search answer 404 for a held title the person may not see, before any unit of the limit is spent.
- Saga suggestions still match an adult title the person has off, so a work they hold is not offered as missing; it is listed by its name only.
- The second part must add the setting to the cache key of the search before any adult title can be found through a provider.

## Open questions

- Whether a checkbox is enough to confirm the age under Mexican law needs a legal review, like the contact of the privacy policy ([ADR-050](050-analytics-collector.md)). Not decided by code.
- The terms of TMDB, MangaDex and Cloudflare about adult material are read, with the date, in the second part, before any adult title is saved.

## References

- SAG-70 and the decisions of the owner of 2026-11-21 (private ticket repository).
- [ADR-022](022-manga-mangadex.md), the ratings MangaDex is asked for.
