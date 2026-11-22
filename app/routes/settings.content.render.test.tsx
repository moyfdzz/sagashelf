import { createInstance } from "i18next";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import Content from "./settings.content";
import { resources } from "~/locales";

// The loader and the action are tested in their own file; here only the page is drawn.
vi.mock("~server/runtime-env", () => ({}));
vi.mock("~server/auth/require", () => ({}));
vi.mock("~server/db/adult-setting", () => ({}));
vi.mock("@clerk/react-router/server", () => ({}));
vi.mock("~/components/ClerkSession", () => ({
  ClerkSession: ({ children }: { children: ReactNode }) => children,
}));

async function render(
  element: ReactNode,
  locale: "es" | "en" = "es",
): Promise<string> {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    resources,
    lng: locale,
    fallbackLng: "es",
    interpolation: { escapeValue: false },
  });
  const router = createMemoryRouter([{ path: "/", element }], {
    initialEntries: ["/"],
  });
  return renderToString(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
}

const props = (adultContent: boolean, actionData?: unknown) =>
  ({
    loaderData: {
      title: "Contenido para adultos | SagaShelf",
      publishableKey: "publishable-key-for-tests",
      adultContent,
    },
    actionData,
    params: {},
    matches: [],
  }) as unknown as Parameters<typeof Content>[0];

describe("the adult content page (SAG-70)", () => {
  it("asks for the age before it can be turned on, with the box tied to its label", async () => {
    const html = await render(<Content {...props(false)} />);

    expect(html).toContain("Está apagado");
    expect(html).toContain("Confirmo que tengo 18 años o más.");
    const box = html.match(/<input id="age-confirmed"[^>]*>/)?.[0] ?? "";
    expect(box).toContain('type="checkbox"');
    expect(box).toContain('name="ageConfirmed"');
    expect(box).toContain('value="yes"');
    expect(box).toContain('required=""');
    expect(html).toContain('<label for="age-confirmed"');
    expect(html).toContain('name="intent" value="on"');
    expect(html).toContain("Mostrar manga erótico");
  });

  it("says that pornography is never shown and that turning it off deletes nothing", async () => {
    const html = await render(<Content {...props(false)} />);

    expect(html).toContain("La pornografía explícita nunca se muestra");
    expect(html).toContain("no se borran");
  });

  it("turns it off with one button and no box when it is on", async () => {
    const html = await render(<Content {...props(true)} />);

    expect(html).toContain("Está encendido");
    expect(html).toContain('name="intent" value="off"');
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain("Ocultar manga erótico");
  });

  it("shows the new state right after a change, before the page reloads", async () => {
    const html = await render(
      <Content {...props(false, { ok: true, on: true })} />,
    );

    expect(html).toContain("Está encendido");
    expect(html).toContain("Listo: ahora ves manga erótico.");
  });

  it("says why it was not turned on when the box was not ticked", async () => {
    const html = await render(
      <Content {...props(false, { ok: false, error: "age_not_confirmed" })} />,
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain("marca la casilla");
  });

  it("is drawn in English too", async () => {
    const html = await render(<Content {...props(false)} />, "en");

    expect(html).toContain("I confirm I am 18 or older.");
    expect(html).toContain("Show erotic manga");
  });
});
