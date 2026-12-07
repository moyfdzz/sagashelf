import { expect, test } from "@playwright/test";

import { hasMenu, openMenuIfCollapsed } from "./header";

test.use({ locale: "es-MX" });

test("a visitor reaches sign in and sign up from the header", async ({
  page,
}) => {
  await page.goto("/");
  await openMenuIfCollapsed(page);

  const header = page.locator("header");
  await expect(
    header.getByRole("link", { name: "Iniciar sesión" }),
  ).toHaveAttribute("href", "/sign-in");
  await expect(
    header.getByRole("link", { name: "Crear cuenta" }),
  ).toHaveAttribute("href", "/sign-up");
  // The account menu is only for a person with a session.
  await expect(header.getByRole("button", { name: "Cuenta" })).toHaveCount(0);
});

test("a visitor sees no links that need a session in the header", async ({
  page,
}) => {
  await page.goto("/");
  await openMenuIfCollapsed(page);

  const header = page.locator("header");
  await expect(header.getByRole("link", { name: "Buscar" })).toBeVisible();
  // The page of the trending lists is public, so a visitor finds it in the header (SAG-261).
  await expect(header.getByRole("link", { name: "Tendencias" })).toBeVisible();
  for (const name of ["Mi biblioteca", "Estadísticas", "Recomendaciones"]) {
    await expect(header.getByRole("link", { name })).toHaveCount(0);
  }
});

test.describe("the menu of a phone or a tablet", () => {
  test("shows the links in a panel that Escape, a click outside and a new route close", async ({
    page,
  }) => {
    test.skip(!hasMenu(page), "Only phones and tablets have the panel");
    await page.goto("/");

    const header = page.locator("header");
    const button = header.getByRole("button", { name: "Menú" });
    const search = header.getByRole("link", { name: "Buscar" });
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(search).toBeHidden();

    // The first click can land before the page is hydrated and do nothing (SAG-266): this one
    // repeats it until the panel opens. React runs from then on, so the clicks below are plain.
    await openMenuIfCollapsed(page);
    await expect(search).toBeVisible();
    await expect(header.getByRole("link", { name: "Inicio" })).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).toBeFocused();
    await expect(search).toBeHidden();

    await button.click();
    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await expect(button).toHaveAttribute("aria-expanded", "false");

    // The link is the router's: no new document, so the panel has to close by itself.
    await button.click();
    await search.click();
    await expect(page).toHaveURL(/\/search$/);
    await expect(button).toHaveAttribute("aria-expanded", "false");
  });

  test("does not scroll sideways, open or closed", async ({ page }) => {
    test.skip(!hasMenu(page), "Only phones and tablets have the panel");
    await page.goto("/");

    const overflow = () =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
    expect(await overflow()).toBeLessThanOrEqual(0);
    // A plain click before hydration did nothing, and the "open" measure was of a closed panel.
    await openMenuIfCollapsed(page);
    await expect(
      page.locator("header").getByRole("link", { name: "Buscar" }),
    ).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
  });

  test("draws an icon in front of each link only from 1536 px, in one row at every width (SAG-157)", async ({
    page,
    isMobile,
  }) => {
    // A phone or a tablet keeps its own width: the wide windows are measured on the desktop.
    test.skip(isMobile, "Measured on wide windows");
    await page.goto("/");
    const links = page.locator("header nav li");

    for (const [width, icons] of [
      [1280, false],
      [1535, false],
      [1536, true],
      [1920, true],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      const tops = await links.evaluateAll((items) =>
        items.map((item) => Math.round(item.getBoundingClientRect().top)),
      );
      expect(new Set(tops).size, `one row at ${width} px`).toBe(1);
      const first = links.first().locator("svg");
      if (icons) await expect(first).toBeVisible();
      else await expect(first).toBeHidden();
      // The icon never speaks: the word names the link.
      await expect(first).toHaveAttribute("aria-hidden", "true");
    }
  });

  test("shows an icon and the word of each link in the panel of a phone or a tablet (SAG-157)", async ({
    page,
  }) => {
    test.skip(!hasMenu(page), "Only phones and tablets have the panel");
    await page.goto("/");
    await openMenuIfCollapsed(page);

    const items = page.locator("header nav li");
    const count = await items.count();

    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      await expect(items.nth(index).locator("svg")).toBeVisible();
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });

  test("keeps the footer at the bottom of the screen on a short page (SAG-139)", async ({
    page,
  }) => {
    const { width } = page.viewportSize() ?? { width: 1280 };
    await page.setViewportSize({ width, height: 4000 });
    await page.goto("/credits");

    const footer = await page.locator("footer").boundingBox();

    expect(footer).not.toBeNull();
    expect(Math.round((footer?.y ?? 0) + (footer?.height ?? 0))).toBe(4000);
  });

  test("keeps the footer after the content on a long page (SAG-139)", async ({
    page,
  }) => {
    const { width } = page.viewportSize() ?? { width: 1280 };
    await page.setViewportSize({ width, height: 400 });
    await page.goto("/privacy");

    const footer = await page.locator("footer").boundingBox();
    const main = await page.locator("main").boundingBox();
    const pageHeight = await page.evaluate(
      () => document.documentElement.scrollHeight,
    );

    expect(footer?.y ?? 0).toBeGreaterThan(400);
    expect(footer?.y ?? 0).toBeGreaterThanOrEqual(
      (main?.y ?? 0) + (main?.height ?? 0),
    );
    expect(Math.round((footer?.y ?? 0) + (footer?.height ?? 0))).toBe(
      pageHeight,
    );
  });

  test("keeps the name, the language, the theme and the menu in one row, and opens the panel right under the button (SAG-104)", async ({
    page,
  }) => {
    test.skip(!hasMenu(page), "Only phones and tablets have the panel");
    await page.goto("/");

    const header = page.locator("header");
    const box = async (locator: ReturnType<typeof header.locator>) => {
      const found = await locator.boundingBox();
      if (!found) throw new Error("An element of the header has no box");
      return found;
    };
    const logo = await box(header.getByRole("link", { name: "SagaShelf" }));
    const language = await box(header.getByRole("group", { name: "Idioma" }));
    const theme = await box(header.getByRole("button", { name: /^Tema:/ }));
    const button = header.getByRole("button", { name: "Menú" });
    const menu = await box(button);

    // One row: the middle of each piece is at the height of the middle of the logo.
    for (const piece of [language, theme, menu]) {
      expect(
        Math.abs(piece.y + piece.height / 2 - (logo.y + logo.height / 2)),
      ).toBeLessThan(12);
    }
    // In order, left to right, and the name of the app is not squeezed.
    expect(logo.x + logo.width).toBeLessThanOrEqual(language.x);
    expect(language.x + language.width).toBeLessThanOrEqual(theme.x);
    expect(theme.x + theme.width).toBeLessThanOrEqual(menu.x);
    expect(logo.width).toBeGreaterThanOrEqual(130); // text-xl below 640 px (SAG-257)
    // Up to 420 px there is room for the icon only; the word stays as the name of the button.
    if ((page.viewportSize()?.width ?? 0) <= 420) {
      expect(menu.width).toBeLessThan(50);
    } else {
      // A tablet has room for the word next to the icon.
      await expect(button).toHaveText("Menú", { useInnerText: true });
    }
    expect(menu.height).toBeGreaterThanOrEqual(36);

    await openMenuIfCollapsed(page);
    const id = await button.getAttribute("aria-controls");
    const panel = await box(page.locator(`[id="${id}"]`));
    // Right under the button, as if it came out of it, aligned to its right edge, inside the screen.
    expect(Math.abs(panel.y - (menu.y + menu.height + 8))).toBeLessThanOrEqual(
      2,
    );
    expect(
      Math.abs(panel.x + panel.width - (menu.x + menu.width)),
    ).toBeLessThanOrEqual(2);
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    );
  });

  test("is not there on a wide screen, where the links are in the bar", async ({
    page,
  }) => {
    test.skip(hasMenu(page), "Only wide screens");
    await page.goto("/");

    const header = page.locator("header");
    await expect(header.getByRole("button", { name: "Menú" })).toBeHidden();
    await expect(header.getByRole("link", { name: "Buscar" })).toBeVisible();
  });
});

