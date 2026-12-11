import { useEffect } from "react";
import { useLocation, useParams } from "react-router";

import { askedNotToBeMeasured, pageOf } from "~/lib/tracker";

/**
 * The reports of the errors of a page (SAG-260, ADR-087). It draws nothing and keeps nothing in the
 * browser. It is rendered only when the deployment has Sentry. What it sends is decided in
 * `~/lib/error-report`, loaded after the page has hydrated from a chunk of its own, so the first load
 * of a page does not carry it; an error thrown before that is not reported.
 */
let reporter: Promise<typeof import("~/lib/error-report")> | undefined;
/** Whether a page of this document rendered `ErrorReporting`: only then does anything load. */
let wanted = false;

function loadReporter() {
  reporter ??= import("~/lib/error-report");
  return reporter;
}

/**
 * For `onError` of the router (`app/entry.client.tsx`): an error of a loader, an action or a render
 * on the browser. It is sent only once `ErrorReporting` started the reports.
 */
export function reportRouterError(
  error: unknown,
  info: {
    location: { pathname: string };
    params: Readonly<Record<string, string | undefined>>;
  },
) {
  if (!wanted) return;
  const path = pageOf(info.location.pathname, info.params);
  loadReporter()
    .then((module) => module.reportRouterError(error, path))
    .catch(() => undefined);
}

export function ErrorReporting() {
  const location = useLocation();
  const params = useParams();

  useEffect(() => {
    wanted = true;
    const page = pageOf(location.pathname, params) ?? "/";
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
    const optedOut = askedNotToBeMeasured({
      doNotTrack: nav.doNotTrack,
      globalPrivacyControl: nav.globalPrivacyControl,
    });
    loadReporter()
      .then((module) => module.startReports(page, optedOut))
      .catch(() => undefined);
  }, [location.pathname, params]);

  return null;
}
