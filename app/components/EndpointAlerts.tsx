import { useTranslation } from "react-i18next";
import { Form } from "react-router";

import { secondaryButtonClass } from "~/lib/ui";

/** The boxes of one webhook, as the form sends them: a ticked box is sent and an unticked one is not. */
const boxes = [
  { name: "episodes", label: "episodes", hint: "hint" },
  { name: "volumes", label: "volumes", hint: "volumesHint" },
] as const;

type Props = {
  endpointId: string;
  /** Whether the endpoint asked for `episode.aired` (SAG-28). */
  episodes: boolean;
  /** Whether the endpoint asked for `volume.released` (SAG-103); off until the person ticks it. */
  volumes: boolean;
  busy: boolean;
};

/** The alerts a Discord webhook receives, one box per event (ADR-030, ADR-082). */
export function EndpointAlerts({ endpointId, episodes, volumes, busy }: Props) {
  const { t } = useTranslation();
  const checked = { episodes, volumes };
  return (
    <Form
      method="post"
      // A key with the saved state puts the boxes back as saved after a save.
      key={`${endpointId}:${episodes}:${volumes}`}
      className="mt-3"
    >
      <input type="hidden" name="intent" value="alerts" />
      <input type="hidden" name="id" value={endpointId} />
      <fieldset className="min-w-0">
        <legend className="font-semibold">
          {t("settings.notifications.alerts.legend")}
        </legend>
        {boxes.map((box) => (
          <div
            key={box.name}
            className="mt-2 flex items-start gap-3 [overflow-wrap:anywhere]"
          >
            <input
              id={`${box.name}-${endpointId}`}
              name={box.name}
              value="on"
              type="checkbox"
              defaultChecked={checked[box.name]}
              className="mt-3 h-5 w-5 shrink-0"
              aria-describedby={`${box.name}-hint-${endpointId}`}
            />
            <div className="min-w-0">
              <label
                htmlFor={`${box.name}-${endpointId}`}
                className="inline-block py-2"
              >
                {t(`settings.notifications.alerts.${box.label}`)}
              </label>
              <p
                id={`${box.name}-hint-${endpointId}`}
                className="text-fg-muted text-sm"
              >
                {t(`settings.notifications.alerts.${box.hint}`)}
              </p>
            </div>
          </div>
        ))}
      </fieldset>
      <button
        type="submit"
        disabled={busy}
        className={`${secondaryButtonClass} mt-2`}
      >
        {busy
          ? t("settings.notifications.alerts.saving")
          : t("settings.notifications.alerts.save")}
      </button>
    </Form>
  );
}
