import { expect, test, type Page } from "@playwright/test";

import { openMenuIfCollapsed } from "./header";
import { mountComponent, prepareHarness } from "./harness/mount";

// The header on the narrowest phones (SAG-224). Below 360 px (`max-[360px]:` in `Navbar` is
// `width < 360px`) the language and theme buttons leave the row of the logo and the "Menu" button
// for a row of their own; from 360 px all three share one row (`docs/header.md`). How much room that
// row has depends on the font: with the app's font nothing leaves the page and the row is whole at
// 400 px; one row at 360 and 420 px is asked with a font as wide as Arial (SAG-316), since Verdana,
// wider still, splits it. A visitor's header is read on a real page in both languages. A signed-in
// one, which the end-to-end run cannot sign in to see, is drawn alone, in Spanish (the harness's
// language), with the widest count of what is unread ("99+"), as `header-large-text.spec.ts` does
// with large text.

test.skip(
  ({ isMobile }) => isMobile,
  "The window is set by the test; the desktop project covers it",
);

/**
 * Where each part of the header is, and whether anything leaves the page. A font, when given, is set
 * on the body in the same step: a render of React after hydration could remove it between two steps.
 */
function measure(page: Page, font?: string) {
  return page.evaluate((font) => {
    if (font) document.body.style.setProperty("font-family", font, "important");
    const header = document.querySelector("header");
    const box = (element: Element | null | undefined) => {
      const rect = element?.getBoundingClientRect();
      return rect
        ? {
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
          }
        : null;
    };
    // Every control drawn in the header; a closed panel's links have no box.
    const outside = Array.from(header?.querySelectorAll("a, button") ?? [])
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return rect.left < 0 || rect.right > window.innerWidth;
      })
      .map(
        (control) => control.getAttribute("aria-label") ?? control.textContent,
      );
    // A word wider than its link would spill out of it: the links of the panel and the account ones
    // in the list under them.
    const spilled = Array.from(header?.querySelectorAll("nav a, ul a") ?? [])
      .filter((link) => link.scrollWidth > link.clientWidth)
      .map((link) => link.textContent);
    return {
      overflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      // The logo is the first link of the header.
      logo: box(header?.querySelector("a")),
      menu: box(header?.querySelector("button[aria-expanded]")),
      language: box(header?.querySelector('[role="group"]')),
      panel: box(header?.querySelector("nav")?.parentElement),
      outside,
      spilled,
    };
  }, font);
}

type Measure = Awaited<ReturnType<typeof measure>>;

/**
 * What must hold at every width: nothing leaves the page. Below 360 px the switches have a row of
 * their own; at 400 px everything shares one row, with any font.
 */
function expectFits(found: Measure, width: number) {
  expect(found.overflow).toBeLessThanOrEqual(0);
  expect(found.outside).toEqual([]);
  const { logo, menu, language } = found;
  if (!logo || !menu || !language) {
    throw new Error(
      "The logo, the Menu button or the language buttons are missing",
    );
  }
  if (width < 360) {
    // The logo and the button on the first row, the switches under them.
    expect(onOneRow(logo, menu)).toBe(true);
    expect(language.top).toBeGreaterThanOrEqual(menu.bottom);
  } else if (width >= 400) {
    expect(onOneRow(logo, menu)).toBe(true);
    expect(onOneRow(language, menu)).toBe(true);
  }
}

type Box = NonNullable<Measure["menu"]>;

/** Whether two boxes sit on one row: each starts above where the other ends. */
function onOneRow(a: Box, b: Box) {
  return a.top < b.bottom && b.top < a.bottom;
}

/** Everything on one row: the logo, the switches and the "Menu" button. */
function expectOneRow(found: Measure) {
  const { logo, menu, language } = found;
  if (!logo || !menu || !language) {
    throw new Error(
      "The logo, the Menu button or the language buttons are missing",
    );
  }
  expect(found.overflow).toBeLessThanOrEqual(0);
  expect(found.outside).toEqual([]);
  expect(onOneRow(logo, menu)).toBe(true);
  expect(onOneRow(language, menu)).toBe(true);
}

/** The open panel stays on the page with every word inside its link. */
function expectPanelFits(found: Measure, width: number) {
  expect(found.overflow).toBeLessThanOrEqual(0);
  expect(found.panel?.left ?? -1).toBeGreaterThanOrEqual(0);
  expect(found.panel?.right ?? Infinity).toBeLessThanOrEqual(width);
  expect(found.spilled).toEqual([]);
}

const widths = [320, 340, 359, 360, 400];

test.describe("a visitor's header", () => {
  test.use({ locale: "es-MX" });

  for (const { path, menu } of [
    { path: "/es/privacy", menu: "Menú" },
    { path: "/privacy", menu: "Menu" },
  ] as const) {
    for (const width of widths) {
      test(`fits ${path} at ${width} px, with the menu open too`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(path);

        expectFits(await measure(page), width);

        await openMenuIfCollapsed(page, menu);
        expectPanelFits(await measure(page), width);
      });
    }
  }
});

test.describe("a signed-in header", () => {
  // One bundle per worker, and only when this spec runs.
  // eslint-disable-next-line no-empty-pattern
  test.beforeAll(async ({}, testInfo) => {
    await prepareHarness(testInfo.workerIndex);
  });

  for (const width of widths) {
    test(`fits ${width} px, with the menu open too`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mountComponent(page, "header");
      await expect(page.getByRole("link", { name: "SagaShelf" })).toBeVisible();

      expectFits(await measure(page), width);

      await page.getByRole("button", { name: /^Menú/ }).click();
      await expect(page.locator("header nav")).toBeVisible();
      expectPanelFits(await measure(page), width);
    });
  }
});

// The two widths where a wider font sends the "Menu" button to a row of its own first: 360 px, where
// the switches come back to the first row, and 420 px, where the button shows its word (SAG-316). A
// sweep from 300 to 1279 px found no such row with the app's font or with Arial, and two with
// Verdana (`docs/header.md`), which no phone uses. Arial leaves 14 px at 360 and 16 at 420.
const arialWidths = [360, 420];
// Linux, the CI included, draws Arial with Liberation Sans, which has its widths.
const arial = "Arial";

test.describe("a visitor's header with a font as wide as Arial", () => {
  test.use({ locale: "es-MX" });

  for (const width of arialWidths) {
    for (const path of ["/es/privacy", "/privacy"]) {
      test(`is one row on ${path} at ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(path);
        expectOneRow(await measure(page, arial));
      });
    }
  }
});

test.describe("a signed-in header with a font as wide as Arial", () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeAll(async ({}, testInfo) => {
    await prepareHarness(testInfo.workerIndex);
  });

  for (const width of arialWidths) {
    test(`is one row at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mountComponent(page, "header");
      await expect(page.getByRole("link", { name: "SagaShelf" })).toBeVisible();
      expectOneRow(await measure(page, arial));
    });
  }
});
