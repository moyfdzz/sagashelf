import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/sitemap.$part";
import { loader as partLoader } from "./sitemap.$part";
import { loader } from "./sitemap.xml";

const mocks = vi.hoisted(() => ({
  listSagas: vi.fn(),
  listSitemapTitles: vi.fn(),
  countSitemapTitleFiles: vi.fn(),
}));

vi.mock("~server/db/sagas", () => ({ listSagas: mocks.listSagas }));
vi.mock("~server/db/sitemap-titles", () => ({
  listSitemapTitles: mocks.listSitemapTitles,
  countSitemapTitleFiles: mocks.countSitemapTitleFiles,
}));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
  getPageCache: () => null,
}));

const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

beforeEach(() => {
  mocks.listSagas.mockReset().mockResolvedValue([]);
  mocks.listSitemapTitles.mockReset().mockResolvedValue([]);
  mocks.countSitemapTitleFiles.mockReset().mockResolvedValue(1);
});

const part = (name: string) =>
  partLoader({ params: { part: name } } as unknown as Route.LoaderArgs);

function expectSitemapHeaders(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe(
    "application/xml; charset=utf-8",
  );
  expect(response.headers.get("Cache-Control")).toBe("public, max-age=3600");
}

describe("the sitemap index (SAG-311)", () => {
  it("answers XML that a shared cache may keep, with one file per part of the titles", async () => {
    mocks.countSitemapTitleFiles.mockResolvedValue(2);

    const response = await loader();

    expectSitemapHeaders(response);
    const xml = await response.text();
    expect(xml).toContain("<loc>https://sagashelf.app/sitemap/pages.xml</loc>");
    expect(xml).toContain(
      "<loc>https://sagashelf.app/sitemap/titles-2.xml</loc>",
    );
    expect(xml).not.toContain("titles-3");
  });
});

describe("a file of the sitemap (SAG-245, SAG-236, SAG-311)", () => {
  it("gives the pages with the published sagas, in both languages", async () => {
    mocks.listSagas.mockResolvedValue([{ slug: "naruto" }]);

    const response = await part("pages.xml");

    expectSitemapHeaders(response);
    const xml = await response.text();
    expect(xml).toContain("<loc>https://sagashelf.app/sagas/naruto</loc>");
    expect(xml).toContain("<loc>https://sagashelf.app/es/sagas/naruto</loc>");
    expect(mocks.listSagas.mock.calls[0]?.[1]).toEqual({
      search: "",
      locale: "es",
    });
    expect(mocks.listSitemapTitles).not.toHaveBeenCalled();
  });

  it("gives the titles of the file asked for", async () => {
    mocks.countSitemapTitleFiles.mockResolvedValue(2);
    mocks.listSitemapTitles.mockResolvedValue([
      { id, type: "movie", titles: { en: "The Matrix", es: "Matrix" } },
    ]);

    const response = await part("titles-2.xml");

    expectSitemapHeaders(response);
    const xml = await response.text();
    expect(xml).toContain(
      `<loc>https://sagashelf.app/media/movie/the-matrix-${id}</loc>`,
    );
    expect(xml).toContain(
      `<loc>https://sagashelf.app/es/media/movie/matrix-${id}</loc>`,
    );
    expect(mocks.listSitemapTitles).toHaveBeenCalledWith(
      { fake: "database" },
      2,
    );
  });

  it("answers the first file of titles even when the catalog is empty", async () => {
    const response = await part("titles-1.xml");

    expect(response.status).toBe(200);
  });

  it("answers 404 for a file of titles past the last, without the query of the titles", async () => {
    mocks.countSitemapTitleFiles.mockResolvedValue(2);

    expect((await part("titles-3.xml")).status).toBe(404);
    expect(mocks.listSitemapTitles).not.toHaveBeenCalled();
    expect((await part("titles-2.xml")).status).toBe(200);
  });

  it.each([
    "titles-0.xml",
    "titles-01.xml",
    "titles-10000.xml",
    "titles-1",
    "titles-x.xml",
    "pages",
    "Pages.xml",
    "sagas.xml",
    "my-pages.xml",
  ])("answers 404 for %s without asking the database", async (name) => {
    expect((await part(name)).status).toBe(404);
    expect(mocks.listSagas).not.toHaveBeenCalled();
    expect(mocks.listSitemapTitles).not.toHaveBeenCalled();
    expect(mocks.countSitemapTitleFiles).not.toHaveBeenCalled();
  });
});
