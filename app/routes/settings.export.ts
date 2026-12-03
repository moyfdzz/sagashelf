import { z } from "zod";

import type { Route } from "./+types/settings.export";
import { exportAccount } from "~server/account/export";
import { exportReviews } from "~server/account/export-reviews";
import { profileCsv } from "~server/account/export-csv";
import { requireUser } from "~server/auth/require";
import { cameFrom } from "~server/http/came-from";
import { rateLimit } from "~server/rate-limit";
import { getDb, getWriteLimiter } from "~server/runtime-env";
import { readFormWithin } from "~server/http/body";
import { privateHeaders, refusal } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";

// The form has one button. Anything bigger is not from this page.
const maxFormBytes = 1024;

// `reviews` is the file of only the reviews, the one their import reads (SAG-270).
const formSchema = z.strictObject({
  format: z.enum(["json", "csv", "reviews"]),
});

// Only the button of the settings page asks for the file, with a POST.
export function loader() {
  throw refusal({ error: "method_not_allowed" }, 405);
}

export async function action(args: Route.ActionArgs) {
  const { request } = args;

  // A page on another site must not be able to start the download.
  const unsafe = checkWrite(request, maxFormBytes);
  if (unsafe) {
    return unsafe === "too_large"
      ? refusal({ error: "invalid_request" }, 413)
      : refusal({ error: "forbidden" }, 403);
  }

  // The person is the one in the verified session, never a field of the form.
  // A session that ran out comes back to the page of the form, never to this POST-only address.
  const user = await requireUser(args, {
    back: cameFrom(request, "/settings/profile"),
  });

  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `export:${user.id}`,
  );
  if (limited) return limited;

  const fields = await readFormWithin(request, maxFormBytes);
  if (!fields) return refusal({ error: "invalid_request" }, 413);
  const parsed = formSchema.safeParse(fields);
  if (!parsed.success) {
    return refusal({ error: "invalid_request" }, 400);
  }

  const db = await getDb();
  if (parsed.data.format === "reviews") {
    const file = await exportReviews(db, user.id);
    return new Response(JSON.stringify(file, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="sagashelf-reviews-${file.exportedAt.slice(0, 10)}.json"`,
        ...privateHeaders,
      },
    });
  }

  const account = await exportAccount(db, user.id);
  if (!account) throw refusal({ error: "forbidden" }, 403);

  const day = account.exportedAt.slice(0, 10);
  const json = parsed.data.format === "json";
  return new Response(
    json ? JSON.stringify(account, null, 2) : profileCsv(account),
    {
      headers: {
        "Content-Type": json
          ? "application/json; charset=utf-8"
          : "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="sagashelf-data-${day}.${parsed.data.format}"`,
        // The file is one person's data: no shared cache keeps it.
        ...privateHeaders,
      },
    },
  );
}
