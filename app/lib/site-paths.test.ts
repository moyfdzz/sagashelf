import { describe, expect, it } from "vitest";

import {
  acceptedLocale,
  isPublicPage,
  localeOfPath,
  localizePath,
} from "./site-paths";

const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

describe("the public pages (SAG-311)", () => {
  it.each([
    "/",
    "/privacy",
    "/terms",
    "/community",
    "/credits",
    "/trending",
    "/sagas",
    "/sagas/star-wars",
    `/media/movie/dune-${id}`,
  ])("%s has an address per language", (path) => {
    expect(isPublicPage(path)).toBe(true);
  });

  it.each([
    "/search",
    "/library",
    "/settings/profile",
    "/u/ana",
    "/media/open",
    "/admin/sagas",
    "/contact",
    "/sign-in",
    "/api/locale",
    "/sitemap.xml",
    "/sagas/a/b",
    "/privacy/more",
  ])("%s has one address", (path) => {
    expect(isPublicPage(path)).toBe(false);
  });
});

describe("localeOfPath", () => {
  it("reads English from the bare address of a public page and Spanish from /es", () => {
    expect(localeOfPath("/")).toBe("en");
    expect(localeOfPath("/trending")).toBe("en");
    expect(localeOfPath(`/media/movie/dune-${id}`)).toBe("en");
    expect(localeOfPath("/es")).toBe("es");
    expect(localeOfPath("/es/")).toBe("es");
    expect(localeOfPath("/es/trending")).toBe("es");
    expect(localeOfPath(`/es/media/movie/dune-${id}`)).toBe("es");
  });

  it("reads the data request of a move inside the site like its page", () => {
    expect(localeOfPath("/_root.data")).toBe("en");
    expect(localeOfPath("/es.data")).toBe("es");
    expect(localeOfPath("/es/sagas/star-wars.data")).toBe("es");
    expect(localeOfPath("/privacy.data")).toBe("en");
    expect(localeOfPath("/library.data")).toBeNull();
  });

  it("leaves every other page to the person", () => {
    expect(localeOfPath("/search")).toBeNull();
    expect(localeOfPath("/library")).toBeNull();
    expect(localeOfPath("/api/locale")).toBeNull();
    expect(localeOfPath("/esx")).toBeNull();
    expect(localeOfPath("/estadisticas")).toBeNull();
  });

  it("keeps Spanish for any address under /es, so its 404 is in Spanish", () => {
    expect(localeOfPath("/es/does-not-exist")).toBe("es");
  });
});

describe("localizePath", () => {
  it("puts a public page under /es in Spanish and takes it out in English", () => {
    expect(localizePath("/", "es")).toBe("/es");
    expect(localizePath("/privacy", "es")).toBe("/es/privacy");
    expect(localizePath("/es/privacy", "en")).toBe("/privacy");
    expect(localizePath("/es", "en")).toBe("/");
    expect(localizePath("/es/privacy", "es")).toBe("/es/privacy");
    expect(localizePath("/privacy", "en")).toBe("/privacy");
  });

  it("keeps the query and the fragment", () => {
    expect(localizePath("/trending?type=anime", "es")).toBe(
      "/es/trending?type=anime",
    );
    expect(localizePath("/privacy#cookies", "es")).toBe("/es/privacy#cookies");
    expect(localizePath("/es/sagas?q=star", "en")).toBe("/sagas?q=star");
  });

  it("takes a page that is not public out of /es for English, so the switch leaves a Spanish 404", () => {
    expect(localizePath("/es/media/movie/matrix", "en")).toBe(
      "/media/movie/matrix",
    );
    expect(localizePath("/es/nothing?x=1", "en")).toBe("/nothing?x=1");
    expect(localizePath("/es/nothing", "es")).toBe("/es/nothing");
  });

  it("leaves a page with one address as it is", () => {
    expect(localizePath("/library", "es")).toBe("/library");
    expect(localizePath("/search?q=dune", "es")).toBe("/search?q=dune");
    expect(localizePath("/u/ana", "en")).toBe("/u/ana");
  });
});

describe("acceptedLocale", () => {
  it("takes the first of our languages by weight", () => {
    expect(acceptedLocale("es-MX,es;q=0.9,en;q=0.8")).toBe("es");
    expect(acceptedLocale("en-US,en;q=0.9,es;q=0.8")).toBe("en");
    expect(acceptedLocale("fr-FR,fr;q=0.9,es;q=0.8,en;q=0.7")).toBe("es");
    expect(acceptedLocale("en;q=0.5,es-419;q=0.9")).toBe("es");
    expect(acceptedLocale("ES")).toBe("es");
  });

  it("is null with no header, a language we do not have, or a weight of zero", () => {
    expect(acceptedLocale(null)).toBeNull();
    expect(acceptedLocale("")).toBeNull();
    expect(acceptedLocale("fr-FR,de;q=0.5")).toBeNull();
    expect(acceptedLocale("es;q=0")).toBeNull();
    expect(acceptedLocale("*")).toBeNull();
  });
});
