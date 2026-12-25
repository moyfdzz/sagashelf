import { createInstance } from "i18next";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import MediaDetail from "./media.$type.$slug";
import { resources } from "~/locales";

// The loader is tested in its own file; here only the page is drawn.
vi.mock("~server/runtime-env", () => ({}));
vi.mock("~server/auth/require", () => ({}));
vi.mock("~server/db/library", () => ({}));
vi.mock("~server/db/media-detail", () => ({}));
vi.mock("~server/db/wikidata-store", () => ({}));
vi.mock("~server/db/sagas", () => ({}));
vi.mock("~server/db/next-episodes", () => ({}));
vi.mock("~server/media/import", () => ({}));

async function render(
  locale: "es" | "en",
  element: ReactNode,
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

const props = (
  backToSearch: string | null,
  backToEntry: string | null = null,
  extra: Record<string, unknown> = {},
) =>
  ({
    loaderData: {
      id: "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
      backToSearch,
      backToEntry,
      library: {
        signedIn: false,
        status: null,
        signInPath: "/sign-in?redirectTo=%2F",
      },
      lists: [],
      path: "/media/series/the-pitt-0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f",
      reviews: {
        order: "relevant",
        page: 1,
        more: false,
        items: [],
        write: "sign_in",
      },
      type: "series",
      title: "The Pitt",
      pageTitle: "The Pitt | SagaShelf",
      originalTitle: null,
      creators: [],
      genres: [],
      year: 2025,
      status: "ongoing",
      synopsis: null,
      synopsisLocale: "es",
      description: "",
      poster: null,
      seasons: [],
      volumes: null,
      related: [],
      sagas: [],
      nextEpisode: null,
      source: null,
      canonicalUrl: "https://sagashelf.app/media/series/the-pitt-1",
      shareImageUrl: null,
      jsonLd: {},
      ...extra,
    },
  }) as unknown as Parameters<typeof MediaDetail>[0];

describe("the genres on a title page (SAG-71)", () => {
  const withGenres = (genres: string[]) =>
    props(null, null, { genres }) as Parameters<typeof MediaDetail>[0];

  it("names each genre in the language of the site, in a list that says what it is", async () => {
    const es = await render(
      "es",
      <MediaDetail {...withGenres(["action", "sci_fi", "isekai"])} />,
    );
    const en = await render(
      "en",
      <MediaDetail {...withGenres(["action", "sci_fi", "isekai"])} />,
    );

    expect(es).toContain('aria-label="Géneros"');
    expect(es).toContain(">Acción<");
    expect(es).toContain(">Ciencia ficción<");
    expect(es).toContain(">Isekai<");
    expect(en).toContain('aria-label="Genres"');
    expect(en).toContain(">Sci-Fi<");
  });

  it("keeps the order the genres were saved in, and puts them before the synopsis", async () => {
    const html = await render(
      "es",
      <MediaDetail {...withGenres(["drama", "action"])} />,
    );

    expect(html.indexOf(">Drama<")).toBeLessThan(html.indexOf(">Acción<"));
    expect(html.indexOf(">Acción<")).toBeLessThan(html.indexOf("Sinopsis"));
  });

  it("leaves the genres as labels for a visitor, who has no library to filter (SAG-86)", async () => {
    const html = await render(
      "es",
      <MediaDetail {...withGenres(["action"])} />,
    );

    expect(html).not.toMatch(/<a [^>]*>Acción<\/a>/);
    expect(html).not.toContain("/library?genre=");
  });

  it("links each genre to the library filtered by it for a signed-in person, as a plain link (SAG-86)", async () => {
    const signedIn = props(null, null, {
      genres: ["action", "sci_fi"],
      library: { signedIn: true, status: null },
    }) as Parameters<typeof MediaDetail>[0];

    const html = await render("es", <MediaDetail {...signedIn} />);

    expect(html).toMatch(
      /<a [^>]*href="\/library\?genre=action"[^>]*>Acción<\/a>/,
    );
    expect(html).toMatch(
      /<a [^>]*href="\/library\?genre=sci_fi"[^>]*>Ciencia ficción<\/a>/,
    );
  });

  it("shows no list when the title has no genre, so there is no empty box", async () => {
    const html = await render("es", <MediaDetail {...withGenres([])} />);

    expect(html).not.toContain('aria-label="Géneros"');
  });
});

describe("the link back to the search on a title page", () => {
  it("is the first thing on the page when the person came from the search", async () => {
    const html = await render(
      "es",
      <MediaDetail {...props("/search?q=the+pitt&type=series")} />,
    );

    const link =
      /<a [^>]*href="\/search\?q=the\+pitt&amp;type=series"[^>]*>/.exec(
        html,
      )?.[0];
    expect(link).toBeTruthy();
    expect(html).toContain("Volver a los resultados");
    // Before the title, so it is the first thing a person or a screen reader meets.
    expect(html.indexOf("Volver a los resultados")).toBeLessThan(
      html.indexOf("The Pitt"),
    );
  });

  it("is in English when the site is in English", async () => {
    const html = await render(
      "en",
      <MediaDetail {...props("/search?q=the+pitt")} />,
    );

    expect(html).toContain("Back to the results");
    expect(html).not.toContain("Volver a los resultados");
  });

  it("is not there when the person did not come from the search", async () => {
    const html = await render("es", <MediaDetail {...props(null)} />);

    expect(html).not.toContain("Volver a los resultados");
    expect(html).not.toContain('href="/search');
  });
});

describe("the link back to the entry on a title page", () => {
  const entry = "/library/0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";

  it("is the first thing on the page, as a plain link because the entry has its own policy", async () => {
    const html = await render("es", <MediaDetail {...props(null, entry)} />);

    expect(html).toContain("Volver a mi entrada");
    expect(html).toContain(`href="${entry}"`);
    expect(html.indexOf("Volver a mi entrada")).toBeLessThan(
      html.indexOf("The Pitt"),
    );
    // A whole-page link: the router does not take it over (the credits link below it does).
    const tag = new RegExp(`<a [^>]*href="${entry}"[^>]*>`).exec(html)?.[0];
    expect(tag).toBeTruthy();
    expect(tag).not.toContain("data-discover");
  });

  it("is in English when the site is in English", async () => {
    const html = await render("en", <MediaDetail {...props(null, entry)} />);

    expect(html).toContain("Back to my entry");
  });

  it("is the only link when the person came from an entry, and not there otherwise", async () => {
    const fromEntry = await render(
      "es",
      <MediaDetail {...props(null, entry)} />,
    );
    const nowhere = await render("es", <MediaDetail {...props(null, null)} />);

    expect(fromEntry).not.toContain("Volver a los resultados");
    expect(nowhere).not.toContain("Volver a mi entrada");
  });
});

describe("the look of the links on a title page", () => {
  const tagOf = (html: string, text: string) =>
    new RegExp(`<a [^>]*>${text}</a>`).exec(html)?.[0] ?? "";
  const page = (extra: Record<string, unknown>) =>
    render("es", <MediaDetail {...props(null, null, extra)} />);

  it("gives the link to the source the shared look and an arrow that leaves the site", async () => {
    const html = await page({
      source: {
        name: "tmdb",
        label: "TMDB",
        url: "https://www.themoviedb.org/tv/1",
      },
    });

    const link = tagOf(html, "Ver en TMDB");
    expect(link).toContain("hover:text-link-hover");
    expect(link).toContain("↗");
    // A link on its own has no underline.
    expect(link).not.toMatch(/(^| )underline( |")/);
  });

  it("gives the link to the entry the shared look and an arrow that goes on", async () => {
    const html = await page({
      library: { signedIn: true, status: "planned", signInPath: "/sign-in" },
    });

    const link = tagOf(html, "Editar mi entrada");
    expect(link).toContain("hover:text-link-hover");
    expect(link).toContain("→");
    expect(link).not.toContain("↗");
  });

  it("gives the sign in link the shared look, with no arrow", async () => {
    const html = await page({});

    const link = /<a [^>]*href="\/sign-in[^"]*"[^>]*>/.exec(html)?.[0] ?? "";
    expect(link).toContain("hover:text-link-hover");
    expect(link).not.toMatch(/[→↗]/);
    // A crawler that followed it asked for the sign-in page once per title (SAG-355).
    expect(link).toContain('rel="nofollow"');
  });

  it("gives the link back the shared look, with the arrow in its text", async () => {
    const html = await render(
      "es",
      <MediaDetail {...props("/search?q=dune")} />,
    );

    const link = /<a [^>]*href="\/search\?q=dune"[^>]*>/.exec(html)?.[0] ?? "";
    expect(link).toContain("hover:text-link-hover");
    expect(html).toContain("Volver a los resultados");
  });
});

describe("links inside a sentence and links on their own", () => {
  const classOf = (html: string, href: string) =>
    new RegExp(`<a [^>]*href="${href}"[^>]*class="([^"]*)"`).exec(html)?.[1] ??
    new RegExp(`<a [^>]*class="([^"]*)"[^>]*href="${href}"`).exec(html)?.[1] ??
    "";

  it("keeps a thin underline on the link to the credits, which is in a sentence", async () => {
    const html = await render("es", <MediaDetail {...props(null)} />);

    const credits = classOf(html, "/es/credits");
    expect(credits).toMatch(/(^| )underline( |$)/);
    expect(credits).toContain("underline-offset-4");
    expect(credits).toContain("hover:text-link-hover");
  });

  it("has no underline on the link back, which stands on its own", async () => {
    const html = await render(
      "es",
      <MediaDetail {...props("/search?q=dune")} />,
    );

    const back = classOf(html, "/search[?]q=dune");
    expect(back).toContain("hover:text-link-hover");
    expect(back).not.toMatch(/(^| )underline( |$)/);
  });
});

describe("the other formats of a story (SAG-16)", () => {
  const related = [
    {
      format: "movie",
      items: [
        {
          qid: "Q2",
          label: "Película Titán",
          href: "/media/movie/pelicula-titan-1",
        },
      ],
    },
    {
      format: "manga",
      items: [{ qid: "Q1", label: "Attack on Titan", href: null }],
    },
  ];
  const withRelated = (extra: unknown[]) =>
    props(null, null, { related: extra }) as Parameters<typeof MediaDetail>[0];

  it("lists each format under its heading, with a link only for what the catalog holds", async () => {
    const html = await render("es", <MediaDetail {...withRelated(related)} />);

    expect(html).toContain("Otros formatos de esta historia");
    expect(html).toContain(">Películas<");
    expect(html).toContain(">Manga<");
    expect(html).toMatch(
      /<a [^>]*href="\/media\/movie\/pelicula-titan-1"[^>]*>Película Titán<\/a>/,
    );
    expect(html).toContain("<li>Attack on Titan</li>");
    expect(html).not.toMatch(/<a [^>]*>Attack on Titan<\/a>/);
  });

  it("names Wikidata as the source, with a link", async () => {
    const html = await render("en", <MediaDetail {...withRelated(related)} />);

    expect(html).toContain("Other formats of this story");
    expect(html).toMatch(
      /<a [^>]*href="https:\/\/www.wikidata.org\/"[^>]*>Wikidata<\/a>/,
    );
  });

  it("shows nothing when Wikidata knows no other format", async () => {
    const html = await render("es", <MediaDetail {...withRelated([])} />);

    expect(html).not.toContain("Otros formatos");
    expect(html).not.toContain("wikidata.org");
  });
});

describe("the saga badge (SAG-25)", () => {
  const withSagas = (sagas: unknown[]) =>
    props(null, null, { sagas }) as Parameters<typeof MediaDetail>[0];

  it("links to the saga page, in each language", async () => {
    const sagas = [{ slug: "attack-on-titan", title: "Ataque a los Titanes" }];

    const es = await render("es", <MediaDetail {...withSagas(sagas)} />);
    const en = await render(
      "en",
      <MediaDetail
        {...withSagas([{ slug: "attack-on-titan", title: "Attack on Titan" }])}
      />,
    );

    expect(es).toMatch(
      /Parte de la saga <a [^>]*href="\/es\/sagas\/attack-on-titan"[^>]*>Ataque a los Titanes<\/a>/,
    );
    expect(en).toMatch(
      /Part of the <a [^>]*href="\/sagas\/attack-on-titan"[^>]*>Attack on Titan<\/a> saga/,
    );
  });

  it("shows nothing for a title that is in no saga", async () => {
    const html = await render("es", <MediaDetail {...withSagas([])} />);

    expect(html).not.toContain("Parte de la saga");
  });
});

describe("the link to the saga above the other formats (SAG-94)", () => {
  const related = [
    {
      format: "movie",
      items: [{ qid: "Q2", label: "La película", href: null }],
    },
  ];
  const withBoth = (sagas: unknown[], list: unknown[] = related) =>
    props(null, null, { sagas, related: list }) as Parameters<
      typeof MediaDetail
    >[0];

  it("sends a title that is part of a saga to the whole saga, from the list of other formats", async () => {
    const html = await render(
      "es",
      <MediaDetail
        {...withBoth([{ slug: "star-wars", title: "Star Wars" }])}
      />,
    );

    expect(html).toMatch(
      /<a [^>]*href="\/es\/sagas\/star-wars"[^>]*>Ver toda la saga Star Wars<\/a>/,
    );
    // It comes before the list, so it is the first thing under the heading.
    expect(html.indexOf("Ver toda la saga")).toBeGreaterThan(
      html.indexOf("Otros formatos de esta historia"),
    );
    expect(html.indexOf("Ver toda la saga")).toBeLessThan(
      html.indexOf("La película"),
    );
  });

  it("says it in English too", async () => {
    const html = await render(
      "en",
      <MediaDetail
        {...withBoth([{ slug: "star-wars", title: "Star Wars" }])}
      />,
    );

    expect(html).toContain("See the whole Star Wars saga");
  });

  it("has no such link for a title that is in no saga, or when there is no list", async () => {
    const none = await render("es", <MediaDetail {...withBoth([])} />);
    const noList = await render(
      "es",
      <MediaDetail
        {...withBoth([{ slug: "star-wars", title: "Star Wars" }], [])}
      />,
    );

    expect(none).not.toContain("Ver toda la saga");
    expect(noList).not.toContain("Ver toda la saga Star Wars");
  });
});

describe("the next episode line (SAG-90)", () => {
  const withNext = (nextEpisode: unknown) =>
    props(null, null, { nextEpisode, type: "series" }) as Parameters<
      typeof MediaDetail
    >[0];

  it("says the season, the episode and the day, and credits TVmaze with a link", async () => {
    const html = await render(
      "es",
      <MediaDetail
        {...withNext({
          airDate: "2026-11-14",
          season: 2,
          number: 5,
          name: null,
        })}
      />,
    );

    expect(html).toContain("Próximo episodio: temporada 2, episodio 5");
    expect(html).toContain("14 de noviembre de 2026");
    expect(html).toMatch(
      /Fecha de <a [^>]*href="https:\/\/www.tvmaze.com\/"[^>]*>TVmaze<\/a>/,
    );
  });

  it("names the episode when TVmaze does", async () => {
    const html = await render(
      "es",
      <MediaDetail
        {...withNext({
          airDate: "2026-11-14",
          season: 2,
          number: 5,
          name: "El quinto",
        })}
      />,
    );

    expect(html).toContain("«El quinto» (temporada 2, episodio 5)");
  });

  it("says only the day when TVmaze gives no season or number", async () => {
    const html = await render(
      "es",
      <MediaDetail
        {...withNext({
          airDate: "2026-11-14",
          season: null,
          number: null,
          name: "Especial",
        })}
      />,
    );

    expect(html).toContain("Próximo episodio: 14 de noviembre de 2026");
    expect(html).not.toContain("temporada");
  });

  it("says it in English", async () => {
    const html = await render(
      "en",
      <MediaDetail
        {...withNext({
          airDate: "2026-11-14",
          season: 2,
          number: 5,
          name: null,
        })}
      />,
    );

    expect(html).toContain("Next episode: season 2, episode 5");
    expect(html).toContain("November 14, 2026");
    expect(html).toMatch(
      /Date from <a [^>]*href="https:\/\/www.tvmaze.com\/"[^>]*>TVmaze<\/a>/,
    );
  });

  it("shows nothing, and no credit, when there is no next episode", async () => {
    const html = await render("es", <MediaDetail {...withNext(null)} />);

    expect(html).not.toContain("Próximo episodio");
    expect(html).not.toContain("tvmaze.com");
  });
});

describe("the volumes of a manga (SAG-68)", () => {
  const manga = (volumes: unknown) =>
    props(null, null, { type: "manga", title: "Monster", volumes });

  it("lists the volumes from 1 to the count, folded, with the source of the number", async () => {
    const es = await render(
      "es",
      <MediaDetail {...manga({ count: 18, source: "mangaupdates" })} />,
    );
    const en = await render(
      "en",
      <MediaDetail {...manga({ count: 18, source: "mangaupdates" })} />,
    );

    expect(es).toContain(">Tomos</h2>");
    expect(es).toMatch(/<summary[^>]*>18 tomos<\/summary>/);
    expect(es).toContain("<li>Tomo 1</li>");
    expect(es).toContain("<li>Tomo 18</li>");
    expect(es).not.toContain("Tomo 19");
    expect(es).toMatch(
      /Tomos de la edición original, según <a href="https:\/\/www.mangaupdates.com\/"[^>]*>MangaUpdates<\/a>/,
    );
    expect(en).toMatch(/<summary[^>]*>18 volumes<\/summary>/);
    expect(en).toContain("<li>Volume 18</li>");
  });

  it("says one volume in the singular, and credits Wikidata when the number is its own", async () => {
    const html = await render(
      "es",
      <MediaDetail {...manga({ count: 1, source: "wikidata" })} />,
    );

    expect(html).toMatch(/<summary[^>]*>1 tomo<\/summary>/);
    expect(html).toMatch(
      /según <a href="https:\/\/www.wikidata.org\/"[^>]*>Wikidata<\/a>/,
    );
    expect(html).not.toContain("mangaupdates.com");
  });

  it("shows no section when no number is known", async () => {
    const html = await render("es", <MediaDetail {...manga(null)} />);

    expect(html).not.toContain(">Tomos</h2>");
    expect(html).not.toContain("Tomo 1");
  });
});
