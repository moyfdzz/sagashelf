import { createInstance } from "i18next";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";

import Home from "./home";
import { resources } from "~/locales";

// The home reads only whether someone is signed in, from the data of the root route.
async function render(locale: "es" | "en", signedIn: boolean) {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    resources,
    lng: locale,
    fallbackLng: "es",
    interpolation: { escapeValue: false },
  });
  const router = createMemoryRouter(
    [
      {
        id: "root",
        path: "/",
        loader: () => ({ signedIn }),
        children: [{ index: true, element: <Home /> }],
      },
    ],
    {
      initialEntries: ["/"],
      hydrationData: { loaderData: { root: { signedIn } } },
    },
  );
  return renderToString(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
}

// An anchor with the given address, and whether the router drew it (`data-discover`).
function anchor(html: string, href: string) {
  const match = new RegExp(`<a[^>]*href="${href}"[^>]*>`).exec(html);
  return match?.[0];
}

describe("the home page", () => {
  it("tells what SagaShelf is, in Spanish, with every section", async () => {
    const html = await render("es", false);

    expect(html).toMatch(
      /<h1[^>]*>Todas tus historias en un solo estante<\/h1>/,
    );
    for (const heading of [
      "Una historia, todos sus formatos",
      "Cómo funciona",
      "Compártelo con quien quieras",
      "Trae tu historial",
      "Empieza tu estante",
    ]) {
      expect(html).toMatch(new RegExp(`<h2[^>]*>${heading}</h2>`));
    }
    // The search box sends to the results page.
    expect(html).toContain('action="/search"');
  });

  it("is in English too", async () => {
    const html = await render("en", false);

    expect(html).toMatch(/<h1[^>]*>All your stories on one shelf<\/h1>/);
    expect(html).toMatch(/<h2[^>]*>One story, every format<\/h2>/);
    expect(html).toContain("Volume 1");
  });

  it("shows the example saga as a named list of four formats", async () => {
    const html = await render("es", false);

    const list =
      /<ul aria-label="Ejemplo de una saga"[^>]*>([\s\S]*?)<\/ul>/.exec(html);
    expect(list?.[1].match(/<li /g)).toHaveLength(4);
    for (const label of ["Manga", "Anime", "Película", "Libro"]) {
      expect(list?.[1]).toContain(label);
    }
    expect(list?.[1]).toContain("home-fan");
  });

  it("asks a visitor to create an account, with a plain anchor", async () => {
    const html = await render("es", false);

    expect(anchor(html, "/sign-up")).not.toContain("data-discover");
    expect(html).toContain("Crear cuenta");
    expect(anchor(html, "/library")).toBeUndefined();
  });

  it("sends a person with a session to their library instead", async () => {
    const html = await render("es", true);

    expect(anchor(html, "/library")).not.toContain("data-discover");
    expect(html).toContain("Mi biblioteca");
    expect(anchor(html, "/sign-up")).toBeUndefined();
    // The closing call to start a shelf is for a visitor only.
    expect(html).not.toContain("Empieza tu estante");
    expect(html).toContain("Trae tu historial");
  });

  it("leaves for the session page of the import with a plain anchor", async () => {
    const html = await render("es", false);

    expect(anchor(html, "/settings/import")).toBeDefined();
    expect(anchor(html, "/settings/import")).not.toContain("data-discover");
  });

  it("links to the public pages through the router", async () => {
    const html = await render("es", false);

    expect(anchor(html, "/trending")).toContain('data-discover="true"');
    expect(anchor(html, "/sagas")).toContain('data-discover="true"');
  });
});
