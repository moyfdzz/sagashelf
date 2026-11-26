# ADR-068: Times are shown in the zone of the person

- **Status:** Accepted
- **Date:** 2026-11-25
- **Implementation:** Done (SAG-281), not tried in production yet
- **Tickets:** SAG-281
- **Related:** [ADR-008](008-i18n-spanish-default.md) (its UTC time zone is replaced), [ADR-042](042-moderation-panel-time-zone.md) (its fixed zone is replaced), [ADR-067](067-saved-day-zone.md) (the saved zone)

## Context

Every date of the app was written in UTC (ADR-008), except the moderation panel, which used Monterrey (ADR-042). A notification of 9 pm in Mexico City showed 3:00 of the next day. UTC was chosen because the server draws the page first and did not know the zone of the person, so a browser writing in its own zone would not match while hydrating. Since SAG-214 the profile can hold a time zone, which the server can read before it draws.

## Decision

- **Two kinds of dates, two functions** (`app/lib/format.ts`):
  - A **calendar day** has no time: a viewing, a start or finish date, an air date, the date of the privacy policy, the days and months of the charts. It is passed as midnight UTC and written by `formatDate` in UTC, so it reads the same everywhere. In any zone behind UTC, writing it in the zone of the person would show the day before. `formatDate` no longer takes a zone.
  - A **moment** is when something happened or will happen: a notification, a follow request, a delivery of a webhook, when a username can be changed again (with the time, because the change is refused until then), the day a planned title was added (statistics), and the times of the moderation panel and its messages. It is written by `formatMoment` in the zone of the person who is looking.
- **The zone** is the one saved in the profile. A visitor, a person who chose none, a saved name the runtime does not know and a failed read all get `America/Mexico_City`, the fallback of ADR-067.
- **The server decides it once.** The one statement that reads the facts of the header also reads `users.time_zone`, so it costs no query. The root loader resolves it and sends it with the page; `app/root.tsx` provides it to the pages through a React context (`ViewerTimeZone`). The server and the browser format with the same value.
- A browser that does not know a zone the server knows writes the fallback instead of throwing.
- **The moderation panel follows the same rule.** `formatPanelTime` and `adminTimeZone` are gone. With no zone chosen, the panel shows the same clock as before: Monterrey and Mexico City are both UTC-6.
- The note "Times are in UTC" of the delivery log of the webhooks is removed. No page writes the name of the zone next to a time.

## Alternatives considered

- **UTC for visitors.** No change for them, but the app is made for Mexico, saved days already use Mexico City, and the settings say that this is the time used when none is chosen.
- **The zone of the browser, written after hydration.** It would work with no saved zone, but every time would be drawn once in one zone and then change, and nothing would be right without JavaScript.
- **A cookie with the zone of the browser.** The server would know it for visitors too, but it is one more cookie to explain in the privacy policy, and the first visit would still have none.
- **Keep a fixed zone for the moderation panel.** A second rule to remember, wrong for an administrator who lives elsewhere.
- **Name the zone next to the times.** Clearer for a person who chose none, but it adds text to every page, and the pages are at their size limit.

## Consequences

- A visitor outside Mexico reads Mexico City time without being told. What a visitor sees today is mostly relative ("3 days ago") or calendar days, which do not depend on a zone.
- The days of the statistics of the administration stay UTC days, and their pages say so: they are totals grouped by UTC day, not times.
- The events of the feed are still filed by UTC day (ADR-067). The feed shows only relative times.
- The server and the browser can have different versions of the zone database. Where the two disagree, the browser writes another hour than the server, React reports a hydration error and, because the whole document is hydrated and the app has no `Suspense` boundary, it should render the whole page again in the browser, not only that text (the error was seen in a test of the component alone; a page of the app was not tried). This happens today for one zone of 418, `America/Havana` (measured, see below). Formatting every moment on the server would remove it, at the cost of every loader sending text; not done for one zone.
- The day of a planned title in the statistics is sent to the page as a moment instead of a day. Only the person sees their statistics.

## References

- The behavior of `Intl.DateTimeFormat` with an unknown zone (a `RangeError`) was checked by the unit test of `formatMoment` on Node (2026-11-25). No other browser was read for which zone names it knows.
- Measured on 2026-11-25 with the local Workers runtime of Wrangler (not production) against Playwright's Chromium 159.0.8154.6: a date and a time on 5 days of every month of 2026 and 2027, in Spanish, for the 418 zones of `Intl.supportedValuesOf` of that runtime. The browser knew all of them and wrote 417 the same; only `America/Havana` differed (UTC-5 on the server, UTC-4 in the browser, in winter). No Mexican zone differed. That list has `Asia/Calcutta`, not `Asia/Kolkata`, and no `UTC`, as Node 24 (ADR-067).
