import { rootAuthLoader } from "@clerk/react-router/server";
import { ArrowDown, ArrowUp, PinOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { data, Form, redirect } from "react-router";

import type { Route } from "./+types/library.favorites.order";
import { noindexMeta } from "~/lib/meta";
import { BackLink } from "~/components/BackLink";
import { ClerkSession } from "~/components/ClerkSession";
import { StatusRegion } from "~/components/StatusRegion";
import { largeIconButtonClass, linkClass } from "~/lib/ui";
import { getInstance, getLocale } from "~/middleware/i18next";
import { requireUser } from "~server/auth/require";
import { listPinnedFavorites } from "~server/db/favorite-places";
import { readFormWithin } from "~server/http/body";
import { mergePrivateHeaders, privateHeaders } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";
import { runFavoriteOrderAction } from "~server/library/favorite-order";
import {
  asFavoriteOrderNotice,
  pinnedFavoritesLimit,
} from "~server/library/values";
import { rateLimit } from "~server/rate-limit";
import { getClerkKeys, getDb, getWriteLimiter } from "~server/runtime-env";
import { listTitleView } from "~server/lists/title-view";

// Three short fields: an intent, an id and a direction.
const maxFormBytes = 1024;

const page = "/library/favorites/order";

/**
 * The favorites a person pinned to their profile, in their order (SAG-275, ADR-069), with buttons
 * to move each one and to take it off. Every button is a plain form, so the page works without
 * JavaScript, like the titles of a list (SAG-113).
 */
export async function loader(args: Route.LoaderArgs) {
  const user = await requireUser(args);
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const db = await getDb();
  const locale = getLocale(args.context) === "en" ? "en" : "es";
  const pinned = await listPinnedFavorites(db, user.id, locale);

  const { t } = getInstance(args.context);
  const params = new URL(args.request.url).searchParams;
  return rootAuthLoader(args, () => ({
    title: t("library.pinned.title"),
    publishableKey: keys.publishableKey,
    notice: asFavoriteOrderNotice(params.get("notice")),
    limit: pinnedFavoritesLimit,
    // The entry page of each one, where it can also be unpinned or stop being a favorite. A hidden
    // adult title keeps its row and its buttons, with nothing of the title (SAG-70).
    pinned: pinned.map((item) =>
      item.hidden
        ? {
            mediaId: item.mediaId,
            title: null,
            type: null,
            year: null,
            href: null,
          }
        : { ...listTitleView(item, locale), href: `/library/${item.mediaId}` },
    ),
  }));
}

/**
 * Moves or unpins a favorite of the person of the session. The size and the `Origin` first, then
 * who is writing, the rate limit and the form; the work is in `runFavoriteOrderAction`.
 */
export async function action(args: Route.ActionArgs) {
  const { request } = args;
  const unsafe = checkWrite(request, maxFormBytes);
  if (unsafe) {
    return data(null, {
      status: unsafe === "too_large" ? 413 : 403,
      headers: privateHeaders,
    });
  }

  const user = await requireUser(args);
  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `library:${user.id}`,
  );
  if (limited) return limited;

  const fields = await readFormWithin(request, maxFormBytes);
  if (!fields) return data(null, { status: 413, headers: privateHeaders });
  const notice = await runFavoriteOrderAction(await getDb(), user.id, fields);
  if (!notice) return data(null, { status: 400, headers: privateHeaders });
  return redirect(`${page}?notice=${notice}`, {
    status: 303,
    headers: privateHeaders,
  });
}

// A page with a person's things is never kept by a shared cache, and not indexed.
export const headers = mergePrivateHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.title }, noindexMeta];
}

export default function FavoriteOrder({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation();
  const { pinned, notice, limit } = loaderData;

  return (
    <ClerkSession
      clerkState={loaderData}
      publishableKey={loaderData.publishableKey}
    >
      <main className="container mx-auto max-w-2xl px-4 py-10">
        <p>
          {/* A page of the session: a plain anchor (ADR-018). */}
          <BackLink to="/library">{t("library.pinned.back")}</BackLink>
        </p>
        <h1 className="mt-4 text-3xl font-bold">{t("library.pinned.title")}</h1>
        <p className="text-fg-muted mt-2">
          {t("library.pinned.intro", { count: limit })}
        </p>

        <StatusRegion
          message={notice ? t(`library.pinned.notices.${notice}`) : null}
        />

        {pinned.length === 0 ? (
          <p className="mt-6">{t("library.pinned.empty")}</p>
        ) : (
          <ol className="@container mt-6 space-y-3">
            {pinned.map((item, index) => {
              const name = item.title ?? t("library.pinned.hidden");
              return (
                <li
                  key={item.mediaId}
                  className="border-border bg-surface-raised flex items-start justify-between gap-3 rounded-md border p-4 @max-[15rem]:flex-col @max-[15rem]:items-stretch"
                >
                  <div className="min-w-0">
                    <p className="font-semibold">
                      <span className="text-fg-muted mr-2">
                        {t("library.pinned.place", { place: index + 1 })}
                      </span>
                      {item.href ? (
                        <a href={item.href} className={linkClass}>
                          {name}
                        </a>
                      ) : (
                        name
                      )}
                    </p>
                    <p className="text-fg-muted mt-1 text-sm">
                      {item.type ? t(`media.kinds.${item.type}`) : null}
                      {item.year ? (
                        <span className={item.type ? "ml-2" : undefined}>
                          {item.year}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Form method="post" reloadDocument>
                      <input type="hidden" name="intent" value="move" />
                      <input
                        type="hidden"
                        name="mediaId"
                        value={item.mediaId}
                      />
                      <input type="hidden" name="direction" value="up" />
                      <button
                        type="submit"
                        disabled={index === 0}
                        aria-label={t("library.pinned.up", { name })}
                        title={t("library.pinned.up", { name })}
                        className={largeIconButtonClass}
                      >
                        <ArrowUp aria-hidden="true" className="size-4" />
                      </button>
                    </Form>
                    <Form method="post" reloadDocument>
                      <input type="hidden" name="intent" value="move" />
                      <input
                        type="hidden"
                        name="mediaId"
                        value={item.mediaId}
                      />
                      <input type="hidden" name="direction" value="down" />
                      <button
                        type="submit"
                        disabled={index === pinned.length - 1}
                        aria-label={t("library.pinned.down", {
                          name,
                        })}
                        title={t("library.pinned.down", { name })}
                        className={largeIconButtonClass}
                      >
                        <ArrowDown aria-hidden="true" className="size-4" />
                      </button>
                    </Form>
                    <Form method="post" reloadDocument>
                      <input type="hidden" name="intent" value="unpin" />
                      <input
                        type="hidden"
                        name="mediaId"
                        value={item.mediaId}
                      />
                      <button
                        type="submit"
                        aria-label={t("library.pinned.unpin", {
                          name,
                        })}
                        title={t("library.pinned.unpin", { name })}
                        className={largeIconButtonClass}
                      >
                        <PinOff aria-hidden="true" className="size-4" />
                      </button>
                    </Form>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </main>
    </ClerkSession>
  );
}
