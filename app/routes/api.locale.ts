import { redirect } from "react-router";
import { z } from "zod";

import type { Route } from "./+types/api.locale";
import { supportedLanguages } from "~/locales";
import { localeCookie } from "~/middleware/i18next";
import { rateLimit } from "~server/rate-limit";
import { getWriteLimiter } from "~server/runtime-env";
import { readForm } from "~server/http/body";
import { safeRedirectPath } from "~server/http/redirect-path";
import { checkWrite } from "~server/http/write-guard";

// Only the two fields of the language switch: anything else is refused (SAG-292).
const formSchema = z.strictObject({
  locale: z.enum(supportedLanguages),
  // Only a path on this site. Anything else falls back to home.
  redirectTo: z.string().catch("/").transform(safeRedirectPath),
});

// The form has two short fields; anything bigger is not from this site's form.
const maxFormBytes = 4096;

// Saves the language in a cookie and goes back to the page the visitor was on.
export async function action({ request }: Route.ActionArgs) {
  // A page on another site must not be able to change the visitor's language.
  const unsafe = checkWrite(request, maxFormBytes);
  if (unsafe) {
    return unsafe === "too_large"
      ? Response.json({ error: "payload_too_large" }, { status: 413 })
      : Response.json({ error: "forbidden" }, { status: 403 });
  }

  const limited = await rateLimit(getWriteLimiter(), request, "locale");
  if (limited) return limited;

  const form = formSchema.safeParse(await readForm(request, maxFormBytes));
  if (!form.success) {
    return Response.json({ error: "invalid_locale" }, { status: 400 });
  }

  return redirect(form.data.redirectTo, {
    status: 303,
    headers: { "Set-Cookie": await localeCookie.serialize(form.data.locale) },
  });
}

// Opening this URL directly just goes home.
export function loader() {
  return redirect("/");
}
