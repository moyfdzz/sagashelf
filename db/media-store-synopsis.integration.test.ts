import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { saveMedia } from "../server/db/media-store";
import { mediaItems } from "../server/db/schema";
import { mapTitle } from "../server/providers/tmdb/map";
import type { NormalizedMedia } from "../server/providers/types";
import { createTestDb } from "./test-database";

// What an empty synopsis does to the one we hold (SAG-308). The other rules of `saveMedia` are in
// `media-store.integration.test.ts`.
const { db, pool } = createTestDb();

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE media_items RESTART IDENTITY CASCADE`);
});

const synopsisOf = async (id: string) =>
  (await db.select().from(mediaItems).where(eq(mediaItems.id, id)))[0]
    ?.synopsis;

/** A TMDB movie opened by its id, with the English entry of its translations. */
const movie = (overview: string, english?: string) =>
  mapTitle(
    "movie",
    {
      id: 603,
      title: "Matrix",
      overview,
      translations: {
        translations:
          english === undefined
            ? []
            : [
                {
                  iso_639_1: "en",
                  iso_3166_1: "US",
                  data: { title: "The Matrix", overview: english },
                },
              ],
      },
    },
    "es",
  );

describe("an empty synopsis of TMDB (SAG-308)", () => {
  it("empties the text we hold in the language asked when TMDB has none there", async () => {
    const id = await saveMedia(db, movie("Un programador.", "A hacker."), "es");

    await saveMedia(db, movie("", "A hacker."), "es");

    expect(await synopsisOf(id)).toEqual({ es: "", en: "A hacker." });
  });

  it("empties the text we hold in the other language when its translation has none", async () => {
    const id = await saveMedia(db, movie("Un programador.", "A hacker."), "es");

    await saveMedia(db, movie("Un programador.", ""), "es");

    expect(await synopsisOf(id)).toEqual({ es: "Un programador.", en: "" });
  });

  it("keeps the text we hold when an answer leaves the synopsis out, which says nothing", async () => {
    const id = await saveMedia(db, movie("Un programador.", "A hacker."), "es");

    // No overview field and no translations: an answer cut short, not "TMDB has none".
    await saveMedia(
      db,
      mapTitle("movie", { id: 603, title: "Matrix" }, "es"),
      "es",
    );

    expect(await synopsisOf(id)).toEqual({
      es: "Un programador.",
      en: "A hacker.",
    });
  });

  it("keeps the text of a language TMDB did not send, which is not asked", async () => {
    const id = await saveMedia(db, movie("Un programador.", "A hacker."), "es");

    // No English entry at all: English was not asked, so it keeps its text.
    await saveMedia(db, movie("Un programador nuevo."), "es");

    expect(await synopsisOf(id)).toEqual({
      es: "Un programador nuevo.",
      en: "A hacker.",
    });
  });

  it("lets a new text win over an empty one, and a forgotten language stay empty", async () => {
    const id = await saveMedia(db, movie("", ""), "es");
    expect(await synopsisOf(id)).toEqual({ es: "", en: "" });

    await saveMedia(db, movie("Un programador.", "A hacker."), "es");
    expect(await synopsisOf(id)).toEqual({
      es: "Un programador.",
      en: "A hacker.",
    });

    // A text sent with "none there" for the same language still wins.
    await saveMedia(
      db,
      { ...movie("Un programador.", "A new hacker."), noSynopsisIn: ["en"] },
      "es",
    );
    expect(await synopsisOf(id)).toEqual({
      es: "Un programador.",
      en: "A new hacker.",
    });

    await saveMedia(db, movie("Un programador.", ""), "es", true, "en");
    expect(await synopsisOf(id)).toEqual({ es: "Un programador.", en: "" });
  });
});

describe("an empty synopsis of another source", () => {
  const of = (
    provider: "mangadex" | "open_library",
    synopsis: NormalizedMedia["synopsis"],
  ): NormalizedMedia => ({
    type: provider === "mangadex" ? "manga" : "book",
    title: "Titan",
    originalTitle: null,
    year: 2009,
    synopsis,
    imageUrl: null,
    status: "unknown",
    popularity: 0,
    externalId: { provider, id: "titan" },
  });

  it.each(["mangadex", "open_library"] as const)(
    "keeps the text %s sent before when a later answer has none",
    async (provider) => {
      const id = await saveMedia(
        db,
        of(provider, { es: "Muros.", en: "Walls." }),
        "es",
      );

      await saveMedia(db, of(provider, {}), "es");
      await saveMedia(db, { ...of(provider, {}), noSynopsisIn: ["en"] }, "es");

      expect(await synopsisOf(id)).toEqual({ es: "Muros.", en: "Walls." });
    },
  );
});
