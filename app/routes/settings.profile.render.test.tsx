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
        version: "11111111111111111111111111111111",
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

describe("a profile form that was not saved because the profile changed elsewhere (SAG-365)", () => {
  const stale = {
    ok: false,
    stale: {
      version: "22222222222222222222222222222222",
      differs: ["bio", "locale", "privacy", "timeZone"],
      typed: {
        displayName: "Ana María",
        bio: "lo que escribí",
        locale: "en",
        privacy: "friends",
        timeZone: "Europe/Madrid",
      },
    },
  };
  const formOf = (html: string) =>
    /<form[^>]*id="profile"[\s\S]*?<\/form>/.exec(html)?.[0] ?? "";

  it("carries the version the page was drawn with", async () => {
    expect(formOf(await render("es"))).toContain(
      '<input type="hidden" name="version" value="11111111111111111111111111111111"/>',
    );
  });

  it("draws again what was typed, and takes the version of now", async () => {
    const form = formOf(await render("es", null, stale));

    expect(form).toContain(
      '<input type="hidden" name="version" value="22222222222222222222222222222222"/>',
    );
    expect(form).not.toContain("11111111111111111111111111111111");
    expect(form).toMatch(/<input[^>]*id="displayName"[^>]*value="Ana María"/);
    expect(form).toMatch(/<textarea[^>]*id="bio"[^>]*>lo que escribí</);
    expect(form).toMatch(/<option value="en"[^>]*selected=""/);
    expect(form).toMatch(/<option value="friends" selected=""/);
    expect(form).toContain(
      '<option value="Europe/Madrid" selected="">Europe/Madrid</option>',
    );
  });

  it("says nothing was saved, names the fields that differ and what saving again does", async () => {
    const html = await render("es", null, stale);
    const notice = /<div role="alert"[\s\S]*?<\/div>/.exec(html)?.[0] ?? "";

    expect(notice).toContain(
      "Tu perfil cambió en otra pestaña o en otro dispositivo después de que abriste esta página, así que no guardamos nada.",
    );
    expect(notice).toMatch(
      /Lo que no coincide con lo guardado: [^<]*, Idioma[^<]*, [^<]* y Zona horaria\./,
    );
    expect(notice).toContain("Si guardas otra vez, reemplaza ese otro cambio.");
    expect(html).not.toContain("Revisa los campos marcados.");
  });

  it("says it in English", async () => {
    const html = await render("en", null, {
      ok: false,
      stale: { ...stale.stale, differs: ["privacy"] },
    });

    expect(html).toContain(
      "Your profile was changed in another tab or on another device after you opened this page, so nothing was saved.",
    );
    expect(html).toMatch(/What does not match what is saved: [^<]+\./);
    expect(html).toContain("If you save again, it replaces that other change.");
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
