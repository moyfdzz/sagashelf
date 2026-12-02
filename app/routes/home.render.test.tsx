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
    expect(html).toContain("The Odyssey");
    expect(html).toContain("Dune: Part Two");
    expect(html).toContain('aria-label="Examples of sagas"');
    expect(html).toContain("Naruto · 3 formats");
  });

  it("shows three sagas, each on its shelf with only the formats it has", async () => {
    const html = await render("es", false);

    const shelves =
      /<ul aria-label="Ejemplos de sagas"[^>]*>([\s\S]*)<\/ul><div class="mt-8/.exec(
        html,
      )?.[1] ?? "";
    // Each shelf is a list named by its saga, with its covers and a caption that counts them.
    const shelf = (name: string) =>
      new RegExp(`<ul aria-label="${name}"[^>]*>([\\s\\S]*?)</ul>`).exec(
        shelves,
      )?.[1] ?? "";
    const kinds = (name: string) =>
      [...shelf(name).matchAll(/rounded-full bg-type-(\w+)-dot/g)].map(
        (match) => match[1],
      );
    expect(kinds("Naruto")).toEqual(["manga", "anime", "movie"]);
    expect(kinds("Dune")).toEqual(["book", "movie", "series"]);
    expect(kinds("One-Punch Man")).toEqual(["manga", "anime"]);
    for (const title of [
      "Shippuden",
      "The Last",
      "Dune: Parte dos",
      "Dune: La profecía",
    ]) {
      expect(shelves).toContain(title);
    }
    for (const caption of [
      "Naruto · 3 formatos",
      "Dune · 3 formatos",
      "One-Punch Man · 2 formatos",
    ]) {
      expect(shelves).toContain(`>${caption}</p>`);
    }
    // None of the titles of the hero (SAG-278).
    for (const title of [
      "One Piece",
      "Death Note",
      "Titanic",
      "Breaking Bad",
      "La Odisea",
    ]) {
      expect(shelves).not.toContain(title);
    }
  });

  it("shows a famous title of each format on the covers of the hero", async () => {
    const html = await render("es", false);

    const covers =
      /<div aria-hidden="true"[^>]*home-bobbing[^>]*>([\s\S]*?)<\/div><button/.exec(
        html,
      )?.[1] ?? "";
    const at = [
      "One Piece",
      "Death Note",
      "Titanic",
      "Breaking Bad",
      "La Odisea",
    ].map((title) => covers.indexOf(title));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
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
    expect(html).toContain("Compártelo con quien quieras");
  });

  it("no longer offers the import", async () => {
    const html = await render("es", false);

    expect(anchor(html, "/settings/import")).toBeUndefined();
    expect(html).not.toContain("Simkl");
  });

  it("is drawn in its end state, so nothing is hidden before the script runs", async () => {
    const html = await render("es", false);

    // Six parts play when they come into view: the three shelves of the saga, the two lists of
    // cards and the closing panel. On the server they are all still.
    expect(html.match(/data-reveal="still"/g)).toHaveLength(6);
    expect(html).not.toMatch(/data-reveal="(armed|play)"/);
  });

  it("tells how it works as three numbered steps, each with a drawing of the app", async () => {
    const html = await render("es", false);

    const steps = /<ol[^>]*>([\s\S]*?)<\/ol>/.exec(html)?.[1] ?? "";
    expect(steps.match(/<li class="home-reveal/g)).toHaveLength(3);
    const order = ["01", "Busca", "02", "Guárdalo", "03", "Sigue tu avance"];
    const at = order.map((text) => steps.indexOf(text));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // The drawings, hidden from a screen reader.
    expect(steps).toContain("El Camino: Una película de Breaking Bad");
    expect(steps).toContain("Episodio 7 de 12");
    expect(steps).toMatch(/aria-hidden="true"[^>]*><div[^>]*>[\s\S]*?En curso/);
  });

  it("shows the social side as four tiles of two widths", async () => {
    const html = await render("es", false);

    const tiles = html.match(/<li class="home-reveal[^"]*sm:col-span-[12]/g);
    expect(tiles).toHaveLength(4);
    expect(html).toContain("Te siguen 12 personas");
    expect(html).toContain("Privado (solo amistades)");
  });

  it("offers a button to pause the floating covers", async () => {
    expect(await render("es", false)).toMatch(
      /<button type="button" aria-label="Pausar animación"/,
    );
    expect(await render("en", false)).toMatch(
      /<button type="button" aria-label="Pause animation"/,
    );
  });

  it("links to the public pages through the router", async () => {
    const html = await render("es", false);

    // In the language of the page (SAG-311).
    expect(anchor(html, "/es/trending")).toContain('data-discover="true"');
    expect(anchor(html, "/es/sagas")).toContain('data-discover="true"');
  });
});
