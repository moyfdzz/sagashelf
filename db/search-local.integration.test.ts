import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { saveMedia } from "../server/db/media-store";
import { searchLocal } from "../server/db/search-local";
import { mediaItems } from "../server/db/schema";
import type { Locale, NormalizedMedia } from "../server/providers/types";
import { createTestDb } from "./test-database";

const { db, pool } = createTestDb();

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE media_items RESTART IDENTITY CASCADE`);
});

let counter = 0;
async function add(
  title: string,
  overrides: Partial<NormalizedMedia> = {},
  locale: Locale = "es",
): Promise<string> {
  counter += 1;
  return saveMedia(
    db,
    {
      type: "movie",
      title,
      originalTitle: null,
      year: 2000,
      synopsis: {},
      imageUrl: null,
      status: "unknown",
      popularity: 1,
      externalId: { provider: "tmdb", id: `movie/${counter}` },
      ...overrides,
    },
    locale,
  );
}

const find = (
  query: string,
  type?: "anime" | "movie" | "series",
  limit?: number,
) => searchLocal(db, query, type, "es", { limit });

describe("searchLocal", () => {
  it("brings the authors of a book, and an empty list for a title with none", async () => {
    await add("Dune", {
      type: "book",
      creators: ["Frank Herbert"],
      externalId: { provider: "open_library", id: "OL893414W" },
    });
    await add("Dune Movie");

    const hits = await find("dune");

    expect(hits.find((hit) => hit.title === "Dune")?.creators).toEqual([
      "Frank Herbert",
    ]);
    expect(hits.find((hit) => hit.title === "Dune Movie")?.creators).toEqual(
      [],
    );
  });

  it("brings the title in the language of the visitor, and the stored one when it has none", async () => {
    await add("Interestelar", { originalTitle: "Interstellar" });
    await db.execute(
      sql`UPDATE media_items SET titles = '{"es":"Interestelar","en":"Interstellar"}'`,
    );
    await add("Origen", { originalTitle: "Inception" });

    const inEnglish = await searchLocal(db, "interstellar", undefined, "en");
    const inSpanish = await searchLocal(db, "interstellar", undefined, "es");
    const noTitles = await searchLocal(db, "inception", undefined, "en");

    expect(inEnglish.map((hit) => hit.title)).toEqual(["Interstellar"]);
    expect(inSpanish.map((hit) => hit.title)).toEqual(["Interestelar"]);
    expect(noTitles.map((hit) => hit.title)).toEqual(["Origen"]);
  });

  describe("titles in other writing systems (SAG-286)", () => {
    it.each([
      ["Japanese kana", "ガンダム"],
      ["a long Japanese word", "ドラゴンボール"],
      ["Korean", "원피스"],
      ["Thai", "ผีเสื้อ"],
      ["Hindi", "दंगल"],
      ["Russian", "Война и мир"],
      ["Russian with a short i", "Мой сосед Тоторо"],
      ["Greek", "Κυνόδοντας"],
      ["Arabic", "أحلام"],
    ])("finds the exact title: %s", async (_, title) => {
      await add(title);

      expect(await find(title)).toEqual([
        expect.objectContaining({ title, exact: true }),
      ]);
    });

    it.each([
      ["without accents", "Amelie"],
      ["with an accent the title does not have", "Amèlie"],
    ])("still ignores Latin accents: %s", async (_, query) => {
      await add("Amélie");

      expect(await find(query)).toEqual([
        expect.objectContaining({ title: "Amélie", exact: true }),
      ]);
    });

    it.each([
      ["Łódź", "Łódź"],
      ["Straße", "straße"],
      ["Straße", "STRASSE"],
      ["Æon", "æon"],
      ["Κυνόδοντας", "ΚΥΝΟΔΟΝΤΑΣ"],
      ["Ёлки", "Елки"],
    ])("folds the query as the database folds %s: %s", async (title, query) => {
      await add(title);

      expect(await find(query)).toEqual([
        expect.objectContaining({ title, exact: true }),
      ]);
    });

    it.each([
      ["Korean letters stored apart", "원피스".normalize("NFD")],
      ["a Russian letter stored apart", "Мой".normalize("NFD")],
      ["Japanese marks stored apart", "ガンダム".normalize("NFD")],
    ])("finds a title written composed when it is %s", async (_, stored) => {
      await add(stored);

      expect(await find(stored.normalize("NFC"))).toEqual([
        expect.objectContaining({ title: stored, exact: true }),
      ]);
    });

    it.each([
      ["a Thai vowel that NFKC splits", "น้ำตาลแดง"],
      ["a Bengali letter that NFC splits", "হ\u{9df}রান"],
      ["a Japanese space of full width", "沖縄　うりずんの雨"],
      ["two spaces in a row", "Fyra  fack"],
    ])("finds a title typed as it is stored: %s", async (_, title) => {
      await add(title);

      expect(await find(title)).toEqual([
        expect.objectContaining({ title, exact: true }),
      ]);
    });

    it.each([
      ["a hamza", "احلام", "أحلام"],
      ["vowel marks", "محمد", "مُحَمَّد"],
      ["Hebrew points", "שלום", "שָׁלוֹם"],
    ])(
      "finds a title saved without %s that the query has",
      async (_, title, query) => {
        await add(title);

        expect(await find(query)).toEqual([
          expect.objectContaining({ title, exact: true }),
        ]);
      },
    );

    it("finds a Persian title by its unfinished last word, joiner and all", async () => {
      await add("فیلم می\u{200c}خواهم زنده بمانم");

      const hits = await find("فیلم می\u{200c}خوا");

      expect(hits).toHaveLength(1);
    });

    it("finds a title saved without the joiner that the query has", async () => {
      await add("فیلم میخواهم زنده بمانم و دوباره");

      const hits = await find("می\u{200c}خوا");

      expect(hits).toHaveLength(1);
    });

    it("finds a word typed against an emoji", async () => {
      await add("A long story about love in the city");

      expect(await find("love\u{2764}\u{fe0f}")).toHaveLength(1);
    });

    it("does not take a word without its mark for the same word", async () => {
      await add("ガス");
      await add("カス");

      const hits = await find("ガス");

      expect(hits.filter((hit) => hit.exact).map((hit) => hit.title)).toEqual([
        "ガス",
      ]);
    });

    it.each(["ʼ ŉ", "∖ ％ ＿", "a\u{200d}'b | !c", "\u{301} \u{200c}"])(
      "reads unusual signs as text, never as a query of the database: %s",
      async (query) => {
        await add("Dune");

        await expect(find(query)).resolves.toBeDefined();
      },
    );
  });

  it("brings the address of the poster, for the results page", async () => {
    await add("Dune", { imageUrl: "https://image.tmdb.org/t/p/w500/dune.jpg" });
    await add("Dune: Part Two");

    const hits = await find("dune");

    expect(hits.map((hit) => [hit.title, hit.imageUrl]).sort()).toEqual([
      ["Dune", "https://image.tmdb.org/t/p/w500/dune.jpg"],
      ["Dune: Part Two", null],
    ]);
  });

  it("finds a title by its words, without regard to case or accents", async () => {
    await add("Pokémon: La película");

    expect((await find("POKEMON pelicula")).map((hit) => hit.title)).toEqual([
      "Pokémon: La película",
    ]);
  });

  it("finds a title from the start of its last word", async () => {
    await add("One Piece");

    expect((await find("one pie")).map((hit) => hit.title)).toEqual([
      "One Piece",
    ]);
  });

  describe("letters that only the database folds, such as ł and ß (SAG-288)", () => {
    // Long titles, so the similarity is too low to find them: only the full-text match can.
    const polish = "Droga do miasta Łódź nocą w deszczu";
    const german = "Die lange Straße nach Hause am Abend";

    it.each([
      ["łodz", polish],
      ["Łódź", polish],
      ["łó", polish],
      ["łódź no", polish],
      ["Straße", german],
      ["straß", german],
      ["straße na", german],
    ])("finds a long title by %s", async (query, title) => {
      await add(polish);
      await add(german);

      const hits = await find(query);
      expect(hits.map((hit) => hit.title)).toEqual([title]);
      expect(hits[0]?.similarity).toBeLessThan(0.3);
    });

    it("still finds it typed without that letter", async () => {
      await add(polish);
      await add(german);

      expect((await find("lodz")).map((hit) => hit.title)).toEqual([polish]);
      expect((await find("strasse")).map((hit) => hit.title)).toEqual([german]);
    });

    it("takes a letter that folds into syntax as text, and leaves it out", async () => {
      await add("Dune");
      await add("Las arenas del planeta desierto de Herbert");

      // "ʼ" is a letter that folds into an apostrophe, a sign of the syntax of to_tsquery.
      const titles = async (query: string) =>
        (await find(query)).map((hit) => hit.title);
      expect(await titles("dune ʼ")).toEqual(["Dune"]);
      expect(await titles("ʼʼ dune")).toEqual(["Dune"]);
      expect(await titles("ʼ")).toEqual([]);
      expect(await titles("planeta ʼ des")).toEqual([
        "Las arenas del planeta desierto de Herbert",
      ]);
    });

    it("finds a word that folding splits, such as a fraction", async () => {
      await add("Las arenas del planeta desierto, parte ½ de Herbert");
      await add("Dune");

      // "½" folds into " 1/2", which the parser keeps as one piece.
      expect((await find("planeta ½")).map((hit) => hit.title)).toEqual([
        "Las arenas del planeta desierto, parte ½ de Herbert",
      ]);
    });
  });

  it("finds a title with a typo", async () => {
    await add("Pokémon");

    expect((await find("pokemn")).map((hit) => hit.title)).toEqual(["Pokémon"]);
  });

  it("finds a title by its original title", async () => {
    await add("Ataque a los Titanes", {
      type: "anime",
      originalTitle: "Shingeki no Kyojin",
    });

    const hits = await find("shingeki no kyojin");

    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ type: "anime", exact: true });
  });

  describe("by its name in the other language (SAG-49)", () => {
    // Each title is saved last in one language: "title" is that name, and the other one is only in
    // "titles".
    it("finds it by the words of that name, the last one unfinished", async () => {
      await add("Inside Out", { titles: { es: "Intensa-Mente" } }, "en");
      await add(
        "Money Heist",
        {
          originalTitle: "La casa de papel",
          titles: { es: "La casa de papel" },
        },
        "en",
      );
      await add("The Shining", { titles: { es: "El resplandor" } }, "en");

      const hits = await searchLocal(db, "resplan", undefined, "en");

      expect(hits.map((hit) => [hit.title, hit.titles])).toEqual([
        ["The Shining", { es: "El resplandor", en: "The Shining" }],
      ]);
    });

    it("takes that name, typed whole, as an exact match", async () => {
      await add("Inside Out", { titles: { es: "Intensa-Mente" } }, "en");
      await add("Intensa Mentira");

      const hits = await searchLocal(db, "intensa-mente", undefined, "en");

      expect(hits[0]).toMatchObject({ title: "Inside Out", exact: true });
    });

    it("finds it with a typo in that name, by similarity", async () => {
      await add("The Shining", { titles: { es: "El resplandor" } }, "en");

      const hits = await searchLocal(db, "el resplandro", undefined, "en");

      expect(hits.map((hit) => hit.title)).toEqual(["The Shining"]);
      expect(hits[0]?.similarity).toBeGreaterThan(0.3);
    });

    it("finds it by the English name of a title saved last in Spanish", async () => {
      await add("Intensa-Mente", {
        originalTitle: "Inside Out",
        titles: { en: "Inside Out Again" },
      });

      const hits = await searchLocal(db, "inside out again", undefined, "es");

      expect(hits[0]).toMatchObject({
        title: "Intensa-Mente",
        titles: { es: "Intensa-Mente", en: "Inside Out Again" },
        exact: true,
      });
    });
  });

  it("puts an exact title before a close one, then the most popular", async () => {
    await add("Dune Part Two", { popularity: 99 });
    await add("Dune", { popularity: 1 });
    await add("Dunes of Mars", { popularity: 50 });

    const hits = await find("dune");

    expect(hits[0]).toMatchObject({ title: "Dune", exact: true });
    expect(hits.map((hit) => hit.title)).toContain("Dune Part Two");
    expect(hits.slice(1).every((hit) => !hit.exact)).toBe(true);
  });

  it("filters by type", async () => {
    await add("Death Note", { type: "anime" });
    await add("Death Note", { type: "movie", year: 2006 });

    const anime = await find("death note", "anime");
    const movies = await find("death note", "movie");

    expect(anime.map((hit) => hit.type)).toEqual(["anime"]);
    expect(movies.map((hit) => hit.type)).toEqual(["movie"]);
    expect(await find("death note")).toHaveLength(2);
  });

  it("returns where the title comes from, to link it later", async () => {
    const id = await add("Matrix", {
      externalId: { provider: "tmdb", id: "movie/603" },
    });

    const [hit] = await find("matrix");

    expect(hit).toMatchObject({
      id,
      provider: "tmdb",
      externalId: "movie/603",
    });
  });

  it("never returns the titles people made themselves", async () => {
    await db
      .insert(mediaItems)
      .values({ type: "custom", title: "Matrix privado" });

    expect(await find("matrix")).toEqual([]);
  });

  it("finds nothing for text that matches nothing, or has no letters", async () => {
    await add("Dune");

    expect(await find("zzzzqqqq")).toEqual([]);
    expect(await find("!!! ???")).toEqual([]);
  });

  it("treats search operators as plain text", async () => {
    await add("Dune");

    await expect(find("dune | ( & ! :*")).resolves.toBeDefined();
    await expect(find("'; drop table media_items; --")).resolves.toEqual([]);
    expect((await find("dune")).length).toBe(1);
  });

  it("respects the limit", async () => {
    for (let i = 0; i < 5; i += 1) await add(`Dune ${i}`);

    expect(await find("dune", undefined, 3)).toHaveLength(3);
  });

  it("uses the five indexes instead of scanning the table (SAG-187, SAG-49)", async () => {
    await db.execute(sql`
      INSERT INTO media_items (type, title, original_title, titles, year, popularity)
      SELECT 'movie', 'Title ' || md5(g::text), 'Original ' || md5((g + 1)::text),
             jsonb_build_object('es', 'Titulo ' || md5((g + 2)::text), 'en', 'Name ' || md5((g + 3)::text)),
             2000, 1
      FROM generate_series(1, 5000) AS g
    `);
    await db.execute(sql`ANALYZE media_items`);

    // Runs the real query of `searchLocal` under EXPLAIN and keeps the plan.
    const plan: string[] = [];
    const explainer = {
      async execute(query: SQL) {
        const { rows } = await db.execute(sql`EXPLAIN ${query}`);
        plan.push(...rows.map((row) => String(row["QUERY PLAN"])));
        return { rows: [] };
      },
    };
    // A query of one form, and one with several of them (SAG-286).
    for (const query of ["pokemn", "أحلام  Ｄｕｎｅ"]) {
      plan.length = 0;
      await searchLocal(explainer, query, undefined, "es");

      const text = plan.join("\n");
      expect(text).not.toContain("Seq Scan on media_items");
      expect(text).toContain("BitmapOr");
      expect(text).toContain("media_items_search_vector_idx");
      expect(text).toContain("media_items_title_trgm_idx");
      expect(text).toContain("media_items_original_title_trgm_idx");
      expect(text).toContain("media_items_title_es_trgm_idx");
      expect(text).toContain("media_items_title_en_trgm_idx");
    }
  });
});
