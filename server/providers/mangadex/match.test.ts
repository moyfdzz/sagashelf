import { describe, expect, it } from "vitest";

import type { MangadexManga } from "./map";
import { pickManga } from "./match";

const titanId = "304ceac3-8cdb-4fe7-acf7-2b6ff7a60613";
const otherId = "a1c7c817-4e59-43b7-9365-09675a149a6f";

const manga = (
  id: string,
  title: string,
  year: number | null,
  alts: string[] = [],
): MangadexManga => ({
  id,
  attributes: {
    title: { "ja-ro": title },
    altTitles: alts.map((alt, index) => ({
      [index % 2 ? "es-la" : "en"]: alt,
    })),
    year,
  },
});

describe("pickManga (SAG-297)", () => {
  const titan = manga(titanId, "Shingeki no Kyojin", 2009, [
    "Attack on Titan",
    "Ataque a los titanes",
  ]);

  it("takes the one manga of that year whose title or an alternative title is the name", () => {
    expect(
      pickManga([titan], { title: "Shingeki no Kyojin", year: 2009 }),
    ).toBe(titanId);
    expect(pickManga([titan], { title: "attack on titan", year: 2009 })).toBe(
      titanId,
    );
    expect(
      pickManga([titan], { title: "Ataque a los Titanes", year: 2009 }),
    ).toBe(titanId);
  });

  it("needs the year of the manga", () => {
    expect(
      pickManga([titan], { title: "Attack on Titan", year: 2010 }),
    ).toBeNull();
    const undated = manga(titanId, "Shingeki no Kyojin", null);
    expect(
      pickManga([undated], { title: "Shingeki no Kyojin", year: 2009 }),
    ).toBeNull();
  });

  it("never takes a manga whose name is only close to the one written", () => {
    const frieren = manga(titanId, "Sousou no Frieren", 2020);
    expect(pickManga([frieren], { title: "Frieren", year: 2020 })).toBeNull();
  });

  it("lists the row when two manga fit", () => {
    const again = manga(otherId, "Attack on Titan", 2009);
    expect(
      pickManga([titan, again], { title: "Attack on Titan", year: 2009 }),
    ).toBeNull();
  });

  it("never answers an id that is not one of MangaDex", () => {
    const bad = manga("not-an-id", "Attack on Titan", 2009);
    expect(
      pickManga([bad], { title: "Attack on Titan", year: 2009 }),
    ).toBeNull();
  });
});
