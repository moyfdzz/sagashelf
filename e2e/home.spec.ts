import { expect, test, type Page } from "@playwright/test";

// The parts of the home play once, by themselves, when they come into view (SAG-277). The page is
// drawn in its end state; the script arms only a part still below the screen.

test.use({ locale: "es-MX" });

// The first shelf of the saga (Naruto), which plays on its own (SAG-278).
const sagaStage = (page: Page) =>
  page
    .getByRole("list", { name: "Ejemplos de sagas" })
    .locator("[data-reveal]")
    .first();

const firstCoverTransform = (page: Page) =>
  page
    .getByRole("list", { name: "Ejemplos de sagas" })
    .locator(".home-fan")
    .first()
    .evaluate((li) => getComputedStyle(li).transform);

/**
 * Waits until React runs on the page: the theme button only changes when it is hydrated, so it is
 * pressed until its label changes. A check that nothing was armed means nothing before that.
 */
async function waitForHydration(page: Page) {
  const toggle = page.getByRole("button", { name: /^(Tema|Theme):/ });
  await expect(async () => {
    const before = await toggle.getAttribute("aria-label");
    await toggle.click();
    await expect(toggle).not.toHaveAttribute("aria-label", before ?? "", {
      timeout: 1000,
    });
  }).toPass({ timeout: 10_000 });
}

test.describe("on a short screen", () => {
  test.use({ viewport: { width: 1280, height: 600 } });

  test("the saga waits stacked below the screen and spreads by itself when it comes into view", async ({
    page,
  }) => {
    await page.goto("/");
    const stage = sagaStage(page);

    await expect(stage).toHaveAttribute("data-reveal", "armed");
    expect(await firstCoverTransform(page)).not.toBe("none");

    await stage.scrollIntoViewIfNeeded();
    await expect(stage).toHaveAttribute("data-reveal", "play");
    // It ends where the page draws it, without more scrolling.
    await expect.poll(() => firstCoverTransform(page)).toBe("none");
  });

  test("the saga plays again after it leaves the screen and comes back", async ({
    page,
  }) => {
    await page.goto("/");
    const stage = sagaStage(page);
    // Armed only once React runs. Scrolled before that, the saga is on the screen when it is
    // hydrated, so it stays still and never plays (SAG-266, seen with 8 workers).
    await expect(stage).toHaveAttribute("data-reveal", "armed");
    await stage.scrollIntoViewIfNeeded();
    await expect(stage).toHaveAttribute("data-reveal", "play");

    // Wholly off the screen: armed again, stacked where nobody sees it.
    await page.evaluate(() => scrollTo(0, 0));
    await expect(stage).toHaveAttribute("data-reveal", "armed");
    expect(await firstCoverTransform(page)).not.toBe("none");

    await stage.scrollIntoViewIfNeeded();
    await expect(stage).toHaveAttribute("data-reveal", "play");
    await expect.poll(() => firstCoverTransform(page)).toBe("none");
  });

  test.describe("for a person who asked for less motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("nothing is armed", async ({ page }) => {
      await page.goto("/");
      await waitForHydration(page);

      await expect(sagaStage(page)).toHaveAttribute("data-reveal", "still");
      expect(await firstCoverTransform(page)).toBe("none");
    });
  });
});

test.describe("on a screen tall enough to show the saga at once", () => {
  test.use({ viewport: { width: 1280, height: 2400 } });

  test("the saga is not armed, so nothing jumps", async ({ page }) => {
    await page.goto("/");
    await waitForHydration(page);

    await expect(sagaStage(page)).toHaveAttribute("data-reveal", "still");
  });
});

test.describe("the floating covers of the hero", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("float until the button pauses them, and float again when it resumes", async ({
    page,
  }) => {
    await page.goto("/");
    await waitForHydration(page);
    const state = () =>
      page
        .locator(".home-bob")
        .first()
        .evaluate((cover) => getComputedStyle(cover).animationPlayState);

    expect(await state()).toBe("running");
    await page.getByRole("button", { name: "Pausar animación" }).click();
    await expect.poll(state).toBe("paused");
    await page.getByRole("button", { name: "Reanudar animación" }).click();
    await expect.poll(state).toBe("running");
  });
});

// Three covers of a shelf fit a 320 px phone exactly; the Dune shelf has three since its series
// (SAG-279), the widest drawn object.
test.describe("on a 320 px phone", () => {
  test.use({ viewport: { width: 320, height: 800 } });

  test("the Dune shelf shows its series and the page does not scroll sideways", async ({
    page,
  }) => {
    await page.goto("/");

    const dune = page.getByRole("list", { name: "Dune", exact: true });
    await expect(dune.getByText("Dune: La profecía")).toBeVisible();
    await expect(dune.getByText("Serie", { exact: true })).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
