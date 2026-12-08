import { verifyWebhook } from "@clerk/backend/webhooks";

import type { Route } from "./+types/webhooks.clerk";
import { planClerkEvent } from "~server/auth/clerk-user";
import { readBodyWithin } from "~server/http/body";
import { findPictureFiles } from "~server/db/avatar";
import { applyClerkOperation } from "~server/db/clerk-sync";
import { deletePicture, filesOfAccount } from "~server/pictures/store";
import { rateLimit } from "~server/rate-limit";
import {
  getClerkWebhookSecret,
  getDb,
  getPictureStore,
  getWriteLimiter,
} from "~server/runtime-env";

// A Clerk user event is a few kilobytes. Anything this large is not from Clerk.
const maxBodyBytes = 64 * 1024;

/**
 * Clerk's user webhook (SAG-11). The order matters: the rate limit and the size limit come
 * first, the signature is checked before the body is parsed or the database is opened, and
 * the event id that goes into `processed_webhooks` is the verified `svix-id`. A forged request
 * never reaches the database. Answers are short and say nothing about why a request failed.
 */
export async function action({ request }: Route.ActionArgs) {
  if (Number(request.headers.get("Content-Length") ?? 0) > maxBodyBytes) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }

  const limited = await rateLimit(getWriteLimiter(), request, "webhook-clerk");
  if (limited) return limited;

  const secret = getClerkWebhookSecret();
  if (!secret) {
    // A 503 alone leaves no trace, and this is the first thing to check when Clerk reports
    // failed deliveries: the secret may be missing from this deployment.
    console.warn(
      "clerk webhook: CLERK_WEBHOOK_SIGNING_SECRET is not set in this deployment",
    );
    return Response.json({ error: "not_configured" }, { status: 503 });
  }

  // The header can be left out, so the bytes that arrive are counted too.
  // Only a body too big is a 413; a broken upload is an error like any other (SAG-176's review).
  const bytes = await readBodyWithin(request, maxBodyBytes);
  if (!bytes) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }
  const body = new TextDecoder().decode(bytes);

  let event;
  try {
    // The body was read once above, so give the verifier a request that carries it again.
    event = await verifyWebhook(
      new Request(request.url, {
        method: "POST",
        headers: request.headers,
        body,
      }),
      { signingSecret: secret },
    );
  } catch {
    return Response.json({ error: "invalid_signature" }, { status: 401 });
  }

  const eventId = request.headers.get("svix-id")?.trim() ?? "";
  const operation = planClerkEvent(event);
  if (operation.kind === "ignore") {
    return Response.json({ status: "ignored" });
  }

  try {
    const db = await getDb();
    // An account erased in Clerk takes its files of R2 along (SAG-329): their names are read before
    // the erasure forgets them.
    const files =
      operation.kind === "delete"
        ? await findPictureFiles(db, operation.clerkId)
        : null;
    const status = await applyClerkOperation(db, eventId, operation);
    const store = getPictureStore();
    if (status === "applied" && files && store) {
      for (const key of filesOfAccount(store, files)) {
        await deletePicture(store, key);
      }
    }
    return Response.json({ status });
  } catch (error) {
    // Svix retries on a 5xx. Only the event id, its type and the kind of error are logged:
    // never the body, an email address or a token.
    console.error("clerk webhook failed", {
      eventId,
      type: event.type,
      error: error instanceof Error ? error.name : "unknown",
    });
    return Response.json({ error: "try_again" }, { status: 500 });
  }
}

// Only Clerk's servers call this URL, with POST.
export function loader() {
  return Response.json(
    { error: "method_not_allowed" },
    { status: 405, headers: { Allow: "POST" } },
  );
}
