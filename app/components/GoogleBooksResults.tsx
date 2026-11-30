import { useTranslation } from "react-i18next";

import { linkClass } from "~/lib/ui";

/** A book only Google Books found, as the search route hands it to the page (SAG-67). */
export type GoogleBookRow = {
  volumeId: string;
  title: string;
  authors: string[];
  year: number | null;
  /** Its cover through our image proxy, or null. */
  poster: string | null;
  /** Its page at Google Books, which Google requires every result to link to. */
  googleHref: string;
  /** The page of the same book here (found on Open Library by its ISBN), or null. */
  href: string | null;
  /** Why it has no page here, when `href` is null. */
  missing: "no_isbn" | "not_in_open_library" | "open_library_down" | null;
};

/**
 * The books of Google Books, apart from every other result and in the order Google gave them, with
 * the "powered by Google" logo next to them: Google's branding rules ask for all three (read
 * 2026-11-30, ADR-073). Nothing here can add a book to a library, because nothing of Google Books
 * is saved; a book that is also on Open Library opens that page instead.
 */
export function GoogleBooksResults({ books }: { books: GoogleBookRow[] }) {
  const { t } = useTranslation();
  if (books.length === 0) return null;

  return (
    <section aria-labelledby="google-books-heading" className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="google-books-heading" className="text-xl font-semibold">
          {t("search.google.heading")}
        </h2>
        {/* The logo is dark on a clear background, so it keeps a white one in the dark theme too. */}
        <span className="inline-flex rounded bg-white px-2 py-1">
          <img
            src="/powered-by-google.png"
            alt={t("search.google.logoAlt")}
            width={62}
            height={30}
          />
        </span>
      </div>
      <p className="text-fg-muted mt-2">{t("search.google.intro")}</p>
      <ul className="mt-4 space-y-3">
        {books.map((book) => (
          <li
            key={book.volumeId}
            className="border-border bg-surface-raised flex gap-4 rounded-md border p-4"
          >
            {book.poster ? (
              <img
                src={book.poster}
                alt={t("media.posterAlt", { title: book.title })}
                width={56}
                height={84}
                loading="lazy"
                className="h-[84px] w-14 shrink-0 rounded object-cover"
              />
            ) : (
              <div
                aria-hidden="true"
                className="bg-border h-[84px] w-14 shrink-0 rounded"
              />
            )}
            <div className="min-w-0">
              <p className="text-lg font-semibold">
                {/* `/media/open` only redirects, so it is a whole page load (routes rule). */}
                {book.href ? (
                  <a href={book.href} className={linkClass}>
                    {book.title}
                  </a>
                ) : (
                  <span className="[overflow-wrap:anywhere]">{book.title}</span>
                )}
                {book.year ? (
                  <span className="text-fg-muted font-normal">
                    {" "}
                    {t("search.year", { year: book.year })}
                  </span>
                ) : null}
              </p>
              {book.authors.length > 0 ? (
                <p className="text-fg-muted text-sm">
                  {t("search.by", { names: book.authors.join(", ") })}
                </p>
              ) : null}
              {book.missing ? (
                <p className="text-fg-muted mt-1 text-sm">
                  {t(`search.google.missing.${book.missing}`)}
                </p>
              ) : null}
              <p className="mt-1">
                <a
                  href={book.googleHref}
                  rel="noreferrer"
                  className={linkClass}
                  aria-label={t("search.google.viewLabel", {
                    title: book.title,
                  })}
                >
                  {t("search.google.view")}
                </a>
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
