import { describe, expect, it, vi } from "vitest";

import * as community from "./community";
import * as credits from "./credits";
import * as home from "./home";
import * as privacy from "./privacy";
import * as terms from "./terms";

vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({
    t: (key: string, options?: { title?: string }) =>
      options?.title ? `${key}:${options.title}` : key,
  }),
}));

// What search engines and shared links get from the pages that are the same for everybody
// (SAG-236, ADR-074): the apex address whatever host served them, and a card of their own.

type Page = {
  loader: (args: never) => unknown;
  meta: (args: never) => unknown;
};

const call = (page: Page, origin = "https://www.sagashelf.app") => {
  const loaderData = page.loader({
    request: new Request(`${origin}/`),
    params: {},
    context: {},
  } as never);
  return {
    loaderData,
    tags: page.meta({ loaderData } as never) as Record<string, unknown>[],
  };
};

describe("the static pages", () => {
  it.each([
    ["privacy", privacy],
    ["terms", terms],
    ["community", community],
    ["credits", credits],
  ] as const)(
    "/%s names itself on the apex domain, with a card of its own",
    (path, page) => {
      const { tags } = call(page as Page);

      expect(tags).toContainEqual({
        title: `app.pageTitle:${path}.title`,
      });
      expect(tags).toContainEqual({
        name: "description",
        content: `${path}.description`,
      });
      expect(tags).toContainEqual({
        tagName: "link",
        rel: "canonical",
        href: `https://sagashelf.app/${path}`,
      });
      expect(tags).toContainEqual({
        property: "og:url",
        content: `https://sagashelf.app/${path}`,
      });
      expect(tags).toContainEqual({
        property: "og:title",
        content: `${path}.title`,
      });
      expect(tags).toContainEqual({ name: "twitter:card", content: "summary" });
      expect(tags.some((tag) => tag.name === "robots")).toBe(false);
    },
  );
});

describe("the home", () => {
  it("names the apex address from any host, with the site's structured data and no picture", () => {
    const { tags } = call(home as Page, "http://localhost:5173");

    expect(tags).toContainEqual({ title: "app.name" });
    expect(tags).toContainEqual({
      tagName: "link",
      rel: "canonical",
      href: "https://sagashelf.app/",
    });
    expect(tags).toContainEqual({ property: "og:title", content: "app.name" });
    expect(tags).toContainEqual({
      "script:ld+json": {
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: "app.name",
        url: "https://sagashelf.app/",
      },
    });
    expect(tags.some((tag) => tag.property === "og:image")).toBe(false);
  });
});
