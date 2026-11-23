import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  appliedProblems,
  destructiveWords,
  frozenProblems,
  lastAppliedTag,
  manifestProblems,
  migrationHash,
  migrationsMarkdown,
  newEntries,
  pendingEntries,
  type MigrationSet,
} from "./migration-files";

const a = { idx: 0, when: 100, tag: "0000_a" };
const b = { idx: 1, when: 200, tag: "0001_b" };
const c = { idx: 2, when: 300, tag: "0002_c" };

const base: MigrationSet = {
  entries: [a, b],
  sql: { "0000_a": "create table a ();", "0001_b": "create table b ();" },
};

describe("the committed migration files", () => {
  it("each has its hash in drizzle/applied-sha256.json, unchanged", () => {
    const manifest = JSON.parse(
      readFileSync(join("drizzle", "applied-sha256.json"), "utf8"),
    ) as Record<string, string>;
    const files = Object.fromEntries(
      readdirSync("drizzle")
        .filter((name) => name.endsWith(".sql"))
        .map((name) => [name, readFileSync(join("drizzle", name), "utf8")]),
    );
    expect(manifestProblems(manifest, files)).toEqual([]);
  });
});

describe("manifestProblems", () => {
  it("names a new file with the line to add, a changed one and a missing one", () => {
    const hash = migrationHash("x");
    expect(
      manifestProblems(
        { "0000_a.sql": hash, "0001_b.sql": hash, "0003_d.sql": hash },
        { "0000_a.sql": "x", "0001_b.sql": "y", "0002_c.sql": "z" },
      ),
    ).toEqual([
      "0001_b.sql changed (hash " +
        migrationHash("y") +
        "). An applied migration is never edited: write a new one",
      `0002_c.sql has no hash: add "0002_c.sql": "${migrationHash("z")}" to drizzle/applied-sha256.json`,
      "0003_d.sql is listed but missing",
    ]);
  });

  it("reads Windows line endings as Unix ones", () => {
    expect(migrationHash("a;\r\nb;\r\n")).toBe(migrationHash("a;\nb;\n"));
  });
});

describe("frozenProblems", () => {
  it("accepts main's migrations unchanged plus newer ones at the end", () => {
    const next = {
      entries: [a, b, c],
      sql: { ...base.sql, "0002_c": "create table c ();" },
    };
    expect(frozenProblems(base, next)).toEqual([]);
    expect(newEntries(base, next)).toEqual([c]);
  });

  it("refuses an edited, removed, reordered, missing or older migration", () => {
    expect(
      frozenProblems(base, {
        entries: [a, b],
        sql: { ...base.sql, "0001_b": "drop table a;" },
      }),
    ).toEqual(["0001_b.sql changed or is missing"]);
    expect(
      frozenProblems(base, {
        entries: [a, b],
        sql: { "0000_a": "create table a ();" },
      }),
    ).toEqual(["0001_b.sql changed or is missing"]);
    expect(frozenProblems(base, { entries: [b, a], sql: base.sql })).toEqual([
      "0000_a is no longer number 0 of the journal, or its timestamp changed",
      "0001_b is no longer number 1 of the journal, or its timestamp changed",
    ]);
    expect(
      frozenProblems(base, {
        entries: [a, { ...b, when: 250 }],
        sql: base.sql,
      }),
    ).toEqual([
      "0001_b is no longer number 1 of the journal, or its timestamp changed",
    ]);
    expect(frozenProblems(base, { entries: [a, b, c], sql: base.sql })).toEqual(
      ["0002_c.sql is in the journal but not in drizzle/"],
    );
    expect(
      frozenProblems(base, {
        entries: [a, b, { ...c, when: 150 }],
        sql: { ...base.sql, "0002_c": "select 1;" },
      }),
    ).toEqual(["0002_c is older than 0001_b: drizzle-kit would skip it"]);
    // drizzle-kit runs only a migration strictly newer than the last applied one.
    expect(
      frozenProblems(base, {
        entries: [a, b, { ...c, when: 200 }],
        sql: { ...base.sql, "0002_c": "select 1;" },
      }),
    ).toEqual(["0002_c is older than 0001_b: drizzle-kit would skip it"]);
  });

  it("refuses a renamed migration with the same timestamp", () => {
    expect(
      frozenProblems(base, {
        entries: [a, { ...b, tag: "0001_renamed" }],
        sql: { ...base.sql, "0001_renamed": "create table b ();" },
      }),
    ).toEqual([
      "0001_b is no longer number 1 of the journal, or its timestamp changed",
    ]);
  });
});

describe("pendingEntries and lastAppliedTag", () => {
  it("follow drizzle-kit: everything after the newest created_at", () => {
    expect(pendingEntries([a, b, c], null)).toEqual([a, b, c]);
    expect(pendingEntries([a, b, c], 200)).toEqual([c]);
    expect(pendingEntries([a, b, c], 300)).toEqual([]);
    expect(lastAppliedTag([a, b, c], null)).toBe("none");
    expect(lastAppliedTag([a, b, c], 200)).toBe("0001_b");
    expect(lastAppliedTag([a, b, c], 999)).toBe(
      "unknown (created_at 999 is not in this journal)",
    );
  });
});

