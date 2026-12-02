import { beforeEach, describe, expect, it, vi } from "vitest";

import { loader } from "./sitemap.xml";

const mocks = vi.hoisted(() => ({
  listSagas: vi.fn(),
  listSitemapTitles: vi.fn(),
}));

vi.mock("~server/db/sagas", () => ({ listSagas: mocks.listSagas }));
vi.mock("~server/db/sitemap-titles", () => ({
  listSitemapTitles: mocks.listSitemapTitles,
}));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
}));

beforeEach(() => {
  mocks.listSagas.mockReset().mockResolvedValue([]);
  mocks.listSitemapTitles.mockReset().mockResolvedValue([]);
});

describe("the loader of the sitemap (SAG-245, SAG-236)", () => {
  it("answers XML that a shared cache may keep, with the published sagas and the titles", async () => {
    mocks.listSagas.mockResolvedValue([{ slug: "naruto" }]);
    mocks.listSitemapTitles.mockResolvedValue([
      {
        id: "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
        type: "movie",
        title: "Matrix",
      },
    ]);

    const response = await loader();

    expect(response.headers.get("Content-Type")).toBe(
      "application/xml; charset=utf-8",
    );
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=3600");
    const xml = await response.text();
    expect(xml).toContain("<loc>https://sagashelf.app/sagas/naruto</loc>");
    expect(xml).toContain(
      "<loc>https://sagashelf.app/media/movie/matrix-0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f</loc>",
    );
    // The sagas by their Spanish order, like the list of sagas a visitor sees first.
    expect(mocks.listSagas.mock.calls[0]?.[1]).toEqual({
      search: "",
      locale: "es",
    });
    expect(mocks.listSitemapTitles).toHaveBeenCalledTimes(1);
  });
});
