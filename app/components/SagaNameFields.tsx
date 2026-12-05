import { useTranslation } from "react-i18next";

import { inputClass } from "~/lib/ui";

type NameField = "titleEs" | "titleEn";

/** The two names as a form gives them back, and the ones it refused (SAG-326). */
export type SagaNameRefusal = {
  fields: readonly NameField[];
  values: Record<NameField, string>;
};

/**
 * The Spanish and English names of a saga, for the form that creates one and the one that renames
 * it. They have no `maxLength`, since the browser counts an emoji as two and would stop a name at
 * half its limit (SAG-326): the server counts, and a refused form comes back with both names as
 * they were typed, the failing one marked and linked to the message under them.
 */
export function SagaNameFields({
  idPrefix,
  values,
  refusal,
  max,
}: {
  /** Tells the fields of the two forms apart in a page. */
  idPrefix: string;
  /** The names to start with: none to create, the saga's to rename. */
  values: Record<NameField, string>;
  refusal: SagaNameRefusal | null;
  /** The longest name the server accepts, in characters. */
  max: number;
}) {
  const { t } = useTranslation();
  const errorId = `${idPrefix}-names-error`;
  const shown = refusal?.values ?? values;
  const field = (name: NameField, label: string) => {
    const invalid = refusal?.fields.includes(name) ?? false;
    return (
      <label className="block">
        <span className="font-semibold">{label}</span>
        <input
          name={name}
          required
          defaultValue={shown[name]}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          className={inputClass}
        />
      </label>
    );
  };

  return (
    <>
      {field("titleEs", t("admin.sagas.create.titleEs"))}
      {field("titleEn", t("admin.sagas.create.titleEn"))}
      {refusal ? (
        <p
          id={errorId}
          role="alert"
          className="text-danger-text text-sm font-semibold sm:col-span-2"
        >
          {t("admin.sagas.nameError", { max })}
        </p>
      ) : null}
    </>
  );
}
