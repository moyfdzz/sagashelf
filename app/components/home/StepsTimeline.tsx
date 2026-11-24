import { Search } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { chipClass, chosenChipClass, mockClass } from "~/components/home/mock";
import { useRevealOnView } from "~/components/home/useRevealOnView";
import { useFormatters } from "~/lib/format";

// A small drawing of the app under each step. Only a picture: hidden from a screen reader, which
// reads the title and the text of the step.

function SearchMock() {
  const { t } = useTranslation();
  return (
    <div className={mockClass}>
      <div className="border-input-edge flex items-center gap-2 rounded-md border px-2 py-1.5">
        <Search className="text-fg-muted size-4 shrink-0" />
        {t("home.mock.query")}
      </div>
      <ul className="mt-2 space-y-1">
        <li className="bg-surface-raised rounded px-2 py-1 font-medium">
          {t("home.mock.result")}
        </li>
        <li className="text-fg-muted rounded px-2 py-1">
          {t("home.mock.resultMovie")}
        </li>
      </ul>
    </div>
  );
}

function StatusMock() {
  const { t } = useTranslation();
  return (
    <div className={`${mockClass} flex flex-wrap gap-2`}>
      <span className={chosenChipClass}>{t("library.status.in_progress")}</span>
      <span className={chipClass}>{t("library.status.planned")}</span>
      <span className={chipClass}>{t("library.status.completed")}</span>
    </div>
  );
}

function ProgressMock() {
  const { t } = useTranslation();
  const { formatNumber } = useFormatters();
  return (
    <div className={mockClass}>
      <p className="font-medium">
        {t("home.mock.episode", {
          current: formatNumber(7),
          total: formatNumber(12),
        })}
      </p>
      <div className="bg-border mt-2 h-2 rounded-full">
        <div className="home-progress bg-accent h-2 w-7/12 origin-left rounded-full" />
      </div>
    </div>
  );
}

/**
 * How it works, as three numbered steps joined by a line, each with a drawing of the app. The steps
 * come up one after the other when the list comes into view, and the progress bar fills.
 */
export function StepsTimeline() {
  const { t } = useTranslation();
  const { formatNumber } = useFormatters();
  const [box, reveal] = useRevealOnView<HTMLDivElement>();
  const steps: { title: string; body: string; mock: ReactNode }[] = [
    {
      title: t("home.steps.search"),
      body: t("home.steps.searchBody"),
      mock: <SearchMock />,
    },
    {
      title: t("home.steps.add"),
      body: t("home.steps.addBody"),
      mock: <StatusMock />,
    },
    {
      title: t("home.steps.track"),
      body: t("home.steps.trackBody"),
      mock: <ProgressMock />,
    },
  ];

  return (
    <div ref={box} data-reveal={reveal}>
      <ol className="mt-10 grid grid-cols-1 gap-10 sm:grid-cols-3 sm:gap-6">
        {steps.map(({ title, body, mock }, index) => {
          const number = formatNumber(index + 1, { minimumIntegerDigits: 2 });
          return (
            // The line runs from this number toward the next step; the last step has none.
            <li
              key={title}
              className="home-reveal relative sm:after:absolute sm:after:top-5 sm:after:-right-4 sm:after:left-14 sm:after:h-0.5 sm:after:bg-border sm:after:content-[''] last:after:hidden"
            >
              <span
                aria-hidden="true"
                className="bg-accent text-accent-fg inline-flex size-10 items-center justify-center rounded-full font-bold tabular-nums"
              >
                {number}
              </span>
              <h3 className="mt-4 text-xl font-semibold">{title}</h3>
              <p className="text-fg-muted mt-1">{body}</p>
              <div aria-hidden="true" className="mt-4">
                {mock}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
