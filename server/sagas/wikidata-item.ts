// A Wikidata item as a person writes it (SAG-93): alone (`Q42`, any case) or as its address
// (`https://www.wikidata.org/wiki/Q42`, `/entity/`, the mobile site, with a query or a fragment).
// Only those: a title that holds a `Q` and digits ("Q2 de Kung Fu") is a title, and an address of
// another site is not an item. The curation screen and the suggestions read it the same way.
const itemAlone = /^Q([0-9]{1,12})$/i;
const itemAddress =
  /^(?:https?:\/\/)?(?:www\.|m\.)?wikidata\.org\/(?:wiki|entity)\/Q([0-9]{1,12})\/?(?:[?#].*)?$/i;

/** The item the text names (`Q42`), or null when it names none. */
export function wikidataItem(text: string): string | null {
  const trimmed = text.trim();
  const digits = itemAlone.exec(trimmed)?.[1] ?? itemAddress.exec(trimmed)?.[1];
  return digits ? `Q${digits}` : null;
}
