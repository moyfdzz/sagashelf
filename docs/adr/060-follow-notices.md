# ADR-060: A follow and an accepted request are told in the inbox, always, by the other person's id

- **Status:** Accepted
- **Date:** 2026-11-21
- **Implementation:** Done (SAG-160)
- **Tickets:** SAG-160
- **Builds on:** [ADR-030](030-new-episode-alerts.md) (the inbox), [ADR-031](031-social-graph.md) (no user enumeration), [ADR-032](032-follow-requests.md) (follow requests)

## Context

Following a Public profile is immediate, and the person followed was told nothing: only a follow request for a Private profile reached the inbox, and as an open question, not a notice ([ADR-032](032-follow-requests.md)). A person did not know who started following them. Accepting a request told the requester nothing either, so they learned they could see the profile only by opening it.

A notice about a follow names another person, so it must not let the owner learn about somebody they may no longer be shown (an erased account, a block either way, Total privacy, a ban), and it must not outlive that person's erasure. The Worker's database client has no interactive transaction, so the follow and its notice must be one statement.

## Decision

Decided with the owner on 2026-11-21.

- **Two new notification types**: `follow.created` ("@ana started following you") for the person followed, and `follow.accepted` ("@ana accepted your request", or "... and now follows you too" when the owner follows the requester, followed back now or already) for the requester. Both link to the profile. Declining still tells nobody.
- **Always on, with no setting.** The owner chose a notice that cannot be turned off: a follow is rare and quiet enough, and a switch would be one more setting to explain.
- **Inbox only, never Discord.** A Discord channel is a server outside SagaShelf; sending it a follower's username would carry a third person's data out without their consent.
- **One line per person.** The `dedupe_key` is `follow:<follower id>` (or `follow.accepted:<owner id>`) with no date, so a follow, an unfollow and a follow again tell the owner once while the row is kept (30 days, the cleanup of every notification). A follow that was already there writes nothing, even when its old notice was cleaned up: the notice is written only when the statement inserted the follow. A new acceptance of the same pair replaces the line of the old one (its payload, its date, unread again), so the one line never says something that is no longer true.
- **Nothing for a mute.** The person followed who muted the follower (or the requester who muted the owner) is not told, and an old notice hides while the owner of the inbox mutes its other person. A block, a Private or hidden profile already refuse the follow, so nothing is written for them.
- **The payload holds only the other person's id** (`actorId`, plus `followedBack` for an accepted request). The inbox reads the current username with a join, so a rename does not break the link.
- **Who may be shown is read every time, in `readableByOwner`**, the one rule the inbox, the unread count, the header count and the data export already read: a follow notice is shown only while its other person is not erased, has no block with the owner in either direction, passes `requesterCardShown` (not Total privacy, not banned), the same rule as a follow request, and is not muted by the owner. An old notice hides when that changes and comes back if it changes back. Nothing is deleted for it, so the header number never counts what the page does not show, and "Mark all as read" marks only what the page shows, so a hidden notice comes back as new.
- **The erasure deletes the follow notices that name the erased person** in other inboxes (`erasureCtes`), like the alerts of reports.
- **The export keeps the type, the dates and `followedBack`, without `actorId`**: that id belongs to the other person, and the file is the owner's.
- Both are written by the statement of the follow itself (`followUser`, `acceptRequest`), with a data-modifying CTE that reads the `RETURNING` of the insert of the follow. It runs in a request, so it costs no cron subrequests.

## Alternatives considered

- **A setting to turn it off** (the ticket's first plan). Dropped by the owner: always on is simpler, and a mute already silences one person.
- **One grouped line ("3 people followed you").** It would rewrite one row with a list in its payload and blur what counts as unread. Grouping, if ever wanted, can be done when the page is drawn, with no change to what is stored.
- **One line per person per day.** A dateless key is stricter and also covers the unfollow and follow again of the same person.
- **Storing the username in the payload.** A rename would break the link, and the erasure would have to find rows by a name that can be reused.
- **Deleting old notices on a block or a privacy change.** It would spread the rule across every writer of blocks and privacy, and a notice would not come back when a ban is lifted.

## Consequences

- A person sees who started following them and when a request was accepted, and the red number of the header counts it.
- The inbox read joins `users` once more, by primary key, only for follow notices.
- A future type that names another person follows the same pattern: the id in the payload, a line in `readableByOwner`, a CTE in the erasure.

## Open questions

- None of the owner's. The signed-in pages were not tried in a browser: the checks are in SAG-265.
