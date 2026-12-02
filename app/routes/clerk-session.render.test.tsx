import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const drawn = vi.hoisted(() => ({ count: 0 }));
const page = "page";

vi.mock("~/components/ClerkRenewal", () => ({
  ClerkRenewal: () => {
    drawn.count += 1;
    return <i />;
  },
}));

const { ClerkSession, loadRenewal } = await import("~/components/ClerkSession");
const renewalModule = await import("~/components/ClerkRenewal");

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ClerkSession (SAG-315)", () => {
  it("draws only the page on the server: Clerk's provider waits for hydration", () => {
    const html = renderToString(
      <ClerkSession clerkState={{}} publishableKey="pk_test_fake">
        <p>{page}</p>
      </ClerkSession>,
    );
    expect(html).toBe(`<p>${page}</p>`);
    expect(drawn.count).toBe(0);
  });
});

describe("loadRenewal", () => {
  const offline = () => Promise.reject(new TypeError("offline"));

  it("gives the provider when its chunk loads, with no pause", async () => {
    const wait = vi.fn(() => Promise.resolve());
    const loaded = await loadRenewal(
      () => Promise.resolve(renewalModule),
      [1, 2],
      wait,
    );
    expect(loaded.default).toBe(renewalModule.ClerkRenewal);
    expect(wait).not.toHaveBeenCalled();
  });

  it("tries again after a pause when a load fails", async () => {
    const wait = vi.fn(() => Promise.resolve());
    const load = vi
      .fn<() => Promise<typeof renewalModule>>()
      .mockImplementationOnce(offline)
      .mockImplementationOnce(offline)
      .mockResolvedValue(renewalModule);
    const loaded = await loadRenewal(load, [10, 20, 30], wait);
    expect(loaded.default).toBe(renewalModule.ClerkRenewal);
    expect(load).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[10], [20]]);
  });

  it("gives a component that draws nothing after every try failed, not the error page", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const wait = vi.fn(() => Promise.resolve());
    const load = vi.fn(offline);
    const loaded = await loadRenewal(load, [10, 20], wait);
    expect(load).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[10], [20]]);
    expect(
      renderToString(
        <loaded.default clerkState={{}} publishableKey="pk_test_fake" />,
      ),
    ).toBe("");
    // The name of the error, never its message.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toContain("TypeError");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("offline");
  });
});
