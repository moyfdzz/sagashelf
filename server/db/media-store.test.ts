import { describe, expect, it, vi } from "vitest";

import type { SqlExecutor } from "./clerk-sync";
import { saveMedia } from "./media-store";

describe("saveMedia and Google Books (SAG-67, ADR-073)", () => {
  it("refuses a title of Google Books before it writes anything", async () => {
    const execute = vi.fn();
    const db = { execute } as unknown as SqlExecutor;

    await expect(
      saveMedia(db, {
        type: "book",
        title: "Dune",
        originalTitle: null,
        year: 1990,
        synopsis: {},
        imageUrl: null,
        status: "unknown",
        popularity: 0,
        externalId: { provider: "google_books", id: "B1hSG45JCX4C" },
      }),
    ).rejects.toThrow("Google Books content is never saved");
    expect(execute).not.toHaveBeenCalled();
  });
});
