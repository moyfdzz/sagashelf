import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/settings.profile";
import { action, headers, loader } from "./settings.profile";
import { localeCookie } from "~/middleware/i18next";
import { bioMaxLength } from "~server/account/profile-values";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getDb: vi.fn(),
  getProfile: vi.fn(),
  updateProfile: vi.fn(),
  getUsernameChangedAt: vi.fn(),
  moderationKeys: vi.fn((): unknown => null),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
}));

vi.mock("~server/auth/require", () => ({ requireUser: mocks.requireUser }));
vi.mock("~server/runtime-env", () => ({
  getDb: mocks.getDb,
  getClerkKeys: () => ({ publishableKey: "pk_test_for_the_tests" }),
  getModerationKeys: () => mocks.moderationKeys(),
  getWriteLimiter: () => ({ limit: mocks.limit }),
}));
// Clerk adds its own state to what the loader returns; here it only passes the data through.
vi.mock("@clerk/react-router/server", () => ({
  rootAuthLoader: async (
    args: unknown,
    handler: (args: unknown) => unknown,
  ) => ({ ...(handler(args) as object), __clerk_ssr_state: "state" }),
}));
vi.mock("~server/db/profile", () => ({
  getProfile: mocks.getProfile,
  updateProfile: mocks.updateProfile,
}));
vi.mock("~server/db/username", () => ({
  getUsernameChangedAt: mocks.getUsernameChangedAt,
}));
vi.mock("~/middleware/i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/middleware/i18next")>()),
  getInstance: () => ({ t: (key: string) => key }),
}));

const db = { fake: "database" };
const session = { id: "user-from-session", clerkId: "clerk_1", role: "user" };
const stored = {
  username: "ana_reads",
  displayName: "Ana",
  avatarUrl: null,
  hasOwnPicture: true,
  bio: null,
  locale: "es",
  privacy: "public",
  timeZone: null,
  version: "11111111111111111111111111111111",
};
// The version the form was drawn with: not the one of `stored`, so a test sees which one is sent on.
const formVersion = "0123456789abcdef0123456789abcdef";

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue(session);
  mocks.getDb.mockReset().mockResolvedValue(db);
  mocks.getProfile.mockReset().mockResolvedValue(stored);
  mocks.updateProfile
    .mockReset()
    .mockResolvedValue({ outcome: "saved", profile: stored });
  mocks.getUsernameChangedAt.mockReset().mockResolvedValue(null);
  mocks.limit.mockReset().mockResolvedValue({ success: true });
});

const signInRedirect = new Response(null, {
  status: 302,
  headers: { Location: "/sign-in?redirectTo=%2Fsettings%2Fprofile" },
});

function submit(
  fields: Record<string, string>,
  headers: Record<string, string> = {},
) {
  const request = new Request("http://localhost/settings/profile", {
    method: "POST",
    headers: { Origin: "http://localhost", ...headers },
    body: new URLSearchParams({ version: formVersion, ...fields }),
  });
  return action({ request, context: {} } as unknown as Route.ActionArgs);
}

/** `data()` answers are objects with the body in `data` and the headers in `init`. */
type Answer = {
  data: Record<string, unknown>;
  init?: { status?: number; headers?: HeadersInit };
};
const answer = (value: unknown) => value as Answer;
const headersOf = (value: unknown) => new Headers(answer(value).init?.headers);

