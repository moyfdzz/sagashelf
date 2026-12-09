import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/admin.moderation";
import { action, headers, loader, meta } from "./admin.moderation";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  readAdminWrite: vi.fn(),
  listOpenReports: vi.fn(),
  listSuspiciousUploads: vi.fn(),
  listRestrictedAccounts: vi.fn(),
  findPersonByUsername: vi.fn(),
  runModerationAction: vi.fn(),
  getClerkKeys: vi.fn(),
  clerkUsers: { marker: "clerk users" },
}));

vi.mock("@clerk/react-router/server", () => ({
  rootAuthLoader: async (_args: unknown, callback: () => unknown) => callback(),
}));
vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({ users: mocks.clerkUsers }),
}));
vi.mock("~server/auth/require", () => ({ requireRole: mocks.requireRole }));
vi.mock("~server/auth/admin-write", () => ({
  readAdminWrite: mocks.readAdminWrite,
}));
vi.mock("~server/db/moderation", () => ({
  listOpenReports: mocks.listOpenReports,
  listSuspiciousUploads: mocks.listSuspiciousUploads,
  queuePageSize: 50,
}));
vi.mock("~server/db/account-actions", () => ({
  listRestrictedAccounts: mocks.listRestrictedAccounts,
  findPersonByUsername: mocks.findPersonByUsername,
}));
vi.mock("~server/moderation/run-action", () => ({
  runModerationAction: mocks.runModerationAction,
}));
const fakePictures = vi.hoisted(() => ({
  bucket: { fake: "bucket" },
  origin: "https://img.sagashelf.app",
}));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
  getClerkKeys: mocks.getClerkKeys,
  getPictureStore: () => fakePictures,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
  getLocale: () => "en",
  localeOf: () => "en",
}));

const reportId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";
const picture = "https://img.clerk.com/photo-one";

const report = (fields: Record<string, unknown> = {}) => ({
  id: reportId,
  kind: "picture",
  reason: "violent",
  details: null,
  createdAt: new Date("2026-11-06T12:00:00Z"),
  username: "bob",
  pictureUrl: picture,
  hidden: false,
  current: true,
  sensitive: false,
  account: "active",
  protected: false,
  ...fields,
});

beforeEach(() => {
  mocks.requireRole.mockReset().mockResolvedValue({ id: "admin-1" });
  mocks.getClerkKeys
    .mockReset()
    .mockReturnValue({ publishableKey: "pk", secretKey: "sk" });
  mocks.listOpenReports.mockReset().mockResolvedValue([report()]);
  mocks.listSuspiciousUploads.mockReset().mockResolvedValue([]);
  mocks.listRestrictedAccounts.mockReset().mockResolvedValue([]);
  mocks.findPersonByUsername.mockReset().mockResolvedValue(null);
  mocks.runModerationAction.mockReset().mockResolvedValue("notice=dismissed");
  mocks.readAdminWrite.mockReset().mockResolvedValue({
    user: { id: "admin-1" },
    form: { intent: "dismiss", id: reportId },
  });
});

const load = (search = "") =>
  loader({
    request: new Request(`https://sagashelf.app/admin/moderation${search}`),
    params: {},
    context: {},
  } as unknown as Route.LoaderArgs);

type Loaded = {
  confirm: { id: string; action: string } | null;
  reports: {
    pictureUrl: string | null;
    reasonKey: string | null;
    warnReasons: string[];
    warnSelected: string;
  }[];
  accounts: unknown[];
  accountsPage: number;
  accountsHasMore: boolean;
};

const submit = (form: Record<string, string>) => {
  mocks.readAdminWrite.mockResolvedValue({ user: { id: "admin-1" }, form });
  return action({
    request: new Request("https://sagashelf.app/admin/moderation", {
      method: "POST",
    }),
    params: {},
    context: {},
  } as unknown as Route.ActionArgs) as Promise<Response>;
};

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (thrown) {
    return thrown as { init?: { status: number } };
  }
  throw new Error("Expected a refusal");
}

