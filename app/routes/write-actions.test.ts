import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The authorization test of every write route (SAG-128, part 2). One table, one row per route
 * with an `action`, and the same three questions asked of each: does a page on another site
 * get refused, does a request with no session get refused, and does a request over the rate
 * limit get the 429. The status each route answers is the one it answers today; this test pins
 * it and changes none of them.
 *
 * Only the edges are mocked: who is signed in, the limiter and the database. `checkWrite`,
 * `rateLimit`, `readAdminWrite` and each route's own code run for real, so a route that drops one
 * of them fails here. The route tests next to each route cover what it does after these checks.
 */

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  requireRole: vi.fn(),
  getOptionalUser: vi.fn(),
  requireClerkSession: vi.fn(),
  getAuth: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
  getDb: vi.fn(),
  getWebhooksEnabled: vi.fn(),
  getClerkWebhookSecret: vi.fn(),
}));

vi.mock("~server/auth/require", () => ({
  requireUser: mocks.requireUser,
  requireRole: mocks.requireRole,
  getOptionalUser: mocks.getOptionalUser,
  // The language switch reads the session quietly (SAG-215); a visitor here.
  getOptionalUserQuietly: async () => null,
  requireClerkSession: mocks.requireClerkSession,
  incompletePath: "/account-incomplete",
}));
vi.mock("@clerk/react-router/server", () => ({ getAuth: mocks.getAuth }));
vi.mock("~server/runtime-env", () => ({
  getWriteLimiter: () => ({ limit: mocks.limit }),
  getSearchLimiter: () => ({ limit: mocks.limit }),
  getCollectLimiter: () => ({ limit: mocks.limit }),
  getErrorsLimiter: () => ({ limit: mocks.limit }),
  getDb: mocks.getDb,
  getClerkKeys: () => null,
  getModerationKeys: () => null,
  getWebhooksEnabled: mocks.getWebhooksEnabled,
  getClerkWebhookSecret: mocks.getClerkWebhookSecret,
  // The analytics are on, so the collector reaches its body (SAG-176).
  getAnalyticsEnabled: () => true,
}));

/**
 * `anyone` is a form that a visitor and a signed-in person can both send (the contact page): a
 * visitor is not sent to sign in, and is limited under a key of their own.
 */
type Who =
  | "user"
  | "optional"
  | "anyone"
  | "admin"
  | "none"
  | "signature"
  | "clerk-session";

type Row = {
  /** The route file, as it is in `app/routes`. */
  file: string;
  /** The URL the form is sent to, on this site. */
  path: string;
  params: Record<string, string>;
  who: Who;
  /** What the rate limit key starts with (the limiter adds the caller), or null if it has none. */
  limitKey: string | null;
  /**
   * A route whose form is a plain page reload answers a refusal with a redirect to the page and a
   * notice, not with the status code of the refusal (SAG-165).
   */
  refusesBy?: "redirect";
};

/** What a refused request answers: the status of the refusal, or 303 for a route that redirects. */
const refusal = (row: Row, status: 413 | 429) =>
  row.refusesBy === "redirect" ? 303 : status;

/** A redirecting route must say why, with a notice the page turns into a message, uncached. */
function expectNoticeIfRedirect(row: Row, value: unknown, notice: string) {
  if (row.refusesBy !== "redirect") return;
  const response = value as Response;
  expect(response.headers.get("Location")).toMatch(
    new RegExp(`\\?notice=${notice}$`),
  );
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
}

const uuid = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

