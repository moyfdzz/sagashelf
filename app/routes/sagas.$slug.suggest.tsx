import { useTranslation } from "react-i18next";
import { data, Form, redirect } from "react-router";

import type { Route } from "./+types/sagas.$slug.suggest";
import { BackLink } from "~/components/BackLink";
import { CountedTextarea } from "~/components/CountedTextarea";
import { LateStatus } from "~/components/LateStatus";
import { StatusRegion } from "~/components/StatusRegion";
import { noindexMeta } from "~/lib/meta";
import { inputClass, primaryButtonClass } from "~/lib/ui";
import { getInstance, getLocale } from "~/middleware/i18next";
import { requireUser } from "~server/auth/require";
import {
  findSuggestableSaga,
  suggestSagaWork,
} from "~server/db/saga-suggestions";
import { readFormWithin } from "~server/http/body";
import { mergePrivateHeaders, privateHeaders } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";
import { sagaPath } from "~server/locale-path";
import { rateLimit } from "~server/rate-limit";
import { getDb, getWriteLimiter } from "~server/runtime-env";
import {
  suggestionFormSchema,
  suggestionRefusal,
} from "~server/sagas/suggestion-schema";
import {
  asSuggestionNotice,
  maxSuggestedWork,
  maxSuggestionFormBytes,
  maxSuggestionNote,
} from "~server/sagas/suggestion-values";
import { isSagaSlug } from "~server/sagas/saga-slug";
import { wikidataItem } from "~server/sagas/wikidata-item";

// A saga that is not published, or an address that is no saga, answers like the saga page does.
const notFound = () => data(null, { status: 404, headers: privateHeaders });

/**
 * Where a signed-in person tells the administration that a saga is missing a work (SAG-93,
 * ADR-079). The suggestion waits in a queue; an accepted work shows on the saga's page once the
 * daily job has read it from Wikidata.
 */
export async function loader(args: Route.LoaderArgs) {
  const { params, request, context } = args;
  if (!isSagaSlug(params.slug)) throw notFound();
  await requireUser(args);
  const saga = await findSuggestableSaga(await getDb(), params.slug);
  if (!saga) throw notFound();

  const locale = getLocale(context) === "en" ? "en" : "es";
  const { t } = getInstance(context);
  const name = saga.titles[locale];
  return {
    pageTitle: t("app.pageTitle", { title: t("sagaSuggest.title", { name }) }),
    name,
    back: sagaPath(saga.slug, locale),
    notice: asSuggestionNotice(new URL(request.url).searchParams.get("notice")),
  };
}

export const headers = mergePrivateHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.pageTitle }, noindexMeta];
}

export async function action(args: Route.ActionArgs) {
  const { request, params } = args;
  // A page on another site must not be able to suggest in someone's name.
  const unsafe = checkWrite(request, maxSuggestionFormBytes);
  if (unsafe) {
    return data(
      { error: "invalid_request" as const },
      { status: unsafe === "too_large" ? 413 : 403, headers: privateHeaders },
    );
  }
  if (!isSagaSlug(params.slug)) throw notFound();

  // The author is the one in the verified session, never a field of the form.
  const user = await requireUser(args);

  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `suggest:${user.id}`,
  );
  if (limited) return limited;

  const fields = await readFormWithin(request, maxSuggestionFormBytes);
  if (!fields) {
    return data(
      { error: "invalid_request" as const },
      { status: 413, headers: privateHeaders },
    );
  }
  const parsed = suggestionFormSchema.safeParse(fields);
  if (!parsed.success) {
    return data(suggestionRefusal(parsed.error, fields), {
      status: 400,
      headers: privateHeaders,
    });
  }

  const db = await getDb();
  const saga = await findSuggestableSaga(db, params.slug);
  if (!saga) throw notFound();
  const { work, note } = parsed.data;
  const outcome = await suggestSagaWork(db, {
    authorId: user.id,
    sagaId: saga.id,
    work,
    qid: wikidataItem(work),
    note: note || null,
  });
  if (outcome === "unavailable") throw notFound();
  return redirect(
    `/sagas/${encodeURIComponent(saga.slug)}/suggest?notice=${outcome}`,
    303,
  );
}

export default function SuggestWork({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const { t } = useTranslation();
  const { name, back, notice } = loaderData;
  const error = actionData && "error" in actionData ? actionData.error : null;
  // A refused form comes back with what was typed (SAG-320).
  const values =
    actionData && "values" in actionData ? actionData.values : null;
  const noticeText = notice ? t(`sagaSuggest.notices.${notice}`) : null;
  // Only "sent" is a result that worked; the other two stay as text, said once the page runs.
  const refusal = notice && notice !== "sent" ? noticeText : null;

  return (
    <main className="container mx-auto max-w-2xl px-4 py-12">
      <h1 className="text-3xl font-bold break-words">
        {t("sagaSuggest.title", { name })}
      </h1>
      <p className="mt-2">
        <BackLink to={back}>{t("sagaSuggest.back", { name })}</BackLink>
      </p>

      <StatusRegion message={refusal ? null : noticeText} />
      {refusal ? <p className="mt-4 font-semibold">{refusal}</p> : null}
      <LateStatus text={refusal} />

      <p className="text-fg-muted mt-6">{t("sagaSuggest.intro")}</p>

      <Form method="post" reloadDocument className="mt-6 space-y-6">
        <div>
          <label htmlFor="work" className="font-semibold">
            {t("sagaSuggest.workLabel")}
          </label>
          {/* No maxLength: the browser counts an emoji as two (SAG-320). */}
          <input
            id="work"
            name="work"
            type="text"
            required
            defaultValue={values?.work ?? ""}
            aria-describedby="work-hint"
            aria-invalid={
              error === "work_required" || error === "work_too_long"
                ? true
                : undefined
            }
            className={inputClass}
          />
          <p id="work-hint" className="text-fg-muted mt-1 text-sm">
            {t("sagaSuggest.workHint", { max: maxSuggestedWork })}
          </p>
        </div>
        <div>
          <label htmlFor="note" className="font-semibold">
            {t("sagaSuggest.noteLabel")}
          </label>
          <CountedTextarea
            id="note"
            name="note"
            rows={4}
            max={maxSuggestionNote}
            defaultValue={values?.note ?? ""}
            aria-describedby="note-hint"
            aria-invalid={error === "note_too_long" ? true : undefined}
            className={inputClass}
          />
          <p id="note-hint" className="text-fg-muted mt-1 text-sm">
            {t("sagaSuggest.noteHint", { max: maxSuggestionNote })}
          </p>
        </div>
        {error ? (
          <p role="alert" className="text-danger-text text-sm font-semibold">
            {t(`sagaSuggest.errors.${error}`, {
              work: maxSuggestedWork,
              note: maxSuggestionNote,
            })}
          </p>
        ) : null}
        <button type="submit" className={primaryButtonClass}>
          {t("sagaSuggest.submit")}
        </button>
      </Form>
    </main>
  );
}
