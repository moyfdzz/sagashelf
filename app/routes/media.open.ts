import { data, redirect, redirectDocument } from "react-router";

import type { Route } from "./+types/media.open";
import { localeOf } from "~/middleware/i18next";
import { getOptionalUser } from "~server/auth/require";
import { signInPath } from "~server/auth/sign-in-url";
import { externalTitleSchema } from "~server/library/schema";
import { findMediaByExternalId } from "~server/db/media-detail";
import { importMedia } from "~server/media/import";
import { mediaPath } from "~server/media/slug";
import { ProviderError } from "~server/providers/http";
import type { MediaKind } from "~server/providers/types";
import { refundOpenUnits, spendOpenUnit } from "~server/open-limit";
import { getDb, getMediaProviders } from "~server/runtime-env";
import { privateHeaders, privateRouteHeaders } from "~server/http/cache";

/**
 * Opens a title the search found: the first time it saves it (so the page can show it), and
 * always ends in the canonical address. Nothing is saved from a search alone, only from this.
 *
 * A title we already hold opens for everybody. Saving a new one is a write, and this is a `GET`
 * that anyone, or a page on another site, can send, so only a person with a session saves: a
 * visitor is sent to sign in and brought back here, and the person is limited (SAG-130, ADR-035).
 */
export async function loader(args: Route.LoaderArgs) {
  const { request, context } = args;
  const url = new URL(request.url);
  const query = externalTitleSchema.safeParse({
    provider: url.searchParams.get("provider"),
    id: url.searchParams.get("id"),
  });
  if (!query.success) throw data(null, { status: 400 });

  const db = await getDb();
  const locale = localeOf(context);
  const find = (viewerId: string | null) =>
    findMediaByExternalId(db, query.data.provider, query.data.id, viewerId);
  const open = (title: { id: string; type: MediaKind; title: string }) =>
    redirect(mediaPath(title.type, title.title, title.id, locale), 302);
  // A title we hold opens without reading the session. Only an adult title is hidden from a
  // visitor, and then the session decides (SAG-70).
  let held = await find(null);
  if (held?.shown) return open(held);

  // Nobody without a session saves a title. The way back is this same address, so signing in
  // ends in the title that was asked for.
  const user = await getOptionalUser(args);
  if (held && user) held = await find(user.id);
  if (held?.shown) return open(held);
  if (!user) {
    return redirectDocument(signInPath(request.url), {
      status: 302,
      headers: privateHeaders,
    });
  }
  // A title we hold that this person may not see: the same 404 as a title nobody knows, with no
  // unit spent and no call to the provider.
  if (held) throw data(null, { status: 404 });

  // Only a call to the provider counts against the limit, and it is counted per person.
  const limited = await spendOpenUnit(request, db, user.id);
  if (limited) throw limited;

  try {
    const saved = await importMedia(
      { db, providers: getMediaProviders() },
      query.data.provider,
      query.data.id,
      locale,
    );
    // An adult title for a person who has the setting off is kept, hidden, and not found (SAG-70).
    if (!saved || (saved.adult && !user.adultContent)) {
      throw data(null, { status: 404 });
    }
    return redirect(mediaPath(saved.type, saved.title, saved.id, locale), 302);
  } catch (error) {
    if (error instanceof ProviderError) {
      // The provider did not answer: that is not the person's doing, so the unit is given back.
      await refundOpenUnits(db, user.id, 1);
      throw data(null, { status: 502 });
    }
    throw error;
  }
}

export const headers = privateRouteHeaders;
