import { useTranslation } from "react-i18next";

import { StaleFormNotice } from "~/components/StaleFormNotice";
import type { LibraryEntryData } from "~/routes/library.$mediaId";
import type { Field } from "./shared";

type Props = {
  intro: string;
  /** The fields of the form where the page does not hold what is saved now. */
  fields: readonly Field[];
  /** What the progress counts on the page, which names two of the fields. */
  unit: LibraryEntryData["entry"]["progressUnit"];
};

/** The notice of an entry form that was not saved, with each field named as its label names it. */
export function StaleEntryNotice({ intro, fields, unit }: Props) {
  const { t } = useTranslation();
  const label = (field: Field) =>
    field === "progress"
      ? unit
        ? t("library.editor.progressRead", { context: unit })
        : t("library.editor.progress")
      : field === "progressTotal"
        ? t("library.editor.progressTotal", { context: unit ?? "pages" })
        : field === "status" ||
            field === "progressUnit" ||
            field === "score" ||
            field === "startedAt" ||
            field === "finishedAt" ||
            field === "notes" ||
            field === "visibility"
          ? t(`library.editor.${field}`)
          : null;

  return (
    <StaleFormNotice
      intro={intro}
      fields={fields.map(label).filter((name) => name !== null)}
    />
  );
}
