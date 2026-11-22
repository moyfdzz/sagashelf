import { createInstance } from "i18next";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";

import SettingsImportReviews from "./settings.import-reviews";
import { resources } from "~/locales";

// The loader and the action are tested in their own file; here only the page is drawn.
vi.mock("~server/runtime-env", () => ({}));
vi.mock("~server/auth/require", () => ({}));
vi.mock("~server/db/review-import", () => ({}));
vi.mock("~server/reviews/import", () => ({}));
vi.mock("@clerk/react-router/server", () => ({}));
vi.mock("~/components/ClerkSession", () => ({
  ClerkSession: ({ children }: { children: ReactNode }) => children,
}));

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

const props = (actionData?: unknown, waitHours: number | null = null) =>
  ({
    loaderData: {
      title: "Importar tus reseñas",
      publishableKey: "publishable-key-for-tests",
      waitHours,
    },
    actionData,
  }) as unknown as Parameters<typeof SettingsImportReviews>[0];

const preview = (fields: Record<string, unknown> = {}) => ({
  ok: true,
  step: "preview",
  payload: '{"schemaVersion":1,"reviews":[]}',
  waitHours: null,
  preview: {
    add: 2,
    skipped: [
      { title: "Matrix", reason: "exists" },
      { title: "", reason: "not_started" },
    ],
    shared: { public: 1, friends: 1 },
    nextAt: null,
  },
  ...fields,
});

describe("the page to import reviews", () => {
  it("asks for a file and says the rules, in both languages", async () => {
    const es = await render("es", <SettingsImportReviews {...props()} />);
    const en = await render("en", <SettingsImportReviews {...props()} />);

    expect(es).toContain("Importar tus reseñas");
    expect(es).toContain("hasta 200 reseñas por archivo");
    expect(es).toContain('type="file"');
    expect(es).toContain('name="intent" value="preview"');
    expect(es).toContain('href="/settings/profile#data"');
    expect(en).toContain("Import your reviews");
    expect(en).toContain("up to 200 reviews per file");
  });

  it("shows what would happen and asks to confirm, with the file kept for the next step", async () => {
    const html = await render(
      "es",
      <SettingsImportReviews {...props(preview())} />,
    );

    expect(html).toContain("Se añadirán 2 reseñas.");
    expect(html).toContain("1 de las reseñas nuevas es pública en el archivo");
    expect(html).toContain("1 de las reseñas nuevas es para amigos");
    expect(html).toContain("No se importaron 2 reseñas");
    expect(html).toContain("Matrix: ya tienes una reseña de ese título");
    expect(html).toContain(
      "Sin título: el título no está en tu biblioteca o sigue en Planeado",
    );
    expect(html).toContain('name="intent" value="confirm"');
    // Both forms send the file as multipart: URL-encoded, the text sent again could pass the limit.
    expect(html.match(/enctype="multipart\/form-data"/gi)).toHaveLength(2);
    expect(html).toContain('name="keepVisibility"');
    expect(html).toContain(
      'name="payload" value="{&quot;schemaVersion&quot;:1,&quot;reviews&quot;:[]}"',
    );
  });

  it("offers no import when the day is taken or nothing would go in", async () => {
    const waiting = await render(
      "es",
      <SettingsImportReviews {...props(preview({ waitHours: 3 }))} />,
    );
    expect(waiting).toContain("Podrás volver a importar en 3 horas.");
    expect(waiting).not.toContain('value="confirm"');

    const empty = await render(
      "en",
      <SettingsImportReviews
        {...props(
          preview({
            preview: {
              add: 0,
              skipped: [],
              shared: { public: 0, friends: 0 },
              nextAt: null,
            },
          }),
        )}
      />,
    );
    expect(empty).toContain("0 reviews will be added.");
    expect(empty).not.toContain('value="confirm"');
  });

  it("says when the next import may run, before any file is sent", async () => {
    const html = await render(
      "en",
      <SettingsImportReviews {...props(undefined, 1)} />,
    );
    expect(html).toContain("You can import again in 1 hour.");
  });

  it("says what was imported and what was left out", async () => {
    const html = await render(
      "es",
      <SettingsImportReviews
        {...props({
          ok: true,
          step: "done",
          result: {
            status: "imported",
            imported: 1,
            skipped: [{ title: "Dune", reason: "duplicate_text" }],
          },
        })}
      />,
    );
    expect(html).toContain('role="status"');
    expect(html).toContain("Se añadió 1 reseña.");
    expect(html).toContain("Dune: el mismo texto ya está en otra reseña tuya");
    expect(html).not.toContain("Podrás volver a importar");
  });

  it("shows an error as an alert, with the hours of a refused second import", async () => {
    const html = await render(
      "es",
      <SettingsImportReviews
        {...props({ ok: false, error: "too_soon", waitHours: 4 })}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Ya importaste reseñas en las últimas 24 horas");
    const tooMany = await render(
      "en",
      <SettingsImportReviews
        {...props({ ok: false, error: "too_many", waitHours: null })}
      />,
    );
    expect(tooMany).toContain("The file has too many reviews (at most 200).");
  });
});