test("the language buttons say ES and EN on a phone and the whole word on a wide screen, and are named by the word (SAG-104)", async ({
  page,
}) => {
  await page.goto("/");

  const header = page.locator("header");
  // `useInnerText`: what a person sees, not the text of the hidden span next to it.
  const phone = hasMenu(page);
  await expect(header.getByRole("button", { name: "Español" })).toHaveText(
    phone ? "ES" : "Español",
    { useInnerText: true },
  );
  await expect(header.getByRole("button", { name: "English" })).toHaveText(
    phone ? "EN" : "English",
    { useInnerText: true },
  );
});

test.describe("in English", () => {
  test.use({ locale: "en-GB" });

  test("the header is in English", async ({ page }) => {
    await page.goto("/");
    await openMenuIfCollapsed(page, "Menu");

    await expect(
      page.locator("header").getByRole("link", { name: "Sign in" }),
    ).toBeVisible();
  });
});

test("pages differ by session, so a shared cache must not keep them", async ({
  request,
}) => {
  const response = await request.get("/");

  expect(response.headers()["cache-control"]).toContain("private");
});

test("/sign-out is not an action: it only answers a page request", async ({
  request,
}) => {
  const response = await request.post("/sign-out", { maxRedirects: 0 });

  // Nothing to post to: a refusal, or 503 when the deployment has no Clerk keys.
  expect(response.status()).toBeGreaterThanOrEqual(400);
});
