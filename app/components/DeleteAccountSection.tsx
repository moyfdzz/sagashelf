import { useTranslation } from "react-i18next";
import { useFetcher } from "react-router";

import { dangerButtonClass, inputClass } from "~/lib/ui";
import type { action as deleteAction } from "~/routes/settings.delete";

/**
 * The section of the settings page that erases the account. The person types their
 * username and ticks a box; the errors of those two fields show next to them, the others above.
 */
export function DeleteAccountSection({ username }: { username: string }) {
  const { t } = useTranslation();
  const deleter = useFetcher<typeof deleteAction>();
  const deleting = deleter.state !== "idle";
  // The last answer is not shown while a new request is in flight: it would still mark a field
  // the person has just corrected (SAG-172).
  const deleteError =
    !deleting && deleter.data && "error" in deleter.data
      ? deleter.data.error
      : null;
  // The two errors of the fields show next to their field; the others show above the form.
  const deleteFormError =
    deleteError === "confirm_mismatch" || deleteError === "understood_required"
      ? null
      : deleteError;

  return (
    <section
      id="delete"
      aria-labelledby="delete-title"
      className="border-danger-edge mt-12 scroll-mt-4 rounded-md border p-6"
    >
      <h2 id="delete-title" className="text-2xl font-bold">
        {t("settings.delete.title")}
      </h2>
      <p className="mt-2">{t("settings.delete.description")}</p>
      <p className="mt-2">{t("settings.delete.usernameFreed")}</p>
      {deleteFormError ? (
        <p
          role="alert"
          className="border-danger-edge bg-danger-bg text-danger-fg mt-4 rounded-md border px-4 py-3 font-semibold"
        >
          {t(`settings.delete.errors.${deleteFormError}`)}
        </p>
      ) : null}
      <deleter.Form
        method="post"
        action="/settings/delete"
        className="mt-4 space-y-4"
      >
        <div>
          <label htmlFor="confirm" className="font-semibold">
            {t("settings.delete.confirmLabel", {
              username,
            })}
          </label>
          <input
            id="confirm"
            name="confirm"
            autoComplete="off"
            required
            aria-invalid={deleteError === "confirm_mismatch" ? true : undefined}
            aria-describedby={
              deleteError === "confirm_mismatch"
                ? "delete-confirm-error"
                : undefined
            }
            className={inputClass}
          />
          {deleteError === "confirm_mismatch" ? (
            <p
              id="delete-confirm-error"
              role="alert"
              className="text-danger-fg mt-1 text-sm font-semibold"
            >
              {t("settings.delete.errors.confirm_mismatch")}
            </p>
          ) : null}
        </div>
        <div>
          <label className="flex min-h-10 items-center gap-2 [overflow-wrap:anywhere]">
            <input
              type="checkbox"
              name="understood"
              required
              aria-invalid={
                deleteError === "understood_required" ? true : undefined
              }
              aria-describedby={
                deleteError === "understood_required"
                  ? "delete-understood-error"
                  : undefined
              }
              className="shrink-0"
            />
            {t("settings.delete.understood")}
          </label>
          {deleteError === "understood_required" ? (
            <p
              id="delete-understood-error"
              role="alert"
              className="text-danger-fg mt-1 text-sm font-semibold"
            >
              {t("settings.delete.errors.understood_required")}
            </p>
          ) : null}
        </div>
        <button type="submit" disabled={deleting} className={dangerButtonClass}>
          {deleting
            ? t("settings.delete.submitting")
            : t("settings.delete.submit")}
        </button>
      </deleter.Form>
    </section>
  );
}