describe("appliedProblems", () => {
  const row = (sql: string, createdAt: number) => ({
    hash: createHash("sha256").update(sql).digest("hex"),
    createdAt,
  });

  it("accepts a database whose migrations are these files, with either line ending", () => {
    expect(appliedProblems(base, [])).toEqual([]);
    expect(
      appliedProblems(base, [
        row("create table a ();", 100),
        row("create table b ();", 200),
      ]),
    ).toEqual([]);
    const lf = { entries: [a], sql: { "0000_a": "create table a ();\n" } };
    expect(appliedProblems(lf, [row("create table a ();\r\n", 100)])).toEqual(
      [],
    );
  });

  it("stops on a migration this folder does not have, or one edited after it was applied", () => {
    expect(
      appliedProblems(base, [
        row("create table a ();", 100),
        row("create table z ();", 250),
      ]),
    ).toEqual([
      "the database has a migration this drizzle/ does not (created_at 250): another branch's migration was applied here",
    ]);
    expect(
      appliedProblems(base, [
        row("create table a ();", 100),
        row("create table old_b ();", 200),
      ]),
    ).toEqual([
      "0001_b.sql changed after it was applied here: an applied migration is never edited, write a new one",
    ]);
    expect(
      appliedProblems({ entries: [a, b], sql: { "0000_a": "x" } }, [
        row("y", 200),
      ]),
    ).toEqual([
      "the database has a migration this drizzle/ does not (created_at 200): another branch's migration was applied here",
    ]);
  });
});

describe("destructiveWords", () => {
  it("finds what changes or deletes data", () => {
    expect(destructiveWords('DROP TABLE "a";')).toEqual(["DROP"]);
    expect(destructiveWords("delete from a where x;")).toEqual(["DELETE"]);
    expect(destructiveWords("UPDATE a SET x = 1;")).toEqual(["UPDATE"]);
    expect(destructiveWords("TRUNCATE a;")).toEqual(["TRUNCATE"]);
    expect(
      destructiveWords('ALTER TABLE "a" ALTER COLUMN "x" SET DATA TYPE text;'),
    ).toEqual(["ALTER ... TYPE"]);
    expect(
      destructiveWords(
        'ALTER TABLE "a" ALTER COLUMN "x" TYPE integer USING x::integer;',
      ),
    ).toEqual(["ALTER ... TYPE"]);
    expect(
      destructiveWords('ALTER TABLE "a" ALTER COLUMN "my col" TYPE bigint;'),
    ).toEqual(["ALTER ... TYPE"]);
    expect(
      destructiveWords(
        "MERGE INTO a USING b ON true WHEN MATCHED THEN DO NOTHING;",
      ),
    ).toEqual(["MERGE"]);
  });

  it("is not blinded by -- inside a block comment or a string", () => {
    expect(destructiveWords("/* note -- old */ DROP TABLE x;")).toEqual([
      "DROP",
    ]);
    expect(destructiveWords("SELECT '--'; DELETE FROM t;")).toEqual(["DELETE"]);
    expect(destructiveWords("SELECT '/*'; TRUNCATE t; SELECT '*/';")).toEqual([
      "TRUNCATE",
    ]);
    expect(
      destructiveWords("COMMENT ON TABLE a IS 'it''s safe to drop';"),
    ).toEqual([]);
  });

  it("ignores comments and the ON DELETE / ON UPDATE of a foreign key", () => {
    expect(
      destructiveWords(
        [
          "-- drop nothing here",
          "/* delete, update */",
          'ALTER TABLE "a" ADD COLUMN "x" text;',
          'ALTER TABLE "a" ADD CONSTRAINT "f" FOREIGN KEY ("u") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;',
          'CREATE TYPE "public"."kind" AS ENUM(\'a\');',
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("finds none in the latest committed migration, an added column", () => {
    expect(
      destructiveWords(
        readFileSync(join("drizzle", "0043_library_favorited_at.sql"), "utf8"),
      ),
    ).toEqual([]);
  });
});

describe("migrationsMarkdown", () => {
  it("shows each migration's SQL and marks a destructive one", () => {
    expect(
      migrationsMarkdown("To apply", [a, b], {
        "0000_a": "create table a ();\n",
        "0001_b": "drop table a;",
      }),
    ).toBe(
      [
        "### To apply",
        "",
        "#### 0000_a",
        "",
        "~~~~sql",
        "create table a ();",
        "~~~~",
        "",
        "#### 0001_b (changes or deletes data: DROP)",
        "",
        "~~~~sql",
        "drop table a;",
        "~~~~",
        "",
      ].join("\n"),
    );
    expect(migrationsMarkdown("To apply", [], {})).toBe(
      "### To apply\n\nNone.\n",
    );
  });
});
