import { createInstance } from "i18next";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import AdminCustomTitles from "./admin.moderation.titles";
import CustomTitles from "./library.custom";
import EditCustomTitle from "./library.custom.$mediaId";
import NewCustomTitle from "./library.custom.new";
import { PosterGrid } from "~/components/PosterGrid";
import { resources } from "~/locales";

// SAG-19. The loaders and the actions are tested in their own files; here only the pages are drawn.
vi.mock("@clerk/react-router/server", () => ({}));
vi.mock("~server/runtime-env", () => ({}));
vi.mock("~server/auth/require", () => ({}));
vi.mock("~server/auth/admin-write", () => ({}));
vi.mock("~server/rate-limit", () => ({}));
vi.mock("~server/db/custom-entries", () => ({}));
vi.mock("~server/db/custom-moderation", () => ({}));
vi.mock("~/components/ClerkSession", () => ({
  ClerkSession: ({ children }: { children: ReactNode }) => <>{children}</>,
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

const id = "0199a3c2-7d4e-7b1a-8c3f-1a2b3c4d5e6f";
const longTitle = `Unaobraconunnombremuylargoquenosecorta${"x".repeat(60)}`;
const limits = {
  kinds: ["anime", "movie", "series", "book", "manga"],
  maxEntries: 100,
  maxTitle: 200,
  minYear: 1000,
  maxYear: 2200,
  maxParts: 2000,
};

const listProps = (extra: Record<string, unknown> = {}) =>
  ({
    loaderData: {
      title: "Mis títulos propios",
      publishableKey: "pk_test_x",
      notice: null,
      entries: [
        {
          mediaId: id,
          title: "Mi fanzine",
          kind: "book",
          year: 2024,
          state: "pending",
          inLibrary: true,
        },
      ],
      made: 1,
      maxCustomEntries: 100,
      ...extra,
    },
  }) as unknown as Parameters<typeof CustomTitles>[0];

const newProps = (
  extra: Record<string, unknown> = {},
  actionData?: Record<string, unknown>,
) =>
  ({
    loaderData: {
      title: "Agregar un título",
      publishableKey: "pk_test_x",
      atLimit: false,
      limits,
      ...extra,
    },
    actionData,
  }) as unknown as Parameters<typeof NewCustomTitle>[0];

const editProps = (
  extra: Record<string, unknown> = {},
  actionData?: Record<string, unknown>,
) =>
  ({
    loaderData: {
      title: "Editar título",
      publishableKey: "pk_test_x",
      limits,
      confirming: false,
      entry: {
        mediaId: id,
        state: "approved",
        inLibrary: true,
        values: {
          title: "Mi serie",
          kind: "series",
          year: "",
          parts: "12",
          suggest: true,
        },
      },
      ...extra,
    },
    actionData,
  }) as unknown as Parameters<typeof EditCustomTitle>[0];

const queueProps = (extra: Record<string, unknown> = {}) =>
  ({
    loaderData: {
      title: "Títulos sugeridos",
      publishableKey: "pk_test_x",
      notice: null,
      error: null,
      page: 1,
      hasMore: false,
      titles: [
        {
          mediaId: id,
          title: "Mi fanzine",
          kind: "book",
          year: 2024,
          username: "ana",
          createdAt: Date.UTC(2026, 10, 20, 16),
          version: "2026-11-20 16:00:00.123456",
        },
      ],
      ...extra,
    },
  }) as unknown as Parameters<typeof AdminCustomTitles>[0];

describe("the page of the owner's custom titles", () => {
  it("lists each title with its kind, its state and its links", async () => {
    const html = await render(<CustomTitles {...listProps()} />);

    expect(html).toContain("Mi fanzine");
    expect(html).toContain("Libro");
    expect(html).toContain("En revisión");
    expect(html).toContain(`href="/library/custom/${id}"`);
    expect(html).toContain(`href="/library/${id}"`);
    expect(html).toContain('href="/library/custom/new"');
    expect(html).toContain("Llevas 1 de 100.");
  });

  it("offers no new title at the limit, and says when there are none", async () => {
    const full = await render(
      <CustomTitles {...listProps({ made: 100, entries: [] })} />,
    );
    const none = await render(
      <CustomTitles {...listProps({ made: 0, entries: [] })} />,
      "en",
    );

    expect(full).not.toContain('href="/library/custom/new"');
    expect(full).toContain("Llegaste al límite de 100 títulos propios");
    expect(none).toContain("You have not added any title of your own yet.");
  });

  it("draws a long title and a notice", async () => {
    const html = await render(
      <CustomTitles
        {...listProps({
          notice: "created",
          entries: [
            {
              mediaId: id,
              title: longTitle,
              kind: "anime",
              year: null,
              state: "rejected",
              inLibrary: false,
            },
          ],
        })}
      />,
    );

    expect(html).toContain(longTitle);
    expect(html).toContain("Rechazado");
    expect(html).not.toContain(`href="/library/${id}"`);
    // Taken out of the library: it can be put back.
    expect(html).toContain(`action="/library/custom/${id}"`);
    expect(html).toContain('name="intent" value="track"');
    expect(html).toContain("Agregar a mi biblioteca");
  });
});

describe("the form of a custom title", () => {
  it("has every field, private by default, and the hint of each", async () => {
    const html = await render(<NewCustomTitle {...newProps()} />);

    for (const name of ["title", "kind", "year", "parts", "suggest"]) {
      expect(html).toContain(`name="${name}"`);
    }
    expect(html).not.toMatch(/name="suggest"[^>]*checked/);
    expect(html).toContain("Hasta 200 caracteres.");
    // The browser counts an emoji as two, so the limit of the title is the server's (SAG-320).
    expect(/<input[^>]*id="custom-title"[^>]*>/.exec(html)?.[0]).not.toContain(
      "maxLength",
    );
    expect(html).toContain("Opcional, de 1000 a 2200.");
    expect(html).toContain('<option value="book" selected="">Libro</option>');
  });

  it("gives a refused form back with what was written and says why", async () => {
    const html = await render(
      <NewCustomTitle
        {...newProps(
          {},
          {
            error: "invalid_request",
            values: {
              title: "Mi manga",
              kind: "manga",
              year: "99",
              parts: "",
              suggest: true,
            },
          },
        )}
      />,
      "en",
    );

    expect(html).toContain('value="Mi manga"');
    expect(html).toContain('<option value="manga" selected="">Manga</option>');
    expect(html).toMatch(/name="suggest"[^>]*checked=""/);
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain("the year goes from 1000 to 2200");
  });

  it("draws no form at the limit", async () => {
    const html = await render(
      <NewCustomTitle {...newProps({ atLimit: true })} />,
    );

    expect(html).not.toContain('name="title"');
    expect(html).toContain("Llegaste al límite de 100 títulos propios");
  });

  it("edits the stored values, and asks before a delete when told to", async () => {
    const plain = await render(<EditCustomTitle {...editProps()} />);
    const asking = await render(
      <EditCustomTitle {...editProps({ confirming: true })} />,
    );

    expect(plain).toContain('value="Mi serie"');
    expect(plain).toContain(
      '<option value="series" selected="">Serie</option>',
    );
    expect(plain).toContain("Aprobado");
    expect(plain).toContain('value="save"');
    expect(plain).not.toContain('name="confirmed"');
    expect(asking).toContain("¿Borrar este título?");
    expect(asking).toContain('name="confirmed" value="yes"');
  });
});

describe("the queue of suggested titles", () => {
  it("shows each title, who added it, and the two decisions with the version read", async () => {
    const html = await render(<AdminCustomTitles {...queueProps()} />);

    expect(html).toContain("Mi fanzine");
    expect(html).toContain("Lo agregó ana");
    expect(html).toContain('value="approve"');
    expect(html).toContain('value="reject"');
    expect(html).toContain('value="2026-11-20 16:00:00.123456"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('href="/admin/moderation/titles"');
  });

  it("says when it is empty, and why a decision was not made", async () => {
    const html = await render(
      <AdminCustomTitles {...queueProps({ titles: [], error: "changed" })} />,
      "en",
    );

    expect(html).toContain("No titles are waiting for review.");
    expect(html).toContain(
      "That title changed or someone already reviewed it.",
    );
  });
});

describe("a title with no page in a grid of posters (SAG-237)", () => {
  it("is text, not a link", async () => {
    const html = await render(
      <PosterGrid
        entries={[
          { href: null, title: "Mi fanzine", score: null, poster: null },
          {
            href: "/media/movie/dune-1",
            title: "Dune",
            score: 8,
            poster: null,
          },
        ]}
      />,
    );

    expect(html).toContain("Mi fanzine");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('href="/media/movie/dune-1"');
  });
});
