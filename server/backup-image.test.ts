import { describe, expect, it } from "vitest";

import backupWorkflow from "../.github/workflows/backup.yml?raw";
import compose from "../compose.yaml?raw";
import backupScript from "../scripts/db-backup.sh?raw";

/**
 * The daily backup (ADR-036) runs pg_dump with the production database address in its
 * environment. SAG-209 pins the image it runs to a digest and keeps the secrets in an
 * environment that only `main` may use; these tests keep both from slipping back.
 */
const pinned = /^postgres:\d+@sha256:[0-9a-f]{64}$/;

// The image of the db service, read the way scripts/db-backup.sh reads it.
function databaseImage(text: string) {
  const start = text.search(/^ {2}db:$/m);
  if (start === -1) return undefined;
  return /^\s*image:\s*(\S+)\s*$/m.exec(text.slice(start))?.[1];
}

describe("the Postgres image of compose.yaml (SAG-209)", () => {
  it("is pinned to a digest, so a changed tag cannot reach the backup", () => {
    expect(databaseImage(compose)).toMatch(pinned);
  });
});

describe("scripts/db-backup.sh", () => {
  it("runs only the image of compose.yaml, and stops first when it has no digest", () => {
    const runs = backupScript
      .split("\n")
      .filter((line) => /^\s*docker run\b/.test(line));

    expect(runs.length).toBeGreaterThan(0);
    for (const line of runs) expect(line).toContain('"$image"');
    expect(backupScript).not.toMatch(/postgres:\d/);

    // The guard: a check of the digest that exits, before the first docker run.
    const guard =
      /^if ! .*@sha256:\[0-9a-f\]\{64\}\$.*then\n(?:.*\n)*?\s+exit 1\nfi$/m.exec(
        backupScript,
      );
    expect(guard).not.toBeNull();
    expect(guard?.index ?? Infinity).toBeLessThan(
      backupScript.search(/^\s*docker run\b/m),
    );
  });
});

describe(".github/workflows/backup.yml", () => {
  it("reads its secrets from the backup environment, recorded as no deployment", () => {
    expect(backupWorkflow).toMatch(
      /\n {4}environment:\n {6}name: backup\n {6}deployment: false\n/,
    );
  });
});
