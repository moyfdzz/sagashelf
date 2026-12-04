import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { applyTheme, nextTheme, type Theme } from "~/lib/theme";

const darkQuery = "(prefers-color-scheme: dark)";

function subscribeToSystem(onChange: () => void) {
  const query = window.matchMedia(darkQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

const systemIsDark = () => window.matchMedia(darkQuery).matches;
// The server cannot know the system setting. It says the next mode of a light system, and the
// browser corrects it right after the page loads (the page itself follows the system through CSS).
const serverSystemIsDark = () => false;

// What the button says: the mode now and the one a press gives, one whole sentence each, so every
// language can word it its own way (typed keys, no pieces).
const labels = {
  system: {
    light: "theme.button.systemToLight",
    dark: "theme.button.systemToDark",
  },
  light: {
    system: "theme.button.lightToSystem",
    dark: "theme.button.lightToDark",
  },
  dark: {
    system: "theme.button.darkToSystem",
    light: "theme.button.darkToLight",
  },
} as const;

const announcements = {
  system: "theme.announce.system",
  light: "theme.announce.light",
  dark: "theme.announce.dark",
} as const;

function labelOf(chosen: Theme | null, next: Theme | null) {
  if (chosen === null) return labels.system[next === "dark" ? "dark" : "light"];
  if (chosen === "light")
    return labels.light[next === "dark" ? "dark" : "system"];
  return labels.dark[next === "light" ? "light" : "system"];
}

/**
 * The mode of the page, in three steps (SAG-226): the system's, light and dark, each press moving to
 * the next (`nextTheme`). It starts from the person's saved choice; with none it follows the system.
 * The icon is the mode chosen (a screen for the system's), and the label says the mode now and the
 * one a press gives, for a screen reader and as the hover.
 */
export function ThemeSwitch({ saved }: { saved: Theme | null }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<Theme | null>(saved);
  // What a press is announced as. Empty until then, so nothing is said when the page loads.
  const [announced, setAnnounced] = useState("");
  const systemDark = useSyncExternalStore(
    subscribeToSystem,
    systemIsDark,
    serverSystemIsDark,
  );
  const next = nextTheme(chosen, systemDark);
  const label = t(labelOf(chosen, next));

  function press() {
    setChosen(next);
    applyTheme(next);
    // A changed label on the focused button is not read by every screen reader: say the new mode.
    setAnnounced(t(announcements[next ?? "system"]));
  }

  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={press}
        className="border-input-edge text-fg-muted hover:text-accent hover:bg-fg/10 focus-visible:outline-accent flex size-10 items-center justify-center rounded-md border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        {chosen === "dark" ? (
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            className="size-5"
            fill="currentColor"
          >
            <path d="M17.3 11.9A7.5 7.5 0 0 1 8.1 2.7a.75.75 0 0 0-1-.9 8.5 8.5 0 1 0 11.1 11.1.75.75 0 0 0-.9-1Z" />
          </svg>
        ) : chosen === "light" ? (
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            className="size-5"
            fill="currentColor"
          >
            <path d="M10 14a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-12a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 10 2Zm0 13a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 10 15Zm8-5a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1 0-1.5h1.5A.75.75 0 0 1 18 10ZM5 10a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1 0-1.5h1.5A.75.75 0 0 1 5 10Zm9.66-4.66a.75.75 0 0 1 0 1.06l-1.06 1.06a.75.75 0 1 1-1.06-1.06l1.06-1.06a.75.75 0 0 1 1.06 0ZM7.46 12.54a.75.75 0 0 1 0 1.06L6.4 14.66a.75.75 0 1 1-1.06-1.06l1.06-1.06a.75.75 0 0 1 1.06 0Zm7.2 2.12a.75.75 0 0 1-1.06 0l-1.06-1.06a.75.75 0 1 1 1.06-1.06l1.06 1.06a.75.75 0 0 1 0 1.06ZM7.46 7.46a.75.75 0 0 1-1.06 0L5.34 6.4A.75.75 0 0 1 6.4 5.34l1.06 1.06a.75.75 0 0 1 0 1.06Z" />
          </svg>
        ) : (
          <svg
            aria-hidden="true"
            viewBox="0 0 20 20"
            className="size-5"
            fill="currentColor"
          >
            <path d="M3 4.75C3 3.78 3.78 3 4.75 3h10.5c.97 0 1.75.78 1.75 1.75v7.5c0 .97-.78 1.75-1.75 1.75H11v1.5h2.25a.75.75 0 0 1 0 1.5h-6.5a.75.75 0 0 1 0-1.5H9V14H4.75C3.78 14 3 13.22 3 12.25v-7.5Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .14.11.25.25.25h10.5c.14 0 .25-.11.25-.25v-7.5a.25.25 0 0 0-.25-.25H4.75Z" />
          </svg>
        )}
      </button>
      <span aria-live="polite" className="sr-only">
        {announced}
      </span>
    </>
  );
}
