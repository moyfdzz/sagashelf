import { describe, expect, it } from "vitest";

import { posterCard } from "./poster-card";

const entry = (type: string) => ({
  mediaId: "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
  title: "Dune",
  type,
  year: 2021,
  imageUrl: null,
  score: 8,
});

describe("posterCard", () => {
  it("links a catalog title to its page", () => {
    expect(posterCard(entry("movie"), "en").href).toBe(
      "/media/movie/dune-0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
    );
  });

  it("gives a custom title no link, since it has no page (SAG-19, SAG-237)", () => {
    expect(posterCard(entry("custom"), "en")).toEqual({
      href: null,
      title: "Dune",
      year: 2021,
      score: 8,
      poster: null,
    });
  });
});
