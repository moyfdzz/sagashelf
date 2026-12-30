import { describe, expect, it } from "vitest";

import { staleForm } from "./stale-form";

const fields = ["name", "bio", "level"] as const;
const stored = {
  name: "Ana" as string | null,
  bio: null as string | null,
  level: "public",
  // Not a field of the form: it never comes back to the page.
  email: "ana@example.test",
  version: "v2",
};

describe("staleForm", () => {
  it("names the fields where the page does not hold what is saved now, in the order of the form", () => {
    const stale = staleForm(
      fields,
      { name: "Ana", bio: "Hola", level: "private" },
      stored,
    );

    expect(stale.differs).toEqual(["bio", "level"]);
  });

  it("gives back what was typed and the version of now", () => {
    const stale = staleForm(
      fields,
      { name: null, bio: "Hola", level: "public" },
      stored,
    );

    expect(stale).toEqual({
      version: "v2",
      differs: ["name", "bio"],
      typed: { name: null, bio: "Hola", level: "public" },
    });
  });

  it("tells a field that was emptied from a field the form left out", () => {
    // Emptied: it differs. Left out: it is what is saved, whatever that is.
    expect(staleForm(fields, { name: null }, stored)).toEqual({
      version: "v2",
      differs: ["name"],
      typed: { name: null, bio: null, level: "public" },
    });
    expect(staleForm(fields, {}, stored)).toEqual({
      version: "v2",
      differs: [],
      typed: { name: "Ana", bio: null, level: "public" },
    });
  });

  it("compares what a save would store, and still gives back what was typed", () => {
    // The rules of the form fill the bio in: it is no difference when that is what is saved.
    const sameAsSaved = staleForm(fields, { name: "Ana", bio: null }, stored, {
      name: "Ana",
      bio: null,
      level: "public",
    });
    const filledIn = staleForm(
      fields,
      { name: "Ana", level: "public" },
      { ...stored, bio: "Hola" },
      { name: "Ana", bio: "Otra", level: "public" },
    );

    expect(sameAsSaved.differs).toEqual([]);
    expect(filledIn).toMatchObject({
      differs: ["bio"],
      typed: { name: "Ana", bio: "Hola", level: "public" },
    });
  });

  it("carries nothing that is not a field of the form", () => {
    const stale = staleForm(
      fields,
      { name: "Ana", extra: "x" } as { name: string },
      stored,
    );

    expect(Object.keys(stale.typed)).toEqual(["name", "bio", "level"]);
  });
});
