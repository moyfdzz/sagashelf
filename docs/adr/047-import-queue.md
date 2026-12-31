# ADR-047: Big libraries are imported in the background, through a queue

- **Status:** Accepted
- **Date:** 2026-11-10
- **Implementation:** Done (SAG-241)
- **Tickets:** SAG-241
- **Related:** [ADR-035](035-saving-a-title-needs-a-session.md) (the daily budget of new titles), [ADR-007](007-background-work-cron-and-outbox.md) (background work), [ADR-044](044-contact-page.md) (a record that is deleted by age)

## Context

The import read one JSON file in one request. A request on the Workers Free plan has 50 subrequests and a title that only a provider knows costs 2 to 6, so one import could bring at most 6 new titles (`maxNewTitles`), 500 entries and 1 MB. A person with a library of about 1,500 titles could not import it, and raising the numbers would still run into the daily budget of new titles (300 a day for each person, ADR-035). Importing it by hand over days was the only way.

## Decision

An import has two phases.

1. **Upload** (the request of the person). The file is validated as before. The titles we already hold are written to the library at once, in one statement, and use no budget. Everything else is stored: one row in `import_jobs` (the choices of the person: replace, keep visibility, language, and the counters of what was written) and one row in `import_rows` for each title that waits (with its entry) and for each one left out (with the reason: `invalid`, `no_source`, `duplicate`, `unsupported_provider`). No provider is called. The limits are now 5 MB and 5,000 entries, and there is no cap of new titles.
2. **Resolve** (a Cron Trigger of its own, at minutes 5, 20, 35 and 50 of every hour). Each run takes at most 5 waiting titles from at most 2 people (3 each, the oldest first, and only from the oldest import of a person that still has something waiting). For each title it checks again whether we hold it now (another person may have saved it: no budget), then takes one unit of the daily budget of new titles, asks the provider, saves the title and writes the entry. A row that was written is deleted. A title the provider does not know is listed as `not_found`. When the provider does not answer, the unit is given back, the row waits an hour and after 3 tries is listed as `failed`. When the budget of the day is spent, everything that person has waiting is paused until the next UTC midnight.

The page `/settings/import` shows the latest import of the person: how many titles are in the library, how many wait (and that it can take days, at most 300 new titles a day, with no need to keep the page open), and, when something went wrong, a warning with the titles that did not import and why (the first 50, then a count). The rows live 30 days and are deleted with the account (`import_jobs` is in the erasure; the rows go with it). They are not in the data export: they are a copy of a file the person still has.

A run uses at most 46 of the 50 subrequests of its invocation: the claim (1), the budget (up to 5), the providers (5 titles of up to 6 each), for each of 2 people the two lookups, the write and a refund (4 each), the finish (1) and the pause of the day (1). It is calculated, not measured under a full load. The claim leases each row for 15 minutes (`retry_at`), so a run that starts while another is working does not take the same titles.

## Alternatives considered

- **Resolve inside the upload request.** Bound by 50 subrequests; it was the problem.
- **Cloudflare Queues.** A real queue, but it needs a paid plan and a new binding. The table is enough for 5 titles a run.
- **More titles per run, hourly.** The hourly trigger already uses 43 of 50. A trigger of its own is cleaner; the Free plan allows 5 and 4 are used.
- **A bigger daily budget for imports.** It would need a second counter and more load on TMDB. The owner chose to keep the same 300 a day: a library of 1,541 titles takes a few days, and the titles we already hold come in at once.
- **A notification in the inbox when the import ends.** Not built; the page shows the result. A follow-up if the owner wants it.

## Consequences

