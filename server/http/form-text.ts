// The free texts of the forms, of the imported files and some of the providers: how they are
// cleaned, cut, and counted as the database counts them. Pure.

/**
 * A browser counts a new line in a textarea as one character for `maxlength` but sends it as
 * `\r\n`, which is two, and the database counts what is saved. Saving `\n` makes the counts agree,
 * so a text the page let the person write is never refused as too long.
 */
export const withNewLines = (text: string) => text.replace(/\r\n?/g, "\n");

/**
 * The most bytes a browser sends for one character of a form: an emoji is four bytes of UTF-8,
 * each written `%XX` in the URL-encoded body (SAG-290). `formBytesFor` builds a limit with it.
 */
const encodedBytesPerCharacter = 12;

/**
 * The byte limit of a form whose long texts add up to `characters` at their longest: every character
 * an emoji, a quarter more so a text a little too long still reaches the field error that keeps it
 * (the page does not stop it, and a refusal over the size gives back nothing), and `room` for the
 * short fields (SAG-299).
 */
export const formBytesFor = (characters: number, room: number) =>
  Math.ceil(characters * 1.25) * encodedBytesPerCharacter + room;

// What is never text (SAG-191): the control codes but the tab and the new line, half of a surrogate
// pair, the bidirectional overrides and isolates (they make text read backwards), the zero width
// space, the word joiner and the byte order mark. Postgres refuses the null character, and half a
// pair inside `jsonb`: an import writes a whole file in one statement.
const notText =
  /(?![\t\n])[\p{Cc}\p{Cs}\u200B\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

// The zero width joiners make two names that differ look the same. The only ones a line keeps are
// those that make one emoji of several (a family, a flag), after the first emoji, which may carry a
// skin tone or the mark that draws it in color.
const joinerOutsideEmoji =
  /\u200C|(?<!\p{Extended_Pictographic}[\p{Emoji_Modifier}\uFE0F]?)\u200D|\u200D(?!\p{Extended_Pictographic})/gu;

// Spaces, marks with nothing to sit on, what a page does not draw and the blank Braille pattern.
const somethingToSee = /[^\s\p{M}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** Trimmed, and empty when nothing of it would be seen. */
const trimmedOrEmpty = (text: string) =>
  somethingToSee.test(text) ? text.trim() : "";

// What a line does not draw and two names that look the same could differ by (SAG-192): the soft
// hyphen, the combining grapheme joiner, the Hangul fillers and the rest of the characters Unicode
// lets a page ignore. Kept where they change what is drawn: the direction marks (the order of
// Hebrew or Arabic next to digits), a variation selector after an emoji (the colored form) or after
// an ideograph (the form of a Japanese or Chinese name), the tags of a flag such as Scotland's, and
// the selectors and the vowel separator of Mongolian. The joiners have their own rule above.
const hiddenInLine =
  /(?!\p{Join_Control})(?![\uFE00-\uFE0F\u{E0100}-\u{E01EF}\u{E0020}-\u{E007F}])(?![\u180B-\u180F\u200E\u200F\u061C])\p{Default_Ignorable_Code_Point}|(?<!\p{Emoji})[\uFE0E\uFE0F]|(?<!\p{Ideographic})[\uFE00-\uFE0D\u{E0100}-\u{E01EF}]|(?<!\u{1F3F4}[\u{E0020}-\u{E007F}]*)[\u{E0020}-\u{E007F}]|(?<!\p{Script=Mongolian})[\u180B-\u180F]/gu;

/**
 * A text of one line that others may read, such as a name or a title: no characters that are not
 * text or that it would not draw, a tab or a new line as a space, and no joiners but those of an
 * emoji. Accents, other scripts and emoji stay.
 */
export const cleanLine = (value: string) =>
  trimmedOrEmpty(
    value
      .replace(/[\t\r\n]/g, " ")
      .replace(notText, "")
      .replace(hiddenInLine, "")
      .replace(joinerOutsideEmoji, ""),
  );

/**
 * A longer text, such as notes or a review: no characters that are not text, and every new line as
 * `\n`. Both joiners stay, since some languages are written with them.
 */
export const cleanLongText = (value: string) =>
  trimmedOrEmpty(withNewLines(value).replace(notText, ""));

// A name that a catalog sends is the spelling of the work, so it loses only what a save refuses or
// what garbles it (SAG-285): half of a surrogate pair, the two direction overrides, the word
// joiner, the byte order mark, and a zero width space that is not between two words. Both zero width
// joiners, the other direction marks and a zero width space between words stay: some languages are
// written with them.
const garbled = /[\p{Cs}\u202D\u202E\u2060\uFEFF]/gu;
const looseZeroWidthSpace =
  /(?<![\p{L}\p{M}\p{N}])\u200B|\u200B(?![\p{L}\p{M}\p{N}])/gu;

// A run of spaces and control codes. Only one that holds a control code is rewritten, so the
// spacing of an ordinary name stays as it is.
const spacesOrControls = /[ \p{Cc}]+/gu;
const control = /\p{Cc}/u;

// Most names have no control code, and looking first spares the work on every space of theirs.
const controlsAsSpaces = (value: string) =>
  control.test(value)
    ? value.replace(spacesOrControls, (run) => (control.test(run) ? " " : run))
    : value;

/**
 * A line from a catalog with those characters taken out and its control codes (the null character,
 * a tab, a new line) as one space with the spaces beside them, so two words stay two. What is left
 * may be nothing to see.
 */
export const repairProviderLine = (value: string) =>
  controlsAsSpaces(value)
    .replace(garbled, "")
    .replace(looseZeroWidthSpace, "")
    .trim();

/** A title or a creator that a catalog sends, or null when nothing of it would be seen. */
export const providerLineOrNull = (value: string | null | undefined) =>
  value ? trimmedOrEmpty(repairProviderLine(value)) || null : null;

/** A synopsis that a catalog sends, with the rule of a long text, or null when there is none. */
export const providerTextOrNull = (value: string | null | undefined) =>
  value ? cleanLongText(value) || null : null;

/** How many characters a text has, as `char_length` of the database counts them: an emoji is one. */
export const countCharacters = (text: string) => [...text].length;

/** At most `max` characters of a text: unlike `slice`, a character is never cut in half. */
export const firstCharacters = (text: string, max: number) =>
  [...text].slice(0, max).join("");

/**
 * What a form gives back of a text that was typed, at most `max` characters of it: the end of an
 * allowed text is not lost.
 */
export const typedText = (raw: string, max: number) =>
  firstCharacters(withNewLines(raw), max);
