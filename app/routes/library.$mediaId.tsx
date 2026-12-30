import { rootAuthLoader } from "@clerk/react-router/server";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { data, redirect, useNavigation } from "react-router";
import type { ZodError } from "zod";

import type { Route } from "./+types/library.$mediaId";
import { noindexMeta } from "~/lib/meta";
import { ClerkSession } from "~/components/ClerkSession";
import { useFormVersion } from "~/lib/form-version";
import { linkClass } from "~/lib/ui";
import { AddToList } from "~/components/lists/AddToList";
import { AlertsSection } from "~/components/library-entry/AlertsSection";
import { EntryForm } from "~/components/library-entry/EntryForm";
import { EntryHeader } from "~/components/library-entry/EntryHeader";
import { StaleEntryNotice } from "~/components/library-entry/StaleEntryNotice";
import { FavoriteButton } from "~/components/library-entry/FavoriteButton";
import { PinButton } from "~/components/library-entry/PinButton";
import { RemoveEntry } from "~/components/library-entry/RemoveEntry";
import {
  useEntryErrors,
  type Field,
  type FieldErrors,
} from "~/components/library-entry/shared";
import { ViewingsSection } from "~/components/library-entry/ViewingsSection";
import { StatusRegion } from "~/components/StatusRegion";
import { getInstance, getLocale } from "~/middleware/i18next";
import { todayIn } from "~server/account/time-zone";
import { requireUser } from "~server/auth/require";
import {
  getEntry,
  getSeasonCounts,
  removeEntry,
  rewatchEntry,
  setEntryNotifyNewEpisodes,
  totalEpisodes,
} from "~server/db/library";
import { setEntryFavorite } from "~server/db/favorites";
import { pinFavorite, unpinFavorite } from "~server/db/favorite-places";
import { listsForTitle } from "~server/db/list-items";
import {
  addViewing,
  listViewings,
  removeViewing,
  saveViewing,
} from "~server/db/viewings";
import { imageSrc } from "~server/images/sources";
import {
  applyRewatch,
  locateProgress,
  timesWatched,
  type RuleError,
} from "~server/library/rules";
import { saveEntryForm } from "~server/library/save-form";
import { libraryActionSchema } from "~server/library/schema";
import {
  libraryStatuses,
  maxEntryFormBytes,
  notesMaxLength,
  progressUnitsFor,
  viewingNotesMaxLength,
  visibilityLevels,
} from "~server/library/values";
import { libraryBackPath } from "~server/library/back";
import { mediaPath } from "~server/media/slug";
import { rateLimit } from "~server/rate-limit";
import { getClerkKeys, getDb, getWriteLimiter } from "~server/runtime-env";
import { readFormWithin } from "~server/http/body";
import { z } from "zod";
import { mergePrivateHeaders, privateHeaders } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";

const mediaIdSchema = z.uuid();

const fields: readonly Field[] = [
  "status",
  "progress",
  "progressUnit",
  "progressTotal",
  "score",
  "startedAt",
  "finishedAt",
  "notes",
  "visibility",
  "viewStartedOn",
  "viewFinishedOn",
  "viewNotes",
];

/** One error code per field, never the text or the value that was sent. */
function fieldErrors(error: ZodError): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? "form");
    if (!fields.includes(field as Field)) {
      // A field the form does not have: someone is not using the form.
      errors.form = "generic";
    } else if (field === "notes" && issue.message === "notes_too_long") {
      errors.notes = "notes_too_long";
    } else if (field === "viewNotes" && issue.message === "notes_too_long") {
      errors.viewNotes = "notes_too_long";
    } else if (field === "viewFinishedOn" && issue.message === "dates_order") {
      errors.viewFinishedOn = "dates_order";
    } else {
      errors[field as Field] = "invalid";
    }
  }
  return errors;
}

const notTheForm: FieldErrors = { form: "generic" };

/** Where the page shows what the rules of the library refuse. */
const ruleErrors = (error: RuleError): FieldErrors =>
  error === "progress_too_high"
    ? { progress: "progress_too_high" }
    : error === "dates_order"
      ? { finishedAt: "dates_order" }
      : { form: "not_completed" };

