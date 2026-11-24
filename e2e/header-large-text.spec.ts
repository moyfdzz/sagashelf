import { expect, test } from "@playwright/test";

import { mountComponent, prepareHarness } from "./harness/mount";

// The header of a signed-in person on a 320 px page with large text (SAG-280). The E2E job cannot
// sign in, so the header is drawn alone with the CSS of the production build (SAG-251); the pages of
// a visitor are checked by `reflow.spec.ts`. At 200% and 220% the name of the app breaks between
// "Saga" and "Shelf", the "Menu" button goes to a row of its own at the left, and its panel must open
// toward the right instead of off the page, with every word inside it.

// One bundle per worker, and only when this spec runs.
// eslint-disable-next-line no-empty-pattern
test.beforeAll(async ({}, testInfo) => {
  await prepareHarness(testInfo.workerIndex);
});

test.skip(
  ({ isMobile }) => isMobile,
  "The window is set by the test; the desktop project covers it",
);

for (const fontSize of ["200%", "220%"]) {
  test(`fits a 320 px page with the text at ${fontSize}, with the menu open`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await mountComponent(page, "header");
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, fontSize);

    const logo = page.getByRole("link", { name: "SagaShelf" });
    await expect(logo).toBeVisible();
    const logoBox = await logo.boundingBox();
    expect(logoBox?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((logoBox?.x ?? 0) + (logoBox?.width ?? 0)).toBeLessThanOrEqual(320);

    await page.getByRole("button", { name: /^Menú/ }).click();
    const panel = page.locator("header nav").locator("..");
    await expect(panel).toBeVisible();

    const measure = await page.evaluate(() => {
      const box = document
        .querySelector("header nav")
        ?.parentElement?.getBoundingClientRect();
      // A word wider than its link would spill out of the panel: none may.
      const spilled = Array.from(
        document.querySelectorAll("header nav a, header ul a"),
      )
        .filter((link) => link.scrollWidth > link.clientWidth)
        .map((link) => link.textContent);
      return {
        overflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
        left: box?.left ?? -1,
        right: box?.right ?? Infinity,
        spilled,
      };
    });
    expect(measure.overflow).toBeLessThanOrEqual(0);
    expect(measure.left).toBeGreaterThanOrEqual(0);
    expect(measure.right).toBeLessThanOrEqual(320);
    expect(measure.spilled).toEqual([]);
  });
}

test("keeps the open panel on the page when the phone turns, with the text at 220%", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await mountComponent(page, "header");
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "220%";
  });
  await page.getByRole("button", { name: /^Menú/ }).click();

  // Turned: the button goes back to the right end of a wider row, so the panel must open toward the
  // left again.
  await page.setViewportSize({ width: 640, height: 360 });
  const box = () =>
    page.evaluate(() => {
      const panel = document
        .querySelector("header nav")
        ?.parentElement?.getBoundingClientRect();
      return { left: panel?.left ?? -1, right: panel?.right ?? Infinity };
    });
  await expect.poll(async () => (await box()).right).toBeLessThanOrEqual(640);
  expect((await box()).left).toBeGreaterThanOrEqual(0);
});