describe("GET /settings/profile", () => {
  it("sends a visitor without a session to sign in, and opens nothing", async () => {
    mocks.requireUser.mockRejectedValue(signInRedirect);

    await expect(
      loader({
        request: new Request("http://localhost/settings/profile"),
        context: {},
      } as unknown as Route.LoaderArgs),
    ).rejects.toBe(signInRedirect);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("shows the profile of the person in the session, with what Clerk's script needs", async () => {
    const result = await loader({
      request: new Request("http://localhost/settings/profile"),
      context: {},
    } as unknown as Route.LoaderArgs);

    expect(mocks.getProfile).toHaveBeenCalledWith(db, "user-from-session");
    expect(result).toMatchObject({
      profile: stored,
      nextUsernameChange: null,
      title: "settings.profile.title",
      publishableKey: "pk_test_for_the_tests",
      __clerk_ssr_state: "state",
    });
  });

  it("tells when the username may be changed again, after a recent change", async () => {
    mocks.getUsernameChangedAt.mockResolvedValue(new Date());

    const result = await loader({
      request: new Request("http://localhost/settings/profile"),
      context: {},
    } as unknown as Route.LoaderArgs);

    const next = (result as { nextUsernameChange: string }).nextUsernameChange;
    expect(new Date(next).getTime()).toBeGreaterThan(
      Date.now() + 29 * 24 * 60 * 60 * 1000,
    );
  });

  it("does not hand Clerk's state to a visitor who is not allowed in", async () => {
    mocks.getProfile.mockResolvedValue(null);

    await expect(
      loader({
        request: new Request("http://localhost/settings/profile"),
        context: {},
      } as unknown as Route.LoaderArgs),
    ).rejects.toMatchObject({ init: { status: 403 } });
  });

  it("refuses an account that has no profile row", async () => {
    mocks.getProfile.mockResolvedValue(null);

    await expect(
      loader({
        request: new Request("http://localhost/settings/profile"),
        context: {},
      } as unknown as Route.LoaderArgs),
    ).rejects.toMatchObject({ init: { status: 403 } });
  });
});

describe("POST /settings/profile: who is changed", () => {
  it("changes the person in the session, with the values that were sent", async () => {
    const result = await submit({
      displayName: "  Ana   María ",
      bio: "Hola",
      privacy: "friends",
    });

    expect(mocks.updateProfile).toHaveBeenCalledTimes(1);
    expect(mocks.updateProfile).toHaveBeenCalledWith(
      db,
      "user-from-session",
      { displayName: "Ana María", bio: "Hola", privacy: "friends" },
      formVersion,
    );
    expect(answer(result).data).toMatchObject({ ok: true, profile: stored });
    // The page uses this to show the "saved" message again after every save, even of the same text.
    expect(typeof answer(result).data.savedAt).toBe("number");
    expect(headersOf(result).get("Cache-Control")).toBe("private, no-store");
  });

  it("refuses a form that names another user, a role or any other field", async () => {
    for (const field of [
      "userId",
      "id",
      "role",
      "clerkId",
      "email",
      "username",
    ]) {
      mocks.updateProfile.mockClear();

      const result = await submit({ displayName: "Ana", [field]: "other" });

      expect(answer(result).init?.status).toBe(400);
      expect(answer(result).data).toMatchObject({
        ok: false,
        errors: { form: "generic" },
      });
      expect(mocks.updateProfile).not.toHaveBeenCalled();
    }
  });

  it("sends a visitor without a session to sign in, and writes nothing", async () => {
    mocks.requireUser.mockRejectedValue(signInRedirect);

    await expect(submit({ displayName: "Ana" })).rejects.toBe(signInRedirect);
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.updateProfile).not.toHaveBeenCalled();
  });

  it("refuses a deleted account", async () => {
    mocks.updateProfile.mockResolvedValue(null);

    await expect(submit({ displayName: "Ana" })).rejects.toMatchObject({
      init: { status: 403 },
    });
  });
});

describe("POST /settings/profile: a form left open while the profile changed elsewhere (SAG-365)", () => {
  // What the phone saved after this tab drew its form.
  const now = {
    ...stored,
    bio: "Escrito en el teléfono",
    privacy: "private",
    version: "22222222222222222222222222222222",
  };

  it("writes with the version the form was drawn with, never one read while saving", async () => {
    await submit({ bio: "Hola" });

    expect(mocks.updateProfile.mock.calls[0]?.[3]).toBe(formVersion);
    // The profile is not read before the write: there is no newer version to send by mistake.
    expect(mocks.getProfile).not.toHaveBeenCalled();
  });

  it("answers 409 with what was typed, the fields that differ and the version of now", async () => {
    mocks.updateProfile.mockResolvedValue({
      outcome: "conflict",
      profile: now,
    });

    const result = await submit({
      displayName: "Ana",
      bio: "",
      locale: "en",
      privacy: "public",
      timeZone: "",
    });

    expect(answer(result).init?.status).toBe(409);
    expect(answer(result).data).toEqual({
      ok: false,
      stale: {
        version: now.version,
        differs: ["bio", "locale", "privacy"],
        typed: {
          displayName: "Ana",
          bio: null,
          locale: "en",
          privacy: "public",
          timeZone: null,
        },
      },
    });
    expect(headersOf(result).get("Cache-Control")).toBe("private, no-store");
    // Nothing was saved, so the language of this browser stays.
    expect(headersOf(result).get("Set-Cookie")).toBeNull();
  });

  it("answers saved when the profile already holds what the form says, as with a form sent twice", async () => {
    mocks.updateProfile.mockResolvedValue({
      outcome: "conflict",
      profile: now,
    });

    const result = await submit({
      bio: now.bio,
      privacy: now.privacy,
      locale: "es",
    });

    expect(answer(result).init?.status).toBeUndefined();
    expect(answer(result).data).toMatchObject({ ok: true, profile: now });
  });

  it("counts a field the form left as it was as what is saved now", async () => {
    // The zone the person already has is not sent on (SAG-214): it is not a difference.
    mocks.requireUser.mockResolvedValue({
      ...session,
      timeZone: "Europe/Madrid",
    });
    mocks.updateProfile.mockResolvedValue({
      outcome: "conflict",
      profile: { ...now, timeZone: "Europe/Madrid" },
    });

    const result = await submit({ bio: "Hola", timeZone: "Europe/Madrid" });

    expect(answer(result).data).toMatchObject({
      stale: {
        differs: ["bio"],
        typed: { bio: "Hola", timeZone: "Europe/Madrid", privacy: "private" },
      },
    });
  });

  it("refuses a form with no version, or with one that is not a version, and writes nothing", async () => {
    for (const version of [
      "",
      "1",
      "0123456789ABCDEF0123456789ABCDEF",
      `${formVersion}0`,
      `${formVersion}' OR '1'='1`,
    ]) {
      const result = await submit({ bio: "Hola", version });

      expect(answer(result).init?.status).toBe(400);
      expect(answer(result).data).toEqual({
        ok: false,
        errors: { form: "generic" },
      });
    }
    const request = new Request("http://localhost/settings/profile", {
      method: "POST",
      headers: { Origin: "http://localhost" },
      body: new URLSearchParams({ bio: "Hola" }),
    });
    const none = await action({
      request,
      context: {},
    } as unknown as Route.ActionArgs);
    expect(answer(none).init?.status).toBe(400);
    expect(mocks.updateProfile).not.toHaveBeenCalled();
  });
});

describe("POST /settings/profile: language", () => {
  it("saves the new language in the cookie, so the page switches at once", async () => {
    mocks.updateProfile.mockResolvedValue({
      outcome: "saved",
      profile: { ...stored, locale: "en" },
    });

    const result = await submit({ locale: "en" });

    const cookie = headersOf(result).get("Set-Cookie") ?? "";
    expect(await localeCookie.parse(cookie)).toBe("en");
  });

  it("does not touch the cookie when the language was not sent", async () => {
    const result = await submit({ displayName: "Ana" });

    expect(headersOf(result).get("Set-Cookie")).toBeNull();
  });
});

describe("POST /settings/profile: time zone (SAG-214)", () => {
  it("saves a zone the runtime knows, as the runtime spells it, and an empty choice as none", async () => {
    mocks.requireUser.mockResolvedValue({
      ...session,
      timeZone: "Europe/Madrid",
    });
    await submit({ timeZone: "america/mexico_city" });
    await submit({ timeZone: "" });

    expect(mocks.updateProfile).toHaveBeenNthCalledWith(
      1,
      db,
      "user-from-session",
      { timeZone: "America/Mexico_City" },
      formVersion,
    );
    expect(mocks.updateProfile).toHaveBeenNthCalledWith(
      2,
      db,
      "user-from-session",
      { timeZone: null },
      formVersion,
    );
  });

  it("refuses a zone that does not exist or has the wrong shape", async () => {
    for (const timeZone of ["Mars/Olympus", "../etc", "x".repeat(65)]) {
      const result = await submit({ timeZone });

      expect(answer(result).data).toEqual({
        ok: false,
        errors: { timeZone: "invalid_time_zone" },
      });
    }
    expect(mocks.updateProfile).not.toHaveBeenCalled();
  });

  it("does not check or write again the zone the person already has", async () => {
    // A name the runtime stopped knowing must not block a change of the bio.
    mocks.requireUser.mockResolvedValue({
      ...session,
      timeZone: "Mars/Olympus",
    });
    await submit({ bio: "Hola", timeZone: "Mars/Olympus" });
    mocks.requireUser.mockResolvedValue({ ...session, timeZone: null });
    await submit({ bio: "Hola", timeZone: "" });

    expect(mocks.updateProfile).toHaveBeenCalledTimes(2);
    for (const call of mocks.updateProfile.mock.calls) {
      expect(call[2]).toEqual({ bio: "Hola" });
    }
  });

  it("hands the page the zones of the server, so it draws the same list as the browser", async () => {
    const result = await loader({
      request: new Request("http://localhost/settings/profile"),
      context: {},
    } as unknown as Route.LoaderArgs);

    const zones = (result as { timeZones: string[] }).timeZones;
    expect(zones).toEqual(Intl.supportedValuesOf("timeZone"));
    expect(zones).toContain("America/Mexico_City");
  });
});

describe("POST /settings/profile: values that are refused", () => {
  it("answers 400 with one code per field and writes nothing", async () => {
    const result = await submit({
      bio: "x".repeat(bioMaxLength + 1),
      displayName: "a".repeat(51),
      locale: "fr",
      privacy: "everyone",
      timeZone: "Mars/Olympus",
    });

    expect(answer(result).init?.status).toBe(400);
    expect(answer(result).data).toEqual({
      ok: false,
      errors: {
        bio: "bio_too_long",
        displayName: "display_name_too_long",
        locale: "invalid_locale",
        privacy: "invalid_privacy",
        timeZone: "invalid_time_zone",
      },
    });
    expect(mocks.updateProfile).not.toHaveBeenCalled();
  });

  it("refuses a name that would pass for the site, with its own code (SAG-192)", async () => {
    const result = await submit({ displayName: "Soporte" });

    expect(answer(result).init?.status).toBe(400);
    expect(answer(result).data).toEqual({
      ok: false,
      errors: { displayName: "display_name_reserved" },
    });
    expect(mocks.updateProfile).not.toHaveBeenCalled();
  });

  it("saves the rest when the name the rule refuses is the one the person already had (SAG-192)", async () => {
    mocks.getProfile.mockResolvedValue({ ...stored, displayName: "Soporte" });

    const result = await submit({ displayName: " Soporte ", bio: "Hola" });

    expect(answer(result).data).toMatchObject({ ok: true });
    expect(mocks.updateProfile).toHaveBeenCalledWith(
      db,
      session.id,
      { bio: "Hola" },
      formVersion,
    );
  });

  it("reports only the other field when the name the person already had is kept (SAG-192)", async () => {
    mocks.getProfile.mockResolvedValue({ ...stored, displayName: "Soporte" });

    const result = await submit({
      displayName: "Soporte",
      bio: "x".repeat(bioMaxLength + 1),
    });

    expect(answer(result).data).toEqual({
      ok: false,
      errors: { bio: "bio_too_long" },
    });
    expect(mocks.updateProfile).not.toHaveBeenCalled();
  });

  it("does not send back what was typed", async () => {
    const secret = "my-private-note-".repeat(40);

    const result = await submit({ bio: secret });

    expect(JSON.stringify(answer(result).data)).not.toContain(
      "my-private-note",
    );
  });
});

describe("POST /settings/profile: the request itself", () => {
  it("refuses a request that comes from another site, before anything else", async () => {
    const result = await submit(
      { displayName: "Ana" },
      { Origin: "https://evil.example" },
    );

    expect(answer(result).init?.status).toBe(403);
    expect(mocks.requireUser).not.toHaveBeenCalled();
    expect(mocks.updateProfile).not.toHaveBeenCalled();
  });

  it("refuses a body that is too large before reading it", async () => {
    const result = await submit(
      { displayName: "Ana" },
      { "Content-Length": "1000000" },
    );

    expect(answer(result).init?.status).toBe(413);
    expect(mocks.requireUser).not.toHaveBeenCalled();
  });

  it("answers 429 when the person is over the limit, counted by their id", async () => {
    mocks.limit.mockResolvedValue({ success: false });

    const result = (await submit(
      { displayName: "Ana" },
      { "CF-Connecting-IP": "1.2.3.4" },
    )) as Response;

    expect(result.status).toBe(429);
    expect(mocks.limit).toHaveBeenCalledWith({
      key: "profile:user-from-session:1.2.3.4",
    });
    expect(mocks.updateProfile).not.toHaveBeenCalled();
  });
});

describe("headers of the settings page", () => {
  const pageHeaders = (loader: HeadersInit = {}, action: HeadersInit = {}) =>
    headers({
      loaderHeaders: new Headers(loader),
      actionHeaders: new Headers(action),
      parentHeaders: new Headers(),
      errorHeaders: undefined,
    } as unknown as Route.HeadersArgs) as Headers;

  it("is never kept by a shared cache, for the page and for what it answers", () => {
    expect(pageHeaders().get("Cache-Control")).toBe("private, no-store");
    expect(
      pageHeaders({ "Cache-Control": "public, max-age=3600" }).get(
        "Cache-Control",
      ),
    ).toBe("private, no-store");
  });

  it("keeps the language cookie that a saved change sets", () => {
    const merged = pageHeaders({}, { "Set-Cookie": "locale=en; Path=/" });

    expect(merged.get("Set-Cookie")).toContain("locale=en");
  });
});
