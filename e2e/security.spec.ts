import { expect, test } from "@playwright/test";

// Only the production build sends the CSP (the dev server needs scripts it cannot sign).
// CI runs the production build, so these tests run there.
const productionBuild = !!process.env.CI;

const baseHeaders = {
  "strict-transport-security": "max-age=63072000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

test.describe("security headers", () => {
  test("JSON responses carry the base headers and a locked-down CSP", async ({
    request,
  }) => {
    const headers = (await request.get("/api/health")).headers();

    for (const [name, value] of Object.entries(baseHeaders)) {
      expect(headers[name], name).toBe(value);
    }
    expect(headers["permissions-policy"]).toContain("camera=()");
    expect(headers["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  });

  for (const path of [
    "/favicon.ico",
    "/favicon.svg",
    "/apple-touch-icon.png",
    "/icon-512.png",
  ]) {
    test(`static file ${path} carries the base headers too`, async ({
      request,
    }) => {
      const headers = (await request.get(path)).headers();

      for (const [name, value] of Object.entries(baseHeaders)) {
        expect(headers[name], name).toBe(value);
      }
    });
  }

  test("a 404 page carries them as well", async ({ request }) => {
    const response = await request.get("/does-not-exist");

    expect(response.status()).toBe(404);
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
  });

  test.describe("pages", () => {
    test.skip(!productionBuild, "needs the production build");

    test("have a CSP with a nonce that changes on every request", async ({
      page,
      request,
    }) => {
      const first = await request.get("/");
      const second = await request.get("/");
      const nonceOf = (csp: string | undefined) =>
        /'nonce-([^']+)'/.exec(csp ?? "")?.[1];

      const firstNonce = nonceOf(first.headers()["content-security-policy"]);
      const secondNonce = nonceOf(second.headers()["content-security-policy"]);

      expect(firstNonce).toBeTruthy();
      expect(secondNonce).toBeTruthy();
      expect(firstNonce).not.toBe(secondNonce);

      const csp = first.headers()["content-security-policy"] ?? "";
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain("unsafe-inline");
      expect(csp).not.toContain("unsafe-eval");
      // Every script that runs carries this response's nonce. A data block
      // (`application/ld+json`, SAG-236) never runs, so the CSP does not apply to it.
      // The HTML is read with a real parser (not a regular expression), in an inert
      // document, where the browser does not hide the nonce attribute.
      const html = await first.text();
      await page.goto("about:blank");
      const scripts = await page.evaluate(
        (source) =>
          Array.from(
            new DOMParser()
              .parseFromString(source, "text/html")
              .querySelectorAll("script"),
          ).map((script) => ({
            type: script.getAttribute("type"),
            nonce: script.getAttribute("nonce"),
          })),
        html,
      );
      const dataBlocks = scripts.filter(
        (script) => script.type === "application/ld+json",
      );
      const nonces = scripts
        .filter((script) => script.type !== "application/ld+json")
        .map((script) => script.nonce);
      expect(nonces.length).toBeGreaterThan(0);
      expect(nonces.every((nonce) => nonce === firstNonce)).toBe(true);
      expect(dataBlocks).toHaveLength(1);
    });

    test("the home page keeps the strict CSP, with Clerk and our bucket only for the profile pictures", async ({
      request,
    }) => {
      const csp =
        (await request.get("/")).headers()["content-security-policy"] ?? "";

      expect(csp).toContain("style-src 'self';");
      // The bucket of uploaded pictures is the PICTURES_ORIGIN of wrangler.jsonc (SAG-329).
      expect(csp).toContain(
        "img-src 'self' data: https://img.clerk.com https://img.sagashelf.app;",
      );
      expect(csp.replace("https://img.clerk.com", "")).not.toContain("clerk");
      expect(csp).not.toContain("cloudflare.com");
    });

    test("a page loads a profile picture of Clerk or of our bucket and blocks an image of another site (SAG-138, SAG-329)", async ({
      page,
    }) => {
      const pixel = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
        "base64",
      );
      for (const origin of [
        "https://img.clerk.com",
        "https://img.sagashelf.app",
        "https://example.com",
      ]) {
        await page.route(`${origin}/**`, (route) =>
          route.fulfill({ contentType: "image/png", body: pixel }),
        );
      }
      await page.goto("/privacy");

      const loads = (src: string) =>
        page.evaluate(
          (address) =>
            new Promise<boolean>((resolve) => {
              const image = new Image();
              image.onload = () => resolve(true);
              image.onerror = () => resolve(false);
              image.src = address;
            }),
          src,
        );

      expect(await loads("https://img.clerk.com/a-picture")).toBe(true);
      expect(await loads("https://img.sagashelf.app/p/a-picture.jpg")).toBe(
        true,
      );
      expect(await loads("https://example.com/a-picture")).toBe(false);
    });

    test("load, hydrate and switch language without a single CSP violation", async ({
      page,
    }) => {
      const violations: string[] = [];
      page.on("console", (message) => {
        if (/Content Security Policy|Refused to/i.test(message.text())) {
          violations.push(message.text());
        }
      });

      await page.goto("/");
      await page.getByRole("button", { name: "English" }).click();
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await page.goto("/does-not-exist");

      expect(violations).toEqual([]);
    });
  });
});

test.describe("robots.txt", () => {
  test("blocks the admin area, the API and AI crawlers", async ({
    request,
  }) => {
    const response = await request.get("/robots.txt");
    const body = await response.text();

    expect(response.status()).toBe(200);
    expect(body).toContain("Disallow: /admin");
    expect(body).toContain("Disallow: /api/");
    for (const bot of ["GPTBot", "ClaudeBot", "CCBot", "Google-Extended"]) {
      expect(body, bot).toContain(`User-agent: ${bot}`);
    }
    // The sitemap of the sagas is announced to every crawler (SAG-245).
    expect(body).toContain("Sitemap: https://sagashelf.app/sitemap.xml");
    // Search engines are not blocked.
    expect(body).not.toMatch(/User-agent: Googlebot/);
  });
});

test.describe("rate limiting", () => {
  test("a burst against a write endpoint is throttled", async ({
    request,
    baseURL,
  }) => {
    // Cloudflare sets this header at the edge; a unique value here keeps this
    // test from using up the budget of the other tests.
    const caller = `burst-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const statuses: number[] = [];

    // The limit is 30 a minute (WRITE_LIMITER in wrangler.jsonc), and the local limiter counts in
    // windows fixed to the clock: the count starts again at every minute. A burst can fall in two
    // windows, so 45 requests could split 20 and 25 and never pass 30. Twice the limit plus one
    // cannot: in at most two windows, one of them gets at least 31 (SAG-53).
    const writeLimit = 30;
    for (let i = 0; i < writeLimit * 2 + 1; i += 1) {
      const response = await request.post("/api/locale", {
        form: { locale: "es", redirectTo: "/" },
        headers: { Origin: baseURL ?? "", "CF-Connecting-IP": caller },
        maxRedirects: 0,
      });
      statuses.push(response.status());
    }

    expect(statuses[0]).toBe(303);
    expect(statuses).toContain(429);
  });
});
