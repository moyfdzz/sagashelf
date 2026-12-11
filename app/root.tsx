import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  data,
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  type ShouldRevalidateFunctionArgs,
  useRouteLoaderData,
} from "react-router";

import type { Route } from "./+types/root";
import "./app.css";
import { Analytics } from "~/components/Analytics";
import { ErrorPage } from "~/components/ErrorPage";
import { ErrorReporting } from "~/components/ErrorReporting";
import { Footer } from "~/components/Footer";
import { SkipLink } from "~/components/SkipLink";
import { Navbar } from "~/components/Navbar";
import { authMiddleware } from "~/middleware/clerk";
import { startFocusAfterSubmit } from "~/lib/focus-after-submit";
import { fallbackTimeZone, ViewerTimeZone } from "~/lib/format";
import { noindexMeta } from "~/lib/meta";
import { localeOfPath } from "~/lib/site-paths";
import { contentId } from "~/lib/skip";
import { useLanguageOf } from "~/locales/load";
import { readTheme } from "~/lib/theme";
import { getLocale, i18nextMiddleware } from "~/middleware/i18next";
import { zoneOrFallback } from "~server/account/time-zone";
import { getHeaderState } from "~server/auth/header-facts";
import { isSignedIn } from "~server/auth/signed-in";
import {
  getAnalyticsEnabled,
  getErrorReportsEnabled,
} from "~server/runtime-env";

export const middleware = [i18nextMiddleware, authMiddleware];

// The logo, from public/ (built by scripts/build-icons.mjs). The SVG is for current browsers,
// the .ico for the rest, and the apple-touch-icon for a page saved to an iPhone's home screen.
export const links: Route.LinksFunction = () => [
  { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
  { rel: "icon", href: "/favicon.svg", type: "image/svg+xml", sizes: "any" },
  { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
];

/**
 * A page that answered an error (a 404 of any route, a 429, a 500) is drawn by the boundary of this
 * route, and then this is the only `meta` that runs: the router files the error under the route
 * that draws it, not the one that threw it (SAG-236). Search engines leave such a page out. On any
 * other page a route's own `meta` replaces this one, and a route without one gets nothing from it.
 */
export function meta({ error }: Route.MetaArgs) {
  return error ? [noindexMeta] : [];
}

/**
 * The language of the page lives in this loader. A public page takes it from its address and every
 * other page from the person (SAG-311), so a move inside the site between the two kinds, or between
 * `/es` and the bare address, may change it: ask again then, or the page keeps the old language
 * while its own data comes in the new one. The router would not, since the root has no params.
 */
export function shouldRevalidate({
  currentUrl,
  nextUrl,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  if (localeOfPath(currentUrl.pathname) !== localeOfPath(nextUrl.pathname)) {
    return true;
  }
  return defaultShouldRevalidate;
}

export async function loader(args: Route.LoaderArgs) {
  const { context, request } = args;
  const signedIn = await isSignedIn(args);
  // One read for what the pages need to know about the person, and none for a visitor.
  const header = signedIn ? await getHeaderState(args) : null;
  return data({
    locale: getLocale(context),
    // The mode the person chose with the switch. With none, the page follows the system.
    theme: readTheme(request.headers.get("Cookie")),
    // A yes or no for the header. The little else it shows about the person (the role as a yes or no,
    // the username for the link "Perfil" and a count) comes from one read, below.
    signedIn,
    // Also a yes or no: the link to the administration is for an administrator (SAG-95). It is read
    // only for a person with a session, and the pages of the administration check the role again.
    isAdmin: header?.isAdmin ?? false,
    // The username, for the link "Perfil" of the account menu (SAG-114).
    username: header?.username ?? null,
    // The picture of the person, in place of the word "Cuenta" in the header (SAG-109).
    avatarUrl: header?.avatarUrl ?? null,
    // How many notifications are unread, for the link in the header (SAG-102). 99 is the most shown.
    unread: header?.unread ?? 0,
    // The zone every page shows times in (SAG-281, ADR-068): decided here, so the server and the
    // browser write the same text.
    timeZone: zoneOrFallback(header?.timeZone),
    // Whether the pages load the tracker of the analytics (SAG-24, ADR-050): only where the
    // deployment switched it on, and never for an administrator, so the owner's visits are not counted.
    analytics: getAnalyticsEnabled() && !header?.isAdmin,
    // Whether the pages report their errors to the Worker, which sends them on to Sentry (SAG-260,
    // ADR-087): only where the deployment has Sentry.
    errorReports: getErrorReportsEnabled(),
  });
}

export function Layout({ children }: { children: React.ReactNode }) {
  const { i18n } = useTranslation();
  const rootData = useRouteLoaderData<typeof loader>("root");
  const theme = rootData?.theme ?? null;
  const signedIn = rootData?.signedIn ?? false;
  const isAdmin = rootData?.isAdmin ?? false;
  const unread = rootData?.unread ?? 0;
  const username = rootData?.username ?? null;
  const avatarUrl = rootData?.avatarUrl ?? null;
  const analytics = rootData?.analytics ?? false;
  const errorReports = rootData?.errorReports ?? false;
  const timeZone = rootData?.timeZone ?? fallbackTimeZone;

  return (
    <html
      lang={i18n.language}
      dir={i18n.dir(i18n.language)}
      data-theme={theme ?? undefined}
    >
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      {/* The middle takes what is left of the screen, so on a short page the footer stays at the bottom. */}
      <body className="flex min-h-dvh flex-col">
        <SkipLink />
        <Navbar
          savedTheme={theme}
          signedIn={signedIn}
          isAdmin={isAdmin}
          username={username}
          avatarUrl={avatarUrl}
          unread={unread}
        />
        {/* The target of the skip link: it takes the focus by script or by the link, never by Tab,
            and it is not a control, so it shows no ring. */}
        <div id={contentId} tabIndex={-1} className="grow focus:outline-none">
          <ViewerTimeZone value={timeZone}>{children}</ViewerTimeZone>
        </div>
        <Footer />
        {analytics && <Analytics />}
        {errorReports && <ErrorReporting />}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App({ loaderData: { locale } }: Route.ComponentProps) {
  // Keeps the browser in sync if a navigation changes the language.
  useLanguageOf(locale);
  // Once for the whole document (SAG-221).
  useEffect(() => {
    startFocusAfterSubmit();
  }, []);

  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const { t } = useTranslation();

  if (isRouteErrorResponse(error) && error.status === 404) {
    return (
      <ErrorPage
        status={404}
        title={t("errors.notFound.title")}
        message={t("errors.notFound.message")}
      />
    );
  }

  if (isRouteErrorResponse(error) && error.status === 429) {
    return (
      <ErrorPage
        status={429}
        title={t("errors.tooMany.title")}
        message={t("errors.tooMany.message")}
      />
    );
  }

  return (
    <ErrorPage
      status={isRouteErrorResponse(error) ? error.status : 500}
      title={t("errors.unexpected.title")}
      message={
        import.meta.env.DEV && error instanceof Error
          ? error.message
          : t("errors.unexpected.message")
      }
    />
  );
}
