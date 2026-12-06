import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/admin.sagas";
import { action, headers, loader, meta } from "./admin.sagas";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  readAdminWrite: vi.fn(),
  listSagasForAdmin: vi.fn(),
  createSaga: vi.fn(),
  setSagaStatus: vi.fn(),
  deleteSaga: vi.fn(),
  getClerkKeys: vi.fn(),
}));

vi.mock("@clerk/react-router/server", () => ({
  rootAuthLoader: async (_args: unknown, callback: () => unknown) => callback(),
}));
vi.mock("~server/auth/require", () => ({ requireRole: mocks.requireRole }));
vi.mock("~server/auth/admin-write", () => ({
  readAdminWrite: mocks.readAdminWrite,
}));
vi.mock("~server/db/sagas-admin", () => ({
  listSagasForAdmin: mocks.listSagasForAdmin,
  createSaga: mocks.createSaga,
  setSagaStatus: mocks.setSagaStatus,
  deleteSaga: mocks.deleteSaga,
}));
vi.mock("~server/runtime-env", () => ({
  getDb: async () => ({ fake: "database" }),
  getClerkKeys: mocks.getClerkKeys,
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
}));

const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

beforeEach(() => {
  mocks.requireRole.mockReset().mockResolvedValue({ id: "admin-1" });
  mocks.getClerkKeys.mockReset().mockReturnValue({ publishableKey: "pk" });
  mocks.listSagasForAdmin.mockReset().mockResolvedValue([
    { id: "s1", status: "published" },
    { id, status: "draft" },
  ]);
  mocks.setSagaStatus.mockReset().mockResolvedValue(true);
  mocks.deleteSaga.mockReset().mockResolvedValue(true);
  mocks.createSaga.mockReset().mockResolvedValue("new-id");
  mocks.readAdminWrite.mockReset().mockResolvedValue({
    user: { id: "admin-1" },
    form: { intent: "create", titleEs: "Dune", titleEn: "Dune" },
  });
});

const load = (search = "") =>
  loader({
    request: new Request(`https://sagashelf.app/admin/sagas${search}`),
    params: {},
    context: {},
  } as unknown as Route.LoaderArgs);

const submit = () =>
  action({
    request: new Request("https://sagashelf.app/admin/sagas", {
      method: "POST",
    }),
    params: {},
    context: {},
  } as unknown as Route.ActionArgs);

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (thrown) {
    return thrown as { init?: { status: number } };
  }
  throw new Error("Expected a refusal");
}

describe("the list of sagas of the administration (SAG-92)", () => {
  it("asks for an administrator, and lists every saga", async () => {
    const result = await load();

    expect(mocks.requireRole).toHaveBeenCalledWith(expect.anything(), "admin");
    expect(result).toMatchObject({
      publishableKey: "pk",
      sagas: [
        { id: "s1", status: "published" },
        { id, status: "draft" },
      ],
      error: null,
      notice: null,
      confirm: null,
    });
  });

  it("reads nothing for a visitor or a person who is not an administrator", async () => {
    const refused = { init: { status: 403 } };
    mocks.requireRole.mockRejectedValue(refused);

    expect(await refusal(load())).toBe(refused);
    expect(mocks.listSagasForAdmin).not.toHaveBeenCalled();
  });

  it("is a 503 when the deployment has no Clerk keys", async () => {
    mocks.getClerkKeys.mockReturnValue(null);

    expect((await refusal(load())).init?.status).toBe(503);
    expect(mocks.listSagasForAdmin).not.toHaveBeenCalled();
  });

  it("says why the last change did not happen, only with a reason it knows", async () => {
    expect(await load("?error=slug_taken")).toMatchObject({
      error: "slug_taken",
    });
    expect(await load("?error=%3Cscript%3E")).toMatchObject({ error: null });
  });

  it("is private and not indexed", () => {
    expect(headers()).toEqual({ "Cache-Control": "private, no-store" });
    expect(meta({ loaderData: { title: "T" } } as never)).toContainEqual({
      name: "robots",
      content: "noindex, nofollow",
    });
  });
});

