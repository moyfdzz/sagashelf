import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getMediaDetail } from "../server/db/media-detail";
import { findProfile } from "../server/db/profile-lookup";
import { getSagaBySlug } from "../server/db/sagas";
import { searchLocal } from "../server/db/search-local";
import { isMissingLanguage } from "../server/media/import";
import { idFromSlug } from "../server/media/slug";
import {
  insertSyntheticData,
  seedDuneBookId,
  seedDuneMovieId,
} from "./seed-data";
import { createTestDb } from "./test-database";

// SAG-255 (ADR-083): the Lighthouse job of CI opens pages that read the synthetic data of the seed.
// A change to the seed that left one of them empty would make the job measure a 404, so each address
// of `lighthouserc.json` that reads the database is checked here against what the seed writes.

const { db, pool } = createTestDb();

const config = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "..", "lighthouserc.json"), "utf8"),
) as { ci: { collect: { url: string[] } } };
const paths = config.ci.collect.url.map((address) => new URL(address));
const pathOf = (prefix: string) => {
  const found = paths.find((url) => url.pathname.startsWith(prefix));
  if (!found)
    throw new Error(`lighthouserc.json measures no page under ${prefix}`);
  return found;
};

const emptyTheSeededTables = () =>
  db.execute(
    sql`TRUNCATE users, media_items, sagas, wikidata_items, outbox RESTART IDENTITY CASCADE`,
  );

beforeAll(async () => {
  await emptyTheSeededTables();
  await insertSyntheticData(db);
});

afterAll(async () => {
  // The later files start from empty tables, not from the seed.
  await emptyTheSeededTables();
  await pool.end();
});

describe("the pages Lighthouse measures with the seed (SAG-255)", () => {
  it("finds the title of its search", async () => {
    const query = pathOf("/search").searchParams.get("q") ?? "";
    expect(query).not.toBe("");

    const results = await searchLocal(db, query, undefined, "en");

    expect(results.length).toBeGreaterThan(0);
  });

  it("opens the book of the seed, which has a synopsis for its description", async () => {
    const id = idFromSlug(
      pathOf("/media/book/").pathname.split("/").pop() ?? "",
    );
    expect(id).toBe(seedDuneBookId);

    const detail = await getMediaDetail(db, seedDuneBookId, null);

    expect(detail).toMatchObject({ type: "book", title: "Dune" });
    expect(detail?.synopsis).toBeTruthy();
    // Known in both languages, so a visit does not ask a provider for the missing one first.
    for (const locale of ["en", "es"] as const) {
      expect(detail && isMissingLanguage(detail, locale)).toBe(false);
    }
  });

  it("opens the movie of the seed, which has no synopsis in any language (SAG-328)", async () => {
    const id = idFromSlug(
      pathOf("/media/movie/").pathname.split("/").pop() ?? "",
    );
    expect(id).toBe(seedDuneMovieId);

    const detail = await getMediaDetail(db, seedDuneMovieId, null);

    // Its page then describes it by its type, year and creator.
    expect(detail).toMatchObject({ type: "movie", year: 2021 });
    expect(detail?.creators.length).toBeGreaterThan(0);
    for (const locale of ["en", "es"] as const) {
      expect(detail?.synopsis[locale]).toBe("");
      expect(detail && isMissingLanguage(detail, locale)).toBe(false);
    }
  });

  it("opens a saga with its works", async () => {
    const slug = pathOf("/sagas/").pathname.split("/").pop() ?? "";

    const saga = await getSagaBySlug(db, slug, null);

    expect(saga?.members.length).toBeGreaterThan(0);
  });

  it("opens a profile a visitor may see whole", async () => {
    const username = pathOf("/u/").pathname.split("/").pop() ?? "";

    const profile = await findProfile(db, null, username);

    expect(profile?.view).toBe("full");
  });
});
