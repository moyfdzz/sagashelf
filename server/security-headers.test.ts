import { describe, expect, it } from "vitest";

import headersFile from "../public/_headers?raw";

import {
  applySecurityHeaders,
  baseSecurityHeaders,
  buildContentSecurityPolicy,
  clerkFrontendApiHost,
  generateNonce,
  isAuthPage,
  isSessionPage,
} from "./security-headers";

describe("generateNonce", () => {
  it("is different every time and is base64", () => {
    const nonces = new Set(Array.from({ length: 50 }, () => generateNonce()));

    expect(nonces.size).toBe(50);
    for (const nonce of nonces) expect(nonce).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });
});

describe("buildContentSecurityPolicy", () => {
  const policy = buildContentSecurityPolicy("abc123");
  const directives = Object.fromEntries(
    policy.split("; ").map((part) => {
      const [name, ...sources] = part.split(" ");
      return [name, sources];
    }),
  );

  it("allows scripts only from this site and with this nonce", () => {
    expect(directives["script-src"]).toEqual(["'self'", "'nonce-abc123'"]);
  });

  it("never allows inline or eval code", () => {
    expect(policy).not.toContain("unsafe-inline");
    expect(policy).not.toContain("unsafe-eval");
  });

  it("blocks framing, plugins, base tags and other origins", () => {
    expect(directives["frame-ancestors"]).toEqual(["'none'"]);
    expect(directives["frame-src"]).toEqual(["'none'"]);
    expect(directives["object-src"]).toEqual(["'none'"]);
    expect(directives["base-uri"]).toEqual(["'none'"]);
    expect(directives["form-action"]).toEqual(["'self'"]);
    expect(directives["default-src"]).toEqual(["'self'"]);
  });

  it("allows the profile pictures of Clerk, only as images", () => {
    expect(directives["img-src"]).toEqual([
      "'self'",
      "data:",
      "https://img.clerk.com",
    ]);
  });

  it("does not allow any other origin", () => {
    expect(policy.replace("https://img.clerk.com", "")).not.toMatch(
      /https?:\/\//,
    );
  });
});

describe("buildContentSecurityPolicy with a bucket of pictures (SAG-329)", () => {
  const origin = "https://img.sagashelf.app";
  const imagesOf = (policy: string) =>
    policy
      .split("; ")
      .find((part) => part.startsWith("img-src "))
      ?.split(" ")
      .slice(1);

  it.each([
    ["a page", buildContentSecurityPolicy("n", undefined, "auth", origin)],
    [
      "the sign-in pages",
      buildContentSecurityPolicy(
        "n",
        "clerk.example.accounts.dev",
        "auth",
        origin,
      ),
    ],
    [
      "the session pages",
      buildContentSecurityPolicy(
        "n",
        "clerk.example.accounts.dev",
        "session",
        origin,
      ),
    ],
  ])("adds exactly its origin to the images of %s", (_name, policy) => {
    expect(imagesOf(policy)).toEqual([
      "'self'",
      "data:",
      "https://img.clerk.com",
      origin,
    ]);
    expect(policy.split(origin)).toHaveLength(2);
  });
});

