import { describe, expect, it } from "vitest";

import { slimSimklBackup } from "~/lib/simkl-slim";
import { parseImportFile } from "~server/library/import-file";
import { maxImportEntries } from "~server/library/import-limits";

// The page makes a Simkl backup smaller in the browser and the server reads the smaller one
// (SAG-244). Both live apart (lint keeps `app/lib` and `server/` from importing each other), so
// this test, outside both, checks that the server reads the same thing from either.

// Made-up titles and ids: a real backup never goes in the repository.
const extra = {
  poster: "12/12345abcdef",
  fanart: "34/abc",
  overview: "Una sinopsis larga.",
};

const entries: unknown[] = [
  {
    status: "completed",
    user_rating: 9,
    last_watched_at: "2024-03-05T21:10:00Z",
    watched_episodes_count: 12,
    total_episodes_count: 12,
    show: {
      title: "  Serie de prueba  ",
      year: 2019,
      ...extra,
      ids: { simkl: 1, slug: "serie", tmdb: "1001", imdb: "tt0000001" },
    },
  },
  {
    status: "watching",
    watched_episodes_count: 3,
    anime_type: "tv",
    show: { title: "Anime sin TMDB", year: 2021, ids: { mal: 5 } },
  },
  {
    status: "hold",
    anime_type: "movie",
    show: { title: "Anime pelicula", year: 2018, ids: { tmdb: 4004 } },
  },
  {
    status: "dropped",
    anime_type: "special",
    show: { title: "Especial", year: 2015, ids: { tmdb: "5005" } },
  },
  {
    status: "constructor",
    user_rating: 11,
    last_watched_at: "not a date",
    watched_episodes_count: -2,
    show: { title: "", ids: { tmdb: "0" } },
  },
  { status: "completed", show: { title: "Sin ids", year: 2000 } },
  { status: "completed", show: { title: "Ids raros", ids: "1001" } },
  { status: { nested: true }, show: { title: { a: 1 }, year: "2020" } },
  { status: "completed" },
  null,
  7,
  "text",
  [1, 2],
  {
    status: "plantowatch",
    anime_type: "tv",
    watched_episodes_count: 5,
    user_rating: 7,
    last_watched_at: "2023-12-24 00:00:00",
    movie: { title: "Pelicula", year: 2020, ids: { tmdb: 2002 } },
    show: { title: "No se lee en una pelicula" },
  },
  {
    status: "completed",
    last_watched_at: "2022-07-01",
    watched_episodes_count: 1,
    movie: { title: "Pelicula vista", year: 2021, ids: { tmdb: "2003" } },
  },
  {
    status: "completed",
    show: { title: "Repetida", year: 2019, ids: { tmdb: "1001" } },
  },
];

const backups: Record<string, unknown> = {
  "every kind of entry in every list": {
    user: { name: "Alguien" },
    shows: entries,
    anime: entries,
    movies: entries,
  },
  "one list only": { anime: entries },
  "a list that is not a list": { shows: entries, movies: { a: 1 } },
  "empty lists": { shows: [], anime: [], movies: [] },
  "too many titles": {
    shows: Array.from({ length: maxImportEntries + 1 }, () => entries[0]),
  },
};

describe("a Simkl backup made smaller in the browser", () => {
  for (const [name, backup] of Object.entries(backups)) {
    it(`reads the same as the whole file: ${name}`, () => {
      const original = JSON.stringify(backup);
      const slimmed = slimSimklBackup(original);
      expect(slimmed).not.toBeNull();
      expect(slimmed?.length).toBeLessThanOrEqual(original.length);
      expect(parseImportFile(slimmed ?? "")).toEqual(parseImportFile(original));
    });
  }
});
