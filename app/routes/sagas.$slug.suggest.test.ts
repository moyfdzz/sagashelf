import { beforeEach, describe, expect, it, vi } from "vitest";

import { contentLengthOf, emoji } from "~server/testing/form-size";
import type { Route } from "./+types/sagas.$slug.suggest";
import { action, headers, loader, meta } from "./sagas.$slug.suggest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  getDb: vi.fn(),
  findSuggestableSaga: vi.fn(),
  suggestSagaWork: vi.fn(),
  locale: vi.fn(() => "es"),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
}));

vi.mock("~server/auth/require", () => ({ requireUser: mocks.requireUser }));
vi.mock("~server/runtime-env", () => ({
  getDb: mocks.getDb,
  getWriteLimiter: () => ({ limit: mocks.limit }),
}));
vi.mock("~server/db/saga-suggestions", () => ({
  findSuggestableSaga: mocks.findSuggestableSaga,
  suggestSagaWork: mocks.suggestSagaWork,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
  getLocale: mocks.locale,
}));

const db = { fake: "database" };
const session = { id: "user-1", clerkId: "clerk_1", role: "user" };
const saga = {
  id: "saga-id",
  slug: "dune",
  titles: { es: "Duna", en: "Dune" },
};

beforeEach(() => {
  mocks.requireUser.mockReset().mockResolvedValue(session);
  mocks.getDb.mockReset().mockResolvedValue(db);
  mocks.findSuggestableSaga.mockReset().mockResolvedValue(saga);
  mocks.suggestSagaWork.mockReset().mockResolvedValue("sent");
  mocks.locale.mockReset().mockReturnValue("es");
  mocks.limit.mockReset().mockResolvedValue({ success: true });
});

function send(
  fields: Record<string, string>,
  extraHeaders: Record<string, string> = {},
  slug = "dune",
) {
  const request = new Request(`http://localhost/sagas/${slug}/suggest`, {
    method: "POST",
    headers: { Origin: "http://localhost", ...extraHeaders },
    body: new URLSearchParams(fields),
  });
  return action({
    request,
    params: { slug },
    context: {},
  } as unknown as Route.ActionArgs);
}

const open = (search = "", slug = "dune") =>
  loader({
    request: new Request(`http://localhost/sagas/${slug}/suggest${search}`),
    params: { slug },
    context: {},
  } as unknown as Route.LoaderArgs);

async function status(promise: Promise<unknown>) {
  try {
    const value = await promise;
    return value instanceof Response
      ? value.status
      : (value as { init?: { status?: number } }).init?.status;
  } catch (thrown) {
    if (thrown instanceof Response) return thrown.status;
    return (thrown as { init?: { status?: number } }).init?.status;
  }
}

describe("the page of a suggestion (SAG-93)", () => {
  it("asks for a session, and names the saga in the person's language with the way back", async () => {
    const page = await open();

    expect(mocks.requireUser).toHaveBeenCalled();
    expect(mocks.findSuggestableSaga).toHaveBeenCalledWith(db, "dune");
    expect(page).toMatchObject({ name: "Duna", back: "/es/sagas/dune" });

    mocks.locale.mockReturnValue("en");
    expect(await open()).toMatchObject({ name: "Dune", back: "/sagas/dune" });
  });

  it("answers 404 for an address that is no saga or a saga that is not published", async () => {
    expect(await status(open("", "Not_A_Slug"))).toBe(404);
    expect(mocks.requireUser).not.toHaveBeenCalled();

    mocks.findSuggestableSaga.mockResolvedValue(null);
    expect(await status(open())).toBe(404);
  });

  it("reads only the notices it knows", async () => {
    expect(await open("?notice=sent")).toMatchObject({ notice: "sent" });
    expect(await open("?notice=<b>")).toMatchObject({ notice: null });
  });

  it("is private and not indexed", () => {
    const merged = headers({
      loaderHeaders: new Headers({ "Cache-Control": "public, max-age=60" }),
    } as never);
    expect(merged.get("Cache-Control")).toBe("private, no-store");
    expect(meta({ loaderData: { pageTitle: "T" } } as never)).toContainEqual({
      name: "robots",
      content: "noindex, nofollow",
    });
  });
});

describe("sending a suggestion", () => {
  it("saves it as the person of the session, with the item a Wikidata address names", async () => {
    const result = (await send({
      work: " https://www.wikidata.org/wiki/Q190192 ",
      note: "The first\r\nbook",
    })) as Response;

    expect(mocks.limit).toHaveBeenCalledWith(
      expect.objectContaining({
        key: expect.stringContaining("suggest:user-1"),
      }),
    );
    expect(mocks.suggestSagaWork).toHaveBeenCalledWith(db, {
      authorId: "user-1",
      sagaId: "saga-id",
      work: "https://www.wikidata.org/wiki/Q190192",
      qid: "Q190192",
      note: "The first\nbook",
    });
    expect(result.status).toBe(303);
    expect(result.headers.get("Location")).toBe(
      "/sagas/dune/suggest?notice=sent",
    );
  });

  it("keeps a title as a title, and an empty note as none", async () => {
    await send({ work: "Dune Messiah", note: "" });

    expect(mocks.suggestSagaWork).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ work: "Dune Messiah", qid: null, note: null }),
    );
  });

  it.each(["duplicate", "limit"] as const)(
    "goes back to the page saying %s",
    async (outcome) => {
      mocks.suggestSagaWork.mockResolvedValue(outcome);

      const result = (await send({ work: "Dune Messiah" })) as Response;

      expect(result.headers.get("Location")).toBe(
        `/sagas/dune/suggest?notice=${outcome}`,
      );
    },
  );

  it("answers 404 for a saga that is gone or no longer published, before or while saving", async () => {
    mocks.findSuggestableSaga.mockResolvedValueOnce(null);
    expect(await status(send({ work: "Dune Messiah" }))).toBe(404);
    expect(mocks.suggestSagaWork).not.toHaveBeenCalled();

    mocks.suggestSagaWork.mockResolvedValue("unavailable");
    expect(await status(send({ work: "Dune Messiah" }))).toBe(404);
  });

  it("gives back what was typed, and saves nothing, when a field is refused", async () => {
    const note = "n".repeat(501);

    const result = (await send({ work: "Dune", note })) as {
      data: unknown;
      init: { status: number };
    };

    expect(result.init.status).toBe(400);
    expect(result.data).toEqual({
      error: "note_too_long",
      values: { work: "Dune", note },
    });
    expect(mocks.suggestSagaWork).not.toHaveBeenCalled();
  });

  it("takes the costliest form: both texts at their longest, every character an emoji", async () => {
    const form = { work: emoji(200), note: emoji(500) };

    const result = (await send(form, contentLengthOf(form))) as Response;

    expect(result.status).toBe(303);
    expect(mocks.suggestSagaWork).toHaveBeenCalled();
  });
});
