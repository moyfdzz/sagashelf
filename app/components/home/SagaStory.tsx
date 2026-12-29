import { useTranslation } from "react-i18next";
import { useLocalizedPath } from "~/lib/use-localized-path";
import { Link } from "react-router";

import { FormatCard, type SagaFormat } from "~/components/home/FormatCard";
import { useRevealOnView } from "~/components/home/useRevealOnView";
import { forwardLinkClass } from "~/lib/ui";

type Shelf = {
  name: string;
  covers: { format: SagaFormat; title: string }[];
};

/**
 * What a saga is, as a small bookcase that plays by itself when it comes into view (SAG-277,
 * SAG-278). Three famous sagas, each with only the formats it really has: a saga groups whatever a
 * story has, two formats or more. On each shelf the covers start as one stacked pile and are dealt
 * into their places; then the shelf grows and its caption appears (`home-fan`, `home-shelf` and
 * `home-caption` in app/app.css). Each shelf plays when it comes into view, so on a phone, where
 * they are one under the other, each is seen playing; side by side they play one after the other.
 */
export function SagaStory() {
  const { t } = useTranslation();
  const lp = useLocalizedPath();
  const shelves: Shelf[] = [
    {
      name: t("home.saga.naruto.name"),
      covers: [
        { format: "manga", title: t("home.saga.naruto.manga") },
        { format: "anime", title: t("home.saga.naruto.anime") },
        { format: "movie", title: t("home.saga.naruto.movie") },
      ],
    },
    {
      name: t("home.saga.dune.name"),
      covers: [
        { format: "book", title: t("home.saga.dune.book") },
        { format: "movie", title: t("home.saga.dune.movie") },
        { format: "series", title: t("home.saga.dune.series") },
      ],
    },
    {
      name: t("home.saga.onePunchMan.name"),
      covers: [
        { format: "manga", title: t("home.saga.onePunchMan.manga") },
        { format: "anime", title: t("home.saga.onePunchMan.anime") },
      ],
    },
  ];

  return (
    <section aria-labelledby="home-saga">
      <div className="container mx-auto px-4 pt-16">
        <h2
          id="home-saga"
          className="text-3xl font-bold tracking-tight text-balance"
        >
          {t("home.saga.title")}
        </h2>
        <p className="text-fg-muted mt-3 max-w-2xl text-lg">
          {t("home.saga.body")}
        </p>
      </div>
      <div className="py-12">
        <div className="container mx-auto px-4">
          <ul
            aria-label={t("home.saga.examples")}
            className="grid grid-cols-1 justify-items-center gap-10 lg:grid-cols-3"
          >
            {shelves.map((shelf) => (
              <ShelfRow key={shelf.name} {...shelf} />
            ))}
          </ul>
          <div className="mt-8 flex justify-center">
            <Link to={lp("/sagas")} className={forwardLinkClass}>
              {t("home.saga.explore")}
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

/** One shelf of the bookcase: its covers, the shelf and a caption that counts them. */
function ShelfRow({ name, covers }: Shelf) {
  const { t } = useTranslation();
  const [row, reveal] = useRevealOnView<HTMLLIElement>();

  return (
    <li
      ref={row}
      data-reveal={reveal}
      className="home-shelf-row w-fit max-w-full"
    >
      {/* The gap comes from the same variable that places the pile (app/app.css). Three covers of
          5.75rem fit a 320 px phone exactly. Where they do not fit (large text, SAG-342) the three
          shrink by the same amount, so the pile still lines up. */}
      <ul aria-label={name} className="flex justify-center gap-(--fan-gap)">
        {covers.map(({ format, title }) => (
          <li
            key={format}
            className="home-fan h-36 w-[5.75rem] min-w-0 sm:w-28"
          >
            <FormatCard size="small" format={format} title={title} />
          </li>
        ))}
      </ul>
      <div
        aria-hidden="true"
        className="home-shelf bg-accent mt-2 h-2 w-full rounded-full"
      />
      <p className="home-caption mt-2 text-center font-semibold">
        {t("home.saga.shelf", { name, count: covers.length })}
      </p>
    </li>
  );
}
