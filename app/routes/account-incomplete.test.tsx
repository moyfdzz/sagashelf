import { createInstance } from "i18next";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Route } from "./+types/account-incomplete";
import AccountIncomplete, {
  action,
  headers,
  loader,
  meta,
} from "./account-incomplete";
import type { AccountSetup } from "~server/db/account-setup";
import { contactEmail } from "~/lib/legal";
import { resources } from "~/locales";

const mocks = vi.hoisted(() => ({
  requireClerkSession: vi.fn(),
  accountSetupOf: vi.fn(),
  usernameInUse: vi.fn(),
  getDb: vi.fn(),
  updateUser: vi.fn(),
  limit: vi.fn<(options: { key: string }) => Promise<{ success: boolean }>>(),
}));

vi.mock("~server/auth/require", async (original) => ({
  ...(await original<typeof import("~server/auth/require")>()),
  requireClerkSession: mocks.requireClerkSession,
}));
vi.mock("~server/db/account-setup", () => ({
  accountSetupOf: mocks.accountSetupOf,
  usernameInUse: mocks.usernameInUse,
}));
vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({ users: { updateUser: mocks.updateUser } }),
}));
vi.mock("~server/runtime-env", () => ({
  getDb: mocks.getDb,
  getClerkKeys: () => ({
    publishableKey: "pk_test_for_the_tests",
    secretKey: "sk_test_for_the_tests",
  }),
  getWriteLimiter: () => ({ limit: mocks.limit }),
}));
vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({ t: (key: string) => key }),
}));

const db = { fake: "database" };

