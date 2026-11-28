import { useTranslation } from "react-i18next";
import { Link } from "react-router";

export type PosterGridEntry = {
  /** The page of the title, or null for a title with no page (a custom one, SAG-19): plain text. */
  href: string | null;
  title: string;
  score: number | null;
  poster: string | null;
  /** A line under the title, when the list has something to say about each one (SAG-23). */
  note?: string;
  /**
   * The address has no page of its own, it redirects (`/media/open`): a move inside the page asks
   * for the data of a page and cannot follow it, so it is a plain link that loads the whole page.
   */
  wholePage?: boolean;
};

/** The titles of a profile as a grid of posters, with the title and the score under each one. */
export function PosterGrid({
  entries,
  ordered = false,
}: {
  entries: PosterGridEntry[];
  /** A ranking: drawn as an ordered list, so a screen reader says the place of each title. */
  ordered?: boolean;
}) {
  const { t } = useTranslation();
  const List = ordered ? "ol" : "ul";
  return (
    <List className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6">
      {entries.map((entry, index) => {
        const link = (
          <>
            {entry.poster ? (
              // The title is written under it, so a screen reader skips the picture.
              <span aria-hidden="true" className="block">
                <img
                  src={entry.poster}
                  alt={t("media.posterAlt", { title: entry.title })}
                  width={185}
                  height={278}
                  loading="lazy"
                  className="border-border aspect-[2/3] w-full rounded-md border object-cover"
                />
              </span>
            ) : (
              <div
                aria-hidden="true"
                className="bg-border aspect-[2/3] w-full rounded-md"
              />
            )}
            <span className="mt-1 block text-sm font-semibold break-words">
              {entry.title}
            </span>
          </>
        );
        return (
          <li key={entry.href ?? `text-${index}`}>
            {entry.href === null ? (
              <div className="block">{link}</div>
            ) : entry.wholePage ? (
              <a href={entry.href} className="block">
                {link}
              </a>
            ) : (
              <Link to={entry.href} className="block">
                {link}
              </Link>
            )}
            {entry.note ? (
              <span className="text-fg-muted block text-sm">{entry.note}</span>
            ) : null}
            {entry.score ? (
              <span className="text-fg-muted text-sm">
                {t("library.card.scoreShort", { score: entry.score })}
              </span>
            ) : null}
          </li>
        );
      })}
    </List>
  );
}
