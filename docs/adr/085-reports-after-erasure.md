# ADR-085: What a report keeps when the reported account is erased

- **Status:** Accepted
- **Date:** 2026-12-10
- **Implementation:** Done (SAG-235)
- **Tickets:** SAG-235, SAG-177, SAG-330
- **Extends:** [ADR-014](014-account-deletion-erases-everything.md) (an erasure erases everything; a report stays)

## Context

An erasure keeps the rows of `reports`, so an administrator can still see who was reported, for what and when ([ADR-014](014-account-deletion-erases-everything.md)). Until now those rows also kept two pieces of personal data about the erased person:

- `details`, the free text the reporter wrote, which is often about the reported person;
- `picture_url`, the address of the reported picture. Since [ADR-084](084-profile-pictures-in-r2.md) the erasure deletes the file of R2, and Clerk deletes its own picture, so the address no longer shows anything: it is only a trace.

Clearing the address has a trap. A reporter has one open report per person and picture (the unique index `reports_reporter_target_active_unique`, on `coalesce(picture_url, '')`). Two open reports of the same reporter about two pictures of the erased person would both end with no address and collide, and the erasure, which is one statement, would fail: the account could not be erased.

## Decision

The erasure of an account (`erasureCtes` in `server/db/erase-user.ts`) changes every report whose target is that account, in the same statement:

- **`details` and `picture_url` are cleared**, except on a report of `sexual_minors`, which keeps both because they may have to be kept for legal reasons: the reporter's text says what they saw, and the address says which picture it was. How long, and whether the file itself is kept, is SAG-330's decision. The reason, the status and the dates stay on all of them, which is what shows a pattern. The reporter's export then lists the other reports without their text.
- **Open and reviewing reports are closed as `resolved`**, with no moderator and the time of the erasure, except those of `sexual_minors`, which stay open for an administrator. A cancelled report and an answered one keep their status. Nothing is left to act on, the queue no longer shows dead reports, and the unique index cannot collide, because the only open rows left keep their address.

`resolved` with an empty `resolved_by` and a `resolved_at` equal to the account's `deleted_at` (the same statement, so the same `now()`) is how a report closed by an erasure is told apart from one a moderator answered. No `audit_log` row is written: the log records what an administrator did, and the erasure is the person's own act, already recorded by `deleted_at`. The kept address of a report of minors only says which picture it was: the same erasure deletes the file of R2, and Clerk deletes its own.

The reports the erased person made about others are not changed: the row already outlives the reporter, and this decision is about the person reported.

The privacy policy says so (section on retention).

## Alternatives considered

- **Keep both columns (the old behavior).** Simplest, but it keeps text about a person who asked to be erased, and an address that shows nothing.
- **Clear everything, the reports of minors included.** Fully erased, but it could throw away the one record that ties a report to a picture that may have to be reported to the authorities. SAG-330 decides that case.
- **Close them as `dismissed`.** `dismissed` says a moderator found nothing wrong, which is not true either; `resolved` with no moderator says the case ended.
- **Clear the reporter's text on a report of minors too.** First chosen, then changed in review (2026-12-10): the text could matter to the authorities like the address, and it is written by the reporter, not by the erased person.
- **Clear the address and leave the status alone.** The erasure would fail in the case of two open reports described above; avoiding it would need a placeholder address per report, which is a value that means nothing.
- **Delete the rows.** Loses the reason and the dates, which ADR-014 keeps on purpose.

## Consequences

- No migration: one more data-modifying CTE in the erasure, tested in `db/reports.integration.test.ts` (including the two open reports, a cancelled one and an answered one).
- An administrator sees an erased person's old reports as resolved, without text. A report of minors still waits in the queue, with its text and address.
- A report that the reporter wrote is not in their export with its text any more once the reported account is erased, unless it is a report of minors.

## Open questions

- Whether the erasure must keep the file of a picture hidden by a report of minors: no, decided in [ADR-086](086-hold-the-records-of-a-confirmed-case.md), which keeps the records and the hash instead.