beforeEach(() => {
  mocks.requireClerkSession.mockReset().mockResolvedValue("clerk_1");
  mocks.accountSetupOf.mockReset().mockResolvedValue("username");
  mocks.usernameInUse.mockReset().mockResolvedValue(false);
  mocks.getDb.mockReset().mockResolvedValue(db);
  mocks.updateUser.mockReset().mockResolvedValue({});
  mocks.limit.mockReset().mockResolvedValue({ success: true });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

const load = (query = "") =>
  loader({
    request: new Request(`http://localhost/account-incomplete${query}`),
    params: {},
    context: {},
  } as unknown as Route.LoaderArgs);

function submit(
  fields: Record<string, string>,
  extra: Record<string, string> = {},
) {
  const request = new Request("http://localhost/account-incomplete", {
    method: "POST",
    headers: { Origin: "http://localhost", ...extra },
    body: new URLSearchParams(fields),
  });
  return action({ request, context: {} } as unknown as Route.ActionArgs);
}

type Answer = { data: { error?: string }; init?: { status?: number } };
const answer = (value: unknown) => value as Answer;

async function thrownBy(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (thrown) {
    return thrown as Response;
  }
  throw new Error("Expected a throw");
}

describe("the address of the page", () => {
  it("is the one the guards send a person with no account to", async () => {
    const { incompletePath } = await import("~server/auth/require");
    const routes = (await import("~/routes")).default;

    expect(incompletePath).toBe("/account-incomplete");
    expect(JSON.stringify(routes)).toContain('"path":"account-incomplete"');
    const sent = (await submit({ username: "ana_reads" })) as Response;
    expect(sent.headers.get("Location")).toBe(`${incompletePath}?sent=1`);
  });
});

describe("the loader of /account-incomplete", () => {
  it("reads the state of the Clerk id of the session, and nothing of the address", async () => {
    mocks.accountSetupOf.mockResolvedValue("taken");

    const data = await load("?clerkId=someone_else");

    expect(mocks.accountSetupOf).toHaveBeenCalledWith(db, "clerk_1");
    expect(data).toMatchObject({ state: "taken", sent: false });
  });

  it("sends a person whose account was mirrored meanwhile to the library", async () => {
    mocks.accountSetupOf.mockResolvedValue("ready");

    const thrown = await thrownBy(load());

    expect(thrown.headers.get("Location")).toBe("/library");
  });

  it("stops at the session before the database", async () => {
    const signedOut = new Error("signed out");
    mocks.requireClerkSession.mockRejectedValue(signedOut);

    expect(await thrownBy(load())).toBe(signedOut);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("knows the name was sent", async () => {
    expect(await load("?sent=1")).toMatchObject({ sent: true });
  });
});

describe("POST /account-incomplete", () => {
  it("sets the username in Clerk for the Clerk id of the session, then says it was sent", async () => {
    const result = (await submit({ username: "ana_reads" })) as Response;

    expect(mocks.updateUser).toHaveBeenCalledWith("clerk_1", {
      username: "ana_reads",
    });
    expect(result.status).toBe(303);
    expect(result.headers.get("Location")).toBe("/account-incomplete?sent=1");
  });

  it("is limited by the Clerk id, before the form is read", async () => {
    mocks.limit.mockResolvedValue({ success: false });

    const result = (await submit({ username: "ana_reads" })) as Response;

    expect(result.status).toBe(429);
    expect(mocks.limit.mock.calls[0]?.[0].key).toBe(
      "finish-account:clerk_1:unknown",
    );
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it.each([
    ["a reserved name", "admin", "unavailable", 409],
    ["a name that would pass for the team", "soporte_mx", "unavailable", 409],
    ["a name with a space", "ana reads", "invalid", 400],
    ["numbers only", "12345", "invalid", 400],
  ])("refuses %s before Clerk", async (_what, username, error, status) => {
    const result = answer(await submit({ username }));

    expect(result.data.error).toBe(error);
    expect(result.init?.status).toBe(status);
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it("refuses a name another account has, before Clerk", async () => {
    mocks.usernameInUse.mockResolvedValue(true);

    const result = answer(await submit({ username: "ana_reads" }));

    expect(mocks.usernameInUse).toHaveBeenCalledWith(db, "ana_reads");
    expect(result.data.error).toBe("unavailable");
    expect(result.init?.status).toBe(409);
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it.each(["erased", "email", "registered", "pending"] as AccountSetup[])(
    "does not set a name for an account that is %s: a new name would not finish it",
    async (state) => {
      mocks.accountSetupOf.mockResolvedValue(state);

      const result = answer(await submit({ username: "ana_reads" }));

      expect(result.init?.status).toBe(403);
      expect(mocks.updateUser).not.toHaveBeenCalled();
    },
  );

  it("sets a name for an account refused for a name that another account had (from before SAG-317)", async () => {
    mocks.accountSetupOf.mockResolvedValue("taken");

    const result = (await submit({ username: "ana_reads" })) as Response;

    expect(result.status).toBe(303);
    expect(mocks.updateUser).toHaveBeenCalledTimes(1);
  });

  it("sends a person whose account is ready to the library, and does not touch Clerk", async () => {
    mocks.accountSetupOf.mockResolvedValue("ready");

    const thrown = await thrownBy(submit({ username: "ana_reads" }));

    expect(thrown.headers.get("Location")).toBe("/library");
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a name another Clerk account has",
      { status: 422, errors: [{ code: "form_identifier_exists" }] },
      "unavailable",
      409,
    ],
    [
      "a name against one of Clerk's own rules",
      { status: 422, errors: [{ code: "form_username_invalid_length" }] },
      "refused",
      409,
    ],
    ["nothing, because Clerk failed", { status: 500 }, "failed", 502],
  ])(
    "tells Clerk's refusal of %s apart",
    async (_what, thrown, error, status) => {
      mocks.updateUser.mockRejectedValueOnce({ ...thrown, name: "ClerkError" });

      const result = answer(await submit({ username: "ana_reads" }));

      expect(result.data.error).toBe(error);
      expect(result.init?.status).toBe(status);
    },
  );

  it("refuses a form from another site before the session", async () => {
    const result = answer(
      await submit(
        { username: "ana_reads" },
        { Origin: "https://evil.example" },
      ),
    );

    expect(result.init?.status).toBe(403);
    expect(mocks.requireClerkSession).not.toHaveBeenCalled();
  });
});

async function render(
  state: AccountSetup,
  options: { sent?: boolean; error?: string; locale?: "es" | "en" } = {},
): Promise<string> {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    resources,
    lng: options.locale ?? "es",
    fallbackLng: "es",
    interpolation: { escapeValue: false },
  });
  const props = {
    loaderData: { title: "", state, sent: options.sent ?? false },
    actionData: options.error ? { error: options.error } : undefined,
  } as unknown as Route.ComponentProps;
  const element: ReactNode = <AccountIncomplete {...props} />;
  const router = createMemoryRouter([{ path: "/", element }], {
    initialEntries: ["/"],
  });
  return renderToString(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
}

describe("the page of an account that is not ready (SAG-317)", () => {
  it("offers a new username when the name was refused", async () => {
    const html = await render("username");

    expect(html).toContain("ese nombre de usuario no está disponible");
    expect(html).toMatch(/<input [^>]*name="username"/);
    expect(html).toContain("Terminar mi cuenta");
    expect(html).not.toContain("Si ya tenías una cuenta con este correo");
  });

  it("offers a new username and the way back to an older account when something was taken", async () => {
    const html = await render("taken");

    expect(html).toMatch(/<input [^>]*name="username"/);
    expect(html).toContain("Si ya tenías una cuenta con este correo");
  });

  it.each([
    ["email", "no pudimos usar tu correo"],
    ["registered", "Tu correo ya tiene una cuenta en SagaShelf"],
    ["erased", "Esta cuenta se borró"],
    ["pending", "Estamos terminando de crear tu cuenta"],
  ] as const)("has no form for %s", async (state, text) => {
    const html = await render(state);

    expect(html).toContain(text);
    expect(html).not.toMatch(/<input [^>]*name="username"/);
  });

  it("says the name was sent instead of the form, with a way to try again", async () => {
    const html = await render("username", { sent: true });

    expect(html).toContain("guardamos tu nombre de usuario");
    expect(html).not.toMatch(/<input [^>]*name="username"/);
    expect(html).toMatch(/<a [^>]*href="\/account-incomplete"/);
  });

  it.each([
    ["registered", "Tu correo ya tiene una cuenta en SagaShelf"],
    ["email", "no pudimos usar tu correo"],
    ["erased", "Esta cuenta se borró"],
  ] as const)(
    "says what a %s account is, even after a name was sent: a name did not fix it",
    async (state, text) => {
      const html = await render(state, { sent: true });

      expect(html).not.toContain("guardamos tu nombre de usuario");
      expect(html).toContain(text);
    },
  );

  it("shows the error of the form", async () => {
    const html = await render("username", { error: "unavailable" });

    expect(html).toContain('role="alert"');
    expect(html).toContain("Ese nombre de usuario no está disponible.");
    expect(html).toContain('aria-invalid="true"');
  });

  it("always lets the person sign out and write to us, in English too", async () => {
    const html = await render("email", { locale: "en" });

    const link = html.match(/<a [^>]*href="\/sign-out"[^>]*>/)?.[0] ?? "";
    expect(link).not.toBe("");
    expect(link).not.toContain("data-discover");
    expect(html).toContain("Sign out");
    expect(html).toContain(`href="mailto:${contactEmail}"`);
    expect(html).toContain("we could not use your email");
  });

  it("is private and not indexed", () => {
    expect(
      meta({ loaderData: { title: "x" } } as Route.MetaArgs),
    ).toContainEqual(expect.objectContaining({ name: "robots" }));
    const merged = new Headers(
      headers({
        loaderHeaders: new Headers(),
        actionHeaders: new Headers(),
      } as Parameters<typeof headers>[0]),
    );
    expect(merged.get("Cache-Control")).toBe("private, no-store");
  });
});
