import type { MediaKind } from "../providers/types";

export const queryMinLength = 2;
export const queryMaxLength = 100;

/** The kinds the search offers today. Books and manga join when their providers exist (SAG-14). */
export const searchTypes = [
  "anime",
  "movie",
  "series",
  "book",
  "manga",
] as const;
export type SearchType = (typeof searchTypes)[number];

// The kinds a provider-less search can still be asked for, for the database part.
export const mediaKindsOf = (type: SearchType | undefined): MediaKind[] =>
  type ? [type] : [...searchTypes];

/** The controls that separate words or lines: each becomes a space. */
// eslint-disable-next-line no-control-regex -- finding these controls is the point
const separators = /[\t\n\v\f\r\u{1c}-\u{1f}\u{85}\u{2028}\u{2029}]/gu;
/**
 * What draws nothing: the characters Unicode says to ignore when they cannot be shown (a zero width
 * space, a soft hyphen, a direction mark) and the other controls. The joiners are kept for now.
 */
const ignorable =
  /(?!\p{Join_Control})[\p{Default_Ignorable_Code_Point}\p{Cc}]/gu;
/**
 * A joiner that joins nothing a word needs: one at the start or after a space, a digit or another
 * joiner, and one after a Latin letter, which never takes one.
 */
const strayJoiner =
  /(?<![\p{L}\p{M}\p{Extended_Pictographic}])\p{Join_Control}|(?<=\p{Script=Latin}\p{M}*)\p{Join_Control}/gu;

/**
 * The query without the characters that draw nothing, so "dune" with a zero width space is the
 * same search, the same question to the providers and the same answer kept (SAG-189). A tab or a
 * new line becomes a space. A zero width joiner stays after a letter of another writing system or
 * after its mark, where it is part of a word in Persian and in the writing systems of India, also at
 * the end of a word (SAG-286), and inside an emoji; it goes anywhere else. Each step is one pass.
 */
export const withoutInvisible = (query: string): string =>
  query
    .replace(separators, " ")
    .replace(ignorable, "")
    .replace(strayJoiner, "");

/** Runs of spaces turned into one, with none at the ends. */
const tidySpaces = (text: string) => text.replace(/\s+/gu, " ").trim();

// Marks are removed by the letter they follow: in most writing systems a mark is part of the
// letter or of the word (SAG-286).
const latinMarks = /(?<=\p{Script=Latin}\p{M}*)\p{M}/gu;
const latinOrGreekMarks =
  /(?<=[\p{Script=Latin}\p{Script=Greek}]\p{M}*)\p{M}/gu;
const arabicOrHebrewMarks =
  /(?<=[\p{Script=Arabic}\p{Script=Hebrew}]\p{M}*)\p{M}/gu;
/** The two dots that turn the Cyrillic "е" into "ё". */
const dotsOfYo = /(?<=\u{435})\u{308}/gu;
/** An accent that no letter took when the text was put together, such as a Russian stress mark. */
const looseAccent = /[\u{300}-\u{36f}]/gu;
/** A letter or sign of any writing system but the Latin one. */
const otherScript = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
/** A Latin letter with the marks that follow it. */
const latinLetter = /\p{Script=Latin}\p{M}*/gu;
/**
 * Runs of the forms that only say how a character is drawn: half and full width, and the shapes of
 * Arabic letters (without the signs there that stand for whole words).
 */
const drawnForms = /[\u{ff00}-\u{ffef}\u{fb50}-\u{fdcf}\u{fe70}-\u{fefc}]+/gu;
/** An invisible character that picks how the sign before it is drawn, such as in an emoji. */
const variationSelectors = /\p{Variation_Selector}/gu;
/** The zero width characters that say whether two letters join. */
const joiners = /\p{Join_Control}/gu;

const without = (text: string, marks: RegExp) =>
  text.normalize("NFD").replace(marks, "").normalize("NFC");

/**
 * NFC, leaving as typed each character that NFC alone would rewrite (several letters of Bengali
 * and Devanagari): a catalog may hold either writing and compare the characters as they are.
 */
function composed(text: string): string {
  let done = "";
  let run = "";
  for (const character of text) {
    if (character.normalize("NFC") === character) {
      run += character;
    } else {
      done += run.normalize("NFC") + character;
      run = "";
    }
  }
  return done + run.normalize("NFC");
}

/**
 * The query as the search compares it: Unicode NFKC, lowercase, with runs of spaces turned into
 * one, and without the accents that the database also ignores: those of Latin and Greek letters,
 * the dots of "ё" and a stress mark on its own. "  Pokémon   Ｇｏ " becomes "pokemon go". Every
 * other mark stays and the text is put together again (NFC), so "ガンダム", "원피스" and "दंगल"
 * come out as they went in.
 */
