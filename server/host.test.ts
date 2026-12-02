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
  it("sends www to the apex domain keeping path and query", () => {
    expect(apexRedirectUrl("https://www.sagashelf.app/a/b?x=1&y=2")).toBe(
      "https://sagashelf.app/a/b?x=1&y=2",
    );
  });

  it("does nothing for the apex domain", () => {
    expect(apexRedirectUrl("https://sagashelf.app/a")).toBeNull();
  });

  it("does nothing for preview and workers.dev hosts", () => {
    expect(
      apexRedirectUrl("https://feat-x-sagashelf.moyfdzz.workers.dev/"),
    ).toBeNull();
    expect(apexRedirectUrl("http://localhost:5173/")).toBeNull();
  });

  it("does not match a look-alike host", () => {
    expect(
      apexRedirectUrl("https://www.sagashelf.app.evil.example/"),
    ).toBeNull();
  });
});
