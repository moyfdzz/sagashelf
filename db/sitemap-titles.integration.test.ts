import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  countSitemapTitleFiles,
  listSitemapTitles,
} from "../server/db/sitemap-titles";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

// SAG-236, ADR-074: the sitemap lists the titles a visitor may open, with the name of each language,
// the one of its address there (SAG-311, ADR-075). Never a title a person made for themselves
// (SAG-196) and never an adult one (ADR-058), the two rules of the page itself, so no address in
// the sitemap answers 404.

const { db, pool } = createTestDb();
const { newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
});

describe("listSitemapTitles", () => {
  it("lists the catalog titles with the name of each language, in the order they were saved, and never a custom or adult one", async () => {
    const matrix = await newMedia({
      type: "movie",
      title: "The Matrix",
      titles: { es: "Matrix", en: "The Matrix" },
      popularity: 50,
    });
    // No English name yet: the one saved last, as the page does.
    const dune = await newMedia({
      type: "book",
      title: "Duna",
      titles: { es: "Duna" },
      popularity: 80,
    });
    // An empty name counts as missing.
    const frieren = await newMedia({
      type: "anime",
      title: "Sousou no Frieren",
      titles: { es: "Frieren", en: "" },
      popularity: 10,
    });
    await newMedia({ type: "custom", title: "Mi fanzine", popularity: 99 });
    await newMedia({
      type: "movie",
      title: "Adult",
      adult: true,
      popularity: 99,
    });

    // Saved first, listed first, whatever the popularity.
    expect(await listSitemapTitles(db, 1)).toEqual([
      {
        id: matrix.id,
        type: "movie",
        titles: { en: "The Matrix", es: "Matrix" },
      },
      { id: dune.id, type: "book", titles: { en: "Duna", es: "Duna" } },
      {
        id: frieren.id,
        type: "anime",
        titles: { en: "Sousou no Frieren", es: "Frieren" },
      },
    ]);
    expect(await countSitemapTitleFiles(db)).toBe(1);
  });

  it("splits the titles into files in the order they were saved, and counts the files by the same rules", async () => {
    const first = await newMedia({ title: "A", popularity: 1 });
    const second = await newMedia({ title: "B", popularity: 9 });
    const third = await newMedia({ title: "C", popularity: 5 });
    await newMedia({ type: "custom", title: "Mía", popularity: 3 });
    await newMedia({ title: "Adult", adult: true, popularity: 3 });

    const ids = (file: number) =>
      listSitemapTitles(db, file, 2).then((rows) => rows.map((row) => row.id));
    expect(await ids(1)).toEqual([first.id, second.id]);
    expect(await ids(2)).toEqual([third.id]);
    expect(await ids(3)).toEqual([]);
    // Three titles listed, two to a file; the custom and the adult one are not counted.
    expect(await countSitemapTitleFiles(db, 2)).toBe(2);
    expect(await countSitemapTitleFiles(db, 3)).toBe(1);
  });

  it("counts one file for an empty catalog, so the index always lists one", async () => {
    expect(await countSitemapTitleFiles(db)).toBe(1);
  });
});
