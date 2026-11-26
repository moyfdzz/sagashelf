// The long texts of the forms, counted as the database counts them. Pure.

/**
 * A browser counts a new line in a textarea as one character for `maxlength` but sends it as
 * `\r\n`, which is two, and the database counts what is saved. Saving `\n` makes the counts agree,
 * so a text the page let the person write is never refused as too long.
 */
export const withNewLines = (text: string) => text.replace(/\r\n?/g, "\n");

/** How many characters a text has, as `char_length` of the database counts them: an emoji is one. */
export const countCharacters = (text: string) => [...text].length;

/**
 * What a form gives back of a text that was typed, at most `max` characters of it: the end of an
 * allowed text is not lost, and a character is never cut in half.
 */
export const typedText = (raw: string, max: number) =>
  [...withNewLines(raw)].slice(0, max).join("");