export async function loader(args: Route.LoaderArgs) {
  const user = await requireUser(args);
  const mediaId = mediaIdSchema.safeParse(args.params.mediaId);
  if (!mediaId.success) throw data(null, { status: 404 });

  const db = await getDb();
  const locale = getLocale(args.context) === "en" ? "en" : "es";
  const entry = await getEntry(db, user.id, mediaId.data, locale);
  // Somebody else's entry and no entry at all look the same.
  if (!entry) throw data(null, { status: 404 });
  const seasons = await getSeasonCounts(db, mediaId.data);
  const viewings = await listViewings(db, user.id, mediaId.data);
  const lists = await listsForTitle(db, user.id, mediaId.data);

  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const { t } = getInstance(args.context);
  const url = new URL(args.request.url);
  // The library the person came from, with its tab, filters and pages. Only the first load of the
  // page knows it: when the editor saves, the loader runs again and the `Referer` is this page.
  const backToLibrary = url.pathname.endsWith(".data")
    ? null
    : libraryBackPath(args.request.headers.get("Referer"), url.origin);
  // Adds Clerk's state for this page, so Clerk's script can renew the session (ClerkSession).
  return rootAuthLoader(args, () => ({
    title: t("library.title"),
    backToLibrary,
    publishableKey: keys.publishableKey,
    // Apart from `entry`, which is the key of the form: see `EntryForm`.
    version: entry.version,
    entry: {
      mediaId: entry.mediaId,
      status: entry.status,
      progress: entry.progress,
      progressUnit: entry.progressUnit,
      progressTotal: entry.progressTotal,
      score: entry.score,
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt,
      notes: entry.notes,
      visibility: entry.visibility,
      notifyNewEpisodes: entry.notifyNewEpisodes,
      favorite: Boolean(entry.favorite),
      pinned: Boolean(entry.pinned),
    },
    media: {
      title: entry.title,
      type: entry.type,
      year: entry.year,
      poster: imageSrc(entry.imageUrl, "w185"),
      // A title the person made for themselves has no page: it links to its own form instead (SAG-19).
      custom: entry.custom,
      detailPath: entry.custom
        ? `/library/custom/${entry.mediaId}`
        : mediaPath(
            entry.type as Parameters<typeof mediaPath>[0],
            entry.title,
            entry.mediaId,
            locale,
          ),
    },
    viewings,
    lists,
    timesWatched: timesWatched(viewings.length, entry.status),
    totalEpisodes: totalEpisodes(seasons),
    // The units this kind of title can count; empty for those whose total is in the catalog.
    progressUnits: progressUnitsFor(entry.type),
    progressAt: locateProgress(seasons, entry.progress),
  }));
}

export const headers = mergePrivateHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    { title: loaderData?.title },
    // A page about one person's entries has nothing to show a search engine.
    noindexMeta,
  ];
}

