# ADR-079: A person suggests a missing work of a saga, and an administrator adds it

- **Status:** Accepted
- **Date:** 2026-12-06
- **Implementation:** Done (SAG-93): the table `saga_suggestions` (migration `0054_saga_suggestions`), the page `/sagas/:slug/suggest` and the queue `/admin/moderation/sagas`
- **Tickets:** SAG-93
- **Related:** [ADR-026](026-sagas.md) (sagas; its "suggestions of missing works by people" is settled here), [ADR-003](003-auth-clerk.md) (accounts, roles and moderation), [ADR-071](071-custom-titles.md) (the other queue of suggestions), [ADR-076](076-append-only-audit-log.md) (the audit log)

## Context

ADR-026 asked for a way for people to say that a saga is missing a work, reviewed before it changes anything. It left the design to SAG-93, with a guess of "a new target type in `reports`". When SAG-93 started (2026-12-06) the pieces it needs were there: the curation screen of sagas (SAG-92) adds a Wikidata item to a saga, an administrator exists, the moderation pages have a queue of suggested custom titles (SAG-19), and the daily job reads the members of every saga from Wikidata.

A person rarely knows the Wikidata item of a work. An administrator can find it in a minute, and must check it anyway.

## Decision

- **Where:** a signed-in person sees "Is this saga missing a work? Suggest it" under the works of a published saga, which leads to `/sagas/:slug/suggest`. A visitor is asked to sign in there like on any session page. The page is not public (`noindex`, `private, no-store`, language from the cookie).
- **What is sent:** one field, the work, as a title or a Wikidata address or code (up to 200 characters), and an optional note (up to 500). If the work is a Wikidata item (`Q123`, or a `wikidata.org/wiki/` or `/entity/` address) its code is kept beside the text; anything else is a title. Both texts go through `cleanLine` and `cleanLongText` like every stored text.
- **Where it is kept:** a table of its own, `saga_suggestions` (saga, author, work, item, note, `moderation_state`, dates), not `reports`: a suggestion is not a complaint about a person, and it needs the saga and the item, which a report has no place for. It goes with its saga and with its author (`ON DELETE CASCADE`), is erased with the account and is in the data export (saga, work, note and date, not the decision).
- **Limits:** at most 20 waiting suggestions per person (across sagas), the same work only once per saga and person while it waits (the database refuses it, ignoring case), and the write limiter of every form. A decided suggestion no longer counts toward either.
- **The queue** is a tab of the administration, `/admin/moderation/sagas`, oldest first, 25 a page. Each suggestion shows the work, the saga, the author, the note, a search of the work on Wikidata, a link to edit the saga, and a field for the item, filled with the one the person gave. **Accept** needs an item; it adds it at the end of the saga's works, makes the saga the curation screen's (`origin = 'admin'`, as an edit there does) and marks the suggestion approved, all in one statement that also writes two lines of the audit log (`saga.member_add` and `saga_suggestion.approved`). An item the saga already has only approves the suggestion. **Reject** marks it rejected and writes `saga_suggestion.rejected`. A suggestion someone else decided first is not decided again ("changed").
- **No notifications:** the person is told on the page that they will not hear about the decision. An accepted work shows on the saga's page after the next daily reading of Wikidata.

## Alternatives considered

- **A new target type of `reports`** (ADR-026's guess). It would mix two queues with different people and decisions, and would need nullable columns for the saga and the item.
- **Ask the person for the Wikidata item.** Fewer steps for the administrator, but most people would give up or paste a wrong one, and it must be checked anyway.
- **Add the work at once and let the administrator remove it.** A page that anyone can change before review is what ADR-026 refused for the automatic suggestions.
- **Tell the person the decision** through the notifications. Left out for now: it adds a kind of notification and its texts for a queue that will be small; it can be added later from the decision lines of the audit log.

## Consequences

- The administrator has a third queue. The limit of 20 waiting per person bounds what one account can add to it.
- Accepting a suggestion moves the saga to the curation screen, so a later change of `server/sagas/curated.ts` no longer reaches it, as with any edit on that screen.
- The decision is not in the export, since it is the administrator's work, not the person's data; it stays in `saga_suggestions.state` and in the audit log.
- `/privacy` now says that the administrator reads suggestions, both of saga works and of custom titles shown on a profile (the second was missing since SAG-19).

- What was left as it is, on purpose (found in the review of SAG-93): the limit of 20 is counted without a lock, so two suggestions sent at the same moment can leave 21 waiting (the write limiter bounds it); a suggestion of a work the saga already has, or one sent again after a decision, waits like any other (the queue answers "already there"); the queue keeps a suggestion whose saga went back to draft, and its link to the saga's page answers 404 until it is published (the link to edit it works); a decision goes back to the first page of the queue, like the queue of custom titles; the page of a suggestion takes the language of the cookie, like every session page, not the one of the saga page it was opened from.
- The curation screen reads a Wikidata address with the same rule as a suggestion (`server/sagas/wikidata-item.ts`): an address with a query, a fragment or a final slash is now read, and an address of another site that ends in an item is now refused.

## Open questions

- None.
