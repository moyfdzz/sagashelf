/**
 * Makes a Simkl backup small before the import page sends it (SAG-244). A real backup carries
 * posters, slugs, every id Simkl knows and more for each title, so a library of a few thousand
 * titles passes the size limit, and the Worker spends its CPU reading what it then ignores.
 *
 * The result is still a Simkl backup, with only the fields `server/library/import-simkl.ts` reads:
 * the server converts it exactly as it converts the whole file (a test at the root of `app/`
 * checks that both give the same entries). The lists keep their length, so a file with too many
 * titles is still refused, and only plain values are kept: anything else reads as missing there
 * too. This only saves bytes and CPU; the server still checks everything, as for any file.
 */

/**
 * A bigger file is sent as it is (and refused by the size limit): reading it would only cost the
 * browser time and memory, and no backup of the most titles we take comes near it.
 */
const maxSlimBytes = 25 * 1024 * 1024;

const sections = [
  ["shows", "show"],
  ["anime", "show"],
  ["movies", "movie"],
] as const;

const entryKeys = [
  "status",
  "watched_episodes_count",
  "user_rating",
  "last_watched_at",
  "anime_type",
] as const;

type Plain = string | number | boolean | null;
type Slim = Record<string, unknown>;

/** Found a number `JSON.stringify` would write as `null` (`1e400` reads as Infinity). */
class NotFinite extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isPlain(value: unknown): value is Plain {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new NotFinite();
  }
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/** The own keys named, when their values are plain. */
function pick(from: Record<string, unknown>, keys: readonly string[]): Slim {
  const slim: Slim = {};
  for (const key of keys) {
    if (Object.hasOwn(from, key) && isPlain(from[key])) slim[key] = from[key];
  }
  return slim;
}

function slimEntry(
  entry: unknown,
  section: (typeof sections)[number][0],
  inner: "show" | "movie",
): Slim | null {
  // Anything that is not an object converts to an empty entry, and so does `null`.
  if (!isRecord(entry)) return null;
  const slim = pick(entry, entryKeys);
  // Fields the converter reads only in some cases: the kind of an anime, the episodes of a series,
  // the day a title was finished.
  if (section !== "anime") delete slim.anime_type;
  if (section === "movies") delete slim.watched_episodes_count;
  if (slim.status !== "completed") delete slim.last_watched_at;
  const item = Object.hasOwn(entry, inner) ? entry[inner] : undefined;
  if (isRecord(item)) {
    const slimItem = pick(item, ["title", "year"]);
    const ids = Object.hasOwn(item, "ids") ? item.ids : undefined;
    if (isRecord(ids)) slimItem.ids = pick(ids, ["tmdb"]);
    slim[inner] = slimItem;
  }
  return slim;
}

/**
 * The text of a smaller Simkl backup, or null when the file is not one (our own export, a CSV,
 * a damaged file) or holds a value that would not survive the copy: the page then sends the file
 * as it is.
 */
export function slimSimklBackup(text: string): string | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  // The same test as `isSimklBackup` of the server: anything else goes as it is.
  if (
    !isRecord(json) ||
    "libraryEntries" in json ||
    "schemaVersion" in json ||
    !sections.some(([section]) => Array.isArray(json[section]))
  ) {
    return null;
  }
  try {
    const slim: Slim = {};
    for (const [section, inner] of sections) {
      const list = json[section];
      if (Array.isArray(list)) {
        slim[section] = list.map((entry: unknown) =>
          slimEntry(entry, section, inner),
        );
      }
    }
    return JSON.stringify(slim);
  } catch (error) {
    if (error instanceof NotFinite) return null;
    throw error;
  }
}

/**
 * The fields of the import form, with a Simkl backup in `file` made smaller first. Any other
 * file, one too big to read here, or any failure leaves the file as it is: the server checks it
 * either way.
 */
export async function withSmallerFile(fields: FormData): Promise<FormData> {
  const file = fields.get("file");
  if (!(file instanceof File) || file.size > maxSlimBytes) return fields;
  try {
    const slim = slimSimklBackup(await file.text());
    if (slim !== null) {
      fields.set(
        "file",
        new File([slim], file.name, { type: "application/json" }),
      );
    }
  } catch {
    // Unreadable here (memory, a file removed meanwhile): the server gets the file as it is.
  }
  return fields;
}
