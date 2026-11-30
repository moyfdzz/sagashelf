/**
 * Reads a CSV from another tracker (SAG-52, ADR-072) and turns each row into the shape of our own
 * export, so it goes through the same checks and the same queue as a Simkl backup (ADR-048). The
 * file is data from outside: only the columns named here are read, each value is checked by the
 * entry schema afterwards, and anything else in the file is left alone.
 *
 * A row with `provider` and `external_id` (our own CSV export has them) is matched by that id. Any
 * other row needs `title` and `type`, and is then looked for by name (`match`), first in our
 * database and then in the catalog of its kind: a movie, a series or an anime by its `year` on TMDB
 * (ADR-049), a book by its `author` or its `year` on Open Library, and a manga by its `year` on
 * MangaDex (SAG-297). A row missing what its kind needs is listed as not imported.
 */

/** The longest author a row may name; the rest is cut (SAG-297). */
export const matchAuthorMaxLength = 200;

/** The columns read, by the names a header may give them (lower case, trimmed). */
const columnNames = {
  title: ["title"],
  type: ["type"],
  year: ["year"],
  author: ["author"],
  status: ["status"],
  progress: ["progress"],
  progressUnit: ["progress_unit"],
  progressTotal: ["progress_total"],
  score: ["score"],
  startedAt: ["started", "started_at"],
  finishedAt: ["finished", "finished_at"],
  notes: ["notes"],
  provider: ["provider"],
  externalId: ["external_id"],
  // Read only to keep the visibility of our own export, when the person asks to (ADR-020).
  visibility: ["visibility"],
} as const;

type Column = keyof typeof columnNames;

/**
 * The most cells a row may have and the most characters a cell may hold before parsing stops. Wide
 * exports of other trackers pass; the file itself is at most 5 MB.
 */
const maxCells = 200;
const maxCellLength = 100_000;

/**
 * The words a tracker may use for a status, in English and Spanish, with `_` and `-` read as spaces
 * (`plan_to_watch`, `on-hold`). A missing status is a title planned; any other word leaves the row
 * out as not valid.
 */
const statusOf: Record<string, string> = {
  planned: "planned",
  "plan to watch": "planned",
  "want to see": "planned",
  "to watch": "planned",
  "to read": "planned",
  "plan to read": "planned",
  "want to watch": "planned",
  "want to read": "planned",
  plantowatch: "planned",
  watchlist: "planned",
  pendiente: "planned",
  "por ver": "planned",
  "por leer": "planned",
  "in progress": "in_progress",
  watching: "in_progress",
  reading: "in_progress",
  "currently watching": "in_progress",
  "currently reading": "in_progress",
  viendo: "in_progress",
  leyendo: "in_progress",
  "en curso": "in_progress",
  completed: "completed",
  complete: "completed",
  finished: "completed",
  watched: "completed",
  read: "completed",
  completado: "completed",
  completada: "completed",
  terminado: "completed",
  terminada: "completed",
  visto: "completed",
  vista: "completed",
  leído: "completed",
  leido: "completed",
  paused: "paused",
  "on hold": "paused",
  hold: "paused",
  "en pausa": "paused",
  pausado: "paused",
  pausada: "paused",
  dropped: "dropped",
  abandoned: "dropped",
  abandonado: "dropped",
  abandonada: "dropped",
  dejado: "dropped",
  dejada: "dropped",
};

/**
 * The types a row may name, in English and Spanish (`_` and `-` read as spaces). An anime is a
 * series; an anime film is `anime movie`, which is looked for among the films that are anime.
 */
const typeOf: Record<
  string,
  "movie" | "series" | "anime" | "animeMovie" | "book" | "manga"
> = {
  movie: "movie",
  film: "movie",
  película: "movie",
  pelicula: "movie",
  series: "series",
  serie: "series",
  show: "series",
  tv: "series",
  "tv show": "series",
  anime: "anime",
  "anime series": "anime",
  "anime movie": "animeMovie",
  "anime film": "animeMovie",
  "película anime": "animeMovie",
  "pelicula anime": "animeMovie",
  "película de anime": "animeMovie",
  "pelicula de anime": "animeMovie",
  book: "book",
  libro: "book",
  manga: "manga",
};

export type CsvError = "invalid_file" | "csv_columns" | "too_many";

/**
 * Whether the text is a CSV and not JSON: the first character that is not a space or a byte order
 * mark opens neither an object nor a list.
 */
export function looksLikeCsv(text: string): boolean {
  const first = /[^\s\uFEFF]/u.exec(text)?.[0];
  return first !== undefined && first !== "{" && first !== "[";
}

