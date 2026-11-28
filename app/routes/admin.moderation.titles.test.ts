import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/admin.moderation.titles";
import { action, headers, loader, meta } from "./admin.moderation.titles";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  readAdminWrite: vi.fn(),
  listPendingCustomEntries: vi.fn(),
  decideCustomEntry: vi.fn(),
  getClerkKeys: vi.fn(),
}));

vi.mock("@clerk/react-router/server", () => ({
  rootAuthLoader: async (_args: unknown, callback: () => unknown) => callback(),
}));
vi.mock("~server/auth/require", () => ({ requireRole: mocks.requireRole }));
vi.mock("~server/auth/admin-write", () => ({
  readAdminWrite: mocks.readAdminWrite,
}));
vi.mock("~server/db/custom-moderation", () => ({
  listPendingCustomEntries: mocks.listPendingCustomEntries,
  decideCustomEntry: mocks.decideCustomEntry,
  customQueuePageSize: 2,
}));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
  getClerkKeys: mocks.getClerkKeys,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
}));

const mediaId = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";
const version = "2026-11-20 10:00:00.123456";
const admin = { id: "admin-from-session", role: "admin" };

const pending = (title: string) => ({
  mediaId,
  title,
  kind: "book",
  year: 2024,
  username: "ana",
  createdAt: new Date("2026-11-20T10:00:00Z"),
  version,
});

beforeEach(() => {
  mocks.requireRole.mockReset().mockResolvedValue(admin);
  mocks.getClerkKeys
    .mockReset()
    .mockReturnValue({ publishableKey: "pk_test_for_the_tests" });
  mocks.listPendingCustomEntries.mockReset().mockResolvedValue([]);
  mocks.decideCustomEntry.mockReset().mockResolvedValue(true);
  mocks.readAdminWrite.mockReset();
});

const load = (search = "") =>
  loader({
    request: new Request(`http://localhost/admin/moderation/titles${search}`),
    params: {},
    context: {},
  } as unknown as Route.LoaderArgs);

const decide = (form: Record<string, string>) => {
  mocks.readAdminWrite.mockResolvedValue({ user: admin, form });
  return action({
    request: new Request("http://localhost/admin/moderation/titles", {
      method: "POST",
    }),
    params: {},
    context: {},
  } as unknown as Route.ActionArgs) as Promise<Response>;
};

describe("the queue of suggested titles (SAG-19)", () => {
  it("asks for an administrator and reads nothing for anybody else", async () => {
    mocks.requireRole.mockRejectedValue(new Response(null, { status: 404 }));

    await expect(load()).rejects.toBeInstanceOf(Response);
    expect(mocks.requireRole).toHaveBeenCalledWith(expect.anything(), "admin");
    expect(mocks.listPendingCustomEntries).not.toHaveBeenCalled();
  });

  it("pages the queue: a row more than a page says there is a next one", async () => {
    mocks.listPendingCustomEntries.mockResolvedValue([
      pending("One"),
      pending("Two"),
      pending("Three"),
    ]);

    const result = await load("?page=2");

    expect(mocks.listPendingCustomEntries).toHaveBeenCalledWith(
      { fake: "database" },
      3,
      2,
    );
    expect(result.page).toBe(2);
    expect(result.hasMore).toBe(true);
    expect(result.titles.map((item) => item.title)).toEqual(["One", "Two"]);
    expect(result.titles[0]).toMatchObject({
      version,
      createdAt: new Date("2026-11-20T10:00:00Z").getTime(),
    });
  });

  it("reads only the notices and errors it knows from the address", async () => {
    expect(await load("?notice=approved&error=changed")).toMatchObject({
      notice: "approved",
      error: "changed",
    });
    expect(await load("?notice=hacked&error=<b>")).toMatchObject({
      notice: null,
      error: null,
    });
  });

  it("is private and not indexed", () => {
    expect(headers()).toEqual({ "Cache-Control": "private, no-store" });
    expect(meta({ loaderData: { title: "T" } } as never)).toContainEqual({
      name: "robots",
      content: "noindex, nofollow",
    });
  });

  it("decides as the administrator of the session, the text that was read", async () => {
    const result = await decide({ mediaId, version, decision: "approve" });

    expect(mocks.readAdminWrite).toHaveBeenCalledWith(
      expect.anything(),
      "moderation",
      1024,
    );
    expect(mocks.decideCustomEntry).toHaveBeenCalledWith(
      { fake: "database" },
      "admin-from-session",
      mediaId,
      version,
      "approve",
    );
    expect(result.headers.get("Location")).toBe(
      "/admin/moderation/titles?notice=approved",
    );
  });

  it("says when a rejection worked, and when the title had changed", async () => {
    const rejected = await decide({ mediaId, version, decision: "reject" });
    mocks.decideCustomEntry.mockResolvedValue(false);
    const changed = await decide({ mediaId, version, decision: "reject" });

    expect(rejected.headers.get("Location")).toBe(
      "/admin/moderation/titles?notice=rejected",
    );
    expect(changed.headers.get("Location")).toBe(
      "/admin/moderation/titles?error=changed",
    );
  });

  it.each<[string, Record<string, string>]>([
    ["an id that is not one", { mediaId: "x", version, decision: "approve" }],
    ["a decision that does not exist", { mediaId, version, decision: "hide" }],
    ["no version", { mediaId, version: "", decision: "approve" }],
    [
      "a field the form does not have",
      { mediaId, version, decision: "approve", ownerId: "x" },
    ],
  ])("refuses %s and decides nothing", async (_name, form) => {
    const result = await decide(form);

    expect(result.headers.get("Location")).toBe(
      "/admin/moderation/titles?error=invalid_request",
    );
    expect(mocks.decideCustomEntry).not.toHaveBeenCalled();
  });
});