export async function action(args: Route.ActionArgs) {
  const { request } = args;

  // A page on another site must not be able to change someone's library.
  const unsafe = checkWrite(request, maxEntryFormBytes);
  if (unsafe) {
    return unsafe === "too_large"
      ? data({ ok: false as const, errors: notTheForm }, { status: 413 })
      : data({ ok: false as const, errors: notTheForm }, { status: 403 });
  }

  // The person is the one in the verified session, never a field of the form.
  const user = await requireUser(args);

  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `library:${user.id}`,
  );
  if (limited) return limited;

  const mediaId = mediaIdSchema.safeParse(args.params.mediaId);
  if (!mediaId.success) throw data(null, { status: 404 });

  const fields = await readFormWithin(request, maxEntryFormBytes);
  if (!fields)
    return data({ ok: false as const, errors: notTheForm }, { status: 413 });
  const parsed = libraryActionSchema.safeParse(fields);
  if (!parsed.success) {
    return data(
      { ok: false as const, errors: fieldErrors(parsed.error) },
      { status: 400, headers: privateHeaders },
    );
  }

  const db = await getDb();

  if (parsed.data.intent === "remove") {
    await removeEntry(db, user.id, mediaId.data);
    return redirect("/library", { status: 303, headers: privateHeaders });
  }

  if (parsed.data.intent === "notify") {
    // The alerts of new episodes of this title (SAG-101): on when the box was ticked, off when it was
    // not, since an unticked box is not sent at all.
    const saved = await setEntryNotifyNewEpisodes(
      db,
      user.id,
      mediaId.data,
      parsed.data.notify === "on",
    );
    // Somebody else's entry and no entry at all look the same.
    if (!saved) throw data(null, { status: 404 });
    return data(
      { ok: true as const, saved: "notify" as const, savedAt: Date.now() },
      { headers: privateHeaders },
    );
  }

  if (parsed.data.intent === "favorite") {
    const favorite = parsed.data.favorite === "on";
    const saved = await setEntryFavorite(db, user.id, mediaId.data, favorite);
    // Somebody else's entry and no entry at all look the same.
    if (!saved) throw data(null, { status: 404 });
    return data(
      {
        ok: true as const,
        saved: favorite ? ("favorite_on" as const) : ("favorite_off" as const),
        savedAt: Date.now(),
      },
      { headers: privateHeaders },
    );
  }

  if (parsed.data.intent === "pin") {
    // Pins this favorite to the profile, or takes it off (SAG-275).
    const pin = parsed.data.pin === "on";
    const outcome = pin
      ? await pinFavorite(db, user.id, mediaId.data)
      : await unpinFavorite(db, user.id, mediaId.data);
    // Unpinning one that is not pinned is what was asked for (a form sent twice). Pinning a title
    // that stopped being a favorite in another tab, or two changes of the places at once, is a
    // change made elsewhere: the page says so and shows what is saved now.
    if (outcome === "saved" || (!pin && outcome === "missing")) {
      return data(
        {
          ok: true as const,
          saved: pin ? ("pin_on" as const) : ("pin_off" as const),
          savedAt: Date.now(),
        },
        { headers: privateHeaders },
      );
    }
    const errors: FieldErrors =
      outcome === "full" ? { form: "pins_full" } : { form: "conflict" };
    return data(
      { ok: false as const, errors },
      { status: 409, headers: privateHeaders },
    );
  }

  const intent = parsed.data.intent;
  if (
    intent === "viewing_add" ||
    intent === "viewing_save" ||
    intent === "viewing_remove"
  ) {
    const form = parsed.data;
    const viewing =
      "viewStartedOn" in form
        ? {
            startedOn: form.viewStartedOn,
            finishedOn: form.viewFinishedOn,
            notes: form.viewNotes,
          }
        : null;
    if (intent === "viewing_add" && viewing) {
      const added = await addViewing(db, user.id, mediaId.data, viewing);
      if (added === "missing") throw data(null, { status: 404 });
      if (added === "limit") {
        return data(
          {
            ok: false as const,
            errors: { viewings: "viewings_limit" } as FieldErrors,
          },
          { status: 400, headers: privateHeaders },
        );
      }
    } else if (intent === "viewing_save" && viewing && "viewingId" in form) {
      if (
        !(await saveViewing(db, user.id, mediaId.data, form.viewingId, viewing))
      ) {
        throw data(null, { status: 404 });
      }
    } else if (intent === "viewing_remove" && "viewingId" in form) {
      if (!(await removeViewing(db, user.id, mediaId.data, form.viewingId))) {
        throw data(null, { status: 404 });
      }
    }
    return data(
      { ok: true as const, saved: intent, savedAt: Date.now() },
      { headers: privateHeaders },
    );
  }

  // The day in the person's own zone, not in UTC (SAG-214, ADR-067).
  const today = todayIn(user.timeZone);

  if (parsed.data.intent === "save") {
    const saved = await saveEntryForm(
      db,
      user.id,
      mediaId.data,
      parsed.data,
      today,
    );
    if (saved.outcome === "missing") throw data(null, { status: 404 });
    if (saved.outcome === "refused") {
      return data(
        { ok: false as const, errors: ruleErrors(saved.error) },
        { status: 400, headers: privateHeaders },
      );
    }
    if (saved.outcome === "stale") {
      // No `errors` next to it: no field is wrong, and the page tells the two answers apart by it.
      return data(
        { ok: false as const, stale: saved.stale },
        { status: 409, headers: privateHeaders },
      );
    }
    return data(
      { ok: true as const, saved: "save" as const, savedAt: Date.now() },
      { headers: privateHeaders },
    );
  }

  const current = await getEntry(db, user.id, mediaId.data, "es");
  if (!current) throw data(null, { status: 404 });
  const result = applyRewatch(current, { today });
  if (!result.ok) {
    return data(
      { ok: false as const, errors: ruleErrors(result.error) },
      { status: 400, headers: privateHeaders },
    );
  }

  // Restarted only if the entry is as it was read here: a rewatch writes no field of the form, so
  // it needs no version of the page. The run that ends goes into the history in the same statement
  // that restarts the entry.
  const written = await rewatchEntry(
    db,
    user.id,
    mediaId.data,
    result.next,
    current,
  );
  if (written === "missing") throw data(null, { status: 404 });
  if (written !== "saved") {
    const errors: FieldErrors =
      written === "conflict"
        ? { form: "conflict" }
        : { viewings: "viewings_limit" };
    return data(
      { ok: false as const, errors },
      {
        status: written === "conflict" ? 409 : 400,
        headers: privateHeaders,
      },
    );
  }
  return data(
    { ok: true as const, saved: "rewatch" as const, savedAt: Date.now() },
    { headers: privateHeaders },
  );
}

/** What the page is given, for the pieces of the page that draw it. */
export type LibraryEntryData = Route.ComponentProps["loaderData"];

