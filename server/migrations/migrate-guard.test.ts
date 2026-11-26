import { describe, expect, it, vi } from "vitest";

import { localDatabaseUrl } from "./database-target";
import { guardedMigrate, type MigrateSteps } from "./migrate-guard";

const remote =
  "postgresql://owner:s3cretpass@ep-quiet-1.neon.test/sagashelf_staging?sslmode=require";

function steps(over: Partial<MigrateSteps> = {}) {
  const lines: string[] = [];
  return {
    lines,
    say: (line: string) => {
      lines.push(line);
    },
    canAsk: true,
    readState: vi.fn(() =>
      Promise.resolve({ problems: [] as string[], pending: ["0045_new"] }),
    ),
    ask: vi.fn(() => Promise.resolve("sagashelf_staging")),
    migrate: vi.fn(() => 0),
    ...over,
  };
}

describe("guardedMigrate", () => {
  it("migrates a local database without asking or reading it first", async () => {
    const run = steps();

    expect(await guardedMigrate(localDatabaseUrl, run)).toBe(0);
    expect(run.migrate).toHaveBeenCalledWith(localDatabaseUrl);
    expect(run.readState).not.toHaveBeenCalled();
    expect(run.ask).not.toHaveBeenCalled();
    expect(run.lines).toEqual([
      "Migrating the LOCAL database sagashelf on 127.0.0.1.",
    ]);
  });

  it("gives back the exit code of drizzle-kit", async () => {
    const run = steps({ migrate: vi.fn(() => 3) });

    expect(await guardedMigrate(localDatabaseUrl, run)).toBe(3);
  });

  it("migrates a remote database after its name is typed, showing what changes", async () => {
    const run = steps({
      ask: vi.fn(() => Promise.resolve("  sagashelf_staging ")),
    });

    expect(await guardedMigrate(remote, run)).toBe(0);
    expect(run.migrate).toHaveBeenCalledWith(remote);
    expect(run.lines.join("\n")).toContain("ep-quiet-1.neon.test");
    expect(run.lines.join("\n")).toContain("sagashelf_staging");
    expect(run.lines.join("\n")).toContain("0045_new");
  });

  it.each(["", "production", "yes", "SAGASHELF_STAGING"])(
    "changes nothing when the answer is %j",
    async (answer) => {
      const run = steps({ ask: vi.fn(() => Promise.resolve(answer)) });

      expect(await guardedMigrate(remote, run)).toBe(1);
      expect(run.migrate).not.toHaveBeenCalled();
      expect(run.lines.at(-1)).toBe("Nothing was changed.");
    },
  );

  it("changes nothing when nobody can be asked, and says why", async () => {
    const run = steps({ canAsk: false });

    expect(await guardedMigrate(remote, run)).toBe(1);
    expect(run.ask).not.toHaveBeenCalled();
    expect(run.migrate).not.toHaveBeenCalled();
    expect(run.lines.join("\n")).toContain("needs a typed confirmation");
  });

  it("stops when the database disagrees with drizzle/", async () => {
    const run = steps({
      readState: vi.fn(() =>
        Promise.resolve({
          problems: ["another branch's migration was applied here"],
          pending: ["0045_new"],
        }),
      ),
    });

    expect(await guardedMigrate(remote, run)).toBe(1);
    expect(run.ask).not.toHaveBeenCalled();
    expect(run.migrate).not.toHaveBeenCalled();
    expect(run.lines.join("\n")).toContain("another branch's migration");
  });

  it("does nothing when no migration is pending", async () => {
    const run = steps({
      readState: vi.fn(() => Promise.resolve({ problems: [], pending: [] })),
    });

    expect(await guardedMigrate(remote, run)).toBe(0);
    expect(run.ask).not.toHaveBeenCalled();
    expect(run.migrate).not.toHaveBeenCalled();
  });

  it("does not repeat the driver's message when the database cannot be read", async () => {
    const run = steps({
      readState: vi.fn(() =>
        Promise.reject(new Error('password failed for user "owner"')),
      ),
    });

    expect(await guardedMigrate(remote, run)).toBe(1);
    expect(run.migrate).not.toHaveBeenCalled();
    expect(run.lines.join("\n")).not.toContain("owner");
  });

  it.each([
    ["28P01", " Error code: 28P01."],
    ["ENOTFOUND", " Error code: ENOTFOUND."],
    ["owner@db.test", ""],
    [undefined, ""],
  ])("shows the code %j of a failed read only if safe", async (code, shown) => {
    const run = steps({
      readState: vi.fn(() =>
        Promise.reject(Object.assign(new Error("no"), { code })),
      ),
    });

    await guardedMigrate(remote, run);

    expect(run.lines).toContain(
      `Could not read the database (check DATABASE_URL).${shown}`,
    );
  });

  it.each([
    ["confirmed", {}],
    ["cancelled", { ask: vi.fn(() => Promise.resolve("no")) }],
    ["not asked", { canAsk: false }],
  ])("never shows the address or the password (%s)", async (_name, over) => {
    const run = steps(over);

    await guardedMigrate(remote, run);

    const shown = run.lines.join("\n");
    expect(shown).not.toContain("s3cretpass");
    expect(shown).not.toContain("owner");
    expect(shown).not.toContain("postgresql://");
  });

  it("changes nothing with an address it cannot read", async () => {
    const run = steps();

    expect(await guardedMigrate(`psql '${remote}'`, run)).toBe(1);
    expect(run.readState).not.toHaveBeenCalled();
    expect(run.migrate).not.toHaveBeenCalled();
    expect(run.lines.join("\n")).not.toContain("s3cretpass");
  });
});
