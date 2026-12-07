# ADR-081: The volumes of a manga are numbers only, with no titles from Open Library

- **Status:** Accepted
- **Date:** 2026-12-07
- **Implementation:** Done (SAG-68): `volumeCountSql` in `server/db/volume-counts.ts`, read by `getMediaDetail`, and the section `TitleVolumes` of the title page.
- **Tickets:** SAG-68 (SAG-43 and SAG-103 may read the same number)
- **Related:** [ADR-080](080-mangaupdates.md) (the number of volumes), [ADR-021](021-books-open-library.md) (Open Library), [ADR-073](073-google-books-fallback.md) (nothing of Google Books is kept)

## Context

SAG-68 shows the volumes of a manga on its page. ADR-080 gives the number of volumes (MangaUpdates, then Wikidata). The plan was to add the title of each volume from Open Library, saved as `media_parts` of kind `volume`, with a match that gives nothing when it is ambiguous.

Before building it, the match was tried on Open Library's search with 30 well-known series (2026-12-07): the title and the author's surname, every work and edition of the answer, a volume read from a title such as "Series, Vol. N", "Series N" or "Series #N", special editions left out (omnibus, 3-in-1, perfect edition, box set and the like), a subtitle kept only when every edition of a number agreed. With English editions only:

- 19 of the 30 got no subtitle at all, among them One Piece, Berserk, Frieren, Demon Slayer, Fullmetal Alchemist, Vinland Saga and Blue Lock.
- 5 got a useful number of them (Naruto 25, Bleach 38, Monster 13, Slam Dunk 23, My Hero Academia 5); the rest one or two.
- Some kept subtitles were wrong: "Includes Vols. 64, 65 And 66" (a 3-in-1 edition with its own numbering, filed as a plain volume) and "FLY Collector's Box Set". Without the English filter, French, Spanish and Italian subtitles of the same number disagreed, and editions with another numbering (Monster's 9-volume Perfect Edition beside the 18 volumes) sat under the same series.

A wrong title on a page is worse than none, and the numbering of an edition is not the numbering of the original.

## Decision

**The page shows the volumes as numbers, 1 to N, with no title.** N is the number of ADR-080: MangaUpdates while the series it answered for is the one MangaDex gives now, else Wikidata, else no section. The rule is written once, in `volumeCountSql`, so a later reader (the progress in volumes of SAG-43, the alert of a new volume of SAG-103) takes the same number. The section credits the source of the number and says it is the original edition.

**Nothing is saved for it.** The page computes 1 to N, so no `media_parts` rows of kind `volume` are written: they would have to follow every change of N, and they would hold nothing more than their number. No migration, no job and no new call to Open Library.

## Alternatives considered

- **Titles from Open Library with strict rules** (the first plan). Useful for about one series in six, English only, with a real risk of a wrong title.
- **Titles from Google Books.** Its content is never kept (ADR-073).
- **Rows of `media_parts` for 1 to N.** Kept in step with N by a job, for no information the page cannot compute.

## Consequences

- A manga without a number from either source shows no volumes.
- The number is that of the original edition (ADR-080); a Spanish or English edition can have fewer out, and the page says so.
- If a source with reliable titles per volume appears, it is a new decision: the `volume` kind of `media_parts` is still free for it.

## References

- Open Library search API, `https://openlibrary.org/search.json` with `title`, `author` and the fields of the editions, read 2026-12-07 for the 30 series above.