export function normalizeQuery(query: string): string {
  const folded = withoutInvisible(query)
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFD")
    .replace(latinOrGreekMarks, "")
    .replace(dotsOfYo, "")
    .normalize("NFC")
    .replace(looseAccent, "")
    .replace(variationSelectors, "");
  return tidySpaces(folded);
}

/** Without the marks of Arabic and Hebrew letters, which a title is often written without. */
export const withoutOptionalMarks = (text: string) =>
  without(text, arabicOrHebrewMarks);

/** `providerQuery` for a text with letters of another writing system. */
function asWritten(query: string): string {
  const text = query
    .replace(drawnForms, (run) => run.normalize("NFKC"))
    .toLowerCase();
  return composed(text).replace(latinLetter, (letter) =>
    without(letter, latinMarks),
  );
}

/**
 * What the providers are asked, and what their answer is kept by: lowercase, tidy spaces, and
 * without the accents of Latin letters. A query in Latin letters goes through NFKC, as always. In
 * other writing systems a catalog compares the characters it holds, and NFKC and even NFC rewrite
 * some (a Thai vowel, several letters of Bengali), after which TMDB finds nothing: only half and
 * full width and the shapes of Arabic letters are made plain, and separate letters are put together.
 */
export function providerQuery(query: string): string {
  const clean = withoutInvisible(query);
  const text = otherScript.test(clean)
    ? asWritten(clean)
    : without(clean.normalize("NFKC").toLowerCase(), latinMarks);
  return tidySpaces(text.replace(variationSelectors, ""));
}

/**
 * The ways of writing a query that our database looks for. It folds each of them and the saved
 * titles with the same function, and a title is stored as its source wrote it, so one form is not
 * enough: the compared one; the text as typed, for a title written in a form NFKC or NFC would
 * change; the compared one in its decomposed form, for a title stored that way; without the
 * Arabic and Hebrew marks; and without joiners, for a title written without them. The database
 * folds capitals and Latin accents itself, so a typed text in Latin letters that differs only in
 * those is left out. Empty when there is nothing to look for.
 */
export function localQueryForms(query: string): string[] {
  const compared = normalizeQuery(query);
  if (compared === "") return [];
  const typed = withoutInvisible(query).trim();
  const repeats =
    !otherScript.test(typed) &&
    without(typed.toLowerCase(), latinMarks) === compared;
  const forms = [
    compared,
    ...(repeats ? [] : [typed]),
    compared.normalize("NFD"),
    withoutOptionalMarks(compared),
    compared.replace(joiners, ""),
  ];
  return [...new Set(forms)].filter((form) => form !== "");
}

/**
 * Whether a query is longer than the search takes, counted as typed and as the search uses it:
 * NFKC can turn one character into eighteen (U+FDFA), and that text is what the providers are asked
 * and what their answer is kept by (SAG-189). The text as typed is counted first, so a long one is
 * refused before any of it is normalized.
 */
export const queryTooLong = (query: string): boolean =>
  [...query.trim()].length > queryMaxLength ||
  [normalizeQuery(query), providerQuery(query)].some(
    (text) => [...text].length > queryMaxLength,
  );

/** Too short to search: fewer letters than the minimum once normalized (only invisible ones, say). */
export const queryTooShort = (query: string): boolean =>
  [...normalizeQuery(query)].length < queryMinLength;

/**
 * The longest start of a query the search takes, in whole characters: what a page shows back when
 * the query was too long, so a second try runs (SAG-189).
 */
export function fitQuery(query: string): string {
  const characters = [...query.trim()].slice(0, queryMaxLength);
  while (characters.length > 0 && queryTooLong(characters.join(""))) {
    characters.pop();
  }
  return characters.join("");
}

/**
 * The search type a text names, or undefined for anything else ("all"). Plain code, not a Zod
 * schema: the search page imports this file, and a schema built here would put Zod in its
 * JavaScript (SAG-314).
 */
export const searchTypeOf = (value: string | null): SearchType | undefined =>
  searchTypes.find((type) => type === value);

/**
 * Trigram similarity between 0 and 1, the same idea as `pg_trgm`: the share of three-letter
 * pieces the two texts have in common. Used to order results that come from different places.
 */
export function similarity(a: string, b: string): number {
  const pieces = (text: string) => {
    const padded = `  ${text} `;
    const set = new Set<string>();
    for (let i = 0; i + 3 <= padded.length; i += 1) {
      set.add(padded.slice(i, i + 3));
    }
    return set;
  };
  if (a === "" || b === "") return 0;
  const left = pieces(a);
  const right = pieces(b);
  let shared = 0;
  for (const piece of left) if (right.has(piece)) shared += 1;
  return shared / (left.size + right.size - shared);
}
