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
    expect(html).toContain('aria-label="Example of a saga"');
    expect(html).toContain("One saga, four formats");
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
    // One real story in its four formats (SAG-278).
    expect(list?.[1].match(/>Death Note</g)).toHaveLength(2);
    expect(list?.[1]).toContain("Death Note (2006)");
    expect(list?.[1]).toContain("Another Note");
  });

  it("shows a famous title of each format on the covers of the hero", async () => {
    const html = await render("es", false);

    const covers =
      /<div aria-hidden="true"[^>]*home-bobbing[^>]*>([\s\S]*?)<\/div><button/.exec(
        html,
      )?.[1] ?? "";
    const at = ["One Piece", "Death Note", "Titanic", "La Odisea"].map(
      (title) => covers.indexOf(title),
    );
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

    // Four parts play when they come into view: the saga, the two lists of cards and the
    // closing panel. On the server they are all still.
    expect(html.match(/data-reveal="still"/g)).toHaveLength(4);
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

    expect(anchor(html, "/trending")).toContain('data-discover="true"');
    expect(anchor(html, "/sagas")).toContain('data-discover="true"');
  });
});
