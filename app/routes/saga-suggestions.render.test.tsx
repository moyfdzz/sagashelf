import { createInstance } from "i18next";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import AdminSagaSuggestions from "./admin.moderation.sagas";
import SuggestWork from "./sagas.$slug.suggest";
import { resources } from "~/locales";

// SAG-93. The loaders and the actions are tested in their own files; here only the pages are drawn.
vi.mock("@clerk/react-router/server", () => ({}));
vi.mock("~server/runtime-env", () => ({}));
vi.mock("~server/auth/require", () => ({}));
vi.mock("~server/auth/admin-write", () => ({}));
vi.mock("~server/rate-limit", () => ({}));
vi.mock("~server/db/saga-suggestions", () => ({}));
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
const longWord = `Unaobraconunnombremuylargoquenosecorta${"x".repeat(80)}`;

const pageProps = (extra: Record<string, unknown> = {}, actionData?: unknown) =>
  ({
    loaderData: {
      pageTitle: "x",
      name: "Duna",
      back: "/es/sagas/dune",
      notice: null,
      ...extra,
    },
    actionData,
  }) as unknown as Parameters<typeof SuggestWork>[0];

const queueProps = (extra: Record<string, unknown> = {}) =>
  ({
    loaderData: {
      title: "x",
      publishableKey: "pk_test_x",
      notice: null,
      error: null,
      page: 1,
      hasMore: false,
      suggestions: [
        {
          id,
          saga: "Duna",
          sagaHref: "/es/sagas/dune",
          editHref: "/admin/sagas/saga-id",
          work: longWord,
          searchHref: "https://www.wikidata.org/w/index.php?search=Dune",
          qid: "Q190192",
          note: "Primera línea\nsegunda",
          username: "ana_reads",
          createdAt: Date.UTC(2026, 11, 6, 16),
        },
      ],
      ...extra,
    },
  }) as unknown as Parameters<typeof AdminSagaSuggestions>[0];

describe("the page to suggest a work (SAG-93)", () => {
  it("names the saga, offers the way back and both fields, the note with its counter", async () => {
    const html = await render(<SuggestWork {...pageProps()} />);

    expect(html).toContain("Sugerir una obra para Duna");
    expect(html).toContain('href="/es/sagas/dune"');
    expect(html).toMatch(/<input id="work"[^>]*required=""[^>]*name="work"/);
    // A limit in characters, never a native one (SAG-320).
    expect(html).not.toContain("maxLength");
    expect(html).not.toContain("maxlength");
    expect(html).toContain('name="note"');
    // The counter exists only with JavaScript; without it the hint says the limit.
    expect(html).toContain("Hasta 500 caracteres.");
    expect(html).toContain("No te avisamos de la decisión.");
  });

  it("shows a sent suggestion as a toast, and a refusal as plain text", async () => {
    const sent = await render(
      <SuggestWork {...pageProps({ notice: "sent" })} />,
    );
    const limit = await render(
      <SuggestWork {...pageProps({ notice: "limit" })} />,
      "en",
    );

    expect(sent).toMatch(/bg-success-bg[^]*Enviamos tu sugerencia/);
    expect(limit).not.toContain("bg-success-bg");
    expect(limit).toContain(
      '<p class="mt-4 font-semibold">You have many suggestions being reviewed.',
    );
  });

  it("gives back what was typed when a field is refused, and marks the field", async () => {
    const note = "n".repeat(501);
    const html = await render(
      <SuggestWork
        {...pageProps(
          {},
          { error: "note_too_long", values: { work: "Dune", note } },
        )}
      />,
    );

    expect(html).toContain('value="Dune"');
    expect(html).toContain(note);
    expect(html).toMatch(/<textarea [^>]*aria-invalid="true"/);
    expect(html).toContain("La nota puede tener hasta 500 caracteres.");
  });
});

describe("the queue of suggested works (SAG-93)", () => {
  it("shows each work with its saga, author, note and the item to accept, pre-filled", async () => {
    const html = await render(<AdminSagaSuggestions {...queueProps()} />);

    expect(html).toContain(longWord);
    expect(html).toMatch(/<a href="\/es\/sagas\/dune"[^>]*>Duna<\/a>/);
    expect(html).toContain("La sugirió ana_reads");
    expect(html).toContain("Primera línea\nsegunda");
    expect(html).toContain(
      'href="https://www.wikidata.org/w/index.php?search=Dune"',
    );
    expect(html).toContain('href="/admin/sagas/saga-id"');
    expect(html).toContain(`id="qid-${id}"`);
    expect(html).toContain('value="Q190192"');
    expect(html).toContain('value="accept"');
    expect(html).toContain('value="reject"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("Obras sugeridas");
  });

  it("says when nothing waits, and shows an error and a notice", async () => {
    const empty = await render(
      <AdminSagaSuggestions
        {...queueProps({ suggestions: [], error: "invalid_qid" })}
      />,
      "en",
    );
    const accepted = await render(
      <AdminSagaSuggestions {...queueProps({ notice: "already_there" })} />,
    );

    expect(empty).toContain("No works are waiting for review.");
    expect(empty).toMatch(/role="alert"[^>]*>To accept, write a Wikidata item/);
    expect(accepted).toContain("La saga ya tenía esa obra.");
  });
});
