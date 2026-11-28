import { createInstance } from "i18next";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import FavoriteOrder from "./library.favorites.order";
import { PinButton } from "~/components/library-entry/PinButton";
import { resources } from "~/locales";

// The page that orders the pinned favorites, and the button that pins one (SAG-275).
vi.mock("@clerk/backend", () => ({}));
vi.mock("@clerk/react-router/server", () => ({}));
vi.mock("~server/runtime-env", () => ({}));
vi.mock("~server/auth/require", () => ({}));
vi.mock("~server/rate-limit", () => ({}));
vi.mock("~server/db/favorite-places", () => ({}));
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

const first = "0199a3c2-7d4e-7b1a-8c3f-aaaaaaaaaaa1";
const second = "0199a3c2-7d4e-7b1a-8c3f-aaaaaaaaaaa2";

const item = (
  mediaId: string,
  title: string,
  type: string | null = "movie",
) => ({
  mediaId,
  title,
  type,
  year: type ? 2021 : null,
  href: `/library/${mediaId}`,
});

const page = (extra: Record<string, unknown> = {}) =>
  ({
    loaderData: {
      title: "Favoritos fijados en tu perfil",
      publishableKey: "pk_test_x",
      notice: null,
      limit: 12,
      pinned: [item(first, "Dune"), item(second, "Arrival")],
      ...extra,
    },
    actionData: undefined,
    params: {},
    matches: [],
  }) as unknown as Parameters<typeof FavoriteOrder>[0];

describe("the page that orders the pinned favorites", () => {
  it("lists them in order, each named in its buttons, with no up for the first and no down for the last", async () => {
    const html = await render(<FavoriteOrder {...page()} />);

    expect(html.indexOf("Dune")).toBeLessThan(html.indexOf("Arrival"));
    expect(html).toContain('aria-label="Subir Dune"');
    expect(html).toContain('aria-label="Bajar Arrival"');
    expect(html).toContain('aria-label="Quitar Arrival de tu perfil"');
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    const up = buttons.filter((tag) => tag.includes("Subir"));
    const down = buttons.filter((tag) => tag.includes("Bajar"));
    expect(up[0]).toContain('disabled=""');
    expect(up[1]).not.toContain('disabled=""');
    expect(down[0]).not.toContain('disabled=""');
    expect(down[1]).toContain('disabled=""');
    // Each title leads to its entry, a page of the session: a plain anchor (ADR-018).
    expect(html).toContain(`href="/library/${first}"`);
    expect(html).not.toMatch(/<a [^>]*data-discover/);
  });

  it("says how to pin one while there are none", async () => {
    const html = await render(<FavoriteOrder {...page({ pinned: [] })} />);

    expect(html).toContain("Aún no fijas ningún favorito");
    expect(html).not.toContain("<ol");
  });

  it("says what the last form did", async () => {
    const html = await render(
      <FavoriteOrder {...page({ notice: "unpinned" })} />,
      "en",
    );

    expect(html).toContain("No longer pinned to your profile.");
  });

  it("draws a title of the person's own with no kind, and a very long one", async () => {
    const html = await render(
      <FavoriteOrder
        {...page({
          pinned: [
            item(first, "Mi lista propia", null),
            item(second, "Supercalifragilisticoexpialidoso".repeat(6)),
          ],
        })}
      />,
    );

    expect(html).toContain("Mi lista propia");
    expect(html).toContain("Supercalifragilisticoexpialidoso");
  });
});

describe("a pinned adult title while the person has them off", () => {
  it("keeps its row and its buttons, with no name, link or kind of the title", async () => {
    const html = await render(
      <FavoriteOrder
        {...page({
          pinned: [
            item(first, "Dune"),
            {
              mediaId: second,
              title: null,
              type: null,
              year: null,
              href: null,
            },
          ],
        })}
      />,
    );

    expect(html).toContain("Título para adultos oculto");
    expect(html).toContain('aria-label="Subir Título para adultos oculto"');
    expect(html).not.toContain(`href="/library/${second}"`);
    expect(html).toContain(`name="mediaId" value="${second}"`);
  });
});

describe("the button that pins a favorite", () => {
  it.each([
    [false, "on", "Fijar en mi perfil"],
    [true, "off", "Quitar de mi perfil"],
  ])(
    "says what pressing it does (pinned: %s)",
    async (pinned, value, words) => {
      const html = await render(<PinButton pinned={pinned} saving={false} />);

      expect(html).toContain('name="intent" value="pin"');
      expect(html).toContain(`name="pin" value="${value}"`);
      expect(html).toContain(words);
      expect(html).toContain('href="/library/favorites/order"');
    },
  );
});
