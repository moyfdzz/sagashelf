import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import * as schema from "../server/db/schema";

// Synthetic data shared by the local seed and the staging seed. Nothing here is a real person:
// the emails use the reserved `.test` domain and the Clerk ids are made up, all starting with
// `seed_` so the staging seed can find and remove them again.
const {
  activity,
  customEntries,
  follows,
  libraryEntries,
  likes,
  listItems,
  lists,
  mediaExternalIds,
  mediaItems,
  mediaParts,
  outbox,
  mediaWikidata,
  reports,
  sagaWikidataMembers,
  sagas,
  users,
  wikidataItems,
} = schema;

/** The id of the book Dune of the seed (a UUID v7 of 2024-06-10), which Lighthouse opens. */
export const seedDuneBookId = "01900000-0000-7000-8000-000000000001";

/** The id of the movie Dune of the seed, which has no synopsis: Lighthouse opens it too (SAG-328). */
export const seedDuneMovieId = "01900000-0000-7000-8000-000000000002";

/** Inserts the synthetic world into an empty database and returns a one-line summary. */
export async function insertSyntheticData(
  db: NodePgDatabase<typeof schema>,
): Promise<string> {
  const [ana, bruno, carla] = await db
    .insert(users)
    .values([
      {
        clerkId: "seed_ana",
        username: "ana_demo",
        displayName: "Ana (demo)",
        emailCanonical: "ana@example.test",
        locale: "es",
      },
      {
        clerkId: "seed_bruno",
        username: "bruno_demo",
        displayName: "Bruno (demo)",
        emailCanonical: "bruno@example.test",
        locale: "en",
      },
      {
        clerkId: "seed_carla",
        username: "carla_demo",
        displayName: "Carla (demo)",
        emailCanonical: "carla@example.test",
        privacy: "private",
      },
    ])
    .returning();

  const media = await db
    .insert(mediaItems)
    .values([
      {
        // A fixed id, so the address of its page is known before the seed runs: the Lighthouse
        // job of CI measures it (SAG-255, `lighthouserc.json`).
        id: seedDuneBookId,
        type: "book",
        title: "Dune",
        // Both languages, so its page is not taken for a title never asked in one of them.
        titles: { en: "Dune", es: "Dune" },
        year: 1965,
        status: "finished",
        popularity: 90,
        synopsis: {
          en: "A desert planet, a family and a war for spice.",
          es: "Un planeta desértico, una familia y una guerra por la especia.",
        },
      },
      {
        // Asked in both languages and given no synopsis by the provider, so its page describes
        // it by its type, year and creator (SAG-328).
        id: seedDuneMovieId,
        type: "movie",
        title: "Dune",
        titles: { en: "Dune", es: "Dune" },
        year: 2021,
        creators: ["Denis Villeneuve"],
        status: "finished",
        popularity: 85,
        synopsis: { en: "", es: "" },
      },
      {
        type: "movie",
        title: "Dune: Part Two",
        year: 2024,
        status: "finished",
        popularity: 88,
      },
      {
        type: "manga",
        title: "Attack on Titan",
        originalTitle: "Shingeki no Kyojin",
        year: 2009,
        status: "finished",
        popularity: 92,
      },
      {
        type: "anime",
        title: "Attack on Titan",
        originalTitle: "Shingeki no Kyojin",
        year: 2013,
        status: "finished",
        popularity: 95,
      },
      {
        type: "anime",
        title: "Pokémon",
        year: 1997,
        status: "ongoing",
        popularity: 80,
      },
      {
        type: "book",
        title: "Cien años de soledad",
        originalTitle: "Cien años de soledad",
        year: 1967,
        status: "finished",
        popularity: 70,
      },
      {
        type: "series",
        title: "Breaking Bad",
        year: 2008,
        status: "finished",
        popularity: 93,
      },
    ])
    .returning();
  const byTitle = (title: string, type: string) => {
    const item = media.find((i) => i.title === title && i.type === type);
    if (!item) throw new Error(`Seed title missing: ${title} (${type})`);
    return item;
  };

  const dune = byTitle("Dune", "book");
  const dune2021 = byTitle("Dune", "movie");
  const duneTwo = byTitle("Dune: Part Two", "movie");
  const aotManga = byTitle("Attack on Titan", "manga");
  const aotAnime = byTitle("Attack on Titan", "anime");
  const pokemon = byTitle("Pokémon", "anime");
  const breakingBad = byTitle("Breaking Bad", "series");

  await db.insert(mediaExternalIds).values([
    { mediaId: dune.id, provider: "isbn", externalId: "seed-isbn-0001" },
    { mediaId: dune2021.id, provider: "tmdb", externalId: "seed-tmdb-1" },
    { mediaId: duneTwo.id, provider: "tmdb", externalId: "seed-tmdb-2" },
    { mediaId: aotAnime.id, provider: "tmdb", externalId: "seed-tmdb-3" },
    { mediaId: aotAnime.id, provider: "wikidata", externalId: "seed-Q1" },
    {
      mediaId: breakingBad.id,
      provider: "tvmaze",
      externalId: "seed-tvmaze-1",
    },
  ]);

  const [season] = await db
    .insert(mediaParts)
    .values({ mediaId: breakingBad.id, kind: "season", number: 1 })
    .returning();
  await db.insert(mediaParts).values([
    {
      mediaId: breakingBad.id,
      kind: "episode",
      parentId: season.id,
      number: 1,
      title: "Pilot",
    },
    {
      mediaId: breakingBad.id,
      kind: "episode",
      parentId: season.id,
      number: 2,
      title: "Episode 2",
    },
    { mediaId: aotManga.id, kind: "volume", number: 1 },
    { mediaId: aotManga.id, kind: "volume", number: 2 },
  ]);

  const [duneSaga] = await db
    .insert(sagas)
    .values([
      { slug: "dune", title: "Dune" },
      { slug: "attack-on-titan", title: "Attack on Titan" },
    ])
    .returning();
  if (!duneSaga) throw new Error("Seed saga missing: dune");

  // The works of the saga Dune, so its page has something to show (SAG-255: Lighthouse measures
  // it). The QIDs are made up: high numbers that no item of Wikidata is meant to have.
  const duneWorks = [
    { qid: "Q990000001", media: dune, format: "book", year: 1965 },
    { qid: "Q990000002", media: dune2021, format: "movie", year: 2021 },
    { qid: "Q990000003", media: duneTwo, format: "movie", year: 2024 },
  ];
  await db.insert(wikidataItems).values(
    duneWorks.map((work) => ({
      qid: work.qid,
      labels: { es: work.media.title, en: work.media.title },
      format: work.format,
      year: work.year,
      detailsAt: new Date(),
    })),
  );
  await db
    .insert(mediaWikidata)
    .values(
      duneWorks.map((work) => ({ mediaId: work.media.id, qid: work.qid })),
    );
  await db.insert(sagaWikidataMembers).values(
    duneWorks.map((work, position) => ({
      sagaId: duneSaga.id,
      qid: work.qid,
      position,
    })),
  );

  await db.insert(libraryEntries).values([
    {
      userId: ana.id,
      mediaId: dune.id,
      status: "completed",
      progress: 1,
      score: 9,
      startedAt: "2026-01-05",
      finishedAt: "2026-02-10",
      visibility: "public",
    },
    { userId: ana.id, mediaId: pokemon.id, status: "planned" },
    {
      userId: bruno.id,
      mediaId: breakingBad.id,
      status: "in_progress",
      progress: 3,
      visibility: "public",
    },
    {
      userId: bruno.id,
      mediaId: aotAnime.id,
      status: "completed",
      score: 10,
      visibility: "friends",
    },
    {
      userId: carla.id,
      mediaId: dune2021.id,
      status: "dropped",
      notes: "Private note.",
      visibility: "private",
    },
  ]);

  // Part 2: custom entries, lists, social, moderation and the outbox.
  const [fanzine] = await db
    .insert(mediaItems)
    .values({ type: "custom", title: "Mi fanzine (demo)", year: 2025 })
    .returning();
  if (!fanzine) throw new Error("The demo custom title was not created");
  const [custom] = await db
    .insert(customEntries)
    .values({ mediaId: fanzine.id, ownerId: ana.id, kind: "book" })
    .returning();
  if (!custom) throw new Error("The demo custom entry was not created");

  const [scifi] = await db
    .insert(lists)
    .values({ ownerId: ana.id, title: "Ciencia ficción", visibility: "public" })
    .returning();
  if (!scifi) throw new Error("The demo list was not created");
  await db.insert(listItems).values([
    { listId: scifi.id, mediaId: dune.id, position: 0 },
    {
      listId: scifi.id,
      mediaId: dune2021.id,
      position: 1,
      note: "Mejor en pantalla grande.",
    },
  ]);

  await db.insert(follows).values([
    { followerId: ana.id, followeeId: bruno.id },
    { followerId: bruno.id, followeeId: ana.id },
    { followerId: carla.id, followeeId: ana.id },
  ]);

  const [event] = await db
    .insert(activity)
    .values({
      actorId: ana.id,
      type: "completed",
      mediaId: dune.id,
      payload: { score: 9 },
      visibility: "public",
    })
    .returning();
  if (!event) throw new Error("The demo activity was not created");
  await db.insert(likes).values({ userId: bruno.id, activityId: event.id });

  await db.insert(reports).values({
    reporterId: bruno.id,
    targetType: "custom_entry",
    targetId: custom.id,
    reason: "other",
    details: "Demo report for the moderation queue.",
  });
  await db.insert(outbox).values({
    type: "library.completed",
    payload: { user: "ana_demo", title: "Dune" },
    idempotencyKey: "seed-library-completed-1",
  });

  return `Seeded 3 users, ${media.length + 1} titles, 2 sagas (Dune with 3 works), 5 library entries, a list, 3 follows, an activity with a like, a report and an outbox event.`;
}