const rows: Row[] = [
  {
    file: "api.collect.ts",
    path: "/api/collect",
    params: {},
    who: "none",
    limitKey: "collect",
  },
  {
    file: "api.errors.ts",
    path: "/api/errors",
    params: {},
    who: "none",
    limitKey: "errors",
  },
  {
    file: "api.locale.ts",
    path: "/api/locale",
    params: {},
    who: "none",
    limitKey: "locale",
  },
  {
    file: "account-incomplete.tsx",
    path: "/account-incomplete",
    params: {},
    who: "clerk-session",
    limitKey: "finish-account:clerk-1",
  },
  {
    file: "contact.tsx",
    path: "/contact",
    params: {},
    who: "anyone",
    limitKey: "contact:user-1",
  },
  {
    file: "library.$mediaId.tsx",
    path: `/library/${uuid}`,
    params: { mediaId: uuid },
    who: "user",
    limitKey: "library:user-1",
  },
  {
    file: "library.favorites.order.tsx",
    path: "/library/favorites/order",
    params: {},
    who: "user",
    limitKey: "library:user-1",
  },
  {
    file: "library.$mediaId.review.tsx",
    path: `/library/${uuid}/review`,
    params: { mediaId: uuid },
    who: "user",
    limitKey: "review:user-1",
  },
  {
    file: "media.$type.$slug.tsx",
    path: "/media/movie/some-title",
    params: { type: "movie", slug: "some-title" },
    who: "user",
    limitKey: "like:user-1",
  },
  {
    file: "library.$mediaId.status.ts",
    path: `/library/${uuid}/status`,
    params: { mediaId: uuid },
    who: "user",
    limitKey: "library:user-1",
  },
  {
    file: "library.$mediaId.step.ts",
    path: `/library/${uuid}/step`,
    params: { mediaId: uuid },
    who: "user",
    limitKey: "library:user-1",
  },
  {
    file: "library.add.ts",
    path: "/library/add",
    params: {},
    who: "optional",
    limitKey: "library:user-1",
  },
  {
    file: "library.add-external.ts",
    path: "/library/add-external",
    params: {},
    who: "optional",
    limitKey: "library:user-1",
  },
  {
    file: "library.custom.new.tsx",
    path: "/library/custom/new",
    params: {},
    who: "user",
    limitKey: "custom:user-1",
  },
  {
    file: "library.custom.$mediaId.tsx",
    path: `/library/custom/${uuid}`,
    params: { mediaId: uuid },
    who: "user",
    limitKey: "custom:user-1",
  },
  {
    file: "lists.new.tsx",
    path: "/lists/new",
    params: {},
    who: "user",
    limitKey: "lists:user-1",
  },
  {
    file: "lists.add.ts",
    path: "/lists/add",
    params: {},
    who: "optional",
    limitKey: "lists:user-1",
  },
  {
    file: "lists.$id.tsx",
    path: `/lists/${uuid}`,
    params: { id: uuid },
    who: "user",
    limitKey: "lists:user-1",
  },
  {
    file: "notifications.tsx",
    path: "/notifications",
    params: {},
    who: "user",
    limitKey: "notifications:user-1",
  },
  {
    file: "settings.delete.ts",
    path: "/settings/delete",
    params: {},
    who: "user",
    limitKey: "delete:user-1",
  },
  {
    file: "settings.export.ts",
    path: "/settings/export",
    params: {},
    who: "user",
    limitKey: "export:user-1",
  },
  {
    file: "settings.import.tsx",
    path: "/settings/import",
    params: {},
    who: "user",
    limitKey: "import:user-1",
  },
  {
    file: "settings.import-reviews.tsx",
    path: "/settings/import-reviews",
    params: {},
    who: "user",
    limitKey: "import-reviews:user-1",
  },
  {
    file: "settings.notifications.tsx",
    path: "/settings/notifications",
    params: {},
    who: "user",
    limitKey: "webhooks:user-1",
  },
  {
    file: "settings.content.tsx",
    path: "/settings/content",
    params: {},
    who: "user",
    limitKey: "content:user-1",
  },
  {
    file: "settings.people.tsx",
    path: "/settings/people",
    params: {},
    who: "user",
    limitKey: "social:user-1",
  },
  {
    file: "settings.profile.tsx",
    path: "/settings/profile",
    params: {},
    who: "user",
    limitKey: "profile:user-1",
  },
  {
    file: "settings.avatar.ts",
    path: "/settings/avatar",
    params: {},
    who: "user",
    limitKey: "avatar:user-1",
  },
  {
    file: "settings.username.ts",
    path: "/settings/username",
    params: {},
    who: "user",
    limitKey: "username:user-1",
  },
  {
    file: "social.tsx",
    path: "/social",
    params: {},
    who: "user",
    limitKey: "like:user-1",
  },
  {
    file: "u.$username.report.tsx",
    path: "/u/ana/report",
    params: { username: "ana" },
    who: "user",
    limitKey: "report:user-1",
  },
  {
    file: "sagas.$slug.suggest.tsx",
    path: "/sagas/dune/suggest",
    params: { slug: "dune" },
    who: "user",
    limitKey: "suggest:user-1",
  },
  {
    file: "reviews.$reviewId.report.tsx",
    path: "/reviews/0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f/report",
    params: { reviewId: "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f" },
    who: "user",
    limitKey: "report:user-1",
  },
  {
    file: "u.$username.tsx",
    path: "/u/ana",
    params: { username: "ana" },
    who: "user",
    limitKey: "social:user-1",
    refusesBy: "redirect",
  },
  {
    file: "webhooks.clerk.ts",
    path: "/webhooks/clerk",
    params: {},
    who: "signature",
    limitKey: "webhook-clerk",
  },
  {
    file: "admin.moderation.tsx",
    path: "/admin/moderation",
    params: {},
    who: "admin",
    limitKey: "admin:moderation:user-1",
  },
  {
    file: "admin.moderation.titles.tsx",
    path: "/admin/moderation/titles",
    params: {},
    who: "admin",
    limitKey: "admin:moderation:user-1",
  },
  {
    file: "admin.moderation.sagas.tsx",
    path: "/admin/moderation/sagas",
    params: {},
    who: "admin",
    limitKey: "admin:moderation:user-1",
  },
  {
    file: "admin.messages.tsx",
    path: "/admin/messages",
    params: {},
    who: "admin",
    limitKey: "admin:messages:user-1",
  },
  {
    file: "admin.sagas.tsx",
    path: "/admin/sagas",
    params: {},
    who: "admin",
    limitKey: "admin:sagas:user-1",
  },
  {
    file: "admin.sagas.$id.tsx",
    path: `/admin/sagas/${uuid}`,
    params: { id: uuid },
    who: "admin",
    limitKey: "admin:sagas:user-1",
  },
];

