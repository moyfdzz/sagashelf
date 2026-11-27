// The free texts of the forms, of the imported files and some of the providers: how they are
// cleaned, cut, and counted as the database counts them. Pure.

/**
 * A browser counts a new line in a textarea as one character for `maxlength` but sends it as
 * `\r\n`, which is two, and the database counts what is saved. Saving `\n` makes the counts agree,
 * so a text the page let the person write is never refused as too long.
 */
export const withNewLines = (text: string) => text.replace(/\r\n?/g, "\n");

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

/**
 * A text of one line that others may read, such as a name or a title: no characters that are not
 * text, a tab or a new line as a space, and no joiners but those of an emoji. Accents, other
 * scripts and emoji stay.
 */
export const cleanLine = (value: string) =>
  trimmedOrEmpty(
    value
      .replace(/[\t\r\n]/g, " ")
      .replace(notText, "")
      .replace(joinerOutsideEmoji, ""),
  );

/**
 * A longer text, such as notes or a review: no characters that are not text, and every new line as
 * `\n`. Both joiners stay, since some languages are written with them.
 */
export const cleanLongText = (value: string) =>
  trimmedOrEmpty(withNewLines(value).replace(notText, ""));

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
