import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { FormatCard, sagaFormats } from "~/components/home/FormatCard";
import { forwardLinkClass } from "~/lib/ui";

/**
 * What a saga is, told by the scroll (SAG-277). The four covers start as one stacked deck; as the
 * visitor scrolls, the scene stays on the screen while they spread into their places, a shelf grows
 * under them and the caption appears. All of it is CSS (`home-saga` and the rest in app/app.css): a
 * browser without scroll-driven animations, or a person who asked for less motion, sees the shelf as
 * it ends, in a section of normal height.
 */
export function SagaStory() {
  const { t } = useTranslation();

  return (
    <section aria-labelledby="home-saga" className="home-saga">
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
      <div className="home-saga-stage py-12">
        <div className="container mx-auto px-4">
          <ul
            aria-label={t("home.saga.example")}
            className="mx-auto grid max-w-3xl grid-cols-2 gap-4 sm:grid-cols-4"
          >
            {sagaFormats.map((format) => (
              <li key={format} className="home-fan h-36 sm:h-56">
                <FormatCard format={format} />
              </li>
            ))}
          </ul>
          <div
            aria-hidden="true"
            className="home-shelf bg-accent mx-auto mt-3 h-2 max-w-3xl rounded-full"
          />
          <div className="home-caption mt-4 flex flex-col items-center gap-1 text-center">
            <p className="text-lg font-semibold">{t("home.saga.shelf")}</p>
            <Link to="/sagas" className={forwardLinkClass}>
              {t("home.saga.explore")}
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
