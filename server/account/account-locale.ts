import type { LoaderFunctionArgs } from "react-router";

import { getOptionalUserQuietly } from "../auth/require";
import { setLocale } from "../db/profile";
import { logUnhandled } from "../http/error-log";
import { getDb } from "../runtime-env";

/**
 * A signed-in person's choice in the header switch is also the language of their account, which
 * the episode alerts and the Discord messages read (SAG-215). A visitor only gets the cookie, and
 * so does a suspended or banned person, read quietly as a visitor: the switch is not the place to
 * send them away, and the next page they open does (ADR-059). A session the server cannot read (a
 * token that ran out on a page left open) is a visitor too. When the session or the database
 * fails, the page still changes language: the worst case is one more alert in the old language, so
 * the error is only logged.
 */
export async function saveAccountLocale(
  args: LoaderFunctionArgs,
  locale: "es" | "en",
): Promise<void> {
  try {
    const user = await getOptionalUserQuietly(args);
    if (user) await setLocale(await getDb(), user.id, locale);
  } catch (error) {
    logUnhandled(error, args.request);
  }
}
