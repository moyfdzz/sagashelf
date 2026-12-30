import { useTranslation } from "react-i18next";

import { useFormatters } from "~/lib/format";

type Props = {
  /** What changed elsewhere, in the words of the page. */
  intro: string;
  /** The labels of the fields where the page does not hold what is saved now: at least one. */
  fields: string[];
};

/**
 * Says that a form was not saved because what it edits changed in another tab or device since the
 * page was opened (SAG-365). The form below still holds what the person typed; saving it again is
 * their choice to replace the other change, so the notice names what would be replaced.
 */
export function StaleFormNotice({ intro, fields }: Props) {
  const { t } = useTranslation();
  const { formatList } = useFormatters();

  return (
    <div
      role="alert"
      className="border-danger-edge bg-danger-bg text-danger-fg mt-6 space-y-2 rounded-md border px-4 py-3"
    >
      <p className="font-semibold">{intro}</p>
      <p>{t("staleForm.differs", { fields: formatList(fields) })}</p>
      <p>{t("staleForm.again")}</p>
    </div>
  );
}
