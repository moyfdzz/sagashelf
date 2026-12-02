# ADR-076: The audit log is append-only, enforced by the database

- **Status:** Accepted
- **Date:** 2026-12-02
- **Implementation:** Done (SAG-203): migration `0050_audit_log_append_only`, and `saga.rename` keeps both names
- **Tickets:** SAG-203
- **Related:** [ADR-039](039-moderation-panel.md) (what the audit rows carry), [ADR-026](026-sagas.md) (the saga actions), [ADR-014](014-account-deletion-erases-everything.md) (an erased account keeps its row), [ADR-065](065-staging.md) (the reset of staging)

## Context

Every action of an administrator writes its `audit_log` row in the same statement as the change (ADR-039, ADR-026). No code updates or deletes a row, but nothing in the database stopped it: a bug, a bad migration or a mistaken statement could change the record without a trace. The owner chose on 2026-12-02 to follow the recommendations below.

## Decision

- **A trigger refuses `UPDATE` and `DELETE` on `audit_log`** (`audit_log_append_only`, error `42501`).
- **One exception: the foreign key of `actor_id`.** When the row of an account is deleted (never in the app today: an erased account keeps its row, ADR-014; the tests do), the key sets `actor_id` to `NULL`, so the row keeps what was done without who. The trigger lets that update through only when it runs one trigger level deeper than a statement (`pg_trigger_depth() > 1`), the account row is already gone, `actor_id` becomes `NULL`, and nothing else of the row changes (the whole row is compared as JSON, so a column added later is covered).
- **`TRUNCATE` is still allowed.** The integration tests and the reset of staging (ADR-065) empty the table with it. A future cleanup of old rows would also need a path of its own.
- **`saga.rename` keeps both names**, before and after, in each language (`fromEs`, `fromEn`, `toEs`, `toEn`). Saga names are public text, not personal data. The old names are read with a lock, so a rename that waited for another one records the name that one left. An empty old name is recorded as the English name the saga showed in its place.

## Limits

- **It does not stop the role that owns the table**, which can drop the trigger. The Worker most likely uses that role. Only a database role limited to `INSERT` and `SELECT` on `audit_log` would stop a stolen credential; that needs a new role in Neon and a new `DATABASE_URL` secret, and is not done.
- `TRUNCATE`, by that role or a mistaken script, still empties the log.

## Alternatives considered

- **A limited database role instead of the trigger.** Stronger, but it is work by hand in Neon, a change of secret, and grants for every other table. Left for later.
- **Refuse every `UPDATE`.** Then deleting an account row would fail while it is named in the log, which the tests and a manual erasure rely on.
- **Block `TRUNCATE` too, with a setting the tests turn on.** More moving parts in every test and in the reset of staging for a case a trigger cannot fully close anyway.
