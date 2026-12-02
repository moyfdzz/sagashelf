import { beforeEach, describe, expect, it, vi } from "vitest";

import * as community from "./community";
import * as credits from "./credits";
import * as home from "./home";
import * as privacy from "./privacy";
import * as terms from "./terms";

const mocks = vi.hoisted(() => ({ locale: "en" as "es" | "en" }));

vi.mock("~/middleware/i18next", () => ({
  getInstance: () => ({
    t: (key: string, options?: { title?: string }) =>
      options?.title ? `${key}:${options.title}` : key,
  }),
  localeOf: () => mocks.locale,
  // The cookie of the language switch, as the real one reads it.
  chosenLocale: (request: Request) =>
    Promise.resolve(
      /(?:^|; )locale=(es|en)(?:;|$)/.exec(
        request.headers.get("Cookie") ?? "",
      )?.[1] ?? null,
    ),
}));

beforeEach(() => {
  mocks.locale = "en";
});

// What search engines and shared links get from the pages that are the same for everybody
// (SAG-236, ADR-074): the apex address whatever host served them, and a card of their own.

type Page = {
  loader: (args: never) => unknown;
  meta: (args: never) => unknown;
};

const call = async (page: Page, origin = "https://www.sagashelf.app") => {
  const loaderData = await page.loader({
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
    async (path, page) => {
      const { tags } = await call(page as Page);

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

  it.each([
    ["privacy", privacy],
    ["terms", terms],
    ["community", community],
    ["credits", credits],
  ] as const)(
    "/es/%s names its own Spanish address (SAG-311)",
    async (path, page) => {
      mocks.locale = "es";
      const { tags } = await call(page as Page);

      expect(tags).toContainEqual({
        tagName: "link",
        rel: "canonical",
        href: `https://sagashelf.app/es/${path}`,
      });
      // Both languages, the same from either one.
      expect(tags).toContainEqual({
        tagName: "link",
        rel: "alternate",
        hrefLang: "es",
        href: `https://sagashelf.app/es/${path}`,
      });
      expect(tags).toContainEqual({
        tagName: "link",
        rel: "alternate",
        hrefLang: "en",
        href: `https://sagashelf.app/${path}`,
      });
      expect(tags).toContainEqual({
        tagName: "link",
        rel: "alternate",
        hrefLang: "x-default",
        href: `https://sagashelf.app/${path}`,
      });
    },
  );
});

describe("the home", () => {
  it("names the apex address from any host, with the site's structured data and no picture", async () => {
    const { tags } = await call(home as Page, "http://localhost:5173");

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

  it("names /es as the address of the Spanish home (SAG-311)", async () => {
    mocks.locale = "es";
    const loaderData = await home.loader({
      request: new Request("https://sagashelf.app/es"),
      params: {},
      context: {},
    } as never);

    expect(loaderData.canonicalUrl).toBe("https://sagashelf.app/es");
    expect(loaderData.languageUrls).toEqual({
      en: "https://sagashelf.app/",
      es: "https://sagashelf.app/es",
    });
  });
});

describe("the bare home follows the person (SAG-311)", () => {
  const visit = async (headers: Record<string, string>, path = "/") => {
    try {
      await home.loader({
        request: new Request(`https://sagashelf.app${path}`, { headers }),
        params: {},
        context: {},
      } as never);
      return null;
    } catch (thrown) {
      return thrown as Response;
    }
  };

  it.each<Record<string, string>>([
    { Cookie: "locale=es" },
    { Cookie: "locale=es", "Accept-Language": "en-US,en;q=0.9" },
    { "Accept-Language": "es-MX,es;q=0.9,en;q=0.8" },
    { "Accept-Language": "fr-FR,es;q=0.5" },
  ])("sends %o to /es, kept by nobody", async (headers) => {
    const answer = await visit(headers);

    expect(answer?.status).toBe(302);
    expect(answer?.headers.get("Location")).toBe("/es");
    expect(answer?.headers.get("Cache-Control")).toBe("private, no-store");
    expect(answer?.headers.get("Vary")).toBe("Cookie, Accept-Language");
  });

  it.each<Record<string, string>>([
    {},
    { "Accept-Language": "en-US,en;q=0.9" },
    { "Accept-Language": "fr-FR,de;q=0.5" },
    { Cookie: "locale=en", "Accept-Language": "es-MX" },
  ])("keeps %o at the English home", async (headers) => {
    expect(await visit(headers)).toBeNull();
  });

  it("keeps the query of the address", async () => {
    const answer = await visit({ Cookie: "locale=es" }, "/?utm_source=x");

    expect(answer?.headers.get("Location")).toBe("/es?utm_source=x");
  });

  it("never moves a move inside the site, nor the Spanish home", async () => {
    expect(await visit({ Cookie: "locale=es" }, "/_root.data")).toBeNull();
    expect(await visit({ Cookie: "locale=en" }, "/es")).toBeNull();
  });
});
