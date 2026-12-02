import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { saveMedia } from "../server/db/media-store";
import { proposeSagaDrafts } from "../server/db/saga-drafts";
import {
  auditLog,
  deletedSagas,
  sagas,
  sagaWikidataMembers,
} from "../server/db/schema";
import {
  findSagaSyncWork,
  getSagaBySlug,
  getSagasOfMedia,
  saveSagas,
} from "../server/db/sagas";
import {
  addSagaMember,
  createSaga,
  deleteSaga,
  listSagasForAdmin,
} from "../server/db/sagas-admin";
import { saveWikidata } from "../server/db/wikidata-store";
import type { WikidataItem } from "../server/providers/wikidata/map";
import { createTestDb } from "./test-database";
import { factories, failsWith } from "./test-helpers";

// Deleting a saga from the list of the administration, and why it does not come back (SAG-312).
const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE media_items, wikidata_items, wikidata_links, sagas, deleted_sagas, audit_log, users RESTART IDENTITY CASCADE`,
  );
});

const item = (
  overrides: Partial<WikidataItem> & { qid: string },
): WikidataItem => ({
  labels: {},
  format: "other",
  ids: {},
  franchises: [],
  basedOn: [],
  year: null,
  detailed: true,
  ...overrides,
});

const entry = {
  slug: "attack-on-titan",
  titles: { es: "Ataque a los Titanes", en: "Attack on Titan" },
  hash: "h1",
  members: ["Q1", "Q2"],
};

async function fileSaga() {
  await saveSagas(db, [entry]);
  const [row] = await db.select().from(sagas);
  if (!row) throw new Error("The saga was not saved");
  return row.id;
}

/** Two titles of the catalog that Wikidata puts in the franchise Q500, as in the drafts' tests. */
async function franchise() {
  const ids: string[] = [];
  for (const index of [0, 1]) {
    ids.push(
      await saveMedia(db, {
        type: "anime",
        title: `Title ${index}`,
        originalTitle: null,
        year: 2000 + index,
        synopsis: {},
        imageUrl: null,
        status: "finished",
        popularity: 1,
        externalId: { provider: "tmdb", id: `tv/${100 + index}` },
      }),
    );
  }
  await saveWikidata(db, {
    titles: ids.map((mediaId, index) => ({ mediaId, qid: `Q${10 + index}` })),
    items: [
      item({ qid: "Q10", format: "anime", year: 2000, franchises: ["Q500"] }),
      item({ qid: "Q11", format: "manga", year: 1995, franchises: ["Q500"] }),
      item({ qid: "Q500", format: "franchise", labels: { en: "Café" } }),
    ],
  });
}

describe("deleting a saga", () => {
  it("takes the saga and its works away in one statement, and writes who did it", async () => {
    const admin = await newUser();
    const id = await fileSaga();

    expect(await deleteSaga(db, id, admin.id)).toBe(true);

    expect(await db.select().from(sagas)).toEqual([]);
    expect(await db.select().from(sagaWikidataMembers)).toEqual([]);
    expect(await listSagasForAdmin(db)).toEqual([]);
    expect(await db.select().from(auditLog)).toMatchObject([
      {
        actorId: admin.id,
        action: "saga.delete",
        targetType: "saga",
        targetId: id,
        metadata: { slug: "attack-on-titan" },
      },
    ]);
  });

  it("says false and writes nothing for a saga that does not exist, or the second time", async () => {
    const admin = await newUser();
    const id = await fileSaga();
    await deleteSaga(db, id, admin.id);

    expect(await deleteSaga(db, id, admin.id)).toBe(false);
    expect(
      await deleteSaga(db, "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f", admin.id),
    ).toBe(false);
    expect(await db.select().from(auditLog)).toHaveLength(1);
    expect(await db.select().from(deletedSagas)).toHaveLength(1);
  });

  it("takes a published saga off its page and off the badge of its titles", async () => {
    const admin = await newUser();
    const id = await fileSaga();
    await saveWikidata(db, {
      titles: [],
      items: [
        item({
          qid: "Q2",
          labels: { en: "Two" },
          format: "anime",
          year: 2013,
          ids: { tmdb_tv: "1429" },
        }),
      ],
    });
    const media = await saveMedia(db, {
      type: "anime",
      title: "Attack on Titan",
      originalTitle: null,
      year: 2013,
      synopsis: {},
      imageUrl: null,
      status: "finished",
      popularity: 1,
      externalId: { provider: "tmdb", id: "tv/1429" },
    });
    expect(await getSagasOfMedia(db, media)).toHaveLength(1);

    await deleteSaga(db, id, admin.id);

    expect(await getSagaBySlug(db, "attack-on-titan", null)).toBeNull();
    expect(await getSagasOfMedia(db, media)).toEqual([]);
  });
});

describe("a deleted saga does not come back by itself", () => {
  it("is never saved again by the sync of the curated file, even when its entry changes", async () => {
    const admin = await newUser();
    await deleteSaga(db, await fileSaga(), admin.id);

    const work = await findSagaSyncWork(
      db,
      [{ slug: entry.slug, hash: "h2" }],
      [],
    );
    await saveSagas(db, [{ ...entry, hash: "h2" }]);

    expect(work.changedSlugs).toEqual([]);
    expect(await db.select().from(sagas)).toEqual([]);
  });

  it("keeps the rest of the curated file in sync", async () => {
    const admin = await newUser();
    await deleteSaga(db, await fileSaga(), admin.id);

    const work = await findSagaSyncWork(
      db,
      [
        { slug: entry.slug, hash: "h1" },
        { slug: "dune", hash: "d1" },
      ],
      [],
    );

    expect(work.changedSlugs).toEqual(["dune"]);
  });

  it("is never proposed again as a draft of Wikidata, and the record names its franchise", async () => {
    const admin = await newUser();
    await franchise();
    expect(await proposeSagaDrafts(db)).toBe(1);
    const [draft] = await db.select().from(sagas);
    if (!draft) throw new Error("The draft was not proposed");

    await deleteSaga(db, draft.id, admin.id);

    expect(await proposeSagaDrafts(db)).toBe(0);
    expect(await db.select().from(sagas)).toEqual([]);
    expect(await db.select().from(deletedSagas)).toMatchObject([
      { slug: "cafe", franchiseQid: "Q500" },
    ]);
    expect(
      (await db.select().from(auditLog)).find(
        (row) => row.action === "saga.delete",
      )?.metadata,
    ).toEqual({ slug: "cafe", franchise: "Q500" });
  });

  it("lets an administrator make a saga with the same address again, which the file never saves over", async () => {
    const admin = await newUser();
    await deleteSaga(db, await fileSaga(), admin.id);

    const id = await createSaga(db, {
      slug: entry.slug,
      titles: { es: "Otra", en: "Another" },
      actorId: admin.id,
    });
    await saveSagas(db, [{ ...entry, hash: "h3" }]);

    expect(id).not.toBeNull();
    expect(await db.select().from(sagas)).toMatchObject([
      { title: "Another", origin: "admin", sourceHash: null },
    ]);
  });

  it("keeps the franchise remembered when a saga of the same address is deleted again", async () => {
    const admin = await newUser();
    await franchise();
    await proposeSagaDrafts(db);
    const [draft] = await db.select().from(sagas);
    if (!draft) throw new Error("The draft was not proposed");
    await deleteSaga(db, draft.id, admin.id);
    const again = await createSaga(db, {
      slug: "cafe",
      titles: { es: "C", en: "C" },
      actorId: admin.id,
    });
    if (!again) throw new Error("The saga was not created");

    expect(await deleteSaga(db, again, admin.id)).toBe(true);

    expect(await db.select().from(deletedSagas)).toMatchObject([
      { slug: "cafe", franchiseQid: "Q500" },
    ]);
    expect(await proposeSagaDrafts(db)).toBe(0);
  });
});

describe("what a deleted saga leaves behind (SAG-312's review)", () => {
  it("keeps Wikidata from proposing the franchise of the works of a deleted saga of the file", async () => {
    const admin = await newUser();
    await franchise();
    // A curated saga with one of the franchise's works keeps it from being proposed.
    await saveSagas(db, [{ ...entry, members: ["Q11"] }]);
    expect(await proposeSagaDrafts(db)).toBe(0);
    const [curated] = await db.select().from(sagas);
    if (!curated) throw new Error("The saga was not saved");

    await deleteSaga(db, curated.id, admin.id);

    expect(await proposeSagaDrafts(db)).toBe(0);
    expect(await db.select().from(deletedSagas)).toMatchObject([
      {
        slug: entry.slug,
        origin: "file",
        franchiseQid: null,
        memberQids: ["Q11"],
      },
    ]);
  });

  it("lets the file save an address that only a deleted draft of Wikidata had", async () => {
    const admin = await newUser();
    await franchise();
    await proposeSagaDrafts(db);
    const [draft] = await db.select().from(sagas);
    if (!draft) throw new Error("The draft was not proposed");
    await deleteSaga(db, draft.id, admin.id);

    const work = await findSagaSyncWork(db, [{ slug: "cafe", hash: "c1" }], []);
    await saveSagas(db, [
      { slug: "cafe", titles: { es: "C", en: "C" }, hash: "c1", members: [] },
    ]);

    expect(work.changedSlugs).toEqual(["cafe"]);
    expect(await db.select().from(sagas)).toMatchObject([
      { slug: "cafe", origin: "file" },
    ]);
  });

  it("keeps the address of a saga made on the screen out of the file, and remembers the strongest owner", async () => {
    const admin = await newUser();
    await franchise();
    await proposeSagaDrafts(db);
    const [draft] = await db.select().from(sagas);
    if (!draft) throw new Error("The draft was not proposed");
    await deleteSaga(db, draft.id, admin.id);
    const mine = await createSaga(db, {
      slug: "cafe",
      titles: { es: "C", en: "C" },
      actorId: admin.id,
    });
    if (!mine) throw new Error("The saga was not created");
    await addSagaMember(db, mine, "Q7", admin.id);

    await deleteSaga(db, mine, admin.id);

    expect(
      (await findSagaSyncWork(db, [{ slug: "cafe", hash: "c1" }], []))
        .changedSlugs,
    ).toEqual([]);
    expect(await db.select().from(deletedSagas)).toMatchObject([
      {
        slug: "cafe",
        origin: "admin",
        franchiseQid: "Q500",
        memberQids: ["Q10", "Q11", "Q7"],
      },
    ]);
  });
});

describe("a deleted saga is remembered by more than its works", () => {
  it("remembers the franchise of a draft whose works were all taken out before it was deleted", async () => {
    const admin = await newUser();
    await franchise();
    await proposeSagaDrafts(db);
    const [draft] = await db.select().from(sagas);
    if (!draft) throw new Error("The draft was not proposed");
    await db.execute(
      sql`DELETE FROM saga_wikidata_members WHERE saga_id = ${draft.id}::uuid`,
    );

    await deleteSaga(db, draft.id, admin.id);

    expect(await db.select().from(deletedSagas)).toMatchObject([
      { slug: "cafe", franchiseQid: "Q500", memberQids: [] },
    ]);
    expect(await proposeSagaDrafts(db)).toBe(0);
  });

  it("keeps a saga of the screen as the owner when a draft of Wikidata with its address is deleted later", async () => {
    const admin = await newUser();
    const mine = await createSaga(db, {
      slug: "cafe",
      titles: { es: "C", en: "C" },
      actorId: admin.id,
    });
    if (!mine) throw new Error("The saga was not created");
    await deleteSaga(db, mine, admin.id);
    await franchise();
    expect(await proposeSagaDrafts(db)).toBe(1);
    const [draft] = await db.select().from(sagas);
    expect(draft).toMatchObject({ slug: "cafe", origin: "wikidata" });

    await deleteSaga(db, draft?.id ?? "", admin.id);

    expect(await db.select().from(deletedSagas)).toMatchObject([
      { slug: "cafe", origin: "admin", franchiseQid: "Q500" },
    ]);
    expect(
      (await findSagaSyncWork(db, [{ slug: "cafe", hash: "c1" }], []))
        .changedSlugs,
    ).toEqual([]);
  });
});

describe("the list of deleted sagas", () => {
  it("keeps an address once", async () => {
    await db.execute(
      sql`INSERT INTO deleted_sagas (slug, origin) VALUES ('a', 'file')`,
    );

    expect(
      (
        await failsWith(
          db.execute(
            sql`INSERT INTO deleted_sagas (slug, origin) VALUES ('a', 'file')`,
          ),
        )
      ).constraint,
    ).toBe("deleted_sagas_pkey");
  });

  it("refuses a franchise that is not a Wikidata item", async () => {
    expect(
      (
        await failsWith(
          db.execute(
            sql`INSERT INTO deleted_sagas (slug, origin, franchise_qid) VALUES ('a', 'file', 'robot')`,
          ),
        )
      ).constraint,
    ).toBe("deleted_sagas_franchise_qid_check");
  });

  it("refuses an owner that is not on the list, and a work that is not a Wikidata item", async () => {
    expect(
      (
        await failsWith(
          db.execute(
            sql`INSERT INTO deleted_sagas (slug, origin) VALUES ('a', 'robot')`,
          ),
        )
      ).constraint,
    ).toBe("deleted_sagas_origin_check");
    for (const members of ["{Q1,x}", "{Q1,Q}", "{''}"]) {
      expect(
        (
          await failsWith(
            db.execute(
              sql`INSERT INTO deleted_sagas (slug, origin, member_qids) VALUES ('a', 'file', ${members}::text[])`,
            ),
          )
        ).constraint,
      ).toBe("deleted_sagas_member_qids_check");
    }
    await db.execute(
      sql`INSERT INTO deleted_sagas (slug, origin, member_qids) VALUES ('ok', 'file', '{Q1,Q22}')`,
    );
  });
});
