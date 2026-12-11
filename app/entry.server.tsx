import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import type { EntryContext, RouterContextProvider } from "react-router";
import { ServerRouter } from "react-router";

import { pageOf } from "~/lib/tracker";
import { getInstance } from "~/middleware/i18next";
import { reportServerError } from "~server/errors/report";
import { logUnhandled } from "~server/http/error-log";
import { getClerkKeys, getPictureStore } from "~server/runtime-env";
import {
  buildContentSecurityPolicy,
  clerkFrontendApiHost,
  generateNonce,
  isAuthPage,
  isSessionPage,
} from "~server/security-headers";

export const streamTimeout = 5_000;

/**
 * Every error that a loader, an action or the rendering did not handle comes here, in place of
 * React Router's own handler, which prints the error whole. A failed database statement carries
 * the values it was sent in its message, so only the name, the status, the path and a few lines of
 * the stack are written (SAG-134). The development server also gets the message: its data is fake.
 * The same error goes to Sentry where the deployment has it, by the page its path is, never the path
 * itself (SAG-260, ADR-087).
 */
export function handleError(
  error: unknown,
  {
    request,
    params = {},
  }: {
    request: Request;
    params?: Readonly<Record<string, string | undefined>>;
  },
): void {
  logUnhandled(error, request, { verbose: import.meta.env.DEV });
  let page: string | null = null;
  try {
    page = pageOf(new URL(request.url).pathname, params);
  } catch {
    // A request with no usable address is reported without a page.
  }
  reportServerError(error, request, page);
}

export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  loadContext: RouterContextProvider,
) {
  // The language depends on the cookie and on Accept-Language, so shared
  // caches must keep one copy per value.
  responseHeaders.append("Vary", "Cookie, Accept-Language");
  // The header shows whether a session exists, so no page is the same for everyone. A page that
  // sets its own rule (the ones with a person's data) keeps it.
  if (!responseHeaders.has("Cache-Control")) {
    responseHeaders.set("Cache-Control", "private");
  }

  // A new nonce per page. Scripts without it are blocked by the CSP. The dev
  // server skips the policy because hot reload needs scripts it cannot sign.
  const nonce = generateNonce();
  if (import.meta.env.PROD) {
    // Only the sign-in and sign-up pages get the wider policy Clerk's components need, and
    // only the settings pages the narrow one that lets Clerk's script renew the session.
    const { pathname } = new URL(request.url);
    const clerkUse = isAuthPage(pathname)
      ? "auth"
      : isSessionPage(pathname)
        ? "session"
        : null;
    const keys = clerkUse ? getClerkKeys() : null;
    const frontendApi = keys && clerkFrontendApiHost(keys.publishableKey);
    responseHeaders.set(
      "Content-Security-Policy",
      buildContentSecurityPolicy(
        nonce,
        frontendApi || undefined,
        clerkUse ?? undefined,
        getPictureStore()?.origin,
      ),
    );
  }

  // https://httpwg.org/specs/rfc9110.html#HEAD
  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, {
      status: responseStatusCode,
      headers: responseHeaders,
    });
  }

  let shellRendered = false;
  const userAgent = request.headers.get("user-agent");

  const body = await renderToReadableStream(
    // The server renders with the same i18next instance the middleware created.
    <I18nextProvider i18n={getInstance(loadContext)}>
      <ServerRouter context={routerContext} url={request.url} nonce={nonce} />
    </I18nextProvider>,
    {
      nonce,
      signal: AbortSignal.timeout(streamTimeout + 1000),
      onError(error: unknown) {
        responseStatusCode = 500;
        // Log streaming rendering errors from inside the shell. Don't log
        // errors encountered during initial shell rendering since they'll
        // reject and get logged in handleDocumentRequest.
        if (shellRendered) {
          handleError(error, { request });
        }
      },
    },
  );
  shellRendered = true;

  // Ensure requests from bots and SPA Mode renders wait for all content to load before responding
  // https://react.dev/reference/react-dom/server/renderToPipeableStream#waiting-for-all-content-to-load-for-crawlers-and-static-generation
  if ((userAgent && isbot(userAgent)) || routerContext.isSpaMode) {
    await body.allReady;
  }

  responseHeaders.set("Content-Type", "text/html");
  return new Response(body, {
    headers: responseHeaders,
    status: responseStatusCode,
  });
}
