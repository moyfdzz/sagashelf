import {
  BookMarked,
  BookOpen,
  Clapperboard,
  Tv,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

/** The four formats of the example saga of the home (SAG-277), in the order a story often grows. */
export const sagaFormats = ["manga", "anime", "movie", "book"] as const;
export type SagaFormat = (typeof sagaFormats)[number];

// The colors of each content type (app/app.css). Whole class names: Tailwind only generates what it
// can read in the code.
const looks: Record<
  SagaFormat,
  { icon: LucideIcon; card: string; dot: string }
> = {
  manga: {
    icon: BookOpen,
    card: "from-type-manga-bg text-type-manga-fg",
    dot: "bg-type-manga-dot",
  },
  anime: {
    icon: Tv,
    card: "from-type-anime-bg text-type-anime-fg",
    dot: "bg-type-anime-dot",
  },
  movie: {
    icon: Clapperboard,
    card: "from-type-movie-bg text-type-movie-fg",
    dot: "bg-type-movie-dot",
  },
  book: {
    icon: BookMarked,
    card: "from-type-book-bg text-type-book-fg",
    dot: "bg-type-book-dot",
  },
};

/**
 * A drawn cover of one format of a story: the type with its dot, a large icon and a title. Not a
 * real poster, so the home needs no database and no image from a provider. It fills the box it is
 * given. Titles are kept short so they fit a phone (SAG-278); a longer one stops at two lines.
 */
export function FormatCard({
  format,
  title,
}: {
  format: SagaFormat;
  title: string;
}) {
  const { t } = useTranslation();
  const { icon: Icon, card, dot } = looks[format];

  return (
    <div
      className={`border-border to-surface-raised flex h-full flex-col justify-between rounded-xl border bg-linear-to-br p-3 shadow-md ${card}`}
    >
      <span className="flex items-center gap-1.5 text-sm font-semibold">
        <span aria-hidden="true" className={`size-2 rounded-full ${dot}`} />
        {t(`media.kinds.${format}`)}
      </span>
      <Icon aria-hidden="true" className="size-10 self-center sm:size-12" />
      <span className="text-fg line-clamp-2 text-sm font-medium">{title}</span>
    </div>
  );
}
