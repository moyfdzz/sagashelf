import { describe, expect, it } from "vitest";

import { pageOf } from "~/lib/tracker";
import { isTrackedPage, trackedPages } from "~server/analytics/pages";
import routes from "../routes";

/**
 * The collector keeps an event only for a page the tracker can name (SAG-358). The tracker
 * (`app/lib/tracker.ts`) and the list of the collector (`server/analytics/pages.ts`) cannot import
 * each other, and both follow `app/routes.ts`: this keeps the three in step, so a new page is never
 * left out of the numbers and a page that is gone is not taken any more.
 */

/** The routes with a view (a `.tsx` file), as the route table writes them. The home is "". */
const views = routes
  .filter((route) => route.file.endsWith(".tsx"))
  .map((route) => route.path ?? "");

const spanish = views.filter((path) => path === "es" || path.startsWith("es/"));
const bare = views.filter((path) => !spanish.includes(path));
const publicPaths = spanish.map((path) => path.slice(3));

/** Values for the parameters of a page: one a person could have, never one of a kept list. */
function addressOf(
  page: string,
  values: Record<string, string> = {},
): { pathname: string; params: Record<string, string> } {
  const params: Record<string, string> = {};
  const segments = page
    .split("/")
    .filter(Boolean)
    .map((part) => {
      if (part === "*") {
        params["*"] = "deep/er";
        return "deep/er";
      }
      if (!part.startsWith(":")) return part;
      const name = part.slice(1);
      params[name] = values[name] ?? `some-${name}`;
      return params[name];
    });
  return { pathname: `/${segments.join("/")}`, params };
}

describe("the pages the collector takes are the pages of the route table", () => {
  it("lists every route with a view, and no other", () => {
    expect([...new Set(bare)].sort()).toEqual(
      trackedPages.map((page) => page.path).sort(),
    );
  });

  it("marks as public exactly the pages that also live under /es", () => {
    expect(
      trackedPages
        .filter((page) => page.public)
        .map((page) => page.path)
        .sort(),
    ).toEqual([...publicPaths].sort());
  });

  it.each(trackedPages)(
    "takes what the tracker names $path",
    ({ path, public: isPublic }) => {
      const { pathname, params } = addressOf(path);
      const page = pageOf(pathname, params);

      expect(page).not.toBeNull();
      expect(isTrackedPage(page ?? ""), page ?? "").toBe(true);
      if (isPublic) {
        const spanishPage = pageOf(`/es${pathname}`.replace(/\/$/, ""), params);
        expect(isTrackedPage(spanishPage ?? ""), spanishPage ?? "").toBe(true);
      }
    },
  );

  it.each([
    [
      "media/:type/:slug",
      "type",
      ["anime", "movie", "series", "book", "manga"],
    ],
    ["u/:username/:kind", "kind", ["followers", "following", "friends"]],
    [
      "u/:username/library/:status",
      "status",
      ["planned", "in_progress", "completed", "paused", "dropped"],
    ],
  ] as const)(
    "takes %s with each value the tracker keeps as it is",
    (path, name, values) => {
      for (const value of values) {
        const { pathname, params } = addressOf(path, { [name]: value });
        const page = pageOf(pathname, params);

        expect(page).toContain(value);
        expect(isTrackedPage(page ?? ""), page ?? "").toBe(true);
      }
    },
  );

  it("takes an open page with nothing after it, and an address with a slash at the end", () => {
    expect(isTrackedPage(pageOf("/sign-in", { "*": "" }) ?? "")).toBe(true);
    expect(isTrackedPage("/sagas/")).toBe(true);
    expect(isTrackedPage("/es")).toBe(true);
  });

  it("takes an address typed in another case, which opens the same page", () => {
    expect(isTrackedPage(pageOf("/Privacy", {}) ?? "")).toBe(true);
    expect(isTrackedPage(pageOf("/ES/Sagas", {}) ?? "")).toBe(true);
    expect(
      isTrackedPage(pageOf("/U/ana_reads", { username: "ana_reads" }) ?? ""),
    ).toBe(true);
    // The name of a parameter is ours, written one way.
    expect(isTrackedPage("/u/:Username")).toBe(false);
  });

  it.each([
    ["a name of a person", "/u/ana_reads"],
    ["a slug of a title", "/media/anime/some-title"],
    ["a type nobody wrote", "/media/podcast/:slug"],
    ["an address with no page", "/wp-login.php"],
    ["two levels with no page", "/a/b"],
    ["a page that is not public, under /es", "/es/search"],
    ["a route with no view", "/api/collect"],
    ["a page with more after it", "/sagas/:slug/more"],
    ["an open page with words after it", "/sign-in/factor-one"],
    ["a parameter of another page", "/u/:slug"],
    ["no slash at the start", "sagas"],
    ["nothing", ""],
  ])("does not take %s", (_name, path) => {
    expect(isTrackedPage(path)).toBe(false);
  });
});
