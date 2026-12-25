import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/sagas.$slug";
import { headers, loader, meta } from "./sagas.$slug";
import type { SagaPage } from "~server/db/sagas";

const mocks = vi.hoisted(() => ({
  getOptionalUser: vi.fn(),
  getSagaBySlug: vi.fn(),
  getSagaProgress: vi.fn(),
  locale: "es",
}));

vi.mock("~server/auth/require", () => ({
  getOptionalUser: mocks.getOptionalUser,
}));
vi.mock("~server/auth/signed-in", () => ({
  // A session exists when the test gave `getOptionalUser` a person to answer.
  isSignedIn: async () =>
    Boolean(await mocks.getOptionalUser.getMockImplementation()?.()),
}));
vi.mock("~server/db/sagas", () => ({
  getSagaBySlug: mocks.getSagaBySlug,
  getSagaProgress: mocks.getSagaProgress,
}));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
  getPageCache: () => null,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({
    t: (key: string, options?: { title?: string; count?: number }) =>
      options?.title ? `${key}:${options.title}` : key,
  }),
  getLocale: () => mocks.locale,
}));

const mediaId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e70";

function saga(overrides: Partial<SagaPage> = {}): SagaPage {
  return {
    id: "saga-1",
    slug: "attack-on-titan",
    title: "Attack on Titan",
    titles: { es: "Ataque a los Titanes", en: "Attack on Titan" },
    members: [
      {
        qid: "Q1",
        format: "manga",
        labels: { en: "Attack on Titan" },
        year: 2009,
        position: 0,
        media: null,
        imageUrl: null,
      },
      {
        qid: "Q2",
        format: "anime",
        labels: {},
        year: 2013,
        position: 1,
        media: {
          id: mediaId,
          type: "anime",
          title: "Attack on Titan",
          titles: {},
        },
        imageUrl: null,
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  mocks.locale = "es";
  mocks.getOptionalUser.mockReset().mockResolvedValue(null);
  mocks.getSagaBySlug.mockReset().mockResolvedValue(saga());
  mocks.getSagaProgress.mockReset().mockResolvedValue(new Map());
});

const load = (slug: string, search = "", origin = "https://sagashelf.app") =>
  loader({
    params: { slug },
    request: new Request(
      `${origin}${mocks.locale === "es" ? "/es" : ""}/sagas/${slug}${search}`,
    ),
    context: {},
  } as unknown as Route.LoaderArgs);

async function thrownStatus(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (thrown) {
    return (thrown as { init?: { status: number } }).init?.status;
  }
  return undefined;
}

describe("the saga page loader (SAG-25)", () => {
  it("shows the saga in the language of the visitor, with its works grouped by format", async () => {
    const result = await load("attack-on-titan");

    expect(mocks.getSagaBySlug).toHaveBeenCalledWith(
      { fake: "database" },
      "attack-on-titan",
      null,
    );
    expect(result).toMatchObject({
      title: "Ataque a los Titanes",
      count: 2,
      canonicalUrl: "https://sagashelf.app/es/sagas/attack-on-titan",
      signedIn: false,
    });
    expect(result.groups.map((group) => group.format)).toEqual([
      "anime",
      "manga",
    ]);
  });

  it("is a 404 for an address that is not a slug, and for a saga that does not exist", async () => {
    expect(await thrownStatus(load("Not A Slug"))).toBe(404);
    expect(await thrownStatus(load("a".repeat(81)))).toBe(404);
    expect(mocks.getSagaBySlug).not.toHaveBeenCalled();

    mocks.getSagaBySlug.mockResolvedValue(null);
    expect(await thrownStatus(load("nothing-here"))).toBe(404);
  });

  it("asks for no entries of a visitor, and points them to sign in", async () => {
    const result = await load("attack-on-titan");

    expect(mocks.getSagaProgress).not.toHaveBeenCalled();
    expect(result.signedIn).toBe(false);
    expect(result.signInPath).toContain("/sign-in");
  });

  it("asks for the entries of the signed-in person, only for the titles it holds, and shows their progress", async () => {
    mocks.getOptionalUser.mockResolvedValue({ id: "user-1" });
    mocks.getSagaProgress.mockResolvedValue(
      new Map([[mediaId, { status: "completed", progress: 87, total: 87 }]]),
    );

    const result = await load("attack-on-titan");
    // Whether an adult title of the saga is linked is the setting of who looks (SAG-70).
    expect(mocks.getSagaBySlug).toHaveBeenCalledWith(
      { fake: "database" },
      "attack-on-titan",
      "user-1",
    );

    expect(mocks.getSagaProgress).toHaveBeenCalledWith(
      { fake: "database" },
      "user-1",
      [mediaId],
    );
    expect(result.totals).toEqual({ inCatalog: 1, completed: 1, percent: 100 });
    // Everything the catalog holds is finished, so there is nowhere to go on to.
    expect(result.hint).toBeNull();
  });

  it("offers the order of the story only when it differs from the release order", async () => {
    const same = await load("attack-on-titan", "?order=story");
    expect(same).toMatchObject({ canChooseOrder: false, order: "release" });

    const prequel = saga();
    prequel.members.push({
      qid: "Q3",
      format: "movie",
      labels: { en: "A prequel" },
      year: 2020,
      position: -1,
      media: null,
      imageUrl: null,
    });
    mocks.getSagaBySlug.mockResolvedValue(prequel);

    const release = await load("attack-on-titan");
    const story = await load("attack-on-titan", "?order=story");
    expect(release).toMatchObject({ canChooseOrder: true, order: "release" });
    expect(story).toMatchObject({ canChooseOrder: true, order: "story" });
    expect(story.hint?.label).toBe("A prequel");
    expect(release.hint?.label).toBe("Attack on Titan");
  });

  it("names the saga in English for an English visitor", async () => {
    mocks.locale = "en";

    const result = await load("attack-on-titan");

    expect(result.title).toBe("Attack on Titan");
    // Its own address, the English one (SAG-311).
    expect(result.canonicalUrl).toBe(
      "https://sagashelf.app/sagas/attack-on-titan",
    );
  });

  it("is private, because it shows what the person has done", () => {
    expect(headers()).toEqual({ "Cache-Control": "private, no-store" });
  });

  it("gives search engines the apex address whatever host served the page (SAG-236)", async () => {
    const result = await load(
      "attack-on-titan",
      "",
      "https://sagashelf-staging.example.workers.dev",
    );

    expect(result.canonicalUrl).toBe(
      "https://sagashelf.app/es/sagas/attack-on-titan",
    );
  });

  it("has a title, a description and a canonical address for the search engines", async () => {
    const loaderData = await load("attack-on-titan");

    const tags = meta({ loaderData } as unknown as Route.MetaArgs);

    expect(tags).toContainEqual({
      tagName: "link",
      rel: "canonical",
      href: "https://sagashelf.app/es/sagas/attack-on-titan",
    });
    expect(tags).toContainEqual({
      property: "og:url",
      content: "https://sagashelf.app/es/sagas/attack-on-titan",
    });
    expect(tags).toContainEqual({
      tagName: "link",
      rel: "alternate",
      hrefLang: "es",
      href: "https://sagashelf.app/es/sagas/attack-on-titan",
    });
    expect(tags).toContainEqual({
      tagName: "link",
      rel: "alternate",
      hrefLang: "en",
      href: "https://sagashelf.app/sagas/attack-on-titan",
    });
    expect(tags).toContainEqual({
      tagName: "link",
      rel: "alternate",
      hrefLang: "x-default",
      href: "https://sagashelf.app/sagas/attack-on-titan",
    });
    expect(tags.some((tag) => "title" in tag && tag.title)).toBe(true);
    expect(
      tags.some((tag) => "name" in tag && tag.name === "description"),
    ).toBe(true);
  });
});

describe("the share card and structured data of a saga (SAG-236)", () => {
  const work = (
    qid: string,
    year: number | null,
    position: number,
    imageUrl: string | null,
  ) => ({
    qid,
    format: "anime" as const,
    labels: { es: qid },
    year,
    position,
    media: {
      id: mediaId,
      type: "anime" as const,
      title: qid,
      titles: {},
    },
    imageUrl,
  });

  it("shows the cover of the first work that came out and has one, through the proxy", async () => {
    mocks.getSagaBySlug.mockResolvedValue(
      saga({
        members: [
          // First in the story, but it came out later.
          work(
            "Q-prequel",
            2020,
            0,
            "https://image.tmdb.org/t/p/w500/late.jpg",
          ),
          // The first to come out has no cover: the next one is taken.
          { ...work("Q-first", 2009, 1, null), media: null },
          work("Q-second", 2013, 2, "https://image.tmdb.org/t/p/w500/aot.jpg"),
        ],
      }),
    );

    const result = await load("attack-on-titan");

    expect(result.shareImageUrl).toBe(
      "https://sagashelf.app/img/tmdb/w500/aot.jpg",
    );
    expect(result.jsonLd).toEqual({
      "@context": "https://schema.org",
      "@type": "CreativeWorkSeries",
      name: "Ataque a los Titanes",
      url: "https://sagashelf.app/es/sagas/attack-on-titan",
      description: result.description,
      image: "https://sagashelf.app/img/tmdb/w500/aot.jpg",
    });
    const tags = meta({ loaderData: result } as unknown as Route.MetaArgs);
    expect(tags).toContainEqual({
      property: "og:image",
      content: "https://sagashelf.app/img/tmdb/w500/aot.jpg",
    });
    expect(tags).toContainEqual({
      name: "twitter:card",
      content: "summary_large_image",
    });
    expect(tags).toContainEqual({ "script:ld+json": result.jsonLd });
  });

  it("keeps the small card and no image when no work has a cover", async () => {
    const result = await load("attack-on-titan");

    expect(result.shareImageUrl).toBeNull();
    expect(result.jsonLd).not.toHaveProperty("image");
    const tags = meta({ loaderData: result } as unknown as Route.MetaArgs);
    expect(tags).toContainEqual({ name: "twitter:card", content: "summary" });
    expect(
      tags.some((tag) => "property" in tag && tag.property === "og:image"),
    ).toBe(false);
  });
});
