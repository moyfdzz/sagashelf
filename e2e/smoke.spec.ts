import { expect, test } from "@playwright/test";

// English is requested explicitly: without it the page language depends on the browser.
test.use({ locale: "en-US" });

test("health endpoint answers 200", async ({ request }) => {
  const response = await request.get("/api/health");

  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
});

test("home page renders", async ({ page }) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "All your stories on one shelf",
    }),
  ).toBeVisible();
});

test("unknown URL shows the 404 page", async ({ page }) => {
  const response = await page.goto("/does-not-exist");

  expect(response?.status()).toBe(404);
  await expect(page.getByText("Page not found")).toBeVisible();
  // Search engines leave it out (SAG-236): the boundary of the root draws it, with its meta.
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    "content",
    "noindex, nofollow",
  );
});
