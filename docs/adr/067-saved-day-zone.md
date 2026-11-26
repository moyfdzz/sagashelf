# ADR-067: A saved day uses the time zone of the person

- **Status:** Accepted. Showing times in UTC is superseded by [ADR-068](068-viewer-time-zone.md); the rest stands.
- **Date:** 2026-11-25
- **Implementation:** Done (SAG-214), not tried in production yet
- **Tickets:** SAG-214, SAG-281 (showing times in the person's zone)
- **Related:** [ADR-008](008-i18n-spanish-default.md), [ADR-042](042-moderation-panel-time-zone.md)

## Context

When a person changes the status of a title, adds one more step or starts a rewatch, the library saves a start or a finish date of "today". The server took that day in UTC. Mexico City is UTC-6, so anything done after 6 pm there saved the next day: a film finished on Tuesday night was stored as finished on Wednesday, and a title finished on the night of 31 December counted for the next year in the statistics.

This is a saved value, not only how a date is shown. ADR-008 and ADR-042 decide how dates are shown (UTC, and Monterrey in the moderation panel), and they do not cover it.

## Decision

- `users.time_zone` holds an IANA zone name the person chose in the profile settings, or null. A check constraint keeps the shape of a name (at most 64 characters, letters, digits and `_ + / -`); the server also checks that its runtime knows the zone before saving it.
- The settings show a list of zones that the loader takes from the server's runtime (`Intl.supportedValuesOf`), so the server and the browser draw the same list. While "not chosen" is selected, a button offers the browser's zone ("Use the one of my browser: Europe/Madrid"). The field never changes by itself: a suggestion chosen for the person would be saved with the next change of the bio even after they chose "not chosen", and could replace what they picked before the page finished loading (found by the review of SAG-214). Nothing is stored until the person presses Save.
- The server stores a zone as the runtime spells it (`utc` becomes `UTC`), and does not check or write again the zone the person already has, so a name a later runtime stops knowing never blocks a change of the bio.
- `todayIn(zone)` (`server/account/time-zone.ts`) is the one place that works out "today". The three routes that save a day read the zone with the session row (`findSessionUser`), so it costs no query.
- With no zone, or one the runtime no longer knows, the day is taken in `America/Mexico_City` (`fallbackTimeZone`): the app is made for Mexico, and an unknown value must never stop a save.
- Dates and times are still shown in UTC, as ADR-008 says. A day without a time reads the same in any zone, so the saved days look right. Showing times in the person's zone is SAG-281.
- The zone is in the account export (JSON and CSV) and is cleared by the erasure. The privacy page names it among the profile data.

## Alternatives considered

- **The browser's zone in a hidden field of each form.** No migration, but it works only with JavaScript, the server would have to trust a value sent with every save, and the server would still not know the zone when it draws a page.
- **A fixed zone (Mexico City) for everybody.** A few lines and no migration, but wrong for anybody in another zone. It stays as the fallback.
- **The browser's zone selected in the field by itself.** Tried first in SAG-214 and changed for the button, for the two reasons above.
- **Saving the browser's zone by itself on a visit.** Nobody would have to choose, but a page view would write to the database and the person would not know a zone was kept.

## Consequences

- The server knows the zone of a signed-in person before it renders, which is what showing times in that zone needs without a hydration mismatch (SAG-281).
- A person who travels keeps the day of their saved zone until they change it. For a personal library this is acceptable.
- Until SAG-281, a person who picks a zone sees no change in the times shown, only in the day saved.
- Days saved before this change stay as they were; nothing rewrites them.
- The events of the feed are still one per person, title, kind and **UTC** day (ADR-054; `server/db/activity.ts` finds today's event from midnight UTC): between 6 pm and midnight in Mexico City, the `completed` event is filed under the next UTC day while `finished_at` says the local day. Moving the events to the person's day changes the writer of the feed and its tests, and was left out of this ticket.

## References

- The list of `Intl.supportedValuesOf("timeZone")` depends on the ICU data of each runtime: Node 24 (the local one) gives 418 names, with `Asia/Calcutta` and not `Asia/Kolkata`, and without `UTC` (tried on 2026-11-25). `Intl.DateTimeFormat` accepts every name of both kinds, so the server accepts them, and a saved zone the list lacks is still shown, first. A browser whose zone has another name than the server's list gets no suggestion and chooses by hand. The list of the Workers runtime was not read.