const origin = "https://sagashelf.app";

function post(row: Row, headers: Record<string, string> = {}) {
  return new Request(`${origin}${row.path}`, {
    method: "POST",
    headers: { Origin: origin, ...headers },
    body: new URLSearchParams({ x: "y" }),
  });
}

// Every route file, loaded while this file is read (SAG-266). Loaded inside the first test of each
// route, it used 1.1-1.4 s of that test's 5 s on an idle machine, and over 5 s when the whole suite
// ran at the same time; loading has no timeout. It holds every route, so `action` may be missing.
const routeModules = import.meta.glob<{
  action?: (args: unknown) => Promise<unknown>;
  headers?: (args: object) => HeadersInit;
}>(["./*.ts", "./*.tsx", "!./*.test.ts", "!./*.test.tsx"], { eager: true });

/** Runs the action of a route and says what came out: a status, or the thing it threw. */
async function run(row: Row, request: Request) {
  const action = routeModules[`./${row.file}`]?.action;
  if (!action) throw new Error(`no action in a route file ${row.file}`);
  try {
    return {
      threw: false as const,
      value: await action({ request, params: row.params, context: {} }),
    };
  } catch (error) {
    return { threw: true as const, value: error };
  }
}

/** The HTTP status of an answer, whether it was returned or thrown, as a `Response` or `data()`. */
function statusOf(value: unknown): number | undefined {
  if (value instanceof Response) return value.status;
  const init = (value as { init?: { status?: number } } | null)?.init;
  return init?.status;
}

/** The `Cache-Control` of an answer, whether it was returned or thrown, as a `Response` or `data()`. */
function cacheOf(value: unknown): string | null {
  if (value instanceof Response) return value.headers.get("Cache-Control");
  const init = (value as { init?: { headers?: HeadersInit } } | null)?.init;
  return new Headers(init?.headers).get("Cache-Control");
}

/**
 * A refusal is never kept by a shared cache (SAG-129). A route that answers by itself (`.ts`) puts
 * the rule on the refusal; a page puts it on every answer through its `headers` export.
 */
async function expectPrivate(row: Row, value: unknown) {
  if (row.file.endsWith(".ts")) {
    expect(cacheOf(value)).toBe("private, no-store");
    return;
  }
  const module = routeModules[`./${row.file}`];
  if (!module) throw new Error(`no route file ${row.file}`);
  const { headers } = module;
  expect(headers).toBeTypeOf("function");
  expect(new Headers(headers?.({})).get("Cache-Control")).toBe(
    "private, no-store",
  );
}

/**
 * A body sent in chunks with no `Content-Length` (a script, never a browser form): `checkWrite`
 * cannot see its size, so only the reading of the body stops it. It is made as it is read, so a
 * route that reads it all pulls every chunk, and `pulled` says how far it got.
 */
function chunkedPost(row: Row) {
  const chunk = new TextEncoder().encode(`x=${"y".repeat(64 * 1024)}&`);
  // 16 MiB, over the limit of every route: the largest is the 10 MiB and 16 KiB of the import,
  // whose confirm takes the text of a file back with its line breaks doubled (SAG-368).
  const chunks = 256;
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled === chunks) return controller.close();
      pulled += 1;
      controller.enqueue(chunk);
    },
  });
  const request = new Request(`${origin}${row.path}`, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/x-www-form-urlencoded",
      // A person through the edge, so the analytics collector reads its body too.
      "CF-Connecting-IP": "203.0.113.7",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    },
    body,
    duplex: "half",
  } as RequestInit);
  return { request, pulledAll: () => pulled === chunks };
}

