import { data, redirect, redirectDocument } from "react-router";

import type { Route } from "./+types/library.add";
import { recordFunnelEvent } from "~server/analytics/funnel";
import { getOptionalUser } from "~server/auth/require";
import { signInPath } from "~server/auth/sign-in-url";
import { addEntry } from "~server/db/library";
import { addEntrySchema } from "~server/library/schema";
import { rateLimit } from "~server/rate-limit";
import { getDb, getWriteLimiter } from "~server/runtime-env";
import { readForm } from "~server/http/body";
import { privateHeaders } from "~server/http/cache";
import { asksForData, cameFrom } from "~server/http/came-from";
import { checkWrite } from "~server/http/write-guard";

// The form has one id. Anything bigger is not from the title page.
const maxFormBytes = 1024;

// Only the button of a title page adds a title, with a POST.
export function loader() {
  throw data({ error: "method_not_allowed" }, { status: 405 });
}

/**
 * Adds a title to the library of the signed-in person and takes them to their entry, where they
 * set the status and the progress. The person is the one in the verified session, never a field
 * of the form. A session that ran out between loading the page and pressing the button sends
 * them to sign in and then back to the page they pressed it on (the search when the browser did
 * not say which), so the press is lost but nothing is broken.
 */
export async function action(args: Route.ActionArgs) {
  const { request } = args;

  // A page on another site must not be able to fill someone's library.
  const unsafe = checkWrite(request, maxFormBytes);
  if (unsafe) {
    return unsafe === "too_large"
      ? data({ error: "payload_too_large" }, { status: 413 })
      : data({ error: "forbidden" }, { status: 403 });
  }

  const user = await getOptionalUser(args);
  if (!user) {
    return redirectDocument(signInPath(cameFrom(request, "/search")), 303);
  }

  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `library:${user.id}`,
  );
  if (limited) return limited;

  const parsed = addEntrySchema.safeParse(
    await readForm(request, maxFormBytes),
  );
  if (!parsed.success) {
    return data({ error: "invalid_request" }, { status: 400 });
  }

  const found = await addEntry(await getDb(), user.id, parsed.data.mediaId);
  if (!found) {
    if (asksForData(request)) {
      return data(
        { ok: false as const, error: "not_found" },
        { status: 404, headers: privateHeaders },
      );
    }
    throw data({ error: "not_found" }, { status: 404 });
  }

  // The step of the funnel (SAG-24): written by the server, only when the title was added.
  recordFunnelEvent(request, user, {
    kind: "add_to_library",
    path: "/library/add",
  });

  if (asksForData(request)) {
    // A new entry is "planned"; one the person already had keeps its own status.
    return data({ ok: true as const }, { headers: privateHeaders });
  }

  // The entry page loads Clerk's script under its own security policy, which only a new
  // document gets, so this is a redirect to a whole page.
  return redirect(`/library/${parsed.data.mediaId}`, {
    status: 303,
    headers: privateHeaders,
  });
}