describe("buildContentSecurityPolicy for the sign-in pages", () => {
  const policy = buildContentSecurityPolicy(
    "abc123",
    "clerk.example.accounts.dev",
  );
  const directives = Object.fromEntries(
    policy.split("; ").map((part) => {
      const [name, ...sources] = part.split(" ");
      return [name, sources];
    }),
  );

  it("adds exactly the origins Clerk's components need", () => {
    expect(directives["script-src"]).toEqual([
      "'self'",
      "'nonce-abc123'",
      "https://clerk.example.accounts.dev",
      "https://challenges.cloudflare.com",
      "https://*.protect.clerk.com",
    ]);
    expect(directives["connect-src"]).toContain(
      "https://clerk.example.accounts.dev",
    );
    expect(directives["img-src"]).toContain("https://img.clerk.com");
    expect(directives["frame-src"]).toContain(
      "https://challenges.cloudflare.com",
    );
    expect(directives["worker-src"]).toEqual(["'self'", "blob:"]);
  });

  it("allows inline styles only, never inline scripts or eval", () => {
    expect(directives["style-src"]).toContain("'unsafe-inline'");
    expect(directives["script-src"]).not.toContain("'unsafe-inline'");
    expect(policy).not.toContain("unsafe-eval");
  });

  it("still blocks framing and other forms of embedding", () => {
    expect(directives["frame-ancestors"]).toEqual(["'none'"]);
    expect(directives["object-src"]).toEqual(["'none'"]);
    expect(directives["base-uri"]).toEqual(["'none'"]);
    expect(directives["form-action"]).toEqual(["'self'"]);
  });

  it("is not used when there is no Frontend API host", () => {
    const strict = buildContentSecurityPolicy("abc123");

    expect(strict).not.toContain("protect.clerk.com");
    expect(strict).not.toContain("challenges.cloudflare.com");
    expect(strict).not.toContain("unsafe-inline");
  });
});

describe("isAuthPage", () => {
  it.each(["/sign-in", "/sign-in/", "/sign-in/factor-one", "/sign-up"])(
    "is true for %s",
    (path) => expect(isAuthPage(path)).toBe(true),
  );

  it.each(["/", "/sign-inx", "/api/sign-in", "/settings/sign-in"])(
    "is false for %s",
    (path) => expect(isAuthPage(path)).toBe(false),
  );
});

describe("buildContentSecurityPolicy for the settings pages", () => {
  const policy = buildContentSecurityPolicy(
    "abc123",
    "clerk.example.accounts.dev",
    "session",
  );
  const directives = Object.fromEntries(
    policy.split("; ").map((part) => {
      const [name, ...sources] = part.split(" ");
      return [name, sources];
    }),
  );

  it("adds only Clerk's script host to the scripts and to the connections", () => {
    expect(directives["script-src"]).toEqual([
      "'self'",
      "'nonce-abc123'",
      "https://clerk.example.accounts.dev",
    ]);
    expect(directives["connect-src"]).toEqual([
      "'self'",
      "https://clerk.example.accounts.dev",
    ]);
    expect(directives["worker-src"]).toEqual(["'self'", "blob:"]);
  });

  it("is narrower than the policy of the sign-in pages", () => {
    const wide = buildContentSecurityPolicy(
      "abc123",
      "clerk.example.accounts.dev",
      "auth",
    );
    expect(policy).not.toBe(wide);
    // No Turnstile, no Clerk Protect, no inline styles and no frames.
    expect(policy).not.toContain("challenges.cloudflare.com");
    expect(policy).not.toContain("protect.clerk.com");
    expect(directives["style-src"]).toEqual(["'self'"]);
    expect(directives["frame-src"]).toEqual(["'none'"]);
  });

  it("never allows inline scripts, eval, framing or other forms of embedding", () => {
    expect(policy).not.toContain("unsafe-inline");
    expect(policy).not.toContain("unsafe-eval");
    expect(directives["frame-ancestors"]).toEqual(["'none'"]);
    expect(directives["object-src"]).toEqual(["'none'"]);
    expect(directives["base-uri"]).toEqual(["'none'"]);
    expect(directives["form-action"]).toEqual(["'self'"]);
  });

  it("allows the profile pictures, which the settings draw", () => {
    expect(directives["img-src"]).toContain("https://img.clerk.com");
  });

  it("is the strict policy when there is no Frontend API host", () => {
    expect(buildContentSecurityPolicy("abc123", undefined, "session")).toBe(
      buildContentSecurityPolicy("abc123"),
    );
  });
});