/** What an answer says, returned or thrown, as a `Response` or `data()`: to compare two answers. */
async function answerOf(value: unknown) {
  if (value instanceof Error) return { thrown: value.message };
  if (value instanceof Response) {
    const text = await value.text();
    return {
      status: value.status,
      location: value.headers.get("Location"),
      body: text,
    };
  }
  const { data: body, init } = value as {
    data?: unknown;
    init?: { status?: number; headers?: HeadersInit };
  };
  return {
    status: init?.status ?? 200,
    location: new Headers(init?.headers).get("Location"),
    body: JSON.stringify(body),
  };
}

const signedOut = new Error("signed out");

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue({ id: "user-1" });
  mocks.requireRole
    .mockReset()
    .mockResolvedValue({ id: "user-1", role: "admin" });
  mocks.getOptionalUser.mockReset().mockResolvedValue({ id: "user-1" });
  mocks.requireClerkSession.mockReset().mockResolvedValue("clerk-1");
  mocks.getAuth
    .mockReset()
    .mockResolvedValue({ has: () => true, userId: "clerk-1" });
  mocks.limit.mockReset().mockResolvedValue({ success: true });
  mocks.getDb.mockReset().mockResolvedValue({ fake: "database" });
  mocks.getWebhooksEnabled.mockReset().mockReturnValue(true);
  mocks.getClerkWebhookSecret
    .mockReset()
    .mockReturnValue("fake-signing-secret");
});

/** Nothing past the checks ran: no session lookup, no limiter, no database. */
function expectNothingElseRan() {
  expect(mocks.requireUser).not.toHaveBeenCalled();
  expect(mocks.requireRole).not.toHaveBeenCalled();
  expect(mocks.getOptionalUser).not.toHaveBeenCalled();
  expect(mocks.requireClerkSession).not.toHaveBeenCalled();
  expect(mocks.limit).not.toHaveBeenCalled();
  expect(mocks.getDb).not.toHaveBeenCalled();
}

describe("every route with an action is in the table", () => {
  const dir = __dirname;
  const withAction = readdirSync(dir).filter(
    (name) =>
      /\.tsx?$/.test(name) &&
      !/\.test\.tsx?$/.test(name) &&
      /export (async )?function action\b/.test(
        readFileSync(join(dir, name), "utf8"),
      ),
  );

  it("finds the routes that write", () => {
    expect(withAction.length).toBeGreaterThan(10);
  });

  it("has a row for each of them, and no row for a file that is gone", () => {
    expect(rows.map((row) => row.file).sort()).toEqual([...withAction].sort());
  });
});