- Better: a big library can be imported; the daily budget is never passed (the same counter as `/media/open`); a provider outage uses no budget; the person sees what is left and which titles failed and why.
- Worse: a fourth Cron Trigger, and every run opens the database. Neon pauses the compute after 5 minutes without a query, so a query every 15 minutes keeps it awake about a third of the day, against a smaller share with the hourly trigger alone. The Neon Free plan gives 100 compute hours a month: **to be measured** after the first weeks. If it is too much, the trigger can run every 30 minutes (240 titles a day) or every hour with more titles per run.
- The upload writes the titles we hold and then stores the job in two statements, not one (the Worker has no transaction): if the second fails, the entries are written and no job is shown. Importing the file again is safe, since an entry the person has stays as it is.
- The upload parses up to 5 MB and 5,000 entries in a request whose CPU limit is 10 ms on the Free plan (see the architecture notes). The parse of 500 entries fit; 5,000 was **not measured** on the real runtime. If it is too slow, the limit goes down.
- Two runs that overlap (a run longer than 15 minutes) could take the same title twice; the lease makes it unlikely, and the worst case is one extra unit of the budget and a title saved twice, which is harmless.

## Update (SAG-242)

- **A notice when an import ends.** `import_jobs.finished_at` is set once: by the statement of the queue that resolves the last waiting title (`finishImportRows`), or at the upload when nothing waits. In the first case the same statement inserts one notification of type `import.finished` for the owner, with the number of titles in the library and the number of problems; its `dedupe_key` is `import:<job id>`, so a repeat adds nothing. A statement cannot see its own changes, so "nothing is left waiting" is the waiting rows minus the ones the statement resolves. Titles held until tomorrow or waiting for a retry count as waiting. The text is made when the page is read, in the language of the person, with a link to `/settings/import`. It uses no extra subrequest. Migration `0032` adds the column and the type to the check.
- **Known and left out on purpose (SAG-242):** two runs of the same job that finish at the same moment (a run longer than the 15 minute lease, or a Cron Trigger that fires twice) each see the other's last row as still waiting, so neither marks the job finished and no notice is sent; the page, which reads the rows, stays right. The notice is deleted with the other notifications after 30 days. Not ticketed.
- **The titles that failed are listed a page at a time** (`?page=`, 50 each, up to the 5,000 entries a file may hold), not only the first 50.
- **A bar** on `/settings/import` shows the share of titles dealt with (in the library or listed as a problem) while some wait, so it reaches 100% when the import ends.

## Update (SAG-331)

[ADR-090](090-cron-window.md) replaces the numbers and the trigger of this decision, now that the account is on Workers Paid ([ADR-088](088-workers-paid.md)) and the Neon compute hours ran out with a trigger every 15 minutes. What stays: the table as the queue, the lease of 15 minutes, the budget of 300 new titles a day, the 3 tries (now 50 minutes apart, so each falls in the next hourly run), the notice when an import ends.

- The queue runs **once an hour**, in the same invocation as the delivery of the webhooks and after it, not every 15 minutes on a trigger of its own.
- A run takes up to **300 titles from up to 6 people**, in equal parts, not 5 from 2. A title to look up by name takes one place, not three.
- A run asks for **one title at a time** and keeps a **time limit of 8 minutes**; what it did not reach goes back at once with no try counted.
- **A call our own client did not send** (its pace or its circuit) is not a try and takes no unit of the budget.
- The "Worse" consequence above about the compute hours was measured in the end: the triggers kept the database awake about 25 minutes of every hour.

## Update (SAG-368)

"There is no cap of new titles" in the decision above was about the provider, and it left the storage open: every confirm stored up to 5,000 rows, each with its whole entry, and nothing asked what the person already had waiting. Rows leave only when the queue resolves them (300 a day for each person) or after 30 days, so one account sending the same file again and again could fill the database, and then every write of the site would fail.