describe("the moderation panel (SAG-143)", () => {
  it("asks for an administrator and lists the reports, the restricted accounts and the uploads", async () => {
    mocks.listRestrictedAccounts.mockResolvedValue([
      {
        id: "u1",
        clerkId: "clerk_1",
        username: "carl",
        state: "banned",
        changedAt: new Date("2026-11-06T10:00:00Z"),
        note: "repeated spam",
      },
    ]);

    const result = await load();

    expect(mocks.requireRole).toHaveBeenCalledWith(expect.anything(), "admin");
    // The reports are asked for with the administrator of the session, to protect their own.
    expect(mocks.listOpenReports).toHaveBeenCalledWith(
      { fake: "database" },
      "admin-1",
    );
    expect(result).toMatchObject({
      publishableKey: "pk",
      notice: null,
      error: null,
      confirm: null,
      reports: [{ id: reportId, username: "bob", pictureUrl: picture }],
      accounts: [
        {
          id: "u1",
          username: "carl",
          state: "banned",
          changedAt: Date.parse("2026-11-06T10:00:00Z"),
          note: "repeated spam",
        },
      ],
      uploads: [],
    });
  });

  it("does not send the Clerk id of a restricted account to the page", async () => {
    mocks.listRestrictedAccounts.mockResolvedValue([
      {
        id: "u1",
        clerkId: "clerk_secretish",
        username: "carl",
        state: "suspended",
        changedAt: null,
        note: null,
      },
    ]);

    const result = await load();

    expect(JSON.stringify(result)).not.toContain("clerk_secretish");
  });

  it("pages the restricted accounts: a row more than a page says there is a next one (SAG-170)", async () => {
    const account = (n: number) => ({
      id: `u${n}`,
      clerkId: `clerk_${n}`,
      username: `user${n}`,
      state: "banned",
      changedAt: null,
      note: null,
    });
    const rows = Array.from({ length: 51 }, (_, n) => account(n));
    mocks.listRestrictedAccounts.mockResolvedValue(rows);

    const first = (await load()) as unknown as Loaded;

    expect(mocks.listRestrictedAccounts).toHaveBeenCalledWith(
      { fake: "database" },
      51,
      0,
    );
    expect(first.accounts).toHaveLength(50);
    expect(first).toMatchObject({ accountsPage: 1, accountsHasMore: true });

    mocks.listRestrictedAccounts.mockResolvedValue([account(50)]);
    const second = (await load("?page=2")) as unknown as Loaded;

    expect(mocks.listRestrictedAccounts).toHaveBeenLastCalledWith(
      { fake: "database" },
      51,
      50,
    );
    expect(second.accounts).toHaveLength(1);
    expect(second).toMatchObject({ accountsPage: 2, accountsHasMore: false });
  });

  it("caps the page of the restricted accounts and ignores a page that is not a number", async () => {
    await load("?page=100000");
    expect(mocks.listRestrictedAccounts).toHaveBeenLastCalledWith(
      { fake: "database" },
      51,
      99 * 50,
    );

    await load("?page=abc");
    expect(mocks.listRestrictedAccounts).toHaveBeenLastCalledWith(
      { fake: "database" },
      51,
      0,
    );
  });

  it("reads nothing for somebody who is not an administrator, nor with no Clerk keys", async () => {
    const refused = { init: { status: 403 } };
    mocks.requireRole.mockRejectedValue(refused);
    expect(await refusal(load())).toBe(refused);
    expect(mocks.listOpenReports).not.toHaveBeenCalled();

    mocks.requireRole.mockResolvedValue({ id: "admin-1" });
    mocks.getClerkKeys.mockReturnValue(null);
    expect((await refusal(load())).init?.status).toBe(503);
    expect(mocks.listOpenReports).not.toHaveBeenCalled();
  });

  it("gives each report the reasons a warning can use, those of its kind, and starts on its own", async () => {
    mocks.listOpenReports.mockResolvedValue([
      report(),
      report({ id: "two", kind: "user", reason: "spam" }),
      report({ id: "three", kind: "user", reason: "copyright" }),
    ]);

    const { reports } = (await load()) as unknown as Loaded;

    expect(reports[0]).toMatchObject({
      reasonKey: "violent",
      warnSelected: "violent",
    });
    expect(reports[0]?.warnReasons).toEqual([
      "sexual_content",
      "sexual_minors",
      "other_person",
      "violent",
      "other",
    ]);
    expect(reports[1]?.warnReasons).toEqual([
      "spam",
      "harassment",
      "impersonation",
      "hate",
      "other",
    ]);
    // An old reason that has no text is not shown, and the warning starts on "other".
    expect(reports[2]).toMatchObject({
      reasonKey: null,
      warnSelected: "other",
    });
  });

  it("sends the review of a report of a review with the address of its title, and null when it is gone (ADR-057)", async () => {
    const mediaId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e99";
    const asked = new Date("2026-11-19T12:00:00Z");
    mocks.listOpenReports.mockResolvedValue([
      report({
        kind: "review",
        reason: "spoiler",
        pictureUrl: null,
        review: {
          body: "El texto",
          spoiler: false,
          spoilerRequestedAt: asked,
          media: { id: mediaId, type: "anime", title: "Sousou no Frieren" },
        },
      }),
      report({
        id: "two",
        kind: "review",
        reason: "spam",
        pictureUrl: null,
        review: null,
      }),
    ]);

    const { reports } = (await load()) as unknown as Loaded;

    expect(reports[0]).toMatchObject({
      warnSelected: "spoiler",
      review: {
        body: "El texto",
        spoiler: false,
        spoilerRequestedAt: asked.getTime(),
        media: {
          title: "Sousou no Frieren",
          href: `/media/anime/sousou-no-frieren-${mediaId}`,
        },
      },
    });
    expect(reports[0]?.warnReasons).toContain("spoiler");
    expect(reports[1]).toMatchObject({ review: null });
  });

  it("does not send the address of a picture reported for minors until that one is asked for", async () => {
    mocks.listOpenReports.mockResolvedValue([
      report({ sensitive: true, hidden: true }),
      report({ id: "other", sensitive: true, hidden: true }),
    ]);

    const closed = (await load()) as unknown as Loaded;
    expect(closed.reports.map((r) => r.pictureUrl)).toEqual([null, null]);
    expect(JSON.stringify(closed)).not.toContain(picture);

    const opened = (await load(`?view=${reportId}`)) as unknown as Loaded;
    expect(opened.reports.map((r) => r.pictureUrl)).toEqual([picture, null]);
  });

  it("never sends an address that is not https", async () => {
    mocks.listOpenReports.mockResolvedValue([
      report({ pictureUrl: "http://img.clerk.com/photo" }),
      report({ id: "two", pictureUrl: "javascript:alert(1)" }),
    ]);

    const result = (await load()) as unknown as Loaded;

    expect(result.reports.map((r) => r.pictureUrl)).toEqual([null, null]);
  });

  it("says what happened, only with words it knows", async () => {
    for (const notice of [
      "warned",
      "suspended",
      "banned",
      "banned_no_clerk",
      "lifted",
      "lifted_no_clerk",
    ]) {
      expect(await load(`?notice=${notice}`)).toMatchObject({ notice });
    }
    for (const error of [
      "not_allowed",
      "picture_hidden",
      "outdated",
      "clerk_changed",
    ]) {
      expect(await load(`?error=${error}`)).toMatchObject({ error });
    }
    expect(await load("?notice=%3Cb%3E&error=x")).toMatchObject({
      notice: null,
      error: null,
    });
  });

  it("asks to confirm an action of the list on a report, and only with both", async () => {
    for (const action of ["remove", "suspend", "ban"]) {
      expect(await load(`?confirm=${reportId}&do=${action}`)).toMatchObject({
        confirm: { id: reportId, action },
      });
    }
    for (const search of [
      `?confirm=${reportId}`,
      "?do=ban",
      `?confirm=${reportId}&do=lift`,
      `?confirm=${reportId}&do=dismiss`,
      "?confirm=nope&do=ban",
    ]) {
      expect(await load(search)).toMatchObject({ confirm: null });
    }
  });

  it("says why Clerk refused, only for the error that says so, and only with a safe string", async () => {
    expect(
      await load("?error=failed&detail=403%20feature_not_enabled"),
    ).toMatchObject({ error: "failed", detail: "403 feature_not_enabled" });
    expect(await load("?error=failed")).toMatchObject({ detail: null });
    expect(
      await load("?error=failed&detail=%3Cb%3Ebold%3C%2Fb%3E"),
    ).toMatchObject({ error: "failed", detail: null });
    // Another error does not carry a detail of its own.
    expect(await load("?error=not_found&detail=403%20x")).toMatchObject({
      error: "not_found",
      detail: null,
    });
  });

  it("is private and not indexed", () => {
    expect(headers()).toEqual({ "Cache-Control": "private, no-store" });
    expect(meta({ loaderData: { title: "T" } } as never)).toContainEqual({
      name: "robots",
      content: "noindex, nofollow",
    });
  });
});

