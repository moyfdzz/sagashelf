import { useTranslation } from "react-i18next";

type Props = {
  /** The name in the other language of the site that the query matched (SAG-49), if any. */
  value?: { text: string; lang: string } | null;
};

/**
 * The name a search matched when it is not the title shown, in parentheses after the title:
 * "Inside Out (Intensa-Mente)". It carries its own language so a screen reader says it right.
 */
export function OtherTitle({ value }: Props) {
  const { t } = useTranslation();
  if (!value) return null;
  return (
    <span className="text-fg-muted font-normal">
      {" "}
      <span lang={value.lang}>
        {t("search.otherTitle", { title: value.text })}
      </span>
    </span>
  );
}
