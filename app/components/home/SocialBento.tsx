import {
  ListPlus,
  MessageSquareText,
  ShieldCheck,
  Star,
  User,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { chipClass, chosenChipClass, mockClass } from "~/components/home/mock";
import { useRevealOnView } from "~/components/home/useRevealOnView";

// A small drawing of the app in each tile. Only a picture: hidden from a screen reader.

function ReviewMock() {
  const { t } = useTranslation();
  return (
    <div className={mockClass}>
      <div className="text-chart-4 flex gap-0.5">
        {[1, 2, 3, 4].map((star) => (
          <Star key={star} className="size-4 fill-current" />
        ))}
        <Star className="size-4" />
      </div>
      <p className="mt-2 italic">{t("home.mock.review")}</p>
      <p className="text-fg-muted mt-1">{t("home.mock.reviewer")}</p>
    </div>
  );
}

function ListMock() {
  const { t } = useTranslation();
  // Whole class names, so Tailwind generates them.
  const covers = [
    "bg-type-manga-bg",
    "bg-type-anime-bg",
    "bg-type-movie-bg",
    "bg-type-book-bg",
  ];
  return (
    <div className={mockClass}>
      <div className="flex gap-2">
        {covers.map((cover) => (
          <span
            key={cover}
            className={`border-border h-14 w-10 rounded border ${cover}`}
          />
        ))}
      </div>
      <p className="mt-2 font-medium">{t("home.mock.list")}</p>
    </div>
  );
}

function PeopleMock() {
  const { t } = useTranslation();
  const avatars = [
    "bg-type-anime-bg text-type-anime-fg",
    "bg-type-movie-bg text-type-movie-fg",
    "bg-type-book-bg text-type-book-fg",
  ];
  return (
    <div className={`${mockClass} flex flex-wrap items-center gap-3`}>
      <div className="flex flex-wrap -space-x-2">
        {avatars.map((avatar) => (
          <span
            key={avatar}
            className={`ring-surface inline-flex size-9 items-center justify-center rounded-full ring-2 ${avatar}`}
          >
            <User className="size-4" />
          </span>
        ))}
      </div>
      <p className="font-medium">{t("home.mock.followers")}</p>
    </div>
  );
}

function PrivacyMock() {
  const { t } = useTranslation();
  return (
    <div className={`${mockClass} flex flex-wrap gap-2`}>
      <span className={chipClass}>
        {t("settings.profile.privacyOptions.public")}
      </span>
      <span className={chosenChipClass}>
        {t("settings.profile.privacyOptions.friends")}
      </span>
      <span className={chipClass}>
        {t("settings.profile.privacyOptions.private")}
      </span>
    </div>
  );
}

type Tile = {
  icon: LucideIcon;
  title: string;
  body: string;
  mock: ReactNode;
  /** A whole class name: how many columns the tile takes on a wide screen. */
  span: string;
};

/**
 * The social side as a bento grid: four tiles of two widths, each with a drawing of the app. They
 * come up one after the other when the grid comes into view.
 */
export function SocialBento() {
  const { t } = useTranslation();
  const [box, reveal] = useRevealOnView<HTMLDivElement>();
  const tiles: Tile[] = [
    {
      icon: MessageSquareText,
      title: t("home.social.reviews"),
      body: t("home.social.reviewsBody"),
      mock: <ReviewMock />,
      span: "sm:col-span-2",
    },
    {
      icon: ListPlus,
      title: t("home.social.lists"),
      body: t("home.social.listsBody"),
      mock: <ListMock />,
      span: "sm:col-span-1",
    },
    {
      icon: Users,
      title: t("home.social.follow"),
      body: t("home.social.followBody"),
      mock: <PeopleMock />,
      span: "sm:col-span-1",
    },
    {
      icon: ShieldCheck,
      title: t("home.social.privacy"),
      body: t("home.social.privacyBody"),
      mock: <PrivacyMock />,
      span: "sm:col-span-2",
    },
  ];

  return (
    <div ref={box} data-reveal={reveal}>
      <ul className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {tiles.map(({ icon: Icon, title, body, mock, span }) => (
          <li
            key={title}
            className={`home-reveal bg-surface-raised border-border flex flex-col justify-between gap-4 rounded-2xl border p-6 ${span}`}
          >
            <div>
              <h3 className="flex items-center gap-2 text-lg font-semibold [overflow-wrap:anywhere]">
                <Icon aria-hidden="true" className="text-accent size-5" />
                {title}
              </h3>
              <p className="text-fg-muted mt-1">{body}</p>
            </div>
            <div aria-hidden="true">{mock}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}