describe("acting on a person with no report (SAG-146)", () => {
  const found = {
    userId: "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e70",
    clerkId: "clerk_private_id",
    username: "bob_reads",
    displayName: "Bob",
    state: "active",
    protected: false,
  };

  type PersonLoaded = {
    personQuery: string | null;
    person: Record<string, unknown> | null;
    personConfirm: string | null;
    personWarnReasons: string[];
    confirm: unknown;
  };

  it("looks nobody up until a username is asked for", async () => {
    const result = (await load()) as unknown as PersonLoaded;

    expect(mocks.findPersonByUsername).not.toHaveBeenCalled();
    expect(result).toMatchObject({ personQuery: null, person: null });
  });

  it("finds the person by username as the administrator of the session, and sends the card", async () => {
    mocks.findPersonByUsername.mockResolvedValue(found);

    const result = (await load("?person=bob_reads")) as unknown as PersonLoaded;

    expect(mocks.findPersonByUsername).toHaveBeenCalledWith(
      { fake: "database" },
      "admin-1",
      "bob_reads",
    );
    expect(result.personQuery).toBe("bob_reads");
    expect(result.person).toEqual({
      id: found.userId,
      username: "bob_reads",
      displayName: "Bob",
      account: "active",
      protected: false,
    });
    // The Clerk id stays on the server.
    expect(JSON.stringify(result)).not.toContain("clerk_private_id");
  });

  it("says what was searched when nobody has the username", async () => {
    const result = (await load(
      "?person=ghost_user",
    )) as unknown as PersonLoaded;

    expect(result).toMatchObject({ personQuery: "ghost_user", person: null });
  });

  it("does not search for something that cannot be a username", async () => {
    for (const search of [
      "?person=ab",
      "?person=has%20space",
      "?person=a%2Fb",
      `?person=${"x".repeat(31)}`,
      "?person=",
    ]) {
      const result = (await load(search)) as unknown as PersonLoaded;
      expect(result.personQuery).toBeNull();
    }
    expect(mocks.findPersonByUsername).not.toHaveBeenCalled();
  });

  it("gives the reasons for a person to warn with", async () => {
    const result = (await load()) as unknown as PersonLoaded;

    expect(result.personWarnReasons).toEqual([
      "spam",
      "harassment",
      "impersonation",
      "hate",
      "other",
    ]);
  });

  it("asks to confirm suspending or banning the person of the card, and nothing else", async () => {
    mocks.findPersonByUsername.mockResolvedValue(found);

    for (const action of ["suspend", "ban"]) {
      expect(await load(`?person=bob_reads&do=${action}`)).toMatchObject({
        personConfirm: action,
      });
    }
    for (const action of ["remove", "lift", "warn", "x"]) {
      expect(await load(`?person=bob_reads&do=${action}`)).toMatchObject({
        personConfirm: null,
      });
    }
  });

  it("asks for no modal without a person found, nor when a report asks for its own", async () => {
    expect(await load("?person=ghost_user&do=ban")).toMatchObject({
      personConfirm: null,
    });

    mocks.findPersonByUsername.mockResolvedValue(found);
    const both = await load(`?person=bob_reads&confirm=${reportId}&do=ban`);
    expect(both).toMatchObject({
      personConfirm: null,
      confirm: { id: reportId, action: "ban" },
    });
  });
});

