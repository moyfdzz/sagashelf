import { isEnabled } from "@sentry/cloudflare";

import type { Route } from "./+types/api.errors";
import { isRobot, optedOut } from "~server/analytics/event";
import {
  errorReportSchema,
  maxErrorReportBytes,
  reportBrowserError,
} from "~server/errors/report";
import { drainBody, readBodyWithin } from "~server/http/body";
import { privateHeaders } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";
import { rateLimit } from "~server/rate-limit";
import { getCollectLimiter } from "~server/runtime-env";

const empty = (status: number) =>
  new Response(null, { status, headers: privateHeaders });

/**
 * Where a page reports an error of its own scripts (SAG-260, ADR-087), sent on to Sentry. The page
 * sends it with `sendBeacon`, which ignores the answer, so every answer is empty. The checks come
 * first and in the order of the collector of the analytics: the size and the `Origin`, the rate limit
 * (its own count in the collector's limiter), the size of what really arrived, and then a deployment
 * without Sentry, a visitor who asked not to be tracked or a robot, answered as if it had been sent.
 */
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") {
    await drainBody(request);
    return new Response(null, {
      status: 405,
      headers: { ...privateHeaders, Allow: "POST" },
    });
  }

  // A page on another site must not be able to fill the errors of this one.
  const unsafe = checkWrite(request, maxErrorReportBytes);
  if (unsafe) {
    await drainBody(request);
    return empty(unsafe === "too_large" ? 413 : 403);
  }

  const limited = await rateLimit(getCollectLimiter(), request, "errors");
  if (limited) {
    await drainBody(request);
    return limited;
  }

  // A body bigger than the limit, even one with no `Content-Length`, is the same empty 413.
  const bytes = await readBodyWithin(request, maxErrorReportBytes);
  if (!bytes) return empty(413);
  if (!isEnabled() || optedOut(request.headers) || isRobot(request.headers)) {
    return empty(204);
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return empty(400);
  }
  const report = errorReportSchema.safeParse(body);
  if (!report.success) return empty(400);

  reportBrowserError(report.data);
  return empty(204);
}

// Opening this URL directly sends nothing.
export function loader() {
  return new Response(null, {
    status: 405,
    headers: { ...privateHeaders, Allow: "POST" },
  });
}
