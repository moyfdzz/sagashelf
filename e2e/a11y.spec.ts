import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { publicPages as pages } from "./public-pages";

const locales = ["es-MX", "en-US"];

for (const locale of locales) {
  test.describe(`${locale}`, () => {
    test.use({ locale });

    for (const { name, path } of pages) {
      test.describe(`${name} page`, () => {
        test("has no accessibility violations", async ({ page }) => {
          await page.goto(path);

          const results = await new AxeBuilder({ page })
            .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
            .analyze();

          expect(results.violations).toEqual([]);
        });

        test("does not scroll sideways", async ({ page }) => {
          await page.goto(path);

          const overflow = await page.evaluate(
            () =>
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          );

          expect(overflow).toBeLessThanOrEqual(0);
        });
      });
    }
  });
}

// The same pages in the dark theme, where the link colors and the amber of the underline differ. A
// public page carries its language in the address, so both of its versions are covered; the others
// are read in Spanish (SAG-224).
test.describe("dark theme", () => {
  test.use({ colorScheme: "dark", locale: "es-MX" });

  for (const { name, path } of pages) {
    test(`${name} page has no accessibility violations`, async ({ page }) => {
      await page.goto(path);

      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();

      expect(results.violations).toEqual([]);
    });
  }
});
