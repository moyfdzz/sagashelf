# ADR-061: A like is told to the author in one notice per event, always, with names read when it is drawn

- **Status:** Accepted
- **Date:** 2026-11-21
- **Implementation:** Done (SAG-271)
- **Tickets:** SAG-271
- **Builds on:** [ADR-030](030-new-episode-alerts.md) (the inbox), [ADR-055](055-feed-and-likes.md) (likes), [ADR-056](056-review-likes-and-order.md) (the like of a review), [ADR-060](060-follow-notices.md) (follow notices)

## Context

A like on an event of the feed or on a review showed only as a count on the event. The author saw it only by opening `/social` or the title page and finding that event. Popular events get several likes, so one notice per like would fill the inbox; and like a follow notice, a like notice names other people, so it must not show somebody the author may no longer be shown, nor outlive that person's erasure. The Worker's database client has no interactive transaction, so the like and its notice must be one statement.

## Decision

Decided with the owner on 2026-11-21.

- **A new notification type, `like.received`, one row per event** (`dedupe_key` = `like:<event id>`). It says "@ana liked your review of Frieren", "@ana and 3 more people liked …", or "2 people liked …" when nobody may be named. There is one text per kind of event (started, started again, progress, finished, dropped, rating, review), with singular and plural forms.
- **Always on, with no setting.** The owner chose the same as for follow notices: a mute already silences one person.
- **Inbox only, never Discord**, for the reason of ADR-060: a channel outside SagaShelf must not receive a third person's username.
- **The payload holds the id of the event and `likerIds`, the people who already notified.** A new like by a person who is not in that list adds them, moves the notice up (`created_at`) and marks it unread. A person already in it does nothing, so taking a like back and giving it again tells the author once. A like that was already there (repeated) writes nothing, even after its notice was cleaned up: the notice is written only when the statement inserted the like. A person the author muted writes nothing.
- **Names and the count are read when the inbox is drawn**, from the likes that exist then, not stored. A like counts while its person is not erased, has no block with the author in either direction, and is not muted by the author. The person named is the newest who also passes `requesterCardShown` (not Total privacy, not banned). A Total privacy person is counted in "N more" but never named. A like taken back drops from the count.
- **`readableByOwner` hides the notice** when its event is gone or no longer the owner's, its review was removed by a moderator, its title is a custom title or an adult one while the owner's adult switch is off (`sharedTitleSql`, `adultShownSql`), or no like counts. The page, the unread count, the header and the export all read it, and "Mark all as read" skips a hidden notice. Nothing is deleted for it, so it comes back if a mute or block is undone.
- **The link** goes to the title page, and for a review to its reviews (`#reviews`, as the feed does).
- **The erasure takes the erased person's id out of every `likerIds`** (`erasureCtes`); their likes go with the account, so the count drops on its own. The author's own notices go with the author's rows.
- **The export keeps the type, the dates and the event id, without `likerIds`**: those ids are other people's.

## Alternatives considered

- **One notice per like.** Simple, but a liked review would bury every other notice.
- **A switch in Settings > Notifications** (recommended in the plan). The owner chose no switch, like ADR-060.
- **Storing the names in the payload.** A rename or a new block would leave a stale name, and the erasure would have to find names.
- **Leaving the notice as written when a like is taken back.** It could name somebody who no longer likes the event.
- **Hiding the notice when nobody may be named.** Those likes would never show in the inbox; the count alone tells nothing about who.

## Consequences

- An author learns about likes without searching for the event, in one line per event.
- The inbox read adds a lateral join per like notice (the event, its title, a count and a name over `likes`, by `likes_activity_idx`); the page lists at most 50 rows.
- **Known limit:** the cleanup of notifications older than 30 days deletes the row and its `likerIds`. A person who already notified, takes the like back and gives it again after that writes a new notice.

## Open questions

- None of the owner's. The signed-in pages were not tried in a browser: the checks go in SAG-265.
