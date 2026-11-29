/**
 * Reads a CSV from another tracker (SAG-52, ADR-072) and turns each row into the shape of our own
 * export, so it goes through the same checks and the same queue as a Simkl backup (ADR-048). The
 * file is data from outside: only the columns named here are read, each value is checked by the
 * entry schema afterwards, and anything else in the file is left alone.
 *
 * A row with `provider` and `external_id` (our own CSV export has them) is matched by that id. Any
 * other row needs `title`, `type` and `year`: a movie, a series or an anime is then looked for by
 * name and year, first in our database and then on TMDB (`match`, ADR-049). A book or a manga with
 * no id has no source we can look it up in by name yet, so it is listed as not imported.
 */

/** The columns read, by the names a header may give them (lower case, trimmed). */
const columnNames = {
  title: ["title"],
  type: ["type"],
  year: ["year"],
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
} as const;

type Column = keyof typeof columnNames;

/** The most cells a row may have and the most characters a cell may hold before parsing stops. */
const maxCells = 40;
const maxCellLength = 10_000;

/**
 * The words a tracker may use for a status, in English and Spanish. A missing status is a title
 * planned; any other word leaves the row out as not valid.
 */
const statusOf: Record<string, string> = {
  planned: "planned",
  "plan to watch": "planned",
  "plan to read": "planned",
  "want to watch": "planned",
  "want to read": "planned",
  plantowatch: "planned",
  watchlist: "planned",
  pendiente: "planned",
  "por ver": "planned",
  "por leer": "planned",
  in_progress: "in_progress",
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
  "on-hold": "paused",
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

/** The types a row may name, in English and Spanish. */
const typeOf: Record<string, "movie" | "series" | "anime" | "book" | "manga"> =
  {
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
  const endRow = (): boolean => {
    if (!endCell()) return false;
    rows.push(row.length === 1 && row[0] === "" ? [] : row);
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
      if (rows.length > maxRows) return rows;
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

/** A whole number written with digits only, or the text itself, which the schema then refuses. */
function numberOr(value: string): number | string {
  return /^\d{1,9}$/.test(value) ? Number(value) : value;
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
  const byName = places.type !== undefined && places.year !== undefined;
  return places.title !== undefined && (byId || byName) ? places : null;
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
  const title = cell("title").slice(0, 300);
  const provider = cell("provider").toLowerCase();
  const externalId = cell("externalId");
  const source =
    provider !== "" && externalId !== "" ? { provider, id: externalId } : null;

  const typeText = cell("type").toLowerCase();
  const type = Object.hasOwn(typeOf, typeText) ? typeOf[typeText] : undefined;
  const yearText = cell("year");
  const year = /^\d{4}$/.test(yearText) ? Number(yearText) : null;
  // Only a movie, a series or an anime can be looked for by name (on TMDB). An anime is looked for
  // among anime only; a movie or a series also fits an anime, which TMDB files as either.
  const match =
    !source &&
    title !== "" &&
    year !== null &&
    (type === "movie" || type === "series" || type === "anime")
      ? {
          kind: type === "movie" ? "movie" : "tv",
          title,
          year,
          anime: type === "anime",
        }
      : null;

  const statusText = cell("status").toLowerCase();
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
    title: match ? `${title} (${String(year)})` : title,
    ...(source ? { source } : {}),
    ...(match ? { match } : {}),
    status,
    progress: progress === "" ? 0 : numberOr(progress),
    progressUnit: unit === "" ? null : unit,
    progressTotal: total === "" ? null : numberOr(total),
    score: score === "" ? null : numberOr(score),
    startedAt: cell("startedAt") || null,
    finishedAt: cell("finishedAt") || null,
    notes: notes === "" ? null : notes,
    // An import never makes anything public, and a CSV of another tracker has no such setting.
    visibility: "private",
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

  let start = 0;
  let columns: Partial<Record<Column, number>> | null = null;
  while (start < rows.length) {
    const header = rows[start] ?? [];
    if (header.some((name) => name.trim().toLowerCase() === "title")) {
      columns = columnsOf(header);
      break;
    }
    // Skip to the line after the next empty one: the next table.
    const blank = rows.findIndex(
      (row, index) => index > start && row.length === 0,
    );
    if (blank < 0) break;
    start = blank + 1;
  }
  if (!columns) return { ok: false, error: "csv_columns" };

  const body: string[][] = [];
  for (const row of rows.slice(start + 1)) {
    if (row.length === 0) break;
    body.push(row);
    if (body.length > maxEntries) return { ok: false, error: "too_many" };
  }
  const found = columns;
  return { ok: true, rows: body.map((row) => convertRow(row, found)) };
}
