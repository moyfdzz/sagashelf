import { getClient, withSentry } from "@sentry/cloudflare";
import { createRequestHandler } from "react-router";

import { reportServerError } from "~server/errors/report";
import { sentryOptions } from "~server/errors/sentry";
import { answerAndDrain } from "~server/http/drain-after";
import { apexRedirectUrl, isIndexableHost } from "~server/host";
import { jobsForCron } from "~server/jobs/scheduled";
import { hasProviderCalls } from "~server/providers/call-log";
import { flushProviderCalls } from "~server/providers/flush";
import { wasDatabaseUsed } from "~server/runtime-env";
import { applySecurityHeaders } from "~server/security-headers";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

/** The answer to one request: the Worker's own steps around React Router. */
async function answer(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  let response: Response;
  try {
    // A refusal given before the body was read must not leave it half sent on the connection.
    response = await answerAndDrain(request, async () => {
      const apexUrl = apexRedirectUrl(request.url, env.APP_ENV);
      return apexUrl
        ? new Response(null, { status: 301, headers: { Location: apexUrl } })
        : requestHandler(request);
    });
  } finally {
    // The calls to the providers that this request made are written after the answer is sent, so
    // they add no time to it, and only when the request used the database: the write must never
    // be what wakes it (SAG-26, ADR-052). A call made after this point waits for a later write.
    if (hasProviderCalls() && wasDatabaseUsed()) {
      ctx.waitUntil(flushProviderCalls());
    }
  }

  // Every response the Worker produces carries the security headers, and no workers.dev host
  // may be indexed (staging and the previews, SAG-268; production sends those hosts to its domain).
  return applySecurityHeaders(response, {
    indexable: isIndexableHost(request.url),
  });
}

const handler = {
  async fetch(request, env, ctx) {
    try {
      return await answer(request, env, ctx);
    } catch (error) {
      // What the Worker's own steps throw, outside React Router, goes to Sentry by the same rules
      // as `handleError` (Global Privacy Control, no page). The SDK's own capture of it is dropped
      // (`scrubEvent` sends only the events we tagged).
      reportServerError(error, request, null);
      throw error;
    }
  },
  // The trigger lives in wrangler.jsonc. Each job is a small function in server/jobs (ADR-007).
  async scheduled(controller, _env, ctx) {
    // Each Cron Trigger is an invocation with its own subrequests (ADR-027, ADR-029).
    // The calls to the providers that the job made are written once it is done (one subrequest, which
    // the budgets in docs/agent-notes.md leave room for).
    ctx.waitUntil(
      (async () => {
        try {
          await jobsForCron(controller.cron)();
        } finally {
          await flushProviderCalls();
          // The job runs after the handler returned, so Sentry's own flush may come before it ends.
          // The transport's flush sends what is waiting; the client's would wait on a lock that
          // this very promise holds, until its timeout.
          await getClient()?.getTransport()?.flush(2000);
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env>;

// Sentry sees what the Worker throws and what `handleError` reports, where the deployment has a
// `SENTRY_DSN`; with none it is off and sends nothing (SAG-260, ADR-087). The options keep the
// personal data out (`server/errors/sentry.ts`).
export default withSentry((env: Env) => sentryOptions(env), handler);
