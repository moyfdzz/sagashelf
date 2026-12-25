import { describe, expect, it } from "vitest";

import robots from "../public/robots.txt?raw";
import {
  absoluteUrl,
  apexRedirectUrl,
  isIndexableHost,
  publicOrigin,
} from "./host";

describe("absoluteUrl (SAG-236)", () => {
  it("puts a path on the apex domain over https, whatever host served the page", () => {
    expect(publicOrigin).toBe("https://sagashelf.app");
    expect(absoluteUrl("/sagas/dune")).toBe("https://sagashelf.app/sagas/dune");
    expect(absoluteUrl("/")).toBe("https://sagashelf.app/");
  });

  it("is the origin robots.txt gives for the sitemap, so the two never drift apart", () => {
    const sitemapLines = robots
      .split("\n")
      .filter((line) => line.startsWith("Sitemap:"));
    expect(sitemapLines).toEqual([`Sitemap: ${absoluteUrl("/sitemap.xml")}`]);
  });

  it("asks every crawler to stay out of the account forms and the search (SAG-355)", () => {
    const everyCrawler = robots.slice(
      robots.indexOf("User-agent: *"),
      robots.indexOf("Sitemap:"),
    );
    for (const path of ["/sign-in", "/sign-up", "/search"]) {
      expect(everyCrawler.split("\n")).toContain(`Disallow: ${path}`);
    }
  });
});

describe("isIndexableHost", () => {
  it("keeps search engines out of every workers.dev host", () => {
    expect(
      isIndexableHost("https://sagashelf-staging.example.workers.dev/"),
    ).toBe(false);
    expect(
      isIndexableHost("https://feat-x-sagashelf.example.workers.dev/u/ana"),
    ).toBe(false);
    expect(isIndexableHost("https://sagashelf.example.workers.dev/")).toBe(
      false,
    );
  });

  it("lets the apex domain, www and localhost be indexed (Lighthouse scores localhost)", () => {
    expect(isIndexableHost("https://sagashelf.app/media/movie/x")).toBe(true);
    expect(isIndexableHost("https://www.sagashelf.app/")).toBe(true);
    expect(isIndexableHost("http://localhost:4173/")).toBe(true);
    // A host that only contains the words is not one of them.
    expect(isIndexableHost("https://workers.dev.example.com/")).toBe(true);
  });
});

describe("apexRedirectUrl", () => {
  it.each(["production", "preview", "staging", "development", undefined])(
    "sends www to the apex domain keeping path and query (%s)",
    (env) => {
      expect(
        apexRedirectUrl("https://www.sagashelf.app/a/b?x=1&y=2", env),
      ).toBe("https://sagashelf.app/a/b?x=1&y=2");
    },
  );

  it.each(["production", "preview", "staging", "development", undefined])(
    "never sends the apex domain anywhere, which would loop (%s)",
    (env) => {
      expect(apexRedirectUrl("https://sagashelf.app/a", env)).toBeNull();
      expect(apexRedirectUrl("https://sagashelf.app/", env)).toBeNull();
    },
  );

  it("sends production on any workers.dev address to the domain, keeping path and query (SAG-210)", () => {
    expect(
      apexRedirectUrl(
        "https://sagashelf.moyfdzz.workers.dev/library?x=1",
        "production",
      ),
    ).toBe("https://sagashelf.app/library?x=1");
    // A version preview URL of a production version runs the production configuration too.
    expect(
      apexRedirectUrl(
        "https://b2641664-sagashelf.moyfdzz.workers.dev/api/health",
        "production",
      ),
    ).toBe("https://sagashelf.app/api/health");
  });

  it("leaves the previews, staging and development on their workers.dev address", () => {
    for (const env of ["preview", "staging", "development", undefined]) {
      expect(
        apexRedirectUrl("https://feat-x-sagashelf.moyfdzz.workers.dev/", env),
      ).toBeNull();
    }
    expect(
      apexRedirectUrl(
        "https://sagashelf-staging.moyfdzz.workers.dev/",
        "staging",
      ),
    ).toBeNull();
  });

  it("also knows a workers.dev host written with the final dot of a full name", () => {
    expect(
      apexRedirectUrl("https://sagashelf.moyfdzz.workers.dev./a", "production"),
    ).toBe("https://sagashelf.app/a");
    expect(
      isIndexableHost("https://feat-x-sagashelf.moyfdzz.workers.dev./"),
    ).toBe(false);
  });

  it("leaves localhost alone, also with the production build the e2e tests serve", () => {
    expect(apexRedirectUrl("http://localhost:5173/", "production")).toBeNull();
    expect(apexRedirectUrl("http://127.0.0.1:4173/", "production")).toBeNull();
  });

  it("does not match a look-alike host", () => {
    expect(
      apexRedirectUrl("https://www.sagashelf.app.evil.example/", "production"),
    ).toBeNull();
    expect(
      apexRedirectUrl("https://workers.dev.example.com/", "production"),
    ).toBeNull();
  });
});
