# ADR-082: Alerts of new volumes of manga, from the count of MangaUpdates

- **Status:** Accepted
- **Date:** 2026-12-07
- **Implementation:** Done (SAG-103): `announceNewVolumes` (`server/db/volume-alerts.ts`) in the third Cron Trigger, the column `media_mangaupdates.announced_count` and the type `volume.released` (migration `0056_volume_alerts`), the weekly recheck of a followed series in `findSeriesToCheck`, a box on `/settings/notifications`, the switch of a manga's entry and the notice of the inbox.
- **Tickets:** SAG-103
- **Related:** [ADR-030](030-new-episode-alerts.md) (the alerts of episodes, which this copies), [ADR-080](080-mangaupdates.md) (the number of volumes), [ADR-081](081-manga-volumes.md) (the volumes on the title page), [ADR-029](029-discord-webhooks.md) (Discord)

## Context

SAG-28 tells a person when a new episode of what they watch is out. SAG-103 wants the same for the new volume of a manga or a book series they read, and asks first where the release date of a volume comes from.

What was read on 2026-12-07:

- **MangaUpdates** (`GET /v1/series/<id>`, read for Berserk): the number of volumes is only in the free text of `status` ("43 Volumes (Ongoing)", ADR-080). The record has `latest_chapter` (of the scanlations, not of the official volumes) and `last_updated` (of the record, any edit). **No release date of a volume.**
- **Wikidata**: a number of parts (`P2635`) on 29% of the series and late (ADR-080), and no date per volume.
- **Open Library**: dates of English editions, which are not the dates of the original, on works that miss many volumes (ADR-081 measured 30 series).
- **Japanese publishers and stores** publish calendars of new volumes, but each needs its own key, terms in Japanese and a match of names; not tried.
- **Book series**: no source gives the number of books of a series. Not done.

## Decision

**A new volume is a rise of the count of MangaUpdates, not a date.** The job of ADR-080 already asks MangaUpdates for the count; `media_mangaupdates.announced_count` keeps the last volume told. When the count is higher, the hourly job tells it.

- **The first count is where it starts.** A series asked for the first time, or asked about another series id (the mark is emptied then), has its count taken silently: 100 old volumes are not news.
- **Only while the series is the one MangaDex gives now** (`cross_ids`), as on the title page (ADR-081).
- **A rise of more than 3 at once is a fix of the count**, marked and not told: a series comes out a volume every few months and a followed one is asked every week.
- **A fall is never told** and leaves the mark where it was, so the same volume is not told twice if the count goes back up.
- **Wikidata's number never gives an alert**: it is late and changes in jumps, so it would tell old or wrong volumes. A manga with only that number shows its volumes (ADR-081) and gets no alert.
- **A series with a count that somebody reads with its alerts on is asked every 7 days** instead of 30 (a week after its last check, ahead of the queue), so a volume is told at most about a week late. With 8 series every 6 hours that is room for about 220 followed series a week.
- **Who hears is who hears an episode** (ADR-030): the entry "in progress", the switch of the title on (`notify_new_episodes`: one switch per title, which a manga uses for its volumes), an account that may get alerts (SAG-168), and an adult title only for a person who turned them on (SAG-70). They get a notification inside the app; an endpoint that ticked the new box gets one message per run with all its series. The box is off by default.
- **One statement** marks and queues, like `announceNewEpisodes`; it adds 1 subrequest to the third Cron Trigger (44 of 50).

## Alternatives considered

- **A release date from a store or a publisher.** Exact and early, but each source needs a key, terms of its own and a match of names; left for a ticket of its own if the owner wants it.
- **Alerts from Wikidata's number too.** More series, but late and in jumps.
- **One message with episodes and volumes.** It would mean rewriting the message of the episodes, which works; two messages of the same run are fine.
- **Books.** No source of the number of books of a series.

## Consequences

- An alert says "volume 24 is out" up to about a week after MangaUpdates counts it, and MangaUpdates counts it when an editor writes it; how long after the release in Japan was not measured. It is the original (Japanese) volume, not a Spanish or English one.
- A manga without the `mu` link of MangaDex, or whose text gives no count (a webtoon), gets no alert. The switch of its entry is still shown, and its hint says only manga whose volumes MangaUpdates counts have alerts. A followed series with no count is asked every 30 days, not 7, since it can give no alert.
- **Every manga already "in progress" hears its volumes inside the app from the first run**: `notify_new_episodes` is on by default and a manga had no switch before, as an episode was when SAG-102 opened the inbox. Discord stays off until the box is ticked.
- **There is no window like the 3 days of the episodes**: the moment a count rose is not kept, only when it was read. With the webhooks off (an incident lever, always on in production, SAG-183) the counts keep coming and a rise is told when the job runs again, late. A stop longer than a few weeks would tell volumes that are old news.
- The keys of the notification and the message carry the series, so a title moved to another series can tell the same number again.
- If the count is written in a new way and stops being read, the series is quiet, never wrong (ADR-080).
- Not measured on production data: how many followed manga have a count. The query of section 21 of `docs/edge-setup.md` counts the series with a number.

## References

- MangaUpdates API, `GET https://api.mangaupdates.com/v1/series/51239621230` (Berserk), the fields of the record read 2026-12-07.
- ADR-080 and ADR-081 for Wikidata and Open Library, with their dates.

## Update (SAG-339, 2026-12-16)

The second Cron Trigger now asks 50 series a run (ADR-080's update), so the series followed with their alerts on that fit in a week went from about 220 to about 1,400. The third trigger no longer counts against 50 subrequests (ADR-088).
