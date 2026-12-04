import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { planClerkEvent, type ClerkEventLike } from "../server/auth/clerk-user";
import { accountSetupOf, usernameInUse } from "../server/db/account-setup";
import { applyClerkOperation } from "../server/db/clerk-sync";
import { outbox } from "../server/db/schema";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

// SAG-317: what the page of an account that is not ready reads, from the rows the real webhook
// writes, and the way out it offers (a new username sent through Clerk mirrors the account).

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE users, outbox, processed_webhooks RESTART IDENTITY CASCADE`,
  );
});

const t0 = Date.UTC(2026, 11, 4, 12, 0, 0);

function event(
  type: "user.created" | "user.updated",
  data: Record<string, unknown>,
  at = t0,
): ClerkEventLike {
  return {
    type,
    timestamp: at,
    data: {
      id: "user_new",
      username: "ana_reads",
      first_name: "Ana",
      last_name: null,
      image_url: "https://img.clerk.com/ana",
      locale: "es-MX",
      primary_email_address_id: "idn_1",
      email_addresses: [
        {
          id: "idn_1",
          email_address: "ana@example.test",
          verification: { status: "verified" },
        },
      ],
      updated_at: at,
      ...data,
    },
  };
}

let eventCounter = 0;
const apply = (e: ClerkEventLike) => {
  eventCounter += 1;
  return applyClerkOperation(db, `evt_${eventCounter}`, planClerkEvent(e));
};

describe("accountSetupOf", () => {
  it("is pending when the webhook has not arrived", async () => {
    expect(await accountSetupOf(db, "user_new")).toBe("pending");
  });

  it("is username for a reserved or look-alike name", async () => {
    expect(await apply(event("user.created", { username: "adm1n" }))).toBe(
      "rejected",
    );

    expect(await accountSetupOf(db, "user_new")).toBe("username");
  });

  it("is username when another account has the name", async () => {
    await newUser({ clerkId: "user_old", username: "ana_reads" });

    expect(await apply(event("user.created", {}))).toBe("rejected");

    expect(await accountSetupOf(db, "user_new")).toBe("username");
  });

  it("is registered when another account has the email, which a new name would not fix", async () => {
    await newUser({
      clerkId: "user_old",
      username: "someone_else",
      emailCanonical: "ana@example.test",
    });

    expect(await apply(event("user.created", {}))).toBe("rejected");

    expect(await accountSetupOf(db, "user_new")).toBe("registered");
  });

  it("is taken for a refusal from before SAG-317, which does not say which one collided", async () => {
    await db.insert(outbox).values({
      type: "clerk.user_rejected",
      payload: { clerkId: "user_new", reason: "taken" },
      idempotencyKey: "clerk:evt_old",
    });

    expect(await accountSetupOf(db, "user_new")).toBe("taken");
  });

  it("is email when no address is verified", async () => {
    await apply(
      event("user.created", {
        email_addresses: [
          {
            id: "idn_1",
            email_address: "ana@example.test",
            verification: { status: "unverified" },
          },
        ],
      }),
    );

    expect(await accountSetupOf(db, "user_new")).toBe("email");
  });

  it("reads the last refusal, and another person's refusal is not theirs", async () => {
    await apply(event("user.created", { username: "soporte" }));
    await newUser({
      clerkId: "user_old",
      username: "someone_else",
      emailCanonical: "ana@example.test",
    });
    await apply(event("user.updated", { username: "ana_reads" }, t0 + 1000));
    await apply(
      event("user.created", { id: "user_other", username: "staff_mx" }),
    );

    expect(await accountSetupOf(db, "user_new")).toBe("registered");
    expect(await accountSetupOf(db, "user_other")).toBe("username");
    expect(await accountSetupOf(db, "user_someone")).toBe("pending");
  });

  it("is ready once a new username mirrors the account, over the older refusal", async () => {
    await apply(event("user.created", { username: "adm1n" }));

    expect(
      await apply(event("user.updated", { username: "ana_reads" }, t0 + 1000)),
    ).toBe("applied");

    expect(await accountSetupOf(db, "user_new")).toBe("ready");
  });

  it("is erased for an erased account, whatever it was refused for before", async () => {
    await apply(event("user.created", { username: "adm1n" }));
    await newUser({ clerkId: "user_new", deletedAt: new Date(t0) });

    expect(await accountSetupOf(db, "user_new")).toBe("erased");
  });
});

describe("usernameInUse", () => {
  it("finds a name of any account, erased too, and only that exact name", async () => {
    await newUser({ username: "ana_reads" });
    await newUser({ username: "deleted-abc", deletedAt: new Date(t0) });

    expect(await usernameInUse(db, "ana_reads")).toBe(true);
    expect(await usernameInUse(db, "deleted-abc")).toBe(true);
    expect(await usernameInUse(db, "ana_read")).toBe(false);
  });
});
