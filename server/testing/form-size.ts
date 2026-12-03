/**
 * The `Content-Length` header a browser sends with a URL-encoded form, so a test of the longest form
 * runs both checks of its size: the header (`checkWrite`) and the body that is read (`readFormWithin`).
 * A test of a byte limit sends its costliest form with it (SAG-299).
 */
export const contentLengthOf = (form: Record<string, string>) => ({
  "Content-Length": String(
    new TextEncoder().encode(new URLSearchParams(form).toString()).length,
  ),
});

/** Every character of the form at its costliest: an emoji, twelve bytes once URL-encoded. */
export const emoji = (count: number) => "🎬".repeat(count);