describe("creating a saga (SAG-92)", () => {
  it("makes a draft with the address of the English name, as the administrator of the session, and opens it", async () => {
    const response = (await submit()) as Response;

    expect(mocks.readAdminWrite).toHaveBeenCalledWith(
      expect.anything(),
      "sagas",
      2912, // two names of 80 emoji and a quarter more, of 12 bytes, and 512 for the rest (SAG-290, SAG-299)
    );
    expect(mocks.createSaga).toHaveBeenCalledWith(
      { fake: "database" },
      {
        slug: "dune",
        titles: { es: "Dune", en: "Dune" },
        actorId: "admin-1",
      },
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/admin/sagas/new-id");
  });

  it("takes the address from the English name, without accents or symbols", async () => {
    mocks.readAdminWrite.mockResolvedValue({
      user: { id: "admin-1" },
      form: {
        intent: "create",
        titleEs: "El Señor de los Anillos",
        titleEn: "The Lord of the Rings: Saga!",
      },
    });

    await submit();

    expect(mocks.createSaga.mock.calls[0]?.[1].slug).toBe(
      "the-lord-of-the-rings-saga",
    );
  });

  it("says the address is taken when it already exists", async () => {
    mocks.createSaga.mockResolvedValue(null);

    const response = (await submit()) as Response;

    expect(response.headers.get("Location")).toBe(
      "/admin/sagas?error=slug_taken",
    );
  });

  it("writes nothing for a form that is not a saga, or that says another change", async () => {
    for (const form of [
      { intent: "create", titleEs: "x" },
      { intent: "publish" },
      { intent: "create", titleEs: "x", titleEn: "y", role: "admin" },
    ]) {
      mocks.readAdminWrite.mockResolvedValue({ user: { id: "a" }, form });

      const response = (await submit()) as Response;

      expect(response.headers.get("Location")).toBe(
        "/admin/sagas?error=invalid_request",
      );
    }
    expect(mocks.createSaga).not.toHaveBeenCalled();
  });

  // The fields have no maxLength, since the browser counts an emoji as two (SAG-326): the server
  // counts, and a refused name comes back as it was typed, with the field to fix.
  it("creates a saga whose names are 80 emoji each", async () => {
    const name = "🐉".repeat(80);
    mocks.readAdminWrite.mockResolvedValue({
      user: { id: "admin-1" },
      form: { intent: "create", titleEs: name, titleEn: name },
    });

    const response = (await submit()) as Response;

    expect(response.headers.get("Location")).toBe("/admin/sagas/new-id");
    expect(mocks.createSaga).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ titles: { es: name, en: name } }),
    );
  });

  it("gives back both names as they were typed when one is too long or empty, and marks it", async () => {
    for (const [form, fields] of [
      [{ titleEs: "🐉".repeat(81), titleEn: "Dune" }, ["titleEs"]],
      [{ titleEs: "Dune", titleEn: "​ " }, ["titleEn"]],
      [{ titleEs: "", titleEn: "🐉".repeat(81) }, ["titleEs", "titleEn"]],
    ] as const) {
      mocks.readAdminWrite.mockResolvedValue({
        user: { id: "admin-1" },
        form: { intent: "create", ...form },
      });

      const answer = (await submit()) as {
        data: unknown;
        init: { status: number; headers: Record<string, string> };
      };

      expect(answer.data).toEqual({
        error: "invalid_name",
        fields,
        values: form,
      });
      expect(answer.init.status).toBe(400);
      expect(answer.init.headers["Cache-Control"]).toContain("no-store");
    }
    expect(mocks.createSaga).not.toHaveBeenCalled();
  });

  it("lets the refusals of the write checks through, and writes nothing", async () => {
    const refused = { init: { status: 429 } };
    mocks.readAdminWrite.mockRejectedValue(refused);

    expect(await refusal(submit())).toBe(refused);
    expect(mocks.createSaga).not.toHaveBeenCalled();
  });
});