/**
 * Splits CSV text into rows of cells (RFC 4180: quotes, doubled quotes, new lines inside quotes,
 * `\r\n` or `\n`). An empty line is kept as an empty row, so the caller can tell where a table
 * ends. It stops with null on a quote left open, a cell too long or a row with too many cells,
 * and after `maxRows` rows, so a hostile file costs a bounded amount of work.
 */
export function splitCsv(
  text: string,
  delimiter: "," | ";",
  maxRows: number,
): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endCell = (): boolean => {
    row.push(cell);
    cell = "";
    return row.length <= maxCells;
  };
  // Empty lines do not count toward the most rows: a file may have one between every two.
  let filled = 0;
  const endRow = (): boolean => {
    if (!endCell()) return false;
    const empty = row.length === 1 && row[0] === "";
    rows.push(empty ? [] : row);
    if (!empty) filled++;
    row = [];
    return true;
  };
  for (; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === "") {
      quoted = true;
    } else if (char === delimiter) {
      if (!endCell()) return null;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      if (!endRow()) return null;
      if (filled > maxRows) return rows;
    } else {
      cell += char;
    }
    if (cell.length > maxCellLength) return null;
  }
  if (quoted) return null;
  if (cell !== "" || row.length > 0) {
    if (!endRow()) return null;
  }
  return rows;
}

/** A comma, unless the first line has more semicolons (a spreadsheet saved in a Spanish locale). */
function delimiterOf(text: string): "," | ";" {
  const firstLine = text.slice(0, text.search(/\r|\n|$/));
  const count = (sign: string) => firstLine.split(sign).length - 1;
  return count(";") > count(",") ? ";" : ",";
}

/**
 * Our own export writes a quote before a cell that starts with `=`, `+`, `-` or `@`, so a
 * spreadsheet does not run it as a formula (`export-csv.ts`). It is taken off again here.
 */
const unguarded = (value: string) =>
  /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;

/** A word of a cell in the form the tables above use: lower case, `_` and `-` as single spaces. */
const wordsOf = (value: string) =>
  value.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

/** A whole number written with digits only, or the text itself, which the schema then refuses. */
function numberOr(value: string): number | string {
  return /^\d{1,9}$/.test(value) ? Number(value) : value;
}

/**
 * Whether a line is the header of a table: its first cell is `title` and every cell is a name of
 * letters and `_` (a row of data has a year, a date or a number somewhere).
 */
function isHeader(row: string[]): boolean {
  return (
    row[0]?.trim().toLowerCase() === "title" &&
    row.every((cell) => /^[a-z_ ]+$/i.test(cell.trim()))
  );
}

/** Maps each column read to its place in the header, or null when a needed column is missing. */
function columnsOf(header: string[]): Partial<Record<Column, number>> | null {
  const names = header.map((name) => name.trim().toLowerCase());
  const places: Partial<Record<Column, number>> = {};
  for (const [column, aliases] of Object.entries(columnNames) as [
    Column,
    readonly string[],
  ][]) {
    const place = names.findIndex((name) => aliases.includes(name));
    if (place >= 0) places[column] = place;
  }
  const byId = places.provider !== undefined && places.externalId !== undefined;
  const byName =
    places.type !== undefined &&
    (places.year !== undefined || places.author !== undefined);
  return places.title !== undefined && (byId || byName) ? places : null;
}

type MatchKind = "movie" | "tv" | "anime" | "animeMovie" | "book" | "manga";

/**
 * How a row with no id is looked for, or null when it lacks what its kind needs: a movie, a series,
 * an anime or a manga needs its year; a book its author or its year (SAG-297).
 */
function matchKindOf(
  type: (typeof typeOf)[string] | undefined,
  year: number | null,
  author: string,
): MatchKind | null {
  if (type === "book") return year !== null || author !== "" ? "book" : null;
  if (year === null || type === undefined) return null;
  return type === "series" ? "tv" : type;
}

/**
 * The `match` of a row. An anime is looked for among anime only; a movie or a series also fits an
 * anime, which TMDB files as either.
 */
function matchOf(
  kind: MatchKind,
  title: string,
  year: number | null,
  author: string,
): Record<string, unknown> {
  switch (kind) {
    case "book":
      return { kind, title, year, author: author === "" ? null : author };
    case "manga":
      return { kind, title, year };
    default:
      return {
        kind: kind === "movie" || kind === "animeMovie" ? "movie" : "tv",
        title,
        year,
        anime: kind === "anime" || kind === "animeMovie",
      };
  }
}