// The lists and limits of the entry live in server/, which a component may not import.
const limits = {
  statuses: libraryStatuses,
  visibilityLevels,
  notesMax: notesMaxLength,
  viewingNotesMax: viewingNotesMaxLength,
};

export default function LibraryEntry({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { t } = useTranslation();
  const navigation = useNavigation();
  const saving = navigation.state === "submitting";
  // Kept from the first load, so saving the entry does not send the person to a plain library.
  const [libraryPathBack] = useState(loaderData.backToLibrary ?? "/library");
  const {
    entry,
    media,
    viewings,
    timesWatched: watchedCount,
    totalEpisodes: total,
    progressUnits: units,
    progressAt,
  } = loaderData;
  const fieldErrors: FieldErrors =
    actionData?.ok === false && "errors" in actionData ? actionData.errors : {};
  // A form that was not saved because the entry changed elsewhere (SAG-365): it is drawn again with
  // what was typed and the version of now, with or without JavaScript.
  const stale =
    actionData?.ok === false && "stale" in actionData ? actionData.stale : null;
  const version = useFormVersion({
    loaded: loaderData.version,
    stale: stale?.version,
    saved: actionData?.ok === true,
  });
  const errors = useEntryErrors(fieldErrors, media.type);
  const { context, hasErrors, errorText } = errors;

  return (
    <ClerkSession
      clerkState={loaderData}
      publishableKey={loaderData.publishableKey}
    >
      <main className="container mx-auto max-w-2xl px-4 py-10">
        <EntryHeader media={media} libraryPathBack={libraryPathBack} />
        <div className="mt-4 flex flex-wrap gap-3">
          <FavoriteButton favorite={entry.favorite} saving={saving} />
          {/* Only a favorite can be pinned to the profile (SAG-275). */}
          {entry.favorite ? (
            <PinButton pinned={entry.pinned} saving={saving} />
          ) : null}
        </div>

        <StatusRegion
          message={
            actionData?.ok !== true
              ? null
              : actionData.saved === "rewatch"
                ? t("library.editor.rewatched", { context })
                : actionData.saved === "notify"
                  ? t("library.editor.alerts.saved")
                  : actionData.saved === "favorite_on" ||
                      actionData.saved === "favorite_off"
                    ? t(`library.editor.favorite.${actionData.saved}`)
                    : actionData.saved === "pin_on" ||
                        actionData.saved === "pin_off"
                      ? t(`library.editor.pin.${actionData.saved}`)
                      : actionData.saved === "viewing_add" ||
                          actionData.saved === "viewing_save" ||
                          actionData.saved === "viewing_remove"
                        ? t(`library.editor.viewings.toast.${actionData.saved}`)
                        : t("library.editor.saved")
          }
          messageKey={actionData?.ok === true ? actionData.savedAt : undefined}
        />
        {stale ? (
          <StaleEntryNotice
            intro={errorText("stale_form")}
            fields={stale.differs}
            unit={stale.typed.progressUnit}
          />
        ) : hasErrors ? (
          <p
            role="alert"
            className="border-danger-edge bg-danger-bg text-danger-fg mt-6 rounded-md border px-4 py-3 font-semibold"
          >
            {fieldErrors.form
              ? errorText(fieldErrors.form)
              : t("library.errors.summary")}
          </p>
        ) : null}

        <EntryForm
          entry={stale ? { ...entry, ...stale.typed } : entry}
          version={version}
          resetKey={JSON.stringify(entry)}
          units={units}
          total={total}
          progressAt={progressAt}
          saving={saving}
          errors={errors}
          limits={limits}
        />

        <ViewingsSection
          entry={entry}
          viewings={viewings}
          watchedCount={watchedCount}
          errors={errors}
          limits={limits}
        />

        <AddToList mediaId={entry.mediaId} lists={loaderData.lists} />

        {/* The review of the title (SAG-22): its page says what to do when it is only planned. A
            custom title has no review (SAG-19). */}
        {media.custom ? null : (
          <p className="mt-6">
            <a href={`/library/${entry.mediaId}/review`} className={linkClass}>
              {t("library.editor.review")}
            </a>
          </p>
        )}

        {/* A series or an anime of the catalog has new episodes to be told about (SAG-101), a manga
            new volumes (SAG-103); nothing else has news. */}
        {!media.custom &&
        (media.type === "series" || media.type === "anime") ? (
          <AlertsSection entry={entry} saving={saving} news="episodes" />
        ) : !media.custom && media.type === "manga" ? (
          <AlertsSection entry={entry} saving={saving} news="volumes" />
        ) : null}

        <RemoveEntry />
      </main>
    </ClerkSession>
  );
}
