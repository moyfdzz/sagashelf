# ADR-064: Favorites are a time on the library entry, shown first in the library and on the profile

- **Status:** Accepted
- **Date:** 2026-11-22
- **Implementation:** Done (SAG-112)
- **Tickets:** SAG-112
- **Builds on:** [ADR-030](030-new-episode-alerts.md) (the alerts switch, the pattern of the column, the form, the export and the import), [ADR-031](031-social-graph.md) (who sees what of a profile), [ADR-020](020-library-import.md) (the library import)

## Context

The social graph (SAG-21) asked for favorites on the profile, and nothing said which titles a person loves. "Favorites" already names the lists of the whole site in Trending ([ADR-051](051-site-favorites-on-request.md)), which count what many people added; this is the mark of one person on one title.

## Decision

Decided with the owner on 2026-11-22.

- **A time, not a yes or no.** `library_entries.favorited_at timestamptz NULL` (migration `0043`), null when the title is not a favorite. The ticket asked for `is_favorite boolean`; a time costs the same and lets the profile show the newest marked first, which a boolean could only do by `updated_at`, a date that does not move when the mark changes. A partial index on `(user_id, favorited_at DESC) WHERE favorited_at IS NOT NULL` keeps the favorites of one person cheap to read.
- **No limit on marking.** A person marks as many titles as they want, of any status (planned and dropped too). The profile shows the 12 newest marked and "See all" leads to every one (`/u/:username/library/favorites`, the same page as a status, with its type tabs and pages). A limit on marking was set aside: an import with 30 favorites would have to choose which ones stay.
- **Its own form on the entry page** (`intent=favorite`, `favorite=on|off`), with the id of the session in the `WHERE`, like the alerts switch. Marking does not move `updated_at` (the column is set to itself). Marking a title that is already a favorite keeps its first time, so sending the form twice does not move it to the front.
- **Its own section first in the library**, with its own pages (`favorites_page`), the tab, the search, the filters and the sort of the page. A favorite stays in the section of its status too, and the counts of the tabs count it once. The section is left out while it is empty. In SQL each entry is read once for each section it is in (`CROSS JOIN LATERAL (VALUES (status), (CASE WHEN favorited_at IS NOT NULL THEN 'favorites' END))`), so the window that pages every status pages the favorites too.
- **On the profile under the same rule as every entry.** The favorites section reads with `visibleLevels` and `titleShownSql` and `adultShownSql`, like the statuses: whoever cannot see an entry does not see it among the favorites.
- **Not in the feed.** Marking a favorite writes no event; it can be a new kind of event later.
- **In the export and the import.** The entry carries `favoritedAt` (an ISO time, or null). A new entry takes the time of the file (a time in the future becomes now, so a file edited by hand cannot keep a title first for ever); an entry the person already has keeps its own mark, also when the import replaces its fields. A file from before favorites, a value that is not a time with its offset, or one outside the years 2000 to 9999 in UTC, reads as "not a favorite" (SAG-274; the time is saved in UTC).

## Alternatives considered

- **`is_favorite boolean`**, as the ticket said: no order of its own (see above).
- **At most 12 favorites, refused when marking the 13th.** A "Top 12" chosen with care, but it needs a count before each mark, a decision for an import with more, and a way to choose. Set aside with the owner.
- **A filter "Only favorites" instead of a section.** Changes the page less, but the owner wanted the favorites to be seen without asking.
- **A new route `/u/:username/favorites`.** The page of a section already had tabs, pages and the privacy rule; `favorites` became one more key of it.

## Consequences

- A favorite is read twice in the library and the profile queries (once per section); the numbers stay small (12 a section, 24 a page).
- A person who wants to choose the order of their profile cannot yet. It would be a new nullable column (`favorite_rank`, 1 to 12, unique per person): the profile would show the ranked ones first and fill the rest by `favorited_at`. The column of this ADR does not stand in its way. Done by [ADR-069](069-pinned-favorites.md) (SAG-275), with places from 0.
- Erasing the account erases the entries, and the mark with them.

## Open questions

None.

## References

None outside the repository.
