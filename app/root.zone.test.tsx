import { createInstance } from "i18next";
import { renderToString } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ useRouteLoaderData: vi.fn() }));

// The document of the framework needs a built app around it, so its parts are left out.
vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  useRouteLoaderData: mocks.useRouteLoaderData,
  Links: () => null,
  Meta: () => null,
  Scripts: () => null,
  ScrollRestoration: () => null,
}));
vi.mock("~/components/Navbar", () => ({ Navbar: () => null }));
vi.mock("~/components/Footer", () => ({ Footer: () => null }));
vi.mock("~/middleware/clerk", () => ({ authMiddleware: vi.fn() }));
vi.mock("~/middleware/i18next", () => ({
  i18nextMiddleware: vi.fn(),
  getLocale: () => "es",
}));
vi.mock("~server/auth/signed-in", () => ({}));
vi.mock("~server/auth/header-facts", () => ({}));
vi.mock("~server/runtime-env", () => ({}));

import { useFormatters } from "~/lib/format";
import { resources } from "~/locales";
import { Layout } from "./root";

function Moment() {
  const { formatMoment } = useFormatters();
  return <p>{formatMoment(Date.parse("2026-11-03T12:00:00Z"))}</p>;
}

async function render(): Promise<string> {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({ resources, lng: "es" });
  return renderToString(
    <I18nextProvider i18n={i18n}>
      <Layout>
        <Moment />
      </Layout>
    </I18nextProvider>,
  );
}

describe("the layout of every page (SAG-281)", () => {
  it("gives the pages the zone the loader of the root decided", async () => {
    mocks.useRouteLoaderData.mockReturnValue({ timeZone: "Asia/Tokyo" });

    expect(await render()).toContain("<p>3 nov 2026, 21:00</p>");
  });

  it("uses the fallback when that loader gave nothing, as on an error page", async () => {
    mocks.useRouteLoaderData.mockReturnValue(undefined);

    expect(await render()).toContain("<p>3 nov 2026, 6:00</p>");
  });
});
