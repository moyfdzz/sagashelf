import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { noindexFollowMeta, noindexMeta, shareMeta } from "./meta";

describe("shareMeta (SAG-236)", () => {
  const card = {
    pageTitle: "Dune | SagaShelf",
    title: "Dune",
    description: "Una saga en 3 obras.",
    canonicalUrl: "https://sagashelf.app/sagas/dune",
  };

  it("gives the title, the description, the canonical address and a small card without a picture", () => {
    expect(shareMeta(card)).toEqual([
      { title: "Dune | SagaShelf" },
      { name: "description", content: "Una saga en 3 obras." },
      { property: "og:description", content: "Una saga en 3 obras." },
      {
        tagName: "link",
        rel: "canonical",
        href: "https://sagashelf.app/sagas/dune",
      },
      { property: "og:type", content: "website" },
      { property: "og:title", content: "Dune" },
      { property: "og:url", content: "https://sagashelf.app/sagas/dune" },
      { name: "twitter:card", content: "summary" },
    ]);
  });

  it("gives a large card with the picture, and the type of a work", () => {
    const meta = shareMeta({
      ...card,
      imageUrl: "https://sagashelf.app/img/tmdb/w500/dune.jpg",
      ogType: "video.movie",
    });

    expect(meta).toContainEqual({
      property: "og:image",
      content: "https://sagashelf.app/img/tmdb/w500/dune.jpg",
    });
    expect(meta).toContainEqual({
      name: "twitter:card",
      content: "summary_large_image",
    });
    expect(meta).toContainEqual({
      property: "og:type",
      content: "video.movie",
    });
    expect(meta).not.toContainEqual({
      name: "twitter:card",
      content: "summary",
    });
  });

  it("leaves the description out when there is none, instead of an empty one", () => {
    const meta = shareMeta({ ...card, description: null });

    expect(
      meta.some((tag) => "name" in tag && tag.name === "description"),
    ).toBe(false);
    expect(
      meta.some(
        (tag) => "property" in tag && tag.property === "og:description",
      ),
    ).toBe(false);
  });
});

describe("noindexMeta (SAG-236)", () => {
  it("leaves a page out, following or not its links", () => {
    expect(noindexMeta).toEqual({
      name: "robots",
      content: "noindex, nofollow",
    });
    expect(noindexFollowMeta).toEqual({
      name: "robots",
      content: "noindex, follow",
    });
  });

  // A rule written once: a route that writes its own robots tag fails here.
  it("is the only robots tag the routes write", () => {
    const routes = readdirSync("app/routes")
      .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
      .map((name) => join("app/routes", name));
    expect(routes.length).toBeGreaterThan(50);

    const handWritten = routes.filter((path) =>
      /["']?name["']?\s*:\s*["']robots["']/.test(readFileSync(path, "utf8")),
    );
    expect(handWritten).toEqual([]);
  });
});
