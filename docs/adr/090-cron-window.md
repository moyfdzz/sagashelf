# ADR-090: The Cron Triggers fire in one window an hour, and the import queue runs hourly with bigger runs

- **Status:** Accepted
- **Date:** 2026-12-25
- **Implementation:** Done (SAG-331), except the numbers of the first real runs and of the first week, which are read after the deploy (see Open questions)
- **Tickets:** SAG-331
- **Related:** [ADR-047](047-import-queue.md) (the import queue; its numbers and its trigger are replaced here), [ADR-007](007-background-work-cron-and-outbox.md) (one `scheduled` handler), [ADR-029](029-discord-webhooks.md) (the hourly delivery), [ADR-027](027-tvmaze-next-episode.md) (the next episodes), [ADR-035](035-saving-a-title-needs-a-session.md) (300 new titles a person a day), [ADR-088](088-workers-paid.md) (Workers Paid), [ADR-002](002-data-postgres-neon-drizzle.md) and [ADR-012](012-neon-over-supabase.md) (Neon and its Free plan)

## Context

Two things came together.

**The database did not sleep.** The Neon Free plan gives 100 compute hours a month and pauses the compute 5 minutes after the last query; that time cannot be changed on the Free plan (Neon documentation, read 2026-12-25). The four Cron Triggers fired at minutes 0, 5, 15, 20, 30, 35 and 50. The import queue alone asked the database 96 times a day, also with nothing waiting, so the compute was awake about 25 minutes of every hour for the triggers alone: by the arithmetic of the code, 65 to 83 compute hours a month at 0.25 CU, which agrees with the 2.3 a day measured on 2026-11-18 (`docs/edge-setup.md`, section 17). The project passed its 100 hours on 2026-12-24, and the owner stays on the Free plan.

**The import queue was sized for a plan the account no longer has.** ADR-047 took 5 titles a run from 2 people, because a run had the 50 subrequests of Workers Free. A person with 300 titles waited about a day, and three days when the titles had only a name. Workers Paid gives 10,000 subrequests and 15 minutes of wall time to a scheduled invocation (ADR-088).

## Decision

**Three Cron Triggers, all between minute 10 and minute 20.**

| Trigger        | Runs                                                                   | Longest run |
| -------------- | ---------------------------------------------------------------------- | ----------- |
| `10 */6 * * *` | the refresh of titles, Wikidata, the sagas                             | 6 minutes   |
| `15 * * * *`   | the delivery of the webhooks, then the import queue, in one invocation | 11 minutes  |
| `20 */6 * * *` | the clean-ups, the analytics roll-up, the next episodes, the volumes   | 6 minutes   |

The delivery and the queue share one invocation and run one after the other (`runHourlyJobs`), so they never overlap and the database is opened once. With the webhooks off the delivery still does not open the database; the queue does, once an hour.

**The import queue runs hourly and takes up to 300 titles a run**, shared in equal parts between up to 6 people who wait (the rows of a run divided by the people, so a person alone takes all 300, which is the daily budget of ADR-035, and six take 50 each). A title to look up by name takes one place, like any other: the triple weight of ADR-047 existed only for the 50 subrequests.

**A run asks for one title at a time**, like the other three jobs, so it can never ask a provider faster than the pace of its client (TMDB 30 a second, Open Library 3, MangaDex 4). The people are worked in turns, 25 titles each time, and what a turn did is written before the next one starts.

**A run keeps a time limit of 8 minutes** (`importTimeLimitMs`). A title starts only with 48 seconds left, its worst case. The titles it did not reach go back to the queue at once with no try counted and no unit of the budget taken. The lease of a claimed row stays at 15 minutes.

**A call our own client never sent is not a try.** When the client's pace has no place (`rate_limited`) or its circuit is open (`circuit_open`), the title goes back to the queue with its tries untouched, its unit of the budget is given back, and the rest of that provider's titles of the run go back too. One busy second of the pace does not stop a provider: the job waits 2 seconds and asks again, 3 times in all, before it takes the provider as stopped. The 3 tries stay for a provider that was asked and did not answer, each in the next hourly run: the wait after a failed try is 50 minutes, not the hour of ADR-047, because a row written a few seconds into a run would not be due yet at the claim of the next one.

**One entry the database refuses does not fail its turn.** The entries of a turn are written in one statement; when it fails, each is written on its own, so only the one that fails counts a try.

`wrangler.jsonc` sets no `limits.subrequests`: a full run is about 1,500 of the 10,000 of the plan, and SAG-321 already chose to rely on the plan for the CPU.

## Alternatives considered

- **Keep the queue every 15 minutes and raise only its numbers** (the first scope of SAG-331): imports start sooner, and the database stays awake a third of every day with an empty queue.
- **One trigger that runs every job in a row:** the longest runs add up to more than the 15 minutes of an invocation.
- **A flag outside the database** (Workers KV) that the import page sets and the trigger reads, so a run with an empty queue never opens the database: it saves the last wake-up of each hour, and it needs a binding the owner creates before the merge and a fallback for a lost flag. Left for later, if the numbers of the first weeks ask for it.
- **60 titles a run and 30 a person**, the numbers first proposed for the 15 minute trigger: with an hourly run, 300 titles would take about 10 hours.
- **Several titles at once with a longer wait for a place in the client:** faster, and a burst of calls that find no place would again fail as tries. One at a time is what the other jobs do and is fast enough (see Consequences).
- **A paid Neon plan:** the owner stays on Free (2026-12-25).

## Consequences

- Better: the triggers wake the database once an hour. Estimated, **not measured**: about 5 minutes in 20 hours of the day and about 15 in the other 4, near 2.7 hours a day, so about 21 compute hours a month instead of 65 to 83.
- Better: a person alone gets 300 movies or series in the next run, and 300 books in two (Open Library answers 3 calls a second, and a book is up to 5). Six people who wait all move in the same run.
- Worse: a small import waits up to an hour to start, where it waited up to 15 minutes.
- A full run keeps the database awake for its length (up to 8 minutes) plus the 5 of the pause, only while an import waits.
- The refresh of titles starts 5 minutes before the hourly trigger and can last 6, so on four hours of the day the two can overlap for a minute in one isolate. The refresh counts the outgoing calls of the isolate for its budget, so it may stop a few titles early; it never passes its budget.
- Two runs of the queue cannot overlap: a run ends within 9 minutes and the next starts an hour later. The case ADR-047 left open (a run longer than its lease) is gone unless a run is delayed by the platform.
- If the account went back to Workers Free, a run of the queue would pass 50 subrequests: the numbers are named constants in `server/db/import-queue.ts` and `server/jobs/process-imports.ts`.
- Crawlers that read public pages still keep the database awake between the windows; that half is SAG-355.

## Open questions

- The first real runs (`imports.batch`, wall time, CPU, outcome) read in Workers Observability, and the compute hours of the first week in the Neon console: to be written here by the owner's checks of SAG-331.
- Whether Open Library is at ease with 300 books of one person in two runs, where it got the same number spread over a day. Its documentation asks not to download in bulk; the daily amount did not change.

## References

- Neon documentation on the pause of the compute and the Free plan, read 2026-12-25 (the 5 minutes cannot be changed on the Free plan).
- Cloudflare Workers limits, pricing and the `scheduled` handler: as read and dated in [ADR-088](088-workers-paid.md).
- The pace of each provider: [ADR-016](016-provider-layer-and-tmdb.md), [ADR-021](021-books-open-library.md), [ADR-022](022-manga-mangadex.md).
