# ADR-089: MangaUpdates is switched off, and Wikidata gives the number of volumes

- **Status:** Accepted
- **Date:** 2026-12-23
- **Implementation:** Partial (SAG-349): the owner sets `MANGAUPDATES_ENABLED` to `false` in production; no code changes. The option of the alerts of new volumes is still shown (its own ticket).
- **Tickets:** SAG-349, SAG-348, SAG-327
- **Related:** [ADR-080](080-mangaupdates.md) (the number of volumes from MangaUpdates and Wikidata), [ADR-081](081-manga-volumes.md) (the volumes on the page of a manga), [ADR-082](082-volume-alerts.md) (the alerts of new volumes), [ADR-025](025-wikidata.md) (Wikidata)

## Context

ADR-080 made MangaUpdates the source of the number of volumes of a manga, with Wikidata as the fallback. Since the variable was switched on in production (2026-12-07), MangaUpdates never answered the Worker:

- `provider_calls_daily` had only `http_4xx` for `mangaupdates`, from the first call on 2026-12-10 (read 2026-12-18).
- The status was 403 for both manga of production (Workers Observability, read 2026-12-22, after SAG-348 logged the reason of a failed lookup).
- SAG-349 logged what came with the refusal. The run of 2026-12-23 06:30 UTC (Workers Observability, read 2026-12-23) logged, for both series: the body `{"status":"exception","reason":"Forbidden"}`, `content-type` `application/json`, `server` `cloudflare`, a `cf-ray` header and no `cf-mitigated`.

So the refusal is not a Cloudflare challenge page. It is JSON in the shape of the errors of the MangaUpdates API, and it gives no reason beyond "Forbidden". Whether its application or a rule of its own in front of it writes that answer cannot be told from outside.

The request is not at fault. On 2026-12-23 the same address, with the `User-Agent` and the `Accept` the Worker sends, answered 200 from the owner's machine, as it had on 2026-12-18. What differs is where the call comes from: a Cloudflare Worker.

## Decision

**MangaUpdates is switched off: `MANGAUPDATES_ENABLED` is `false` in production** (the owner, 2026-12-23). The job of the second Cron Trigger then makes no call to it. The client, the job, the table `media_mangaupdates` and the credit stay in the code, so switching it back is one variable.

**Wikidata is the only source of the number of volumes.** The page of a manga already reads `media_wikidata.volume_count` when MangaUpdates has no number (`volumeCountSql`), which is what it has done since the start, so nothing changes on the page.

**MangaUpdates is not asked to allow the app** (the owner, 2026-12-23). The owner weighed it and chose to stay with Wikidata.

## Alternatives considered

- **Write to MangaUpdates and ask it to allow the app**, keeping the variable on or off meanwhile. It is the only way to get its number back, but it is slow and uncertain, and the owner chose not to.
- **Change our request.** Nothing to change: the same request answers 200 from another machine.
- **Call MangaUpdates through another address** (a proxy outside Workers). It would work around a refusal that is theirs to make, add a service to run, and risk a ban of the kind its staff has given before (ADR-080). Not considered further.
- **Keep the variable on and wait.** Two refused calls a day, forever, to a service that has banned apps that insisted.

## Consequences

- The number of volumes is known for fewer manga and can be old: Wikidata has it for 29% of its manga series and lags on the long ones (ADR-080, measured 2026-12-07).
- **Wikidata's number is read once per manga** (`volumes_checked_at`) and never again, so the number of a series that is still coming out stays as it was on that day. Reading it again from time to time is its own ticket, in the backlog.
- **The alerts of new volumes (ADR-082) never fire.** They compare `media_mangaupdates.volume_count` with what was announced, and that column is empty. The option is still shown on a manga of the library and on a Discord webhook, and the credits and two hints still name MangaUpdates: hiding the option and correcting those texts while MangaUpdates is off is its own ticket.
- The log line `volumes.failed` with its `refusal` (SAG-348, SAG-349) stays in the code. If the variable is ever switched on again, the first run says at once whether MangaUpdates still refuses.

## Open questions

- Whether MangaUpdates refuses every Cloudflare Worker or this one. Not verified, and nothing here depends on it.

## References

- Workers Observability of the Worker `sagashelf`, the `volumes.failed` lines of 2026-12-23 06:30 UTC (read 2026-12-23) and of 2026-12-19 to 2026-12-22 (read 2026-12-22)
- `GET https://api.mangaupdates.com/v1/series/<id>` from the owner's machine with the Worker's `User-Agent`: 200 (2026-12-23)
- MangaUpdates API and its Acceptable Use Policy, <https://api.mangaupdates.com/> (read 2026-12-07, for ADR-080; not read again)