describe("isSessionPage", () => {
  it.each([
    "/settings",
    "/settings/",
    "/settings/profile",
    "/settings/a/b",
    "/sign-out",
    "/library",
    "/library/",
    "/library/0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
    "/admin",
    "/admin/sagas",
    "/admin/sagas/0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
    "/notifications",
    "/notifications/",
  ])("is true for %s", (path) => expect(isSessionPage(path)).toBe(true));

  it.each([
    "/",
    "/settingsx",
    "/api/settings",
    "/sign-in",
    "/setting",
    "/sign-outx",
    "/libraryx",
    "/api/library",
    "/administrator",
    "/api/admin",
    "/notificationsx",
    "/api/notifications",
    // A profile is a public page (SAG-107): its buttons are plain forms that reload the page.
    "/u/ana_reads",
    "/u/ana_reads/followers",
  ])("is false for %s", (path) => expect(isSessionPage(path)).toBe(false));
});

describe("clerkFrontendApiHost", () => {
  it("reads the host a publishable key encodes", () => {
    const key = `pk_test_${btoa("clerk.example.accounts.dev$")}`;
    expect(clerkFrontendApiHost(key)).toBe("clerk.example.accounts.dev");
  });

  it.each([
    "",
    "pk_test_",
    "sk_test_abc",
    "pk_test_!!!",
    `pk_test_${btoa("a b$")}`,
    `pk_test_${btoa("nodollar")}`,
  ])("is null for %j", (key) => expect(clerkFrontendApiHost(key)).toBeNull());
});

describe("applySecurityHeaders", () => {
  it("adds every base header to a JSON response and keeps the body and status", async () => {
    const response = applySecurityHeaders(
      Response.json({ ok: true }, { status: 201 }),
    );

    for (const [name, value] of Object.entries(baseSecurityHeaders)) {
      expect(response.headers.get(name), name).toBe(value);
    }
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("locks down responses that are not pages", () => {
    const response = applySecurityHeaders(Response.json({}));

    expect(response.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  });

  it("never replaces the CSP a page already has", () => {
    const page = new Response("<html></html>", {
      headers: {
        "Content-Type": "text/html",
        "Content-Security-Policy": "default-src 'self'; script-src 'nonce-x'",
      },
    });

    expect(
      applySecurityHeaders(page).headers.get("Content-Security-Policy"),
    ).toBe("default-src 'self'; script-src 'nonce-x'");
  });

  it("does not invent a CSP for a page that has none (the dev server)", () => {
    const page = new Response("<html></html>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });

    expect(
      applySecurityHeaders(page).headers.get("Content-Security-Policy"),
    ).toBeNull();
  });

  it("asks search engines to stay out of a host that is not indexable", () => {
    const hidden = applySecurityHeaders(Response.json({}), {
      indexable: false,
    });
    const shown = applySecurityHeaders(Response.json({}), { indexable: true });

    expect(hidden.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(shown.headers.get("X-Robots-Tag")).toBeNull();
    expect(
      applySecurityHeaders(Response.json({})).headers.get("X-Robots-Tag"),
    ).toBeNull();
  });

  it("keeps other headers such as cookies and redirects", () => {
    const response = applySecurityHeaders(
      new Response(null, {
        status: 303,
        headers: { Location: "/x", "Set-Cookie": "locale=en" },
      }),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/x");
    expect(response.headers.get("Set-Cookie")).toBe("locale=en");
  });
});

describe("Permissions-Policy", () => {
  it("turns off the device features and names no retired one", () => {
    // Topics (browsing-topics) left Chromium with the Privacy Sandbox; naming it logs a
    // warning on every page (SAG-310).
    expect(baseSecurityHeaders["Permissions-Policy"]).toBe(
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    );
  });
});

describe("public/_headers", () => {
  it("lists exactly the same security headers as the Worker", () => {
    const fromFile = Object.fromEntries(
      headersFile
        .split("\n")
        .filter((line) => /^\s+\S/.test(line))
        .map((line) => {
          const index = line.indexOf(":");
          return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
        }),
    );

    expect(fromFile).toEqual(baseSecurityHeaders);
  });
});
