import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/admin.moderation.sagas";
import { action, headers, loader, meta } from "./admin.moderation.sagas";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  readAdminWrite: vi.fn(),
  listPendingSuggestions: vi.fn(),
  acceptSuggestion: vi.fn(),
  rejectSuggestion: vi.fn(),
  getClerkKeys: vi.fn(),
  locale: vi.fn(() => "es"),
}));

vi.mock("@clerk/react-router/server", () => ({
  rootAuthLoader: async (_args: unknown, callback: () => unknown) => callback(),
}));
vi.mock("~server/auth/require", () => ({ requireRole: mocks.requireRole }));
vi.mock("~server/auth/admin-write", () => ({
  readAdminWrite: mocks.readAdminWrite,
}));
vi.mock("~server/db/saga-suggestions", () => ({
  listPendingSuggestions: mocks.listPendingSuggestions,
  acceptSuggestion: mocks.acceptSuggestion,
  rejectSuggestion: mocks.rejectSuggestion,
  suggestionQueuePageSize: 2,
}));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
  getClerkKeys: mocks.getClerkKeys,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
  getLocale: mocks.locale,
}));

const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";
const admin = { id: "admin-from-session", role: "admin" };
const back = "/admin/moderation/sagas";

const pending = (work: string) => ({
  id,
  sagaId: "saga-id",
  sagaSlug: "dune",
  sagaTitles: { es: "Duna", en: "Dune" },
  work,
  qid: null,
  note: null,
  username: "ana",
  createdAt: new Date("2026-12-06T10:00:00Z"),
});

beforeEach(() => {
  mocks.requireRole.mockReset().mockResolvedValue(admin);
  mocks.getClerkKeys
    .mockReset()
    .mockReturnValue({ publishableKey: "pk_test_for_the_tests" });
  mocks.listPendingSuggestions.mockReset().mockResolvedValue([]);
  mocks.acceptSuggestion.mockReset().mockResolvedValue("accepted");
  mocks.rejectSuggestion.mockReset().mockResolvedValue(true);
  mocks.readAdminWrite.mockReset();
  mocks.locale.mockReset().mockReturnValue("es");
});

const load = (search = "") =>
  loader({
    request: new Request(`http://localhost${back}${search}`),
    params: {},
    context: {},
  } as unknown as Route.LoaderArgs);

const decide = (form: Record<string, string>) => {
  mocks.readAdminWrite.mockResolvedValue({ user: admin, form });
  return action({
    request: new Request(`http://localhost${back}`, { method: "POST" }),
    params: {},
    context: {},
  } as unknown as Route.ActionArgs) as Promise<Response>;
};

describe("the queue of works suggested for sagas (SAG-93)", () => {
  it("asks for an administrator and reads nothing for anybody else", async () => {
    mocks.requireRole.mockRejectedValue(new Response(null, { status: 404 }));

    await expect(load()).rejects.toBeInstanceOf(Response);
    expect(mocks.requireRole).toHaveBeenCalledWith(expect.anything(), "admin");
    expect(mocks.listPendingSuggestions).not.toHaveBeenCalled();
  });

  it("pages the queue and names the saga in the administrator's language", async () => {
    mocks.listPendingSuggestions.mockResolvedValue([
      pending("One"),
      pending("Two & more"),
      pending("Three"),
    ]);

    const result = await load("?page=2");

    expect(mocks.listPendingSuggestions).toHaveBeenCalledWith(
      { fake: "database" },
      3,
      2,
    );
    expect(result.hasMore).toBe(true);
    expect(result.suggestions.map((item) => item.work)).toEqual([
      "One",
      "Two & more",
    ]);
    expect(result.suggestions[1]).toMatchObject({
      saga: "Duna",
      sagaHref: "/es/sagas/dune",
      editHref: "/admin/sagas/saga-id",
      searchHref:
        "https://www.wikidata.org/w/index.php?search=Two%20%26%20more",
      createdAt: new Date("2026-12-06T10:00:00Z").getTime(),
    });

    mocks.locale.mockReturnValue("en");
    expect((await load()).suggestions[0]).toMatchObject({
      saga: "Dune",
      sagaHref: "/sagas/dune",
    });
  });

  it("reads only the notices and errors it knows from the address", async () => {
    expect(await load("?notice=already_there&error=invalid_qid")).toMatchObject(
      { notice: "already_there", error: "invalid_qid" },
    );
    expect(await load("?notice=sent&error=<b>")).toMatchObject({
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

  it("accepts as the administrator of the session, with the item written in the form", async () => {
    const result = await decide({
      id,
      decision: "accept",
      qid: "https://www.wikidata.org/wiki/Q190192",
    });

    expect(mocks.readAdminWrite).toHaveBeenCalledWith(
      expect.anything(),
      "moderation",
      1024,
    );
    expect(mocks.acceptSuggestion).toHaveBeenCalledWith(
      { fake: "database" },
      "admin-from-session",
      id,
      "Q190192",
    );
    expect(result.headers.get("Location")).toBe(`${back}?notice=accepted`);
  });

  it.each([
    ["already_there", `${back}?notice=already_there`],
    ["changed", `${back}?error=changed`],
  ] as const)("says when an accept was %s", async (outcome, location) => {
    mocks.acceptSuggestion.mockResolvedValue(outcome);

    const result = await decide({ id, decision: "accept", qid: "Q1" });

    expect(result.headers.get("Location")).toBe(location);
  });

  it("rejects without an item, and says when someone had already decided", async () => {
    const rejected = await decide({ id, decision: "reject", qid: "" });
    mocks.rejectSuggestion.mockResolvedValue(false);
    const changed = await decide({ id, decision: "reject" });

    expect(mocks.rejectSuggestion).toHaveBeenCalledWith(
      { fake: "database" },
      "admin-from-session",
      id,
    );
    expect(rejected.headers.get("Location")).toBe(`${back}?notice=rejected`);
    expect(changed.headers.get("Location")).toBe(`${back}?error=changed`);
    expect(mocks.acceptSuggestion).not.toHaveBeenCalled();
  });

  it("asks for an item when an accept has none that is one", async () => {
    for (const qid of ["", "Dune Messiah", "P31"]) {
      const result = await decide({ id, decision: "accept", qid });
      expect(result.headers.get("Location"), qid).toBe(
        `${back}?error=invalid_qid`,
      );
    }
    expect(mocks.acceptSuggestion).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, string>]>([
    ["an id that is not one", { id: "x", decision: "reject" }],
    ["a decision that does not exist", { id, decision: "hide" }],
    ["a field the form does not have", { id, decision: "reject", by: "x" }],
    [
      "an accept whose id is not one",
      { id: "x", decision: "accept", qid: "Q1" },
    ],
    [
      "an accept with a field the form does not have",
      { id, decision: "accept", qid: "Q1", by: "x" },
    ],
  ])("refuses %s and decides nothing", async (_name, form) => {
    const result = await decide(form);

    expect(result.headers.get("Location")).toBe(
      `${back}?error=invalid_request`,
    );
    expect(mocks.acceptSuggestion).not.toHaveBeenCalled();
    expect(mocks.rejectSuggestion).not.toHaveBeenCalled();
  });
});
