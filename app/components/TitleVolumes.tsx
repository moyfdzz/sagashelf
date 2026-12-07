import type { ReactElement } from "react";
import { Trans, useTranslation } from "react-i18next";

import { MangaupdatesLink } from "~/components/MangaupdatesLink";
import { WikidataLink } from "~/components/WikidataLink";

/**
 * Where the number came from. The route hands over `VolumeCount` of `server/db/volume-counts.ts`,
 * so a source added there and not here fails the typecheck.
 */
type VolumeSource = "mangaupdates" | "wikidata";

const sourceLinks: Record<VolumeSource, ReactElement> = {
  mangaupdates: <MangaupdatesLink />,
  wikidata: <WikidataLink />,
};

/**
 * The volumes of a manga, 1 to `count` (SAG-68, ADR-081), folded like the seasons of a series, with
 * the source of the number. Only the number is known: no source we may keep has the name of each
 * volume reliably (Open Library was measured and left out).
 */
export function TitleVolumes({
  count,
  source,
}: {
  count: number;
  source: VolumeSource;
}) {
  const { t } = useTranslation();
  const numbers = Array.from({ length: count }, (_, index) => index + 1);

  return (
    <section className="mt-10">
      <h2 className="text-xl font-semibold">{t("media.volumes")}</h2>
      <details className="border-border bg-surface-raised mt-3 rounded-md border">
        <summary className="cursor-pointer px-4 py-3 font-semibold">
          {t("media.volumeCount", { count })}
        </summary>
        <ol className="border-border grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-x-4 gap-y-1 border-t px-4 py-3">
          {numbers.map((number) => (
            <li key={number}>{t("media.volume", { number })}</li>
          ))}
        </ol>
      </details>
      <p className="text-fg-muted mt-3 text-sm">
        <Trans
          i18nKey={`media.volumesSource.${source}`}
          components={{ site: sourceLinks[source] }}
        />
      </p>
    </section>
  );
}