describe.each(rows)("$file", (row) => {
  // Clerk calls its webhook from a server, with no `Origin`, and proves itself by signature.
  if (row.who !== "signature") {
    it("refuses a page of another site before it asks about anything else", async () => {
      const result = await run(
        row,
        post(row, { Origin: "https://evil.example" }),
      );

      // A form from another site is not a person using the page: it is a 403 on every route.
      expect(statusOf(result.value)).toBe(403);
      await expectPrivate(row, result.value);
      expectNothingElseRan();
    });
  }

  if (row.who === "signature") {
    it("refuses a caller that does not prove itself by signature, before the database", async () => {
      const result = await run(row, post(row));

      expect(statusOf(result.value)).toBe(401);
      expect(mocks.getDb).not.toHaveBeenCalled();
    });
  }

  it("refuses a body over the limit before it asks about anything else", async () => {
    const result = await run(row, post(row, { "Content-Length": "99999999" }));

    expect(statusOf(result.value)).toBe(refusal(row, 413));
    expectNoticeIfRedirect(row, result.value, "invalid_request");
    // Clerk's webhook answers a server, not a person: its refusals carry no rule of their own.
    if (row.who !== "signature") await expectPrivate(row, result.value);
    expectNothingElseRan();
  });

  it("answers a body over the limit sent with no Content-Length as it answers one with it, without reading it all (SAG-176)", async () => {
    const withHeader = await answerOf(
      (await run(row, post(row, { "Content-Length": "99999999" }))).value,
    );
    const { request, pulledAll } = chunkedPost(row);

    const result = await run(row, request);

    expect(await answerOf(result.value)).toEqual(withHeader);
    expect(pulledAll()).toBe(false);
    if (row.who !== "signature") await expectPrivate(row, result.value);
  });

  if (row.who === "user" || row.who === "admin") {
    it("stops when there is no session, before the limit and the database", async () => {
      mocks.requireUser.mockRejectedValue(signedOut);
      mocks.requireRole.mockRejectedValue(signedOut);

      const result = await run(row, post(row));

      expect(result.threw).toBe(true);
      expect(result.value).toBe(signedOut);
      expect(mocks.limit).not.toHaveBeenCalled();
      expect(mocks.getDb).not.toHaveBeenCalled();
    });
  }

  if (row.who === "clerk-session") {
    it("stops when there is no Clerk session, before the limit and the database", async () => {
      mocks.requireClerkSession.mockRejectedValue(signedOut);

      const result = await run(row, post(row));

      expect(result.threw).toBe(true);
      expect(result.value).toBe(signedOut);
      expect(mocks.limit).not.toHaveBeenCalled();
      expect(mocks.getDb).not.toHaveBeenCalled();
    });
  }

  if (row.who === "optional") {
    it("sends a visitor with no session to sign in, before the limit and the database", async () => {
      mocks.getOptionalUser.mockResolvedValue(null);

      const result = await run(row, post(row));

      expect(statusOf(result.value)).toBe(303);
      expect(mocks.limit).not.toHaveBeenCalled();
      expect(mocks.getDb).not.toHaveBeenCalled();
    });
  }

  if (row.limitKey) {
    it("answers 429 over the limit, keyed by the person, before the form is read", async () => {
      mocks.limit.mockResolvedValue({ success: false });

      const result = await run(row, post(row));

      expect(statusOf(result.value)).toBe(refusal(row, 429));
      expectNoticeIfRedirect(row, result.value, "rate_limited");
      await expectPrivate(row, result.value);
      expect(mocks.limit).toHaveBeenCalledTimes(1);
      expect(mocks.limit.mock.calls[0]?.[0].key).toBe(
        `${row.limitKey}:unknown`,
      );
      expect(mocks.getDb).not.toHaveBeenCalled();
    });
  }
});

describe("a form anyone can send (the contact page, SAG-110)", () => {
  const contact = rows.find((row) => row.file === "contact.tsx");
  if (!contact) throw new Error("no row for contact.tsx");

  it("limits a visitor under a key of their own, before the form is read or the database opened", async () => {
    mocks.getOptionalUser.mockResolvedValue(null);
    mocks.limit.mockResolvedValue({ success: false });

    const result = await run(contact, post(contact));

    expect(statusOf(result.value)).toBe(429);
    expect(mocks.limit.mock.calls[0]?.[0].key).toBe("contact:visitor:unknown");
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("does not send a visitor to sign in: it goes on to read the form", async () => {
    mocks.getOptionalUser.mockResolvedValue(null);

    const result = await run(contact, post(contact));

    // The table posts a form with no fields, which is refused as a form, not as a visitor.
    expect(statusOf(result.value)).toBe(400);
    expect(mocks.limit).toHaveBeenCalledTimes(1);
  });
});

describe("what some routes ask between the session and the limit", () => {
  const rowOf = (file: string) => {
    const row = rows.find((candidate) => candidate.file === file);
    if (!row) throw new Error(`no row for ${file}`);
    return row;
  };

  it("settings.delete asks for a recent sign-in before the limit", async () => {
    mocks.getAuth.mockResolvedValue({ has: () => false, userId: "clerk-1" });

    const result = await run(
      rowOf("settings.delete.ts"),
      post(rowOf("settings.delete.ts")),
    );

    expect(statusOf(result.value)).toBe(403);
    expect(mocks.requireUser).toHaveBeenCalledTimes(1);
    expect(mocks.limit).not.toHaveBeenCalled();
  });

  it("settings.notifications says 503 with the webhooks off, before the limit", async () => {
    mocks.getWebhooksEnabled.mockReturnValue(false);

    const result = await run(
      rowOf("settings.notifications.tsx"),
      post(rowOf("settings.notifications.tsx")),
    );

    expect(statusOf(result.value)).toBe(503);
    expect(mocks.limit).not.toHaveBeenCalled();
  });

  it("u.$username says 404 to a shape that is no username, before the session", async () => {
    const row = { ...rowOf("u.$username.tsx"), params: { username: "a b" } };

    const result = await run(row, post(row));

    expect(statusOf(result.value)).toBe(404);
    expect(mocks.requireUser).not.toHaveBeenCalled();
    expect(mocks.limit).not.toHaveBeenCalled();
  });
});
