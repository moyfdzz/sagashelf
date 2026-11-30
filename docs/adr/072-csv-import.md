# ADR-072: A CSV from another tracker is imported by name and year, through the same queue

- **Status:** Accepted
- **Date:** 2026-11-28
- **Implementation:** Done (SAG-52 for movies, series and anime; SAG-297 for books and manga, see the amendment)
- **Tickets:** SAG-52, SAG-297
- **Related:** [ADR-020](020-library-import.md) (the import), [ADR-047](047-import-queue.md) (the queue), [ADR-048](048-simkl-backup-import.md) (the Simkl backup), [ADR-049](049-match-anime-by-name-and-year.md) (the match by name and year), [ADR-035](035-saving-a-title-needs-a-session.md) (the daily budget of new titles)

## Context

ADR-020 split the import of a CSV from other trackers into SAG-52, because matching each row by its name does not fit in a request of 50 subrequests. Since then the import got a queue that resolves titles in the background (ADR-047) and a match by name and year for the anime of a Simkl backup (ADR-049). A CSV of another tracker has names, not our ids, and every tracker writes its own columns. ADR-020 rejected matching by name for our own export, because a wrong guess writes a status on another title; ADR-049 accepted it only when exactly one title fits the name and the year.

## Decision

**The file.** The same field of `/settings/import` takes a CSV (detected because its first character does not open JSON), with the same limits: 5 MB and 5,000 rows. A small reader of our own (`server/library/import-csv.ts`, no new dependency) follows RFC 4180 and stops at a quote left open, a cell over 100,000 characters, a row over 200 cells, or the row after the most allowed (empty lines do not count). A first line with more semicolons than commas is read with semicolons (a spreadsheet saved in a Spanish locale).

**The columns** have fixed English names, in any case: `title`, `type`, `year`, `status`, `progress`, `score`, `started` (or `started_at`), `finished` (or `finished_at`), `notes`, `provider`, `external_id`, and `progress_unit` and `progress_total`. Others are ignored. A file needs `title` and either `type` and `year` or `provider` and `external_id`; otherwise it is refused with a message that names them. The page links a template, `public/import-template.csv`. The first table of the file whose first line has `title` is read (a table starts on the first line or after an empty one). Empty lines inside it are skipped; one ends it only when the next line is another header (`title` first, only names), so our own CSV export (the profile, then the library, then the viewings) imports its library by its ids, and a stray empty line in a spreadsheet loses nothing.

**The values.** Each row becomes an entry of our own export and passes the same schema, so the rules of ADR-020 hold: a score is a whole number from 1 to 10 (another scale, such as 8.5 or stars, is listed as not valid instead of being converted), dates are days, notes are at most 2,000 characters, and the entry is private unless the person asks to keep the visibility and the row has a `visibility` of one of the three levels (our own export writes it). A score of 0, which many trackers write for no score, is none. The status takes our five values and common words of other trackers in English and Spanish (`watching`, `plan to watch`, `on hold`, `visto`, `en pausa`...), with `_` and `-` read as spaces (`plan_to_watch`); an empty one is planned, and any other word lists the row as not valid. A cell that our export guarded against spreadsheet formulas (`'=`) loses the quote.

**Which rows are looked up by name.** A row with `provider` and `external_id` is matched by that id, as the JSON is. Any other row needs a `type` of `movie`, `series`, `anime` or `anime movie` (or `película`, `serie`, `show`, `tv`, `film`, `película de anime`...) and a four-digit `year`; it carries `match` with the TMDB kind (a movie and an anime movie are `movie`, a series and an anime are `tv`) and `anime` (true for both kinds of anime). A movie or a series also fits a title TMDB files as anime. A book or a manga with no id, a row without a year, and a type we do not know are listed with the reason "no catalog id" (`no_source`), since a new reason would need a migration of the check of `import_rows` (ADR-049 said the same).

