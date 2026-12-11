# ADR-086: A confirmed case of minors holds the upload records for a year

- **Status:** Accepted
- **Date:** 2026-12-10
- **Implementation:** Done (SAG-330)
- **Tickets:** SAG-330, SAG-141, SAG-235, SAG-329
- **Amends:** [ADR-038](038-reports-and-picture-records.md) (the records of `picture_uploads` go after 90 days)
- **Related:** [ADR-084](084-profile-pictures-in-r2.md), [ADR-085](085-reports-after-erasure.md), [ADR-039](039-moderation-panel.md)

## Context

`picture_uploads` keeps one row for each try to upload a picture: who, when, the SHA-256 of the file (never the file), the answer of the moderation service and the IP address ([ADR-038](038-reports-and-picture-records.md)). The second Cron Trigger deletes every row older than 90 days, also those of an account under a report.

Cloudflare's page of the CSAM Scanning Tool says that a site owner who finds this material likely has to keep the content and the related records, and names one year (read 2026-12-08, SAG-141). That is about the United States; what Mexico asks was not looked at, and the owner decided not to seek legal advice for now. Scenario G of `docs/incident-plan.md` already said not to remove the records of such an account, but the job would delete them anyway.

Since [ADR-085](085-reports-after-erasure.md) a report of minors stays open after the account is erased, with its text and its address. The panel could only dismiss it: the remove action needs a picture that is still the person's.

## Decision

- **A column `picture_uploads.held_until`.** The prune job deletes a row older than 90 days only when it has no hold or its hold has passed.
- **Removing a picture that a report of `sexual_minors` is about confirms the case**, from that card or from the card of any other open report of the same picture (the removal closes them all): the same statement holds every record of the account for a year from now. Removing a picture that no open report of minors is about holds nothing.
- **A new action, "Confirm the case"**, for a report of minors whose picture can no longer be removed here: the account was erased, or the person has another picture since. It closes every open report about that picture as `resolved`, by the administrator, as a removal does, and holds the records the same way. The hold follows the reports the statement really closed, so a second click writes nothing. A picture that is still the person's (hidden, or shown again by hand) is confirmed by removing it, so the new action refuses it.
- **A second confirmation makes a hold longer, never shorter** (`GREATEST` of the old and the new time).
- **Each hold writes `uploads.held`** to `audit_log`, with the report and how many records it held; the new action also writes `report.confirmed`. One statement each, like every action of the panel.
- **The file of the picture is still deleted** (by the removal, or by the erasure). The SHA-256 of the record identifies it without keeping it, and keeping the file would mean holding the material itself.
- **The export does not show `held_until`.** Telling the person that a case about them was confirmed could get in the way of a report to the authorities; the privacy policy says the rule in general.
- **The hold covers the rows that exist when the case is confirmed**, all of the account's, not only the reported picture's: the earlier tries are the pattern. A later upload by the same account is not held; such an account is normally banned or gone.

The privacy policy (section on retention) says that the record of a try is kept a year from the confirmation of a report of minors about one of your pictures.

## Alternatives considered

- **A hold on the account (`users.uploads_held_until`)** instead of on each row. It would also hold later uploads, but it adds a column to the busiest table, and the job would join `users`. The rows are what must be kept.
- **A button to hold, separate from removing.** One more click for the same decision, and a removal of a picture of minors without a hold would be easy to make by mistake.
- **Keep the file of the picture in a private bucket**, as Cloudflare suggests. Holding the material is itself a risk, and the hash is enough to match it later.
- **Show the hold in the export.** Transparent, but see above.
- **No hold, and rely on the 90 days.** The records of a real case would be gone before anyone asked for them.

## Consequences

- An administrator can close a report of minors about an erased account, and its records stay a year.
- A person whose picture was removed for minors keeps their upload records, IP addresses included, for a year from then, even after erasing the account.
- The hold is set only from the panel. A case handled by hand in the Neon SQL Editor needs an `UPDATE picture_uploads SET held_until = ...` too (scenario G).

## Open questions

- Whether the year is what Mexican law asks, or whether a real case also needs the file: a lawyer's question, for the day of a real case.
