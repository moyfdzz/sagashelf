import { Pin, PinOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Form } from "react-router";

import { linkClass, secondaryButtonClass } from "~/lib/ui";

type Props = {
  pinned: boolean;
  saving: boolean;
};

/**
 * Pins this favorite to the profile, after the ones already pinned, or takes it off (SAG-275). A
 * form of its own, like the favorite button, so it works without JavaScript; the words say what
 * pressing it does. Next to it, the page where the pinned favorites are put in order.
 */
export function PinButton({ pinned, saving }: Props) {
  const { t } = useTranslation();
  const Icon = pinned ? PinOff : Pin;
  return (
    <>
      <Form method="post">
        <input type="hidden" name="intent" value="pin" />
        <input type="hidden" name="pin" value={pinned ? "off" : "on"} />
        <button
          type="submit"
          disabled={saving}
          className={`${secondaryButtonClass} inline-flex min-h-10 items-center gap-2`}
        >
          <Icon aria-hidden="true" className="text-fg-muted size-5" />
          {pinned
            ? t("library.editor.pin.remove")
            : t("library.editor.pin.add")}
        </button>
      </Form>
      {/* A session page: a plain link (ADR-018). */}
      <a href="/library/favorites/order" className={linkClass}>
        {t("library.editor.pin.order")}
      </a>
    </>
  );
}
