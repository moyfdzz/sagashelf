// The look of what a person presses, in one place. Three kinds, so that they are told apart:
// a hyperlink (on its own: the color of the text, in semibold, amber under the pointer; inside a
// sentence: blue with a thin underline), an option to choose (the tabs and the views, the chosen one
// filled) and an action (a button, even when it is a link to another page). The colors are the design
// tokens, light and dark.

const focus =
  "focus-visible:outline-accent focus-visible:outline-2 focus-visible:outline-offset-2";

/**
 * A button that is only an icon (SAG-113): a square of 40 px, the project minimum for a target
 * (SAG-258; it was 32 px, which the owner chose on 2026-11-08 and which met only the 24 px of WCAG
 * 2.2, 2.5.8). It has no text, so the element that uses it must carry an `aria-label`, and the
 * icon is hidden from a screen reader. The second is for an action that destroys something.
 */
export const iconButtonClass = `border-input-edge bg-surface text-fg ${focus} inline-flex size-10 items-center justify-center rounded-md border hover:brightness-95`;
export const dangerIconButtonClass = `border-danger-edge bg-danger-bg text-danger-fg ${focus} inline-flex size-10 items-center justify-center rounded-md border hover:brightness-95`;

/**
 * The same as `iconButtonClass`, for the buttons that are pressed in a column on a phone (the move
 * and remove buttons of the titles of a list). It can be turned off.
 */
export const largeIconButtonClass = `border-input-edge bg-surface text-fg ${focus} inline-flex size-10 items-center justify-center rounded-md border hover:brightness-95 disabled:opacity-50`;

export const primaryButtonClass = `bg-accent text-accent-fg ${focus} max-w-full rounded-md [overflow-wrap:anywhere] px-4 py-2 font-semibold transition hover:brightness-95 disabled:opacity-60`;

/**
 * A link on its own (the footer, "Back to my library", the titles of a list, the counts of a
 * profile): the color of the text, in semibold, with no underline, which turns amber under the
 * pointer and under the keyboard focus (SAG-114). A list or a line of links is understood as links by
 * where it is, as the links of the header are. No transition for a person who asked for less motion.
 * Inside a sentence use `textLinkClass`. It is a target of 40 px, like a button (SAG-258), and never
 * wider than its container: `anywhere` lets a long word with no spaces (a username) break inside
 * the flex box, which `break-word` does not.
 */
export const linkClass = `text-fg font-semibold ${focus} inline-flex min-h-10 max-w-full items-center rounded-sm [overflow-wrap:anywhere] transition-colors duration-150 hover:text-link-hover focus-visible:text-link-hover motion-reduce:transition-none`;

/**
 * A link inside a sentence: blue, a thin underline a little apart from the text, and amber under the
 * pointer and the focus. Without the line the blue is only 2.56:1 against the text around it on the
 * light page and 2.11:1 on the dark one, and 3:1 is needed to tell a link from its text without a
 * line (WCAG 1.4.1). A link that stands on its own is not in a sentence: it uses `linkClass`.
 */
export const textLinkClass = `text-accent ${focus} rounded-sm transition-colors duration-150 hover:text-link-hover focus-visible:text-link-hover motion-reduce:transition-none underline decoration-1 underline-offset-4`;

// The arrow is drawn by the style and not written in the text, so it is the same in both
// languages. It says "" as its alternative text, so a screen reader does not read it, and it is an
// inline block so the underline does not run under it. The classes are written whole because the
// style generator only knows the ones it can read in the code.

/** A link that leads somewhere else in the site: "View the title page →". */
export const forwardLinkClass = `${linkClass} after:ml-1 after:inline-block after:content-['→'_/_'']`;

/** A link that leaves the site: "View on TMDB ↗". */
export const externalLinkClass = `${linkClass} after:ml-1 after:inline-block after:content-['↗'_/_'']`;

export const secondaryButtonClass = `border-input-edge bg-surface text-fg ${focus} max-w-full rounded-md [overflow-wrap:anywhere] border px-4 py-2 font-semibold hover:brightness-95`;

/**
 * An action that deletes something (SAG-98): the same size as every other button, so a row of
 * buttons is even, and told apart by its color, the danger one, not by being smaller.
 */
export const dangerButtonClass = `border-danger-edge bg-danger-bg text-danger-fg ${focus} max-w-full rounded-md [overflow-wrap:anywhere] border px-4 py-2 font-semibold hover:brightness-95 disabled:opacity-60`;

/** A small button inside a line or a card, like the "+1": the same edge as the others, less text, and still 40 px high (SAG-258). */
export const smallButtonClass = `border-input-edge bg-surface text-fg ${focus} min-h-10 max-w-full rounded-md [overflow-wrap:anywhere] border px-2.5 py-0.5 text-sm font-semibold hover:brightness-95 disabled:opacity-60`;

// What the two link-buttons share, so that they do not drift apart.
const linkButton = `${secondaryButtonClass} inline-block`;

/** A link to another page that acts as a button: the same look, as a box that sits in the line. */
export const secondaryLinkClass = `${linkButton} min-w-fit text-center`;

/**
 * The same link for a label that is long: its text may wrap, even inside a long word, and the box
 * never grows past its container, so on a 320 px screen it does not push the page wider than the
 * screen (SAG-228). A short label keeps `secondaryLinkClass`. The e2e tests import this file, so it
 * must not import anything.
 */
export const wrappingSecondaryLinkClass = `${linkButton} text-center break-words`;

/** One of several tabs: the chosen one is filled, the others have a border. */
export const tabClass = (selected: boolean) =>
  `${focus} inline-flex min-h-10 max-w-full items-center rounded-md border px-3 py-1.5 font-semibold [overflow-wrap:anywhere] transition-colors ${
    selected
      ? "bg-accent text-accent-fg border-transparent"
      : "border-border text-fg hover:border-accent"
  }`;

/**
 * One of the options of a group that sits inside a shared border (see `segmentedGroupClass`). Less
 * padding on a phone, so the three views of the library fit in one row at 320 px.
 */
export const segmentClass = (selected: boolean) =>
  `${focus} flex min-h-10 items-center px-2 py-1.5 font-semibold whitespace-nowrap transition-colors sm:px-3 ${
    selected ? "bg-accent text-accent-fg" : "text-fg hover:bg-surface-raised"
  }`;

/** The options wrap to a second row where one does not hold them: a wide font on a small phone. */
export const segmentedGroupClass =
  "border-border inline-flex flex-wrap overflow-hidden rounded-md border";

/**
 * A text field or a select of a form: the same edge as the buttons, with the label above it. At
 * least 40 px like every control: a select's own height is the system's, 37 px on Linux (SAG-222).
 */
export const inputClass =
  "border-input-edge bg-surface text-fg focus-visible:outline-accent mt-1 block min-h-10 w-full rounded-md border px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2";
