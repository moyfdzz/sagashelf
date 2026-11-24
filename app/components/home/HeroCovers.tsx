import { Pause, Play } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { FormatCard, sagaFormats } from "~/components/home/FormatCard";
import { iconButtonClass } from "~/lib/ui";

/**
 * The four covers of the hero, each a famous title of its format (SAG-278), tilted, each floating
 * up and down at its own pace for as long as the page is open (`home-bob` in app/app.css). Motion
 * that starts by itself and lasts more than 5 s needs a way to stop it (WCAG 2.2.2), so a button
 * pauses and resumes it. A person who asked for less motion gets still covers and no button. The
 * covers are only a picture: hidden from a screen reader.
 */
export function HeroCovers() {
  const { t } = useTranslation();
  const [paused, setPaused] = useState(false);
  const Icon = paused ? Play : Pause;

  return (
    <div className="relative hidden justify-center lg:flex">
      <div
        aria-hidden="true"
        data-paused={paused ? "" : undefined}
        className="home-bobbing grid w-80 -rotate-6 grid-cols-2 gap-4"
      >
        {sagaFormats.map((format, index) => (
          <div
            key={format}
            className={index % 2 === 1 ? "h-52 translate-y-8" : "h-52"}
          >
            <div className="home-bob h-full">
              <FormatCard
                format={format}
                title={t(`home.hero.covers.${format}`)}
              />
            </div>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => setPaused((value) => !value)}
        aria-label={paused ? t("home.hero.resume") : t("home.hero.pause")}
        className={`${iconButtonClass} absolute right-0 bottom-0 motion-reduce:hidden`}
      >
        <Icon aria-hidden="true" className="size-5" />
      </button>
    </div>
  );
}
