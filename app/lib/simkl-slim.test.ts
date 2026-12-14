import { describe, expect, it } from "vitest";

import { slimSimklBackup, withSmallerFile } from "./simkl-slim";

// Made-up titles and ids: a real backup never goes in the repository.
const show = {
  status: "completed",
  user_rating: 8,
  last_watched_at: "2024-03-05T21:10:00Z",
  watched_episodes_count: 12,
  total_episodes_count: 12,
  added_to_watchlist_at: "2020-01-01T00:00:00Z",
  show: {
    title: "Serie de prueba",
    year: 2019,
    poster: "12/12345abcdef",
    ids: { simkl: 1, slug: "serie-de-prueba", tmdb: "1001", imdb: "tt0000001" },
  },
};

const slim = (value: unknown) => {
  const text = slimSimklBackup(JSON.stringify(value));
  if (text === null) throw new Error("Expected a Simkl backup");
  return JSON.parse(text) as Record<string, unknown>;
};

describe("slimSimklBackup", () => {
  it("keeps only the fields the server reads", () => {
    expect(
      slim({
        user: { name: "Alguien" },
        shows: [show],
        anime: [{ ...show, anime_type: "tv" }],
        movies: [
          {
            status: "plantowatch",
            movie: { title: "Pelicula", year: 2020, ids: { tmdb: 2002 } },
            show: { title: "Not read for a movie" },
          },
        ],
      }),
    ).toEqual({
      shows: [
        {
          status: "completed",
          user_rating: 8,
          last_watched_at: "2024-03-05T21:10:00Z",
          watched_episodes_count: 12,
          show: { title: "Serie de prueba", year: 2019, ids: { tmdb: "1001" } },
        },
      ],
      anime: [
        {
          status: "completed",
          user_rating: 8,
          last_watched_at: "2024-03-05T21:10:00Z",
          watched_episodes_count: 12,
          anime_type: "tv",
          show: { title: "Serie de prueba", year: 2019, ids: { tmdb: "1001" } },
        },
      ],
      movies: [
        {
          status: "plantowatch",
          movie: { title: "Pelicula", year: 2020, ids: { tmdb: 2002 } },
        },
      ],
    });
  });

  it("leaves out what the converter ignores in that list or status", () => {
    const watching = { ...show, status: "watching", anime_type: "tv" };
    expect(
      slim({ shows: [watching], anime: [watching], movies: [watching] }),
    ).toEqual({
      shows: [
        {
          status: "watching",
          user_rating: 8,
          watched_episodes_count: 12,
          show: { title: "Serie de prueba", year: 2019, ids: { tmdb: "1001" } },
        },
      ],
      anime: [
        {
          status: "watching",
          user_rating: 8,
          watched_episodes_count: 12,
          anime_type: "tv",
          show: { title: "Serie de prueba", year: 2019, ids: { tmdb: "1001" } },
        },
      ],
      movies: [{ status: "watching", user_rating: 8 }],
    });
  });

  it("never sends a poster, a slug, another id or an unknown key", () => {
    const text = slimSimklBackup(JSON.stringify({ shows: [show] })) ?? "";
    for (const word of [
      "poster",
      "12345abcdef",
      "slug",
      "imdb",
      "simkl",
      "total_episodes_count",
      "added_to_watchlist_at",
    ]) {
      expect(text).not.toContain(word);
    }
  });

  it("keeps the length of every list, so too many titles are still refused", () => {
    const result = slim({
      shows: [show, 7, null, "text", [1], { show: "not an object" }],
    });
    expect(result.shows).toEqual([
      expect.any(Object),
      null,
      null,
      null,
      null,
      {},
    ]);
  });

  it("drops a field whose value is not plain", () => {
    expect(
      slim({
        shows: [
          {
            status: { nested: true },
            user_rating: [8],
            show: { title: { a: 1 }, year: 2019, ids: ["1001"] },
          },
        ],
      }),
    ).toEqual({ shows: [{ show: { year: 2019 } }] });
  });

  it("leaves any other file alone", () => {
    for (const text of [
      "title,type\nA,movie",
      "{ not json",
      JSON.stringify({ schemaVersion: 1, libraryEntries: [] }),
      JSON.stringify({ shows: [], libraryEntries: [] }),
      JSON.stringify({ shows: "not a list" }),
      JSON.stringify([show]),
      "null",
    ]) {
      expect(slimSimklBackup(text)).toBeNull();
    }
  });

  it("sends the file as it is when a number would not survive the copy", () => {
    expect(
      slimSimklBackup('{"anime":[{"show":{"title":"A","year":1e400}}]}'),
    ).toBeNull();
  });

  it("is a small part of a large backup", () => {
    const shows = Array.from({ length: 1000 }, (_, index) => ({
      ...show,
      show: {
        ...show.show,
        overview: "x".repeat(1500),
        ids: { ...show.show.ids, tmdb: String(index + 1) },
      },
    }));
    const original = JSON.stringify({ shows });
    const slimmed = slimSimklBackup(original) ?? original;
    expect(slimmed.length * 10).toBeLessThan(original.length);
  });
});

describe("withSmallerFile", () => {
  const formWith = (file: File) => {
    const fields = new FormData();
    fields.set("intent", "preview");
    fields.set("file", file);
    return fields;
  };

  it("sends a smaller Simkl backup with the same name", async () => {
    const original = JSON.stringify({ shows: [show] });
    const fields = await withSmallerFile(
      formWith(new File([original], "SimklBackup.json")),
    );
    const sent = fields.get("file");
    expect(sent).toBeInstanceOf(File);
    if (!(sent instanceof File)) return;
    expect(sent.name).toBe("SimklBackup.json");
    expect(sent.type).toBe("application/json");
    expect(await sent.text()).toBe(slimSimklBackup(original));
    expect(sent.size).toBeLessThan(original.length);
    expect(fields.get("intent")).toBe("preview");
  });

  it("sends any other file as it is", async () => {
    const csv = new File(["title,type\nA,movie"], "library.csv");
    expect((await withSmallerFile(formWith(csv))).get("file")).toBe(csv);
  });

  it("does not read a file too big to slim", async () => {
    const big = new File([new Uint8Array(25 * 1024 * 1024 + 1)], "big.json");
    let read = false;
    big.text = () => {
      read = true;
      return Promise.resolve(JSON.stringify({ shows: [show] }));
    };
    expect((await withSmallerFile(formWith(big))).get("file")).toBe(big);
    expect(read).toBe(false);
  });

  it("sends the file as it is when it cannot be read", async () => {
    const broken = new File([JSON.stringify({ shows: [show] })], "a.json");
    broken.text = () => Promise.reject(new Error("unreadable"));
    expect((await withSmallerFile(formWith(broken))).get("file")).toBe(broken);
  });

  it("leaves a form without a file alone", async () => {
    const fields = new FormData();
    fields.set("intent", "preview");
    expect(await withSmallerFile(fields)).toBe(fields);
  });
});
