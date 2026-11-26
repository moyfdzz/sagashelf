import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { inputClass, smallButtonClass } from "~/lib/ui";

type Props = {
  /** The zone saved in the profile, or null when the person has not chosen one. */
  value: string | null;
  /** The zone names the server knows, so the server and the browser draw the same list. */
  zones: string[];
  error: string | null;
};

const noop = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const noZone = () => null;

/** "America/Mexico_City" reads as "America/Mexico City". */
const zoneLabel = (zone: string) => zone.replaceAll("_", " ");

/**
 * The time zone of the profile (SAG-214, ADR-067). It decides which day is saved when a title is
 * started or finished, and the zone times are shown in (ADR-068). While "not chosen" is selected,
 * a button offers the browser's zone; the field never changes by itself, so "not chosen" stays a
 * choice and nothing the person picked before the page loaded is replaced. Nothing is stored until
 * they press Save.
 */
export function TimeZoneField({ value, zones, error }: Props) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState(value ?? "");
  // Null on the server and while hydrating, so the button only exists with JavaScript.
  const browser = useSyncExternalStore(noop, browserZone, noZone);
  const suggestion =
    selected === "" && browser !== null && zones.includes(browser)
      ? browser
      : null;
  // A saved zone that this runtime no longer lists is still shown, so a save does not drop it.
  const options = value && !zones.includes(value) ? [value, ...zones] : zones;

  return (
    <div>
      <label htmlFor="timeZone" className="font-semibold">
        {t("settings.profile.timeZone")}
      </label>
      <select
        id="timeZone"
        name="timeZone"
        value={selected}
        onChange={(event) => setSelected(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={`timeZone-hint${error ? " timeZone-error" : ""}`}
        className={inputClass}
      >
        <option value="">{t("settings.profile.timeZoneNone")}</option>
        {options.map((zone) => (
          <option key={zone} value={zone}>
            {zoneLabel(zone)}
          </option>
        ))}
      </select>
      <p id="timeZone-hint" className="text-fg-muted mt-1 text-sm">
        {t("settings.profile.timeZoneHint")}
      </p>
      {suggestion ? (
        <button
          type="button"
          onClick={() => setSelected(suggestion)}
          className={`${smallButtonClass} mt-2 max-w-full text-left [overflow-wrap:anywhere]`}
        >
          {t("settings.profile.timeZoneUseBrowser", {
            zone: zoneLabel(suggestion),
          })}
        </button>
      ) : null}
      {error ? (
        <p
          id="timeZone-error"
          className="text-danger-text mt-1 text-sm font-semibold"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
