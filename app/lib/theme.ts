const themes = ["light", "dark"] as const;
export type Theme = (typeof themes)[number];

const cookieName = "theme";
const oneYear = 60 * 60 * 24 * 365;

/** The mode the person chose with the switch, or null when they have not chosen one. */
export function readTheme(cookieHeader: string | null): Theme | null {
  for (const part of (cookieHeader ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name !== cookieName) continue;
    const value = rest.join("=");
    return themes.find((theme) => theme === value) ?? null;
  }
  return null;
}

/**
 * The choice that follows a press of the theme button (SAG-226): from the system to the mode the
 * system does not show (so the first press always changes the page), then to the system's own mode
 * kept even if the system changes, then back to following the system. Null is "follow the system".
 */
export function nextTheme(
  chosen: Theme | null,
  systemDark: boolean,
): Theme | null {
  const system: Theme = systemDark ? "dark" : "light";
  if (chosen === null) return system === "dark" ? "light" : "dark";
  return chosen === system ? null : system;
}

/**
 * The cookie that keeps the choice, in the form `document.cookie` takes. A preference and not
 * tracking, like the language cookie. `Secure` is added on https, which is every real visit.
 * Following the system again expires it, so the server writes no mode (SAG-226).
 */
export function themeCookie(theme: Theme | null, secure: boolean): string {
  const lifetime = theme ? oneYear : 0;
  return `${cookieName}=${theme ?? ""}; Path=/; Max-Age=${lifetime}; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/**
 * Shows the mode now, and keeps the choice so the server draws the same mode next time. With no
 * mode the attribute goes, and the CSS follows the system again.
 */
export function applyTheme(theme: Theme | null) {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  document.cookie = themeCookie(theme, window.location.protocol === "https:");
}
