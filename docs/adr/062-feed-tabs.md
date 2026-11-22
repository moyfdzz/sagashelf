# ADR-062: The feed has a tab of everyone, which shows only what a stranger may see

- **Status:** Accepted
- **Date:** 2026-11-22
- **Implementation:** Done (SAG-272)
- **Tickets:** SAG-272
- **Builds on:** [ADR-031](031-social-graph.md) (who may see what), [ADR-053](053-review-anti-abuse.md) (the hold on new accounts), [ADR-054](054-library-activity-events.md) (events read through the current entry), [ADR-055](055-feed-and-likes.md) (the feed and likes), [ADR-061](061-like-notices.md) (like notices)

## Context

The feed of `/social` ([ADR-055](055-feed-and-likes.md)) showed only the people the viewer follows and the viewer's own events. The owner wanted a second view with the activity of the whole community. That view reads events of people the viewer has no relation with, so it must never show more than a profile already promises to a stranger, and it reads the newest events of the whole site on each visit.

## Decision

Decided with the owner on 2026-11-21 and 2026-11-22.

- **Two tabs in the "Activity" section of `/social`: Following and Everyone.** Following is what existed (the people followed, friends or not, plus the viewer's own). It is the tab of an address without `?tab=`; Everyone is `?tab=everyone`. The tabs are links, so they work without JavaScript, and the pages of a tab and the way back after a like keep the tab (`feedPath` in `server/social/back.ts` makes all of those addresses).
- **On by default, with no new setting.** A person with a public profile appears in Everyone without doing anything. The way out is the levels that already exist: a more private entry or profile hides the event. `/privacy` says so, in the text of activity and in the text of a public profile.
- **Only what a stranger may see.** `shownEvents(viewer, "everyone")` keeps an event when the strictest of the event, the entry and the profile (the review's level for a review) is one `canView("stranger", …)` allows, the author is not erased, not muted by the viewer, and has no block with the viewer either way. A Total privacy profile, and so a banned one, never shows. A review follows its own level ([ADR-053](053-review-anti-abuse.md)), as on the title page: a public review shows even when its entry or a Private profile is not public, and `/privacy` says so. The same rules as Following leave out custom titles, adult titles the viewer has not turned on, removed reviews and kinds the feed does not show.
- **Accounts less than 24 hours old stay out** (`reviewHeldSql`, the same hold as reviews).
- **All six kinds** (started, progress, finished, dropped, rated, reviewed), the same as Following.
- **The viewer's own events show only on the same terms** as anybody else's: their public events, marked as theirs and not likeable by them. The tab shows exactly what the community sees.
- **Likes in both tabs.** The rule stays "a like is allowed on an event the feed shows to you": `likeableEvents` reads both tabs, and the notice of [ADR-061](061-like-notices.md) is written the same way.
- **The search of people keeps the tab** (a hidden field), so searching from Everyone does not move the feed below to Following.
- **No edge copy.** Everyone is read from the database on each visit. The condition `a.visibility = 'public'` is written out (the level stored in an event is the most it may ever show, and a review copies its level to its event), so the statement reads the partial index `activity_public_feed_idx` newest first; the cursor of a later page becomes a condition of that index. `db/feed-everyone.integration.test.ts` reads the `EXPLAIN` and fails on a full read of `activity`.

## Alternatives considered

- **Off by default, with a switch "Show my activity in the community feed"** (recommended in the ticket). More careful, because a public profile did not promise that strangers would browse every event, but Everyone would start almost empty and it needed a migration and a setting. The owner chose on by default.
- **Leaving progress events out of Everyone.** Less noise from people the viewer does not know, but two lists of kinds. The owner chose the six.
- **Likes only in Following.** Fewer notices from strangers, but the like rule would no longer be the feed's rule.
- **Everyone as the default tab.** Helps a new account with nobody followed, but changes what every current person sees on arrival.
- **A short edge copy (`withEdgeCopy`).** Fewer reads of Neon, but a block, a mute or a more private entry would lag, and a block depends on who looks, so the copy could not be shared.
- **Showing the viewer all their own events in Everyone.** Then the tab would no longer be "what a stranger sees".

## Consequences

- A person can find people through what they do, not only by username.
- A public profile now shows its public activity to every signed-in person in one list. People who had a public profile before this change get it without a choice; the privacy page says it and the way out.
- Nothing limits how often Everyone is read, as with Following. If it is abused, the next step is the read limiter on page loads of that tab.
- The export of likes reads each liked event by its id (`LEFT JOIN LATERAL`), so it never reads the whole tab; an `EXPLAIN` test guards it.
- **Known limit:** the index is on `created_at` alone, so the statement sorts the matching public events by time and id. With many public events and a strict filter (blocks, mutes), it can read many rows of the index before it finds a page. If it becomes slow, the next step is an index on `(created_at DESC, id DESC)` where public, in its own ticket.

## Open questions

- None of the owner's. The signed-in page was not tried in a browser: the checks go in SAG-265.
