import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { listSitemapTitles } from "../server/db/sitemap-titles";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

// SAG-236, ADR-074: the sitemap lists the titles a visitor may open, by their English name, the one
// of the bare address (SAG-311, ADR-075). Never a
// title a person made for themselves (SAG-196) and never an adult one (ADR-058), the two rules of
// the page itself, so no address in the sitemap answers 404.

const { db, pool } = createTestDb();
const { newMedia } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users, media_items RESTART IDENTITY CASCADE`);
});

describe("listSitemapTitles", () => {
  it("lists the catalog titles by their English name, the most popular first, and never a custom or adult one", async () => {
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
    // An empty English name counts as missing.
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

    expect(await listSitemapTitles(db)).toEqual([
      { id: dune.id, type: "book", title: "Duna" },
      { id: matrix.id, type: "movie", title: "The Matrix" },
      { id: frieren.id, type: "anime", title: "Sousou no Frieren" },
    ]);
  });

  it("keeps the most popular when it must cut, in a stable order for equal popularity", async () => {
    const first = await newMedia({ title: "A", popularity: 5 });
    const second = await newMedia({ title: "B", popularity: 5 });
    await newMedia({ title: "C", popularity: 1 });

    const ids = [first.id, second.id].sort();
    expect((await listSitemapTitles(db, 2)).map((row) => row.id)).toEqual(ids);
  });
});
