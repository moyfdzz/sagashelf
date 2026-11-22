/**
 * The i18next context for the words that say what a person does with a title: books and manga
 * are read, everything else is watched. `undefined` keeps the plain key (the "watched" wording).
 */
export const readingContext = (type: string) =>
  type === "book" || type === "manga" ? "read" : undefined;

/** Where the title is described: the key of its link text, the name to credit, and the page. */
export function mediaSource(provider: string, externalId: string) {
  switch (provider) {
    case "tmdb":
      return {
        name: "tmdb" as const,
        label: "TMDB",
        url: `https://www.themoviedb.org/${externalId}`,
      };
    case "open_library":
      return {
        name: "openLibrary" as const,
        label: "Open Library",
        url: `https://openlibrary.org/works/${externalId}`,
      };
    case "mangadex":
      return {
        name: "mangadex" as const,
        label: "MangaDex",
        url: `https://mangadex.org/title/${externalId}`,
      };
    default:
      return null;
  }
}