describe("answering a report (SAG-143)", () => {
  it("uses the write checks of the administration, with a small limit", async () => {
    await submit({ intent: "dismiss", id: reportId });

    expect(mocks.readAdminWrite).toHaveBeenCalledWith(
      expect.anything(),
      "moderation",
      4024, // 200 emoji and a quarter more, of 12 bytes, and 1,024 for the rest (SAG-290, SAG-299)
    );
  });

  it("hands the form, the database, Clerk, the bucket of pictures and the administrator of the session to the work", async () => {
    await submit({ intent: "ban", id: reportId });

    expect(mocks.runModerationAction).toHaveBeenCalledWith(
      { fake: "database" },
      mocks.clerkUsers,
      "admin-1",
      { intent: "ban", id: reportId },
      fakePictures,
    );
  });

  it("goes back to the panel saying how it went", async () => {
    mocks.runModerationAction.mockResolvedValue("notice=banned");
    const ok = await submit({ intent: "ban", id: reportId });
    expect(ok.status).toBe(303);
    expect(ok.headers.get("Location")).toBe("/admin/moderation?notice=banned");

    mocks.runModerationAction.mockResolvedValue("error=failed");
    const failed = await submit({ intent: "ban", id: reportId });
    expect(failed.headers.get("Location")).toBe(
      "/admin/moderation?error=failed",
    );
  });

  it("hands a direct action to the work with the username and the note, and an empty note as none", async () => {
    await submit({
      intent: "ban_person",
      username: "bob_reads",
      note: "  seen twice  ",
    });
    await submit({ intent: "suspend_person", username: "bob_reads", note: "" });
    await submit({
      intent: "warn_person",
      username: "bob_reads",
      reason: "spam",
    });

    expect(mocks.runModerationAction.mock.calls.map((call) => call[3])).toEqual(
      [
        { intent: "ban_person", username: "bob_reads", note: "seen twice" },
        { intent: "suspend_person", username: "bob_reads", note: null },
        {
          intent: "warn_person",
          username: "bob_reads",
          reason: "spam",
          note: null,
        },
      ],
    );
  });

  it("goes back to the card of the person when the work says so", async () => {
    mocks.runModerationAction.mockResolvedValue(
      "person=bob_reads&notice=banned",
    );

    const response = await submit({
      intent: "ban_person",
      username: "bob_reads",
    });

    expect(response.headers.get("Location")).toBe(
      "/admin/moderation?person=bob_reads&notice=banned",
    );
  });

  it("passes the reason of a warning, and no other field", async () => {
    await submit({ intent: "warn", id: reportId, reason: "harassment" });

    expect(mocks.runModerationAction.mock.calls[0]?.[3]).toEqual({
      intent: "warn",
      id: reportId,
      reason: "harassment",
    });
  });

  it("writes nothing for a form that is not an action, or that carries more", async () => {
    const forms: Record<string, string>[] = [
      { intent: "delete", id: reportId },
      { intent: "dismiss", id: "not-an-id" },
      { intent: "dismiss" },
      { intent: "dismiss", id: reportId, status: "resolved" },
      { intent: "warn", id: reportId },
      { intent: "ban", id: reportId, reason: "spam" },
      { intent: "lift", id: reportId, role: "admin" },
      { intent: "ban_person", username: "bob_reads", id: reportId },
      { intent: "ban_person", username: "a b" },
      { intent: "warn_person", username: "bob_reads" },
      { intent: "suspend_person", username: "bob_reads", reason: "spam" },
      // A long note in a form that is wrong in another way stays a plain refusal (SAG-326).
      { intent: "ban_person", username: "a b", note: "x".repeat(201) },
    ];
    for (const form of forms) {
      const response = await submit(form);
      expect(response.headers.get("Location")).toBe(
        "/admin/moderation?error=invalid_request",
      );
    }
    expect(mocks.runModerationAction).not.toHaveBeenCalled();
  });

  // The note has no maxLength, since the browser counts an emoji as two (SAG-326): the server
  // counts, and a refused note comes back to the form that sent it.
  it("takes a note of 200 emoji", async () => {
    const note = "📝".repeat(200);

    await submit({ intent: "ban_person", username: "bob_reads", note });

    expect(mocks.runModerationAction.mock.calls[0][3]).toEqual({
      intent: "ban_person",
      username: "bob_reads",
      note,
    });
  });

  it("gives a note over the limit back to the form that sent it, and does nothing", async () => {
    const note = "📝".repeat(201);
    const forms: Record<string, string>[] = [
      { intent: "warn_person", username: "bob_reads", reason: "spam", note },
      { intent: "suspend_person", username: "bob_reads", note },
      { intent: "ban_person", username: "bob_reads", note },
    ];
    for (const form of forms) {
      const answer = (await submit(form)) as unknown as {
        data: unknown;
        init: { status: number; headers: Record<string, string> };
      };

      expect(answer.data).toEqual({
        error: "note_too_long",
        intent: form.intent,
        note,
        reason: form.reason ?? null,
      });
      expect(answer.init.status).toBe(400);
      expect(answer.init.headers["Cache-Control"]).toContain("no-store");
    }
    expect(mocks.runModerationAction).not.toHaveBeenCalled();
  });

  it("is a 503 with no Clerk keys, and does nothing", async () => {
    mocks.getClerkKeys.mockReturnValue(null);

    expect(
      (await refusal(submit({ intent: "ban", id: reportId }))).init?.status,
    ).toBe(503);
    expect(mocks.runModerationAction).not.toHaveBeenCalled();
  });

  it("lets the refusals of the write checks through, and does nothing", async () => {
    const refused = { init: { status: 429 } };
    mocks.readAdminWrite.mockRejectedValue(refused);

    expect(
      await refusal(
        action({
          request: new Request("https://sagashelf.app/admin/moderation", {
            method: "POST",
          }),
          params: {},
          context: {},
        } as unknown as Route.ActionArgs),
      ),
    ).toBe(refused);
    expect(mocks.runModerationAction).not.toHaveBeenCalled();
  });
});
