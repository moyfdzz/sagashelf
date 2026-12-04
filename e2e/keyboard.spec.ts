import { expect, test, type Page } from "@playwright/test";

// The keyboard on the real pages that need no session (SAG-251): the order of the focus, a visible
// ring on every stop, no trap, and the switches of the header. The wide screen is where the header
// shows all its controls; the phone panel is tested in `navigation.spec.ts`.

test.use({ locale: "es-MX" });

test.skip(
  ({ isMobile }) => isMobile,
  "Phones and tablets hide the header controls in a panel; navigation.spec.ts covers it",
);

type Stop = {
  tag: string;
  name: string;
  outlineStyle: string;
  outlineWidth: number;
  /** Where the element is in the document, to check that the focus never jumps back. */
  position: number;
  region: string;
};

/**
 * Presses Tab and describes every stop, until the focus leaves the document (to the browser's own
 * bar) or comes back to a control it already stopped on. Both end the walk: neither is a trap.
 */
async function tabThrough(page: Page, limit = 60): Promise<Stop[]> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  const stops: Stop[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < limit; i += 1) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(),
        name: (
          el.getAttribute("aria-label") ||
          el.innerText ||
          el.getAttribute("href") ||
          el.getAttribute("name") ||
          ""
        )
          .trim()
          .slice(0, 40),
        outlineStyle: style.outlineStyle,
        outlineWidth: parseFloat(style.outlineWidth),
        position: Array.from(document.querySelectorAll("*")).indexOf(el),
        region: el.closest("header")
          ? "header"
          : el.closest("footer")
            ? "footer"
            : el.getAttribute("href") === "#content"
              ? "skip"
              : "main",
      };
    });
    if (!stop || seen.has(stop.position)) break;
    seen.add(stop.position);
    stops.push(stop);
  }
  return stops;
}

for (const path of ["/", "/search", "/privacy", "/contact"]) {
  test.describe(`the page ${path}`, () => {
    test("is crossed with Tab in the order of the page, with no trap, from the header to the footer", async ({
      page,
    }) => {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const stops = await tabThrough(page);

      // The walk ended before the limit, and it reached the footer: nothing holds the focus.
      expect(stops.length, "the focus never left the page").toBeLessThan(60);
      expect(stops.length).toBeGreaterThan(3);
      // The order of the focus is the order of the page: nothing jumps back.
      for (const [index, stop] of stops.entries()) {
        const before = stops[index - 1];
        expect(
          !before || stop.position > before.position,
          `stop ${index + 1}: ${stop.tag} ${stop.name}`,
        ).toBe(true);
      }
      // It goes the skip link, then the header, then the content, then the footer (SAG-256).
      const regions = stops.map((stop) => stop.region);
      expect(regions[0]).toBe("skip");
      expect(regions.slice(1)).not.toContain("skip");
      expect(regions[1]).toBe("header");
      expect(regions.at(-1)).toBe("footer");
      expect(regions.join(",")).not.toMatch(/main,header|footer,main/);
    });

    test("shows a ring on every control it stops on", async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const stops = await tabThrough(page);

      for (const stop of stops) {
        expect(
          stop.outlineStyle !== "none" && stop.outlineWidth > 0,
          `no ring on ${stop.tag} "${stop.name}"`,
        ).toBe(true);
      }
    });
  });
}

test.describe("the switches of the header, with the keyboard", () => {
  test("the theme button moves through its three modes with Enter and with Space, and says so (SAG-226)", async ({
    page,
    context,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/es/privacy");
    await page.waitForLoadState("networkidle");
    const toggle = page.getByRole("button", { name: /^Tema:/ });
    const html = page.locator("html");
    const themeCookie = async () =>
      (await context.cookies()).find((cookie) => cookie.name === "theme")
        ?.value;
    await toggle.focus();
    await expect(toggle).toHaveAttribute(
      "aria-label",
      "Tema: el del sistema. Cambiar a oscuro",
    );
    await expect(html).not.toHaveAttribute("data-theme", /.*/);

    // A light system: dark first, so the first press changes the page.
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute(
      "aria-label",
      "Tema: oscuro. Cambiar a claro",
    );
    await expect(html).toHaveAttribute("data-theme", "dark");
    expect(await themeCookie()).toBe("dark");
    await expect(toggle).toBeFocused();
    // A screen reader hears the new mode from a live region, not only from the changed label.
    await expect(
      toggle.locator("xpath=following-sibling::span[@aria-live='polite']"),
    ).toHaveText("Tema oscuro");

    // Then light kept, even if the system changes later.
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute(
      "aria-label",
      "Tema: claro. Volver al del sistema",
    );
    await expect(html).toHaveAttribute("data-theme", "light");
    expect(await themeCookie()).toBe("light");

    // Then the system again: no mode on the page and no cookie.
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute(
      "aria-label",
      "Tema: el del sistema. Cambiar a oscuro",
    );
    await expect(html).not.toHaveAttribute("data-theme", /.*/);
    expect(await themeCookie()).toBeUndefined();

    // The page follows the system again: a dark system turns it dark with no press.
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(toggle).toHaveAttribute(
      "aria-label",
      "Tema: el del sistema. Cambiar a claro",
    );
    await page.reload();
    await expect(html).not.toHaveAttribute("data-theme", /.*/);
  });

  test("the theme button keeps the choice of this visit after a move inside the site (SAG-226)", async ({
    page,
    context,
  }) => {
    // Chosen on an earlier visit: the server draws the dark mode and the moon.
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/es/privacy");
    await context.addCookies([
      { name: "theme", value: "dark", url: page.url() },
    ]);
    await page.reload();
    await page.waitForLoadState("networkidle");
    const toggle = page.getByRole("button", { name: /^Tema:/ });
    await expect(toggle).toHaveAttribute(
      "aria-label",
      "Tema: oscuro. Cambiar a claro",
    );

    // Dark, light, then the system again.
    await toggle.click();
    await toggle.click();
    await expect(toggle).toHaveAttribute(
      "aria-label",
      "Tema: el del sistema. Cambiar a oscuro",
    );

    // A link of the router: the header is drawn again, and must not go back to the first page's dark.
    await page
      .getByRole("contentinfo")
      .getByRole("link", { name: /comunidad/i })
      .click();
    await expect(page).toHaveURL(/\/community$/);
    await expect(page.getByRole("button", { name: /^Tema:/ })).toHaveAttribute(
      "aria-label",
      "Tema: el del sistema. Cambiar a oscuro",
    );
  });

  test("a language is chosen with Enter, and the page says its language", async ({
    page,
  }) => {
    await page.goto("/es/privacy");
    await page.waitForLoadState("networkidle");
    const english = page.getByRole("button", { name: "English" });
    await english.focus();
    await page.keyboard.press("Enter");

    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("button", { name: "English" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});