**First our own database, in the upload.** One statement (`matchTitlesByName`) looks for each such row among the titles we hold: the same year, the TMDB kind of its id, and the name equal to the title, the original title or the Spanish or English name (SAG-49), accents and capitals aside, through `immutable_unaccent(lower(...))` on both sides. A title a person made and an adult title are never found (TMDB's search leaves adult titles out too). Only a name that fits exactly one title counts; that row is then an entry with an id and is written at once like the others, with no budget used. The rows of Simkl that carry `match` go through it too, on purpose: it needs the same year and a single fit, so it can only find fewer than TMDB, not other titles.

**Then TMDB, in the queue.** The rest wait in the queue, as the anime of Simkl do, and the queue asks `matchByYear` with `anime` (missing in rows queued before, which reads as true, as it meant then). For a movie or a series of a CSV it reads the first 3 candidates of any type, not only anime, and makes no second search with a shorter name: people write the name they know, and its shorter form is often another title. When several fit, the one whose title or original title is the very name asked for (accents and capitals aside) is taken, and only when exactly one is; otherwise the row is listed as not imported. The cost of a lookup and its places in a run are those of ADR-049.

## Alternatives considered

- **Match in the request, through the search.** The reason ADR-020 split this ticket: it does not fit in 50 subrequests. The queue already does it within the daily budget.
- **A table of pending rows of its own and a page of progress.** The queue of ADR-047 is that table and that page.
- **Columns guessed from each tracker** (Letterboxd, Trakt, MyAnimeList exports). Each has its own names and values; fixed names and a template are one rule to test. A converter for a given tracker can be added later, like Simkl.
- **Year optional.** Without it a common name lands on the wrong title, and the rule of ADR-049 is to list rather than guess.
- **Convert other score scales.** A guess about the scale writes a wrong score with no warning.
- **Books and manga by name now.** Each provider needs its own match rule, measured on real titles. SAG-297.
- **One join that compares the four names at once.** Measured on the local Postgres 18 with 5,000 rows to look for: 2.7 s against a catalog of 5,000 titles and 36 s against 200,000. One branch per name, which the database joins by hashing, took 0.06 s and 1 s.
- **A new reason "not found by name".** Not worth a migration of the check constraint; "no catalog id" is true of both.

## Consequences

- A CSV of another tracker can be imported; the rows that did not match are listed with the reason, a page at a time, and the person can add them by hand.
- The titles we already hold come in at once, also from a Simkl backup. The rest arrive at the pace of the queue: a lookup takes 3 of the 5 places of a run, so a file of many titles we do not hold takes days (one a run for each person, four runs an hour, as ADR-049 says).
- A wrong title can still be chosen: a name typed wrong that is the exact name of another title of that year ("Interstelar", 2014, is another film), or one candidate that fits when the right one is not among the first 3. The person sees it in the library.
- Our own CSV export can be imported, with its ids; its visibility and its viewings are not read (the JSON has them).
- The local match reads the whole catalog once for each of the four names: about a second at 200,000 titles. It grows with the catalog.

## Checks

- **TMDB, real, 2026-11-28:** 53 rows typed as a person would (English and Spanish names, a typo, names of two titles, both kinds) asked through `matchByYear` in Spanish. 46 found a title, and every one was the title meant, except "Interstelar" (2014), which is the exact name of another film of that year. The 7 not found are listed: three were titles whose names TMDB answers in Spanish and Japanese or Korean only ("Spirited Away", "Parasite", "Your Name"), "It" and "Godfather" were ambiguous, "Avatar" (2022) is called "The Way of Water", and "One Piece" (2023) has two series that year.
- **The local match**, on Postgres 18 with synthetic titles: the times above, 2,500 of 5,000 rows found when half had a name we hold.

## Open questions

- The time of the local match with the real catalog of production, and the CPU of reading a CSV of 5,000 rows on the Worker (the JSON of 5,000 entries was not measured either, ADR-047).
- A run with a real file of another tracker as a signed-in person: the end-to-end tests cannot sign in (ADR-020). It goes to SAG-265.

## References

- RFC 4180, "Common Format and MIME Type for Comma-Separated Values (CSV) Files", <https://www.rfc-editor.org/rfc/rfc4180>: the format the reader follows (quoted fields, a quote written twice inside one). Not read again for this ticket; the tests pin the behavior.
- TMDB search, the same endpoints and limits as ADR-049.

## Amendment (2026-11-29, SAG-297): books on Open Library and manga on MangaDex

A row of a book or a manga with no id is no longer listed as "no catalog id": it is looked for by name too, in the catalog of its kind (`matchProviderOf`). The provider method is now `matchByName` and takes the kind with what tells the title apart.

- **The file.** A new optional column, `author`. A file needs `title` and `type`, and then `year` or `author` (or `provider` and `external_id`, as before). A book needs an author or a year; a manga needs a year, as an anime does, and the author of a manga is not read. The template has a book with an author and a year, a book with an author only, and a manga.
- **A book (Open Library).** One search of the whole name in the language of the person (`q` and `lang`, 10 works, with the edition that matched). A name of common words only, such as "It", is refused with a 422; then one search of the title field, with the author when there is one. A work fits when the name is its title or the title of the edition that matched (so "Los juegos del hambre" finds "The Hunger Games"), accents and capitals aside, and the last word of one of its authors is the last word written (`surnameOf`: "J.R.R. Tolkien", "Tolkien" and "García Márquez" all work). Without an author, the first year of the work must be the year written; with one, the year only breaks a tie, because people write the year of the edition they read and Open Library's first year is sometimes wrong (it says 1920 for "The Great Gatsby"). Open Library keeps one book as many works: the works of one title and first author are one book, the one with the most editions, and of the rest one is taken only when it has 5 times the editions of the next (`editionsLead`). Otherwise the row is listed.
- **A manga (MangaDex).** One search of the name with the year as a filter (10 titles, by relevance, only the `safe` and `suggestive` ratings, whatever the person turned on). A manga fits when the name is its title or one of its alternative titles in any language, and its year is the year written. Two that fit are a guess. Adult manga are never looked for by name: the local match and TMDB leave adult titles out too, and a wrong guess there costs more.
- **The queue.** A book costs at most 2 requests to look for and 3 to save; a manga 1 and 1. Each fits in one place of 6, so it takes one place, like a title with an id, and not the 3 of a movie or a series (`matchRowWeight` now applies to `movie` and `tv` only). A person gets 3 books or manga looked up in a run instead of 1.
- **First our own database.** `matchTitlesByName` also finds a book (same name, an Open Library id, and an author with that last word or, without an author, the same year) and a manga (same name and year, a MangaDex id). The catalog of the id says the kind: only Open Library has books, and only MangaDex has manga. The database returns the books of that name, and the author is compared afterwards with `surnameOf`, the year breaking a tie, so the rule is the one used on Open Library whatever the letters of a name (Nesbø, Достоевский). An author with no letters is no author, there as in the queue. The rule is the same: one title, or nothing.

**Alternatives considered.** The title and author fields of Open Library for every search: they found the Spanish names worse (a copy of one edition instead of the work, or nothing for "Harry Potter y la piedra filosofal"), so they are only the fallback after a 422. A name shorter than the catalog's ("Mistborn", "Frieren"): its shorter form is often another title, as ADR-072 found on TMDB. The most editions without a lead: it would choose between the volumes of "The Lord of the Rings".

**Checks, real, 2026-11-29.** 40 books and 40 manga typed as a person would (English and Spanish names, with and without an author, a typo, a wrong year, names of two works), asked through the same rules as the code with the app's `User-Agent`, one request per lookup except "It". Books: 35 found, none of them another book; one, "Crimen y castigo" by "Dostoievski", landed on a Spanish copy of the novel with 2 editions instead of the main work, because the main work does not carry that name. Listed: "El señor de los anillos" and "Mistborn" (two works fit), "Don Quijote de la Mancha" (Open Library names it otherwise), "Harry Potter and the Sorcerer's Stone" with no author (the edition that matched is the Spanish one), and a typo. Manga: 36 found, none wrong. Listed: "Berserk" (rated adult on MangaDex), "Vagabond" (not on MangaDex), "Nana" with 2000 (MangaDex says 1999) and "Frieren" (MangaDex has only the long name). Before the year filter, "Attack on Titan" was not among the first 10 answers.

**Consequences.** A wrong book can still come in when its copy is the only work with that name and author; the person sees it in the library. MangaDex and Open Library get at most one or two more requests a run for each person, within their limits (about 5 and 3 a second, ADR-022 and the terms read 2026-10-28).

**References.** Open Library search API, <https://openlibrary.org/dev/docs/api/search> (`q`, `title`, `author`, `lang`, `fields`); the 422 for "It" and the edition that matched were observed on 2026-11-29, not read in the docs. MangaDex API, `GET /manga`, <https://api.mangadex.org/docs/> (`title`, `year`, `contentRating[]`, `order[relevance]`); the year filter was observed on 2026-11-29.
