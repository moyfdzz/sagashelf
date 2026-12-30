import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { profileUpdateSchema } from "../server/account/profile-schema";
import { getProfile, setLocale, updateProfile } from "../server/db/profile";
import { users } from "../server/db/schema";
import { createTestDb } from "./test-database";
import { factories } from "./test-helpers";

const { db, pool } = createTestDb();
const { newUser } = factories(db);

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE users RESTART IDENTITY CASCADE`);
});

/** Runs the form data through the real schema, as the route does. */
const form = (input: Record<string, unknown>) =>
  profileUpdateSchema.parse(input);

/** The version a form drawn now would carry. */
async function versionOf(userId: string) {
  const profile = await getProfile(db, userId);
  if (!profile) throw new Error("The profile was not found");
  return profile.version;
}

/** Saves on the version the profile has now, for the tests that are not about versions. */
const save = async (userId: string, input: Record<string, unknown>) =>
  (await updateProfile(db, userId, form(input), await versionOf(userId)))
    ?.profile;

describe("getProfile", () => {
  it("returns the profile fields and nothing else", async () => {
    const ana = await newUser({ displayName: "Ana", bio: "Hola" });

    const profile = await getProfile(db, ana.id);

    expect(profile).toEqual({
      username: ana.username,
      displayName: "Ana",
      avatarUrl: null,
      hasOwnPicture: true,
      bio: "Hola",
      locale: "es",
      privacy: "public",
      timeZone: null,
      version: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
    expect(Object.keys(profile ?? {})).not.toContain("role");
    expect(Object.keys(profile ?? {})).not.toContain("clerkId");
    expect(Object.keys(profile ?? {})).not.toContain("emailCanonical");
  });

  it("is null for an id that does not exist and for a deleted account", async () => {
    const ana = await newUser();
    await db
      .update(users)
      .set({ deletedAt: new Date() })
      .where(eq(users.id, ana.id));

    expect(await getProfile(db, ana.id)).toBeNull();
    expect(
      await getProfile(db, "00000000-0000-7000-8000-000000000000"),
    ).toBeNull();
  });
});

describe("updateProfile", () => {
  it("changes only the fields that were sent", async () => {
    const ana = await newUser({ displayName: "Ana", bio: "Antes" });

    const profile = await save(ana.id, {
      bio: "  Después  ",
      privacy: "friends",
    });

    expect(profile).toMatchObject({
      displayName: "Ana",
      bio: "Después",
      privacy: "friends",
      locale: "es",
    });
  });

  it("clears a field sent empty", async () => {
    const ana = await newUser({ displayName: "Ana", bio: "Antes" });

    const profile = await save(ana.id, { displayName: "   ", bio: "" });

    expect(profile).toMatchObject({ displayName: null, bio: null });
  });

  it("changes the language", async () => {
    const ana = await newUser();

    expect(await save(ana.id, { locale: "en" })).toMatchObject({
      locale: "en",
    });
  });

  it("saves a time zone and clears it when none is chosen (SAG-214)", async () => {
    const ana = await newUser();

    expect(
      await save(ana.id, { timeZone: "America/Mexico_City" }),
    ).toMatchObject({ timeZone: "America/Mexico_City" });
    expect(await save(ana.id, { timeZone: "" })).toMatchObject({
      timeZone: null,
    });
  });

  it("writes nothing and returns the profile when nothing was sent", async () => {
    const ana = await newUser({ displayName: "Ana" });
    const before = (
      await db.select().from(users).where(eq(users.id, ana.id))
    )[0];

    const profile = await save(ana.id, {});

    expect(profile).toMatchObject({ displayName: "Ana" });
    const after = (
      await db.select().from(users).where(eq(users.id, ana.id))
    )[0];
    expect(after?.updatedAt).toEqual(before?.updatedAt);
  });

  it("touches only the row of the given user", async () => {
    const ana = await newUser({ displayName: "Ana" });
    const ben = await newUser({ displayName: "Ben" });

    await save(ana.id, { displayName: "Ana María" });

    expect(await getProfile(db, ben.id)).toMatchObject({ displayName: "Ben" });
  });

  it("never changes the role, the Clerk id, the email or the username", async () => {
    const ana = await newUser();
    const [before] = await db.select().from(users).where(eq(users.id, ana.id));

    await save(ana.id, { displayName: "Changed" });

    const [after] = await db.select().from(users).where(eq(users.id, ana.id));
    expect(after).toMatchObject({
      role: before?.role,
      clerkId: before?.clerkId,
      emailCanonical: before?.emailCanonical,
      username: before?.username,
      deletedAt: null,
    });
  });

  it("refuses at the schema a request that carries a field it must not change", () => {
    for (const field of [
      "role",
      "clerkId",
      "emailCanonical",
      "deletedAt",
      "id",
    ]) {
      expect(() => form({ displayName: "x", [field]: "admin" })).toThrow();
    }
  });

  it("does not change a deleted account, and says so", async () => {
    const ana = await newUser({ displayName: "Ana" });
    const version = await versionOf(ana.id);
    await db
      .update(users)
      .set({ deletedAt: new Date() })
      .where(eq(users.id, ana.id));

    expect(
      await updateProfile(db, ana.id, form({ displayName: "Back" }), version),
    ).toBeNull();
    const [row] = await db.select().from(users).where(eq(users.id, ana.id));
    expect(row?.displayName).toBe("Ana");
  });

  it("returns null for an id that does not exist", async () => {
    expect(
      await updateProfile(
        db,
        "00000000-0000-7000-8000-000000000000",
        form({ displayName: "Nobody" }),
        "00000000000000000000000000000000",
      ),
    ).toBeNull();
  });

  it("moves updated_at forward when something changes", async () => {
    const ana = await newUser();
    // The row was stamped by the clock of Postgres and the update stamps it from Node's, which is
    // behind by a fraction of a second: start from an hour ago so the two clocks cannot cross.
    await db
      .update(users)
      .set({ updatedAt: sql`now() - interval '1 hour'` })
      .where(eq(users.id, ana.id));
    const [before] = await db.select().from(users).where(eq(users.id, ana.id));

    await save(ana.id, { displayName: "New" });

    const [after] = await db.select().from(users).where(eq(users.id, ana.id));
    // If either row is missing the comparison fails instead of passing by accident.
    expect(after?.updatedAt.getTime() ?? 0).toBeGreaterThan(
      before?.updatedAt.getTime() ?? Number.POSITIVE_INFINITY,
    );
  });
});

// SAG-365: the profile form wrote its five fields with no comparison, so one left open in another
// tab brought back whatever it was drawn with, the privacy level among them.
describe("updateProfile with the version the form was drawn with", () => {
  // Everything the form sends, as the page was drawn: nothing touched.
  const untouched = {
    displayName: "Ana",
    bio: "",
    locale: "es",
    privacy: "public",
    timeZone: "",
  };

  it("writes nothing when the profile changed after the form was drawn, and gives what it holds now", async () => {
    const ana = await newUser({ displayName: "Ana" });
    const drawnWith = await versionOf(ana.id);
    // On the phone: total privacy and a bio.
    await save(ana.id, { privacy: "private", bio: "Del teléfono" });
    const [before] = await db.select().from(users).where(eq(users.id, ana.id));

    // Back in the tab the person changes only the name.
    const result = await updateProfile(
      db,
      ana.id,
      form({ ...untouched, displayName: "Ana María" }),
      drawnWith,
    );

    expect(result).toMatchObject({
      outcome: "conflict",
      profile: {
        displayName: "Ana",
        bio: "Del teléfono",
        privacy: "private",
      },
    });
    expect(result?.profile.version).toBe(await versionOf(ana.id));
    expect(result?.profile.version).not.toBe(drawnWith);
    // The row is untouched, `updated_at` included: the profile did not go back to public.
    const [after] = await db.select().from(users).where(eq(users.id, ana.id));
    expect(after).toEqual(before);
  });

  it("writes when the same form is sent again with the version the refusal gave back", async () => {
    const ana = await newUser({ displayName: "Ana" });
    const drawnWith = await versionOf(ana.id);
    await save(ana.id, { privacy: "private" });
    const typed = form({ ...untouched, displayName: "Ana María" });

    const first = await updateProfile(db, ana.id, typed, drawnWith);
    const second = await updateProfile(
      db,
      ana.id,
      typed,
      first?.profile.version ?? "",
    );

    expect(first?.outcome).toBe("conflict");
    expect(second).toMatchObject({
      outcome: "saved",
      profile: { displayName: "Ana María", privacy: "public" },
    });
  });

  it("gives the new version with a save, so a second save in the same tab is no conflict", async () => {
    const ana = await newUser({ displayName: "Ana" });

    const first = await updateProfile(
      db,
      ana.id,
      form({ ...untouched, bio: "Uno" }),
      await versionOf(ana.id),
    );
    const second = await updateProfile(
      db,
      ana.id,
      form({ ...untouched, bio: "Dos" }),
      first?.profile.version ?? "",
    );

    expect(second?.profile.version).toBe(await versionOf(ana.id));
    expect(second).toMatchObject({ outcome: "saved", profile: { bio: "Dos" } });
  });

  it("is no conflict after a new picture or a new username: the form writes neither", async () => {
    const ana = await newUser({ displayName: "Ana" });
    const drawnWith = await versionOf(ana.id);
    await db
      .update(users)
      .set({
        username: "ana_nueva",
        avatarUrl: "https://pictures.example.test/ana.webp",
        hasOwnPicture: false,
      })
      .where(eq(users.id, ana.id));

    expect(await versionOf(ana.id)).toBe(drawnWith);
    expect(
      await updateProfile(db, ana.id, form({ bio: "Hola" }), drawnWith),
    ).toMatchObject({
      outcome: "saved",
      profile: { bio: "Hola", username: "ana_nueva" },
    });
  });

  it("has another version after a change of each of the five fields, and of none other", async () => {
    const ana = await newUser({ displayName: "Ana", bio: "Hola" });
    const seen = new Set([await versionOf(ana.id)]);

    for (const change of [
      { displayName: "Ana María" },
      { bio: "Adiós" },
      { locale: "en" },
      { privacy: "friends" },
      { timeZone: "Europe/Madrid" },
      // No value is not the empty text of another field, and a value does not slide to the next.
      { displayName: "", bio: "Ana María" },
      { displayName: "Ana María", bio: "" },
    ]) {
      await save(ana.id, change);
      seen.add(await versionOf(ana.id));
    }

    expect(seen.size).toBe(8);
  });

  it("is a conflict after the header switch changed the language (SAG-215)", async () => {
    const ana = await newUser({ displayName: "Ana" });
    const drawnWith = await versionOf(ana.id);
    await setLocale(db, ana.id, "en");

    expect(
      await updateProfile(db, ana.id, form(untouched), drawnWith),
    ).toMatchObject({ outcome: "conflict", profile: { locale: "en" } });
  });

  it("takes the version as a value, never as SQL", async () => {
    const ana = await newUser({ displayName: "Ana" });

    expect(
      await updateProfile(db, ana.id, form({ bio: "Hola" }), "x' OR '1'='1"),
    ).toMatchObject({ outcome: "conflict", profile: { bio: null } });
  });
});

describe("setLocale (the header switch, SAG-215)", () => {
  const localeOf = async (id: string) =>
    (await db.select().from(users).where(eq(users.id, id)))[0]?.locale;

  it("saves the language of the account, and only of that account", async () => {
    const ana = await newUser();
    const ben = await newUser();

    expect(await setLocale(db, ana.id, "en")).toBe(true);

    expect(await localeOf(ana.id)).toBe("en");
    expect(await localeOf(ben.id)).toBe("es");
  });

  it("writes nothing when the language is already that one", async () => {
    const ana = await newUser();
    const [before] = await db.select().from(users).where(eq(users.id, ana.id));

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await setLocale(db, ana.id, "es")).toBe(false);

    const [after] = await db.select().from(users).where(eq(users.id, ana.id));
    expect(after?.updatedAt).toEqual(before?.updatedAt);
  });

  it("does not change a deleted account or an id that does not exist", async () => {
    const ana = await newUser();
    await db
      .update(users)
      .set({ deletedAt: new Date() })
      .where(eq(users.id, ana.id));

    expect(await setLocale(db, ana.id, "en")).toBe(false);
    expect(await localeOf(ana.id)).toBe("es");
    expect(
      await setLocale(db, "00000000-0000-7000-8000-000000000000", "en"),
    ).toBe(false);
  });
});
