import { createInstance } from "i18next";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import ProfileSettings from "./settings.profile";
import { wrappingSecondaryLinkClass } from "~/lib/ui";
import { resources } from "~/locales";

// The loader and the action are tested in their own file; here only the page is drawn.
vi.mock("~server/runtime-env", () => ({}));
vi.mock("~server/auth/require", () => ({}));
vi.mock("~server/db/profile", () => ({}));
vi.mock("~server/db/username", () => ({}));
vi.mock("~server/rate-limit", () => ({}));
vi.mock("@clerk/react-router/server", () => ({}));
vi.mock("~/components/ClerkSession", () => ({
  ClerkSession: ({ children }: { children: ReactNode }) => children,
}));

async function render(
  locale: "es" | "en",
  timeZone: string | null = null,
  actionData?: unknown,
  nextUsernameChange: string | null = null,
): Promise<string> {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    resources,
    lng: locale,
    fallbackLng: "es",
    interpolation: { escapeValue: false },
  });
  const props = {
    loaderData: {
      profile: {
        username: "ana",
        displayName: null,
        avatarUrl: null,
        hasOwnPicture: false,
        bio: null,
        locale,
        privacy: "public",
        timeZone,
      },
      timeZones: ["America/Mexico_City", "Europe/Madrid", "UTC"],
      nextUsernameChange,
      canUploadPicture: false,
      title: "Perfil",
      publishableKey: "publishable-key-for-tests",
    },
    actionData,
  } as unknown as Parameters<typeof ProfileSettings>[0];
  const router = createMemoryRouter(
    [{ path: "/", element: <ProfileSettings {...props} /> }],
    { initialEntries: ["/"] },
  );
  return renderToString(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
}

describe("the import link of the profile settings (SAG-228)", () => {
  it.each([
    ["es", "Importar mi biblioteca desde un archivo"],
    ["en", "Import my library from a file"],
  ] as const)(
    "draws the link with the class that lets its text wrap, in %s",
    async (locale, label) => {
      const html = await render(locale);
      // Only the opening tag, found by its address: an icon or a span inside would not matter.
      const tag = /<a\b[^>]*\bhref="\/settings\/import"[^>]*>/.exec(html)?.[0];

      expect(tag).toBeDefined();
      expect(tag).toContain(wrappingSecondaryLinkClass);
      expect(html).toContain(label);
    },
  );
});

describe("when the username can be changed again (SAG-281)", () => {
  it.each([
    // 02:00 UTC on 30 November is 8 pm on the 29th in the zone of the test: the day alone
    // would promise a change that is refused until that hour.
    ["es", "29 nov 2026, 20:00"],
    ["en", "Nov 29, 2026, 8:00"],
  ] as const)("says the day and the time, in %s", async (locale, when) => {
    const html = await render(locale, null, undefined, "2026-11-30T02:00:00Z");

    expect(html).toContain(when);
  });
});

describe("the time zone of the profile settings (SAG-214)", () => {
  const selectOf = (html: string) =>
    /<select[^>]*id="timeZone"[\s\S]*?<\/select>/.exec(html)?.[0] ?? "";

  it("offers no zone and the zones of the server, with no zone chosen yet", async () => {
    const select = selectOf(await render("es"));

    expect(select).toContain('name="timeZone"');
    expect(select).toMatch(
      /<option value="" selected="">Sin elegir \(hora de Ciudad de México\)<\/option>/,
    );
    expect(select).toContain(
      '<option value="America/Mexico_City">America/Mexico City</option>',
    );
    expect(select).toContain('<option value="UTC">UTC</option>');
  });

  it("shows the saved zone, even one the server no longer lists", async () => {
    expect(selectOf(await render("en", "Europe/Madrid"))).toContain(
      '<option value="Europe/Madrid" selected="">Europe/Madrid</option>',
    );
    expect(selectOf(await render("en", "Asia/Calcutta"))).toContain(
      '<option value="Asia/Calcutta" selected="">Asia/Calcutta</option>',
    );
  });

  it("says what the zone is for, and the error next to the field", async () => {
    const html = await render("en", null, {
      ok: false,
      errors: { timeZone: "invalid_time_zone" },
    });

    expect(html).toContain(
      "which day is saved when you start or finish a title",
    );
    expect(html).toMatch(/aria-describedby="timeZone-hint timeZone-error"/);
    expect(html).toMatch(
      /<p id="timeZone-error"[^>]*>Choose a time zone from the list\.<\/p>/,
    );
  });
});
