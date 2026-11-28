import { describe, expect, it } from "vitest";

import {
  appliedStatus,
  gateStatus,
  migrationStatusContext,
  touchesMigrations,
} from "./migration-gate";

const branch = "feat/SAG-12-saga-page";
const migration = ["drizzle/0047_sagas.sql", "drizzle/meta/_journal.json"];
const code = ["app/routes/home.tsx", "docs/drizzle-notes.md"];

describe("touchesMigrations", () => {
  it("counts any file under drizzle/", () => {
    expect(touchesMigrations(["drizzle/applied-sha256.json"])).toBe(true);
    expect(touchesMigrations(migration)).toBe(true);
  });

  it("ignores files that only mention drizzle", () => {
    expect(touchesMigrations(code)).toBe(false);
    expect(touchesMigrations(["server/db/drizzle/x.ts"])).toBe(false);
    expect(touchesMigrations([])).toBe(false);
  });
});

describe("gateStatus", () => {
  it("turns a pull request without migrations green at once", () => {
    expect(gateStatus(code, [], branch)).toEqual({
      state: "success",
      description: "No migration in this pull request",
    });
  });

  it("leaves a pull request with a migration pending and names the branch", () => {
    expect(gateStatus(migration, [], branch)).toEqual({
      state: "pending",
      description: `Run Database migrations with pr_branch=${branch}`,
    });
  });

  it("never turns a commit the migration workflow marked back to pending", () => {
    const statuses = [
      { context: "Other check", state: "failure" },
      { context: migrationStatusContext, state: "success" },
      { context: migrationStatusContext, state: "pending" },
    ];
    expect(gateStatus(migration, statuses, branch)).toBeNull();
  });

  it("reads only the newest status of its own context", () => {
    const statuses = [
      { context: migrationStatusContext, state: "pending" },
      { context: migrationStatusContext, state: "success" },
    ];
    expect(gateStatus(migration, statuses, branch)?.state).toBe("pending");
  });

  it("ignores a green status of another context", () => {
    const statuses = [{ context: "Quality", state: "success" }];
    expect(gateStatus(migration, statuses, branch)?.state).toBe("pending");
  });

  it("keeps the description within 140 characters", () => {
    const long = `feat/SAG-1-${"x".repeat(200)}`;
    expect(gateStatus(migration, [], long)?.description).toHaveLength(140);
  });
});

describe("appliedStatus", () => {
  it("is green", () => {
    expect(appliedStatus().state).toBe("success");
  });
});
