import { expect, test } from "@playwright/test";

import { openMenuIfCollapsed } from "./header";

test.describe("language detection", () => {
  test.describe("browser in Mexican Spanish", () => {
    test.use({ locale: "es-MX" });

    test("shows Spanish", async ({ page }) => {
      await page.goto("/");

      await expect(page.locator("html")).toHaveAttribute("lang", "es");
      await openMenuIfCollapsed(page);
      await expect(page.getByRole("link", { name: "Inicio" })).toBeVisible();
    });
  });

  test.describe("browser in British English", () => {
    test.use({ locale: "en-GB" });

    test("shows English", async ({ page }) => {
      await page.goto("/");

      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await openMenuIfCollapsed(page, "Menu");
      await expect(page.getByRole("link", { name: "Home" })).toBeVisible();
    });
  });

  test.describe("browser in an unsupported language", () => {
    test.use({ locale: "fr-FR" });

    test("falls back to Spanish", async ({ page }) => {
      await page.goto("/");

      await expect(page.locator("html")).toHaveAttribute("lang", "es");
    });
  });

  test("the HTML varies by cookie and Accept-Language", async ({ request }) => {
    const response = await request.get("/");

    const vary = response.headers()["vary"] ?? "";
    expect(vary.toLowerCase()).toContain("cookie");
    expect(vary.toLowerCase()).toContain("accept-language");
  });
});

/**
 * The browser loads the text of the language the page shows, and only that (SAG-306): both
 * languages were about 63 KB of gzipped JavaScript on every page. Each language is told by a
 * sentence only it has; the JavaScript files are read whole, whatever chunk carries the text.
 */
test.describe("text loaded by the browser", () => {
  const notFoundTitle = { es: "Página no encontrada", en: "Page not found" };

  for (const [locale, shown, other] of [
    ["es-MX", "es", "en"],
    ["en-GB", "en", "es"],
  ] as const) {
    test.describe(`browser in ${locale}`, () => {
      test.use({ locale });

      test(`loads ${shown} only and hydrates without an error`, async ({
        page,
      }) => {
        const scripts: Promise<string>[] = [];
        page.on("response", (response) => {
          if (response.request().resourceType() === "script") {
            // A request aborted while the page loads has no body; it carries no text either.
            scripts.push(response.text().catch(() => ""));
          }
        });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(message.text());
        });

        await page.goto("/");
        await expect(page.locator("html")).toHaveAttribute("lang", shown);
        // Hydrated: the theme switch turns only once React runs.
        await expect(async () => {
          const toggle = page.getByRole("switch").first();
          const before = await toggle.getAttribute("aria-checked");
          await toggle.click();
          await expect(toggle).not.toHaveAttribute(
            "aria-checked",
            before ?? "",
            { timeout: 1000 },
          );
        }).toPass({ timeout: 10_000 });
        await page.waitForLoadState("networkidle");

        const code = (await Promise.all(scripts)).join("\n");
        // Booleans, so a failure names the language instead of printing every script.
        expect(code.includes(notFoundTitle[shown]), `text of ${shown}`).toBe(
          true,
        );
        expect(code.includes(notFoundTitle[other]), `text of ${other}`).toBe(
          false,
        );
        expect(errors).toEqual([]);
      });
    });
  }
});

test.describe("language selector", () => {
  test.use({ locale: "es-MX" });

  test("switches the whole page and remembers the choice", async ({ page }) => {
    await page.goto("/");
    await openMenuIfCollapsed(page);
    await expect(page.getByRole("link", { name: "Inicio" })).toBeVisible();

    await page.getByRole("button", { name: "English" }).click();

    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await openMenuIfCollapsed(page, "Menu");
    await expect(page.getByRole("link", { name: "Home" })).toBeVisible();
    await expect(page.getByRole("button", { name: "English" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");

    await page.getByRole("button", { name: "Español" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
  });

  test("the saved choice wins over the browser language", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "English" }).click();

    // The browser still asks for Spanish; the cookie decides.
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });

  test("stays on the same page and keeps its status", async ({ page }) => {
    await page.goto("/does-not-exist");
    await expect(page.getByText("Página no encontrada")).toBeVisible();

    await page.getByRole("button", { name: "English" }).click();

    await expect(page).toHaveURL(/\/does-not-exist$/);
    await expect(page.getByText("Page not found")).toBeVisible();
  });

  test("a request from another site cannot change the language", async ({
    request,
  }) => {
    const response = await request.post("/api/locale", {
      form: { locale: "en", redirectTo: "/" },
      headers: { Origin: "https://evil.example" },
      maxRedirects: 0,
    });

    expect(response.status()).toBe(403);
    expect(response.headers()["set-cookie"]).toBeUndefined();
  });
});
