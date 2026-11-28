import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A form that only takes a POST, sent by a person whose session ran out between loading the page
 * and pressing the button (SAG-294). `requireUser` sends them to sign in, and the way back must be
 * a page: the address of the form answers a GET with a 405. `requireUser`, `cameFrom` and
 * `signInPath` run for real; only who is signed in is mocked.
 */

const mocks = vi.hoisted(() => ({
  getAuth: vi.fn(),
  getDb: vi.fn(),
  limit: vi.fn(),
}));

vi.mock("@clerk/react-router/server", () => ({ getAuth: mocks.getAuth }));
vi.mock("@clerk/backend", () => ({ createClerkClient: vi.fn() }));
vi.mock("~server/runtime-env", () => ({
  getClerkKeys: () => ({ secretKey: "x", publishableKey: "y" }),
  getDb: mocks.getDb,
  getWriteLimiter: () => ({ limit: mocks.limit }),
}));

const origin = "https://sagashelf.app";
const uuid = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

type Row = {
  file: string;
  path: string;
  params: Record<string, string>;
  /** Where a person comes back to when the browser did not say which page sent the form. */
  fallback: string;
  /** A page of this site that sends this form. */
  page: string;
};

const rows: Row[] = [
  ...["username", "avatar", "delete", "export"].map((name) => ({
    file: `settings.${name}.ts`,
    path: `/settings/${name}`,
    params: {},
    fallback: "/settings/profile",
    page: "/settings/profile",
  })),
  ...["status", "step"].map((name) => ({
    file: `library.$mediaId.${name}.ts`,
    path: `/library/${uuid}/${name}`,
    params: { mediaId: uuid },
    fallback: `/library/${uuid}`,
    page: "/library?status=watching",
  })),
];

const routeModules = import.meta.glob<{
  action: (args: unknown) => Promise<unknown>;
}>(["./settings.*.ts", "./library.$mediaId.*.ts", "!./*.test.ts"]);

function post(row: Row, referer?: string, params = row.params) {
  const headers: Record<string, string> = { Origin: origin };
  if (referer) headers.Referer = referer;
  return {
    request: new Request(`${origin}${row.path}`, {
      method: "POST",
      headers,
      body: new URLSearchParams({ x: "y" }),
    }),
    params,
    context: {},
  };
}

/** Where the person is sent to after signing in, read from the redirect the action threw. */
async function wayBack(row: Row, args: ReturnType<typeof post>) {
  const load = routeModules[`./${row.file}`];
  if (!load) throw new Error(`no route file ${row.file}`);
  const { action } = await load();
  try {
    await action(args);
  } catch (thrown) {
    if (!(thrown instanceof Response)) throw thrown;
    const location = thrown.headers.get("Location") ?? "";
    expect(location).toMatch(/^\/sign-in\?redirectTo=/);
    return new URL(location, origin).searchParams.get("redirectTo");
  }
  throw new Error("expected a redirect to sign in");
}

beforeEach(() => {
  mocks.getAuth.mockReset().mockResolvedValue({ userId: null });
  mocks.getDb.mockReset();
  mocks.limit.mockReset();
});

describe.each(rows)("a signed-out POST to $path", (row) => {
  it("comes back to the page it was sent from", async () => {
    expect(await wayBack(row, post(row, `${origin}${row.page}`))).toBe(
      row.page,
    );
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("comes back to a real page when the browser did not say which", async () => {
    expect(await wayBack(row, post(row))).toBe(row.fallback);
  });

  it("never follows a page of another site", async () => {
    expect(await wayBack(row, post(row, "https://evil.example/x"))).toBe(
      row.fallback,
    );
  });

  it("never comes back to its own address, which answers a GET with a 405", async () => {
    expect(await wayBack(row, post(row, `${origin}${row.path}`))).toBe(
      row.fallback,
    );
  });
});

describe("an entry form whose address holds no id", () => {
  it("comes back to the library", async () => {
    const row = rows.find((candidate) => candidate.file.endsWith("step.ts"));
    if (!row) throw new Error("no row for the step form");

    expect(
      await wayBack(
        row,
        post({ ...row, path: "/library/nope/step" }, undefined, {
          mediaId: "nope",
        }),
      ),
    ).toBe("/library");
  });
});
