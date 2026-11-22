import { useTranslation } from "react-i18next";
import { Form } from "react-router";

import { secondaryButtonClass } from "~/lib/ui";

type Props = {
  favorite: boolean;
  saving: boolean;
};

/**
 * The button that marks this title as a favorite or takes it out (SAG-112). It is a form of its
 * own, so it works without JavaScript; the words say what pressing it does, and the heart is filled
 * while the title is a favorite.
 */
export function FavoriteButton({ favorite, saving }: Props) {
  const { t } = useTranslation();
  return (
    <Form method="post" className="mt-4">
      <input type="hidden" name="intent" value="favorite" />
      <input type="hidden" name="favorite" value={favorite ? "off" : "on"} />
      <button
        type="submit"
        disabled={saving}
        className={`${secondaryButtonClass} inline-flex min-h-10 items-center gap-2`}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill={favorite ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={favorite ? "text-danger-text" : "text-fg-muted"}
        >
          <path d="M12 20.5s-7.5-4.6-9.4-9.3C1.4 8.1 3.3 4.5 6.9 4.5c2 0 3.4 1.1 4.1 2.4h2c.7-1.3 2.1-2.4 4.1-2.4 3.6 0 5.5 3.6 4.3 6.7-1.9 4.7-9.4 9.3-9.4 9.3Z" />
        </svg>
        {favorite
          ? t("library.editor.favorite.remove")
          : t("library.editor.favorite.add")}
      </button>
    </Form>
  );
}