- **One person has at most 5,000 titles waiting** (`maxWaitingTitles`), counted over all their imports: one whole file. An upload whose new titles do not fit is refused whole, before anything is written, and the page says why. The statement that queues asks again, so a caller that skipped the question still adds nothing. Titles we already hold never wait, so a file of them is always taken, also from a person who is over the cap (an import from before it existed). The rows of titles left out are not counted: they hold no entry.
- **Known limit.** The count is the one of the moment a statement starts, so uploads sent in the same instant can each pass it once. Closing that needs a counter on the person's row, which is a migration; it is not in this change. For the same reason one of two such uploads can write the titles we hold and then be told it does not fit: the text of the refusal does not say that nothing was written, and sending the file again is safe.
- **A lookup by name takes a unit of the daily budget** (ADR-035), like a save. It is a call to a provider, and it was free: a file of 5,000 invented names was up to 300 searches an hour outside the budget. The unit is of the row, for its lookup and its save together, so an import that has only names still moves 300 titles a day. It is taken before the lookup and stays spent once the row is resolved: saved, held already, or left out because the provider answered that (also with "no title fits"). It goes back whenever the row goes back to the queue (no answer, a call never sent, no time left, a group that failed before the save), because the next run looks the name up again and would charge it again. So a lookup whose save then fails was free; a person cannot cause that.
- **A suspended or banned account is not served.** Its rows stay, due, and are taken again when the restriction is lifted (or deleted with the others after 30 days).
- **Two runs that claim in the same instant no longer take the same rows.** The update of the claim asks again whether each row is still due: the second run waits for the first one's lock, reads the new lease and leaves the row. This replaces the last consequence above ("could take the same title twice") for runs that start together; a run that outlives its 15 minute lease is still the case described there.
- **The confirm form is sent as multipart.** URL-encoded, the text of the file grew up to one and a half times and passed the size limit the file itself had passed. Multipart still sends each line break of a field as two bytes, so the body may be up to twice the file, and the text is read with its line breaks as line feeds again before it is weighed and parsed: a file the preview takes is never refused at the confirm for its size.

## Update (SAG-368, second part)

Migration `0059` adds four columns to `users`. They close the known limit above and give every person who waits a turn.

- **One person imports at most 10 files in a UTC day** (`importsPerDay`, the owner's number). Each confirm parses up to 5 MB and writes up to 5,000 entries in a request, whether or not anything of it waits, so a file of titles we already hold counts too. A preview does not count. The eleventh is refused whole with a 429 and the page says why. An import that ended with nothing of the file written (it did not fit, or it failed before the write) gives its unit back; once the write was asked for, the import counts, whatever came after, so a failure that repeats cannot be sent past the 10.
- **One import of a person at a time.** The daily count alone would not have closed the known limit: it is checked on the person's row, but the count of what waits is still the one of the moment a statement starts, so ten uploads sent together could each have passed the cap, the next day again. So the statement that takes the unit of the day (`startImport`) also holds the person for 60 seconds (`import_busy_until`), and the statement that queues lets them go. A second import sent meanwhile waits for the lock of the row, reads it again, held, and is refused with a 409, nothing taken and nothing written; its text does not say that nothing was imported, because a confirm sent twice gets this answer while the first one is being saved. The hold is the time it runs until, and an import lets go only the hold it took itself, so one that outlived its minute does not free the next one of the person. The start asks about an erasure on the row it reads again, since an erasure that commits meanwhile starts the counter and the hold again. With one import of a person at a time, the count of what waits is exact, and the case above of an upload that writes the titles we hold and is then told it does not fit is gone with it.
- **What is left open.** A request that dies between the two statements leaves the person held until the minute runs out. An import that takes longer than the minute loses its hold, and a second one sent right then could pass the cap once, inside the 10 of the day; how long a confirm of 5,000 entries takes on the real runtime was not measured.
- **A run serves first the people it served least recently** (`import_served_at`, written by the statement that claims on each person it took from). The claim took the 6 people with the oldest imports, so the same six won every hour until their imports ended or their day was spent, and a seventh person waited for that. Now a person never served goes first, then the ones served longest ago, the older import first among equals: with seven people waiting, the seventh is in the second run and the others take turns being the one left out.

## Open questions

- The Neon hours with the new trigger, and the CPU of a big upload, after production use.

## References

- The limits of Workers (50 subrequests, 10 ms of CPU on Free, 5 Cron Triggers), read on 2026-10-20 and listed in `docs/architecture.md`.