/** One row in the shape `importEntrySchema` (or `matchEntrySchema`) reads. */
function convertRow(
  row: string[],
  columns: Partial<Record<Column, number>>,
): Record<string, unknown> {
  const cell = (column: Column): string => {
    const place = columns[column];
    return place === undefined ? "" : unguarded((row[place] ?? "").trim());
  };
  const provider = cell("provider").toLowerCase();
  const externalId = cell("externalId");
  const source =
    provider !== "" && externalId !== "" ? { provider, id: externalId } : null;

  const typeText = wordsOf(cell("type"));
  const type = Object.hasOwn(typeOf, typeText) ? typeOf[typeText] : undefined;
  const yearText = cell("year");
  const written = /^\d{4}$/.test(yearText) ? Number(yearText) : null;
  // A book goes by its author too, so a year no title can have (`titleYear`) is left out instead of
  // failing the whole row; with no author either, the row then has nothing to be looked for by.
  const year =
    type === "book" && written !== null && (written < 1000 || written > 2200)
      ? null
      : written;
  const author = cell("author").slice(0, matchAuthorMaxLength);
  const kind = source ? null : matchKindOf(type, year, author);
  // The year is added to the name shown, so the name is cut to leave room for it: a longer label
  // would read as no name at all (`importEntrySchema`).
  const shownYear = kind && year !== null ? year : null;
  const title = cell("title").slice(0, shownYear === null ? 300 : 300 - 7);
  const match =
    kind && title !== "" ? matchOf(kind, title, year, author) : null;

  const statusText = wordsOf(cell("status"));
  const status =
    statusText === ""
      ? "planned"
      : Object.hasOwn(statusOf, statusText)
        ? statusOf[statusText]
        : statusText;
  const progress = cell("progress");
  const score = cell("score");
  const notes = cell("notes");
  const unit = cell("progressUnit");
  const total = cell("progressTotal");

  return {
    // The year helps a person find a title that was not imported; a title found keeps its own.
    title:
      match && shownYear !== null ? `${title} (${String(shownYear)})` : title,
    ...(source ? { source } : {}),
    ...(match ? { match } : {}),
    status,
    progress: progress === "" ? 0 : numberOr(progress),
    progressUnit: unit === "" ? null : unit,
    progressTotal: total === "" ? null : numberOr(total),
    // Many trackers write 0 for a title not scored.
    score: score === "" || score === "0" ? null : numberOr(score),
    startedAt: cell("startedAt") || null,
    finishedAt: cell("finishedAt") || null,
    notes: notes === "" ? null : notes,
    // Our own export has it; it counts only when the person asks to keep it, and anything but the
    // three levels reads as private (`importEntrySchema`).
    visibility: cell("visibility") || "private",
  };
}

/**
 * The rows of the first table of the file that has a `title` column, converted. Our own CSV export
 * puts the profile first and the earlier viewings after the library, each table after an empty
 * line, so the library is the table read; a file of another tracker has one table.
 */
export function convertCsv(
  text: string,
  maxEntries: number,
):
  | { ok: true; rows: Record<string, unknown>[] }
  | { ok: false; error: CsvError } {
  // The header lines of the tables before the library also count: a little room above the limit.
  const rows = splitCsv(text, delimiterOf(text), maxEntries + 50);
  // Text with no row of two cells is no table at all (a number, a word, a broken JSON file).
  if (!rows?.some((row) => row.length > 1)) {
    return { ok: false, error: "invalid_file" };
  }

  // A table starts on the first line, or on a line after an empty one (empty lines at the top
  // included). The first table whose header has `title` is read.
  let start = -1;
  let columns: Partial<Record<Column, number>> | null = null;
  for (let index = 0; index < rows.length; index++) {
    const header = rows[index] ?? [];
    const opens = index === 0 || rows[index - 1]?.length === 0;
    if (opens && header.some((name) => name.trim().toLowerCase() === "title")) {
      start = index;
      columns = columnsOf(header);
      break;
    }
  }
  if (!columns) return { ok: false, error: "csv_columns" };

  // Empty lines inside the table are skipped. One ends it only when the next line is the header of
  // another table, as the viewings after the library of our own export.
  const body: string[][] = [];
  const rest = rows.slice(start + 1);
  for (let index = 0; index < rest.length; index++) {
    const row = rest[index] ?? [];
    if (row.length === 0) {
      const next = rest.slice(index + 1).find((line) => line.length > 0);
      if (next && isHeader(next)) break;
      continue;
    }
    body.push(row);
    if (body.length > maxEntries) return { ok: false, error: "too_many" };
  }
  const found = columns;
  return { ok: true, rows: body.map((row) => convertRow(row, found)) };
}
