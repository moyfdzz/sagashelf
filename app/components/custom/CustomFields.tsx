import { useTranslation } from "react-i18next";

import { inputClass } from "~/lib/ui";

type Kind = "anime" | "movie" | "series" | "book" | "manga";

export type CustomValues = {
  title: string;
  kind: string;
  year: string;
  parts: string;
  suggest: boolean;
};

type CustomLimits = {
  kinds: readonly Kind[];
  maxTitle: number;
  minYear: number;
  maxYear: number;
  maxParts: number;
};

/**
 * The fields of a custom title (SAG-19), for the form that adds one and the form that changes one:
 * the title, its kind, the year, how many parts it has and whether to suggest it. The limits come
 * from the route, which knows the server's rules. `invalid` marks the fields after a refusal.
 */
export function CustomFields({
  values,
  limits,
  invalid,
}: {
  values: CustomValues;
  limits: CustomLimits;
  invalid: boolean;
}) {
  const { t } = useTranslation();
  const chosen = limits.kinds.find((kind) => kind === values.kind) ?? "book";
  const marked = invalid ? true : undefined;

  return (
    <>
      <div>
        <label htmlFor="custom-title" className="font-semibold">
          {t("custom.fields.title")}
        </label>
        <input
          id="custom-title"
          name="title"
          required
          // No maxLength: the browser counts an emoji as two; the server judges and gives the title
          // back whole with its limit in the message (SAG-320).
          autoComplete="off"
          defaultValue={values.title}
          aria-describedby="custom-title-hint"
          aria-invalid={marked}
          className={inputClass}
        />
        <p id="custom-title-hint" className="text-fg-muted mt-1 text-sm">
          {t("custom.fields.titleHint", { max: limits.maxTitle })}
        </p>
      </div>

      <div>
        <label htmlFor="custom-kind" className="font-semibold">
          {t("custom.fields.kind")}
        </label>
        <select
          id="custom-kind"
          name="kind"
          defaultValue={chosen}
          className={inputClass}
        >
          {limits.kinds.map((kind) => (
            <option key={kind} value={kind}>
              {t(`media.kinds.${kind}`)}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="custom-year" className="font-semibold">
          {t("custom.fields.year")}
        </label>
        <input
          id="custom-year"
          name="year"
          inputMode="numeric"
          pattern="[0-9]{4}"
          maxLength={4}
          autoComplete="off"
          defaultValue={values.year}
          aria-describedby="custom-year-hint"
          aria-invalid={marked}
          className={inputClass}
        />
        <p id="custom-year-hint" className="text-fg-muted mt-1 text-sm">
          {t("custom.fields.yearHint", {
            min: limits.minYear,
            max: limits.maxYear,
          })}
        </p>
      </div>

      <div>
        <label htmlFor="custom-parts" className="font-semibold">
          {t("custom.fields.parts")}
        </label>
        <input
          id="custom-parts"
          name="parts"
          inputMode="numeric"
          pattern="[0-9]{1,4}"
          maxLength={4}
          autoComplete="off"
          defaultValue={values.parts}
          aria-describedby="custom-parts-hint"
          aria-invalid={marked}
          className={inputClass}
        />
        <p id="custom-parts-hint" className="text-fg-muted mt-1 text-sm">
          {t("custom.fields.partsHint", { max: limits.maxParts })}
        </p>
      </div>

      <div className="flex items-start gap-2">
        <input
          id="custom-suggest"
          name="suggest"
          value="on"
          type="checkbox"
          defaultChecked={values.suggest}
          aria-describedby="custom-suggest-hint"
          className="mt-3 h-5 w-5 shrink-0"
        />
        <div>
          <label
            htmlFor="custom-suggest"
            className="inline-block py-2 font-semibold"
          >
            {t("custom.fields.suggest")}
          </label>
          <p id="custom-suggest-hint" className="text-fg-muted text-sm">
            {t("custom.fields.suggestHint")}
          </p>
        </div>
      </div>
    </>
  );
}