describe("the quick actions of the list (SAG-312)", () => {
  const as = (form: Record<string, unknown>) =>
    mocks.readAdminWrite.mockResolvedValue({ user: { id: "admin-1" }, form });

  it("opens the confirmation of a saga of the list, only with an action it knows", async () => {
    expect(await load(`?confirm=${id}&do=delete`)).toMatchObject({
      confirm: { id, action: "delete" },
    });
    expect(await load(`?confirm=${id}&do=publish`)).toMatchObject({
      confirm: { id, action: "publish" },
    });
    expect(await load(`?confirm=${id}&do=drop`)).toMatchObject({
      confirm: null,
    });
    expect(await load(`?confirm=${id}`)).toMatchObject({ confirm: null });
    expect(await load("?confirm=s1&do=delete")).toMatchObject({
      confirm: null,
    });
  });

  it("offers to publish only a draft, and to delete a published saga too", async () => {
    mocks.listSagasForAdmin.mockResolvedValue([{ id, status: "published" }]);

    expect(await load(`?confirm=${id}&do=publish`)).toMatchObject({
      confirm: null,
    });
    expect(await load(`?confirm=${id}&do=delete`)).toMatchObject({
      confirm: { id, action: "delete" },
    });
  });

  it("opens no confirmation for a saga that is not on the list", async () => {
    mocks.listSagasForAdmin.mockResolvedValue([{ id: "s1", status: "draft" }]);

    expect(await load(`?confirm=${id}&do=delete`)).toMatchObject({
      confirm: null,
    });
  });

  it("says what was done, only with a notice it knows", async () => {
    expect(await load("?notice=deleted")).toMatchObject({ notice: "deleted" });
    expect(await load("?notice=published")).toMatchObject({
      notice: "published",
    });
    expect(await load("?notice=%3Cb%3E")).toMatchObject({ notice: null });
  });

  it("publishes the saga of the form as the administrator of the session, and says so", async () => {
    as({ intent: "publish", id });

    const response = (await submit()) as Response;

    expect(mocks.setSagaStatus).toHaveBeenCalledWith(
      { fake: "database" },
      id,
      "published",
      "admin-1",
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe(
      "/admin/sagas?notice=published",
    );
  });

  it("deletes the saga of the form as the administrator of the session, and says so", async () => {
    as({ intent: "delete", id });

    const response = (await submit()) as Response;

    expect(mocks.deleteSaga).toHaveBeenCalledWith(
      { fake: "database" },
      id,
      "admin-1",
    );
    expect(response.headers.get("Location")).toBe(
      "/admin/sagas?notice=deleted",
    );
  });

  it("says it was not found when the saga is gone", async () => {
    mocks.deleteSaga.mockResolvedValue(false);
    mocks.setSagaStatus.mockResolvedValue(false);

    for (const intent of ["delete", "publish"]) {
      as({ intent, id });
      const response = (await submit()) as Response;
      expect(response.headers.get("Location")).toBe(
        "/admin/sagas?error=not_found",
      );
    }
  });

  it("changes nothing for an id that is not a saga's, or a field more", async () => {
    for (const form of [
      { intent: "delete", id: "1 OR 1=1" },
      { intent: "delete" },
      { intent: "publish", id, status: "draft" },
      { intent: "unpublish", id },
    ]) {
      as(form);

      const response = (await submit()) as Response;

      expect(response.headers.get("Location")).toBe(
        "/admin/sagas?error=invalid_request",
      );
    }
    expect(mocks.deleteSaga).not.toHaveBeenCalled();
    expect(mocks.setSagaStatus).not.toHaveBeenCalled();
  });
});
