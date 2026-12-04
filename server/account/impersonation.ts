// Names that would pass for the site or for the people who run it (SAG-192). One rule for the
// username and the name shown, so a person cannot be "Soporte" in one and "soporte" in the other.
// Pure, no imports, so the unit tests read every case.

/** The name of the site: refused anywhere in a name, "Saga Shelf Fans" and `sagashe1f_mx` too. */
const brand = "sagashelf";

/**
 * Words that speak for the site: refused as a word of their own ("Admin Juan", `juan_admin`), in
 * the plural ("Moderadores"), or spelled with gaps ("S o p o r t e Juan", "Ad Min"), but not inside
 * another word ("Badminton", "Supporter").
 */
const roleWords = [
  "admin",
  "administrador",
  "administradora",
  "administracion",
  "administration",
  "administrator",
  "moderador",
  "moderadora",
  "moderacion",
  "moderator",
  "moderation",
  "mod",
  "soporte",
  "support",
  "staff",
  "oficial",
  "official",
  "sistema",
  "system",
  "seguridad",
  "security",
];

/** Common words that only pass for the site when they are the whole name ("Team", not "Team Rocket"). */
const wholeNameWords = [
  "equipo",
  "team",
  "contacto",
  "contact",
  "ayuda",
  "help",
];

// Characters that look like a letter, read as that letter: digits and signs (`adm1n`), the dotless
// i, and the Cyrillic and Greek letters drawn like a Latin one, small or capital (the text is in
// lower case by then, so a capital Cyrillic T is read through its small form). `l` and `i` are read
// the same, since a capital I and a small l look alike in many fonts.
const lookAlikes: Record<string, string> = {
  "0": "o",
  "1": "i",
  "|": "i",
  "!": "i",
  "3": "e",
  "4": "a",
  "@": "a",
  "5": "s",
  $: "s",
  "7": "t",
  l: "i",
  "\u0430": "a", // Cyrillic
  "\u0435": "e", // Cyrillic
  "\u043E": "o", // Cyrillic
  "\u0440": "p", // Cyrillic
  "\u0441": "c", // Cyrillic
  "\u0443": "y", // Cyrillic
  "\u0445": "x", // Cyrillic
  "\u0456": "i", // Cyrillic
  "\u0455": "s", // Cyrillic
  "\u0458": "j", // Cyrillic
  "\u0501": "d", // Cyrillic
  "\u03B1": "a", // Greek
  "\u03BF": "o", // Greek
  "\u03B9": "i", // Greek
  "\u0442": "t", // Cyrillic, capital drawn as T
  "\u043C": "m", // Cyrillic, capital drawn as M
  "\u043D": "h", // Cyrillic, capital drawn as H
  "\u043A": "k", // Cyrillic
  "\u0432": "b", // Cyrillic, capital drawn as B
  "\u03BD": "n", // Greek, capital drawn as N
  "\u03BC": "m", // Greek, capital drawn as M
  "\u03C4": "t", // Greek, capital drawn as T
  "\u03BA": "k", // Greek
  "\u03C1": "p", // Greek
  "\u03B5": "e", // Greek, capital drawn as E
  "\u03B7": "h", // Greek, capital drawn as H
  "\u0131": "i", // Latin dotless i
};
// The keys of `lookAlikes` as one class. None of them is special inside a class.
const lookAlike = new RegExp(`[${Object.keys(lookAlikes).join("")}]`, "gu");

/** Lower case, no accents and no characters that draw nothing. */
const plain = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");

const readLookAlikes = (text: string) =>
  text.replace(lookAlike, (c) => lookAlikes[c] ?? c);

/** The words of a text, with a run of one-letter words joined into one: "S o p o r t e" is one. */
function wordsOf(text: string): string[] {
  const words: string[] = [];
  let run = "";
  for (const word of text.split(/[^\p{L}\p{N}]+/u)) {
    if (word === "") continue;
    if ([...word].length === 1) {
      run += word;
      continue;
    }
    if (run !== "") words.push(run);
    run = "";
    words.push(word);
  }
  if (run !== "") words.push(run);
  return words;
}

const brandKey = readLookAlikes(brand);
const roleKeys = new Set(roleWords.map(readLookAlikes));
const wholeKeys = new Set(
  [...roleWords, ...wholeNameWords].map(readLookAlikes),
);

/** A word of the team, also in the plural. */
const isRoleWord = (word: string) =>
  roleKeys.has(word) ||
  (word.endsWith("s") && roleKeys.has(word.slice(0, -1))) ||
  (word.endsWith("es") && roleKeys.has(word.slice(0, -2)));

/** Each word, and each two neighbors written together ("Saga Shelf", "Ad Min"). */
const withNeighbors = (words: string[]) => [
  ...words,
  ...words.slice(1).map((word, i) => `${words[i]}${word}`),
];

/**
 * Whether a username or a name shown would pass for the site or its team. The text is read twice:
 * with digits and signs read as the letters they look like (`adm1n`, `$oporte`), and with every
 * digit and sign as a gap between words (`admin2024`, "Admin!"). A common word is refused only in
 * the first reading, so "Team 7" and "Help!" stay names.
 */
export function passesForTheSite(text: string): boolean {
  const base = plain(text);
  const asLetters = wordsOf(readLookAlikes(base));
  const asWords = wordsOf(base.replace(/[^\p{L}]+/gu, " ")).map(readLookAlikes);
  if (wholeKeys.has(asLetters.join(""))) return true;
  return [asLetters, asWords].some((words) =>
    withNeighbors(words).some(
      (word) => word.includes(brandKey) || isRoleWord(word),
    ),
  );
}
