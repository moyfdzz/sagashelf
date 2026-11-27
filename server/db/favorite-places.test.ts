import { describe, expect, it } from "vitest";

import { moveFavorite, pinFavorite, unpinFavorite } from "./favorite-places";

/**
 * What a write of the places answers when another write of the same person crossed it (SAG-275).
 * The races themselves cannot be made to happen on demand, so the database answers with the error
 * Postgres gives in each case, wrapped as Drizzle wraps it.
 */

const failing = (code: string) => ({
  execute: () =>
    Promise.reject(Object.assign(new Error("failed"), { cause: { code } })),
});

const writes = {
  pin: (db: never) => pinFavorite(db, "user-1", "media-1"),
  unpin: (db: never) => unpinFavorite(db, "user-1", "media-1"),
  move: (db: never) => moveFavorite(db, "user-1", "media-1", "up"),
};

describe("a write of the places that crossed another one", () => {
  it.each(
    Object.keys(writes).flatMap((name) =>
      [
        // Both renumbered from what they read: one place per person.
        "23505",
        // A pin met an unmark of the same title: only a favorite has a place.
        "23514",
        // Two renumberings locked the same rows in another order.
        "40P01",
      ].map((code) => [name, code] as const),
    ),
  )("answers conflict for %s when Postgres says %s", async (name, code) => {
    const write = writes[name as keyof typeof writes];
    expect(await write(failing(code) as never)).toBe("conflict");
  });

  it.each(Object.keys(writes))(
    "lets any other failure of %s through",
    async (name) => {
      const write = writes[name as keyof typeof writes];
      await expect(write(failing("08006") as never)).rejects.toThrow("failed");
    },
  );
});
