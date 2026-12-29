import {
  BookMarked,
  BookOpen,
  Clapperboard,
  MonitorPlay,
  Tv,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

/** The five formats of the drawn covers of the home (SAG-277, series since SAG-279). */
export const sagaFormats = [
  "manga",
  "anime",
  "movie",
  "series",
  "book",
] as const;
export type SagaFormat = (typeof sagaFormats)[number];

// Each format is drawn as its object on a shelf (SAG-278): a slim manga volume with a narrow spine, a
// hardcover book with a wide one, a TV for an anime, a strip of film for a movie and a tablet with the
// progress bar of a streaming player for a series (SAG-279). The outer box
// (`shell`) is the object; the inner one (`face`) is the cover or the screen, in the colors of its
// content type (app/app.css). The dark of the TV and the film is the header's, whose text colors are
// already checked against it. Whole class names: Tailwind only generates what it can read.
const looks: Record<
  SagaFormat,
  { icon: LucideIcon; shell: string; face: string; dot: string }
> = {
  manga: {
    icon: BookOpen,
    shell:
      "border-border border-l-type-manga-dot rounded-l-sm rounded-r-md border border-l-4",
    face: "from-type-manga-bg text-type-manga-fg rounded-r-md",
    dot: "bg-type-manga-dot",
  },
  anime: {
    icon: Tv,
    shell: "ring-border rounded-xl bg-(--header-bg) p-1.5 ring-1",
    face: "from-type-anime-bg text-type-anime-fg rounded-md",
    dot: "bg-type-anime-dot",
  },
  movie: {
    icon: Clapperboard,
    // The holes of the film run down both edges.
    shell:
      "ring-border rounded-md bg-(--header-bg) px-3 py-1.5 ring-1 before:absolute before:inset-y-1.5 before:left-1 before:w-1 before:bg-[repeating-linear-gradient(to_bottom,var(--header-muted)_0_4px,transparent_4px_9px)] before:content-[''] after:absolute after:inset-y-1.5 after:right-1 after:w-1 after:bg-[repeating-linear-gradient(to_bottom,var(--header-muted)_0_4px,transparent_4px_9px)] after:content-['']",
    face: "from-type-movie-bg text-type-movie-fg rounded-sm",
    dot: "bg-type-movie-dot",
  },
  series: {
    icon: MonitorPlay,
    // A thinner frame than the TV's and no antennas; the progress bar is drawn below the screen.
    shell: "ring-border rounded-lg bg-(--header-bg) p-1 ring-1",
    face: "from-type-series-bg text-type-series-fg rounded-sm",
    dot: "bg-type-series-dot",
  },
  book: {
    icon: BookMarked,
    shell:
      "border-border border-l-type-book-dot rounded-l-sm rounded-r-md border border-l-[10px]",
    face: "from-type-book-bg text-type-book-fg rounded-r-md",
    dot: "bg-type-book-dot",
  },
};

const sizes = {
  regular: {
    face: "p-3",
    label: "text-sm",
    icon: "size-10 sm:size-12",
    title: "text-sm",
  },
  small: {
    face: "p-1.5 sm:p-2",
    label: "text-xs",
    icon: "size-7",
    title: "text-xs",
  },
};

/**
 * A drawn cover of one format of a story: the object of its format, the type with its dot, a large
 * icon and a title. Not a real poster, so the home needs no database and no image from a provider. It
 * fills the box it is given. Titles are kept short so they fit a phone (SAG-278); a longer one stops
 * at two lines. `small` is for three covers side by side on a phone.
 */
export function FormatCard({
  format,
  title,
  size = "regular",
}: {
  format: SagaFormat;
  title: string;
  size?: keyof typeof sizes;
}) {
  const { t } = useTranslation();
  const { icon: Icon, shell, face, dot } = looks[format];
  const scale = sizes[size];

  return (
    <div className={`relative flex h-full flex-col shadow-md ${shell}`}>
      <div
        className={`to-surface-raised flex min-h-0 flex-1 flex-col justify-between bg-linear-to-br ${face} ${scale.face}`}
      >
        <span
          className={`flex min-w-0 items-center gap-1.5 font-semibold [overflow-wrap:anywhere] ${scale.label}`}
        >
          <span
            aria-hidden="true"
            className={`size-2 shrink-0 rounded-full ${dot}`}
          />
          {t(`media.kinds.${format}`)}
        </span>
        <Icon aria-hidden="true" className={`self-center ${scale.icon}`} />
        <span
          className={`text-fg line-clamp-2 font-medium [overflow-wrap:anywhere] ${scale.title}`}
        >
          {title}
        </span>
      </div>
      {/* The two antennas of the TV, which tell it apart from the series tablet at a glance: the TV
          has its mark above, the tablet its progress bar below. They rise from one point above the
          frame, as in its icon, and are short enough to stay inside the margin the shelf animations
          leave around a cover. */}
      {format === "anime" ? (
        <>
          <span
            aria-hidden="true"
            className="absolute bottom-full left-1/2 h-5 w-1 origin-bottom -translate-x-1/2 -rotate-40 rounded-full bg-fg-muted"
          />
          <span
            aria-hidden="true"
            className="absolute bottom-full left-1/2 h-5 w-1 origin-bottom -translate-x-1/2 rotate-40 rounded-full bg-fg-muted"
          />
        </>
      ) : null}
      {/* The progress bar of the player of the tablet, partly watched. */}
      {format === "series" ? (
        <span
          aria-hidden="true"
          className="mx-1 mt-1 h-1 shrink-0 rounded-full bg-(--header-muted)"
        >
          <span className="bg-type-series-dot block h-full w-2/5 rounded-full" />
        </span>
      ) : null}
    </div>
  );
}
