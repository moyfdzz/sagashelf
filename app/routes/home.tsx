import {
  BookmarkPlus,
  ChartColumn,
  ListPlus,
  MessageSquareText,
  Search,
  ShieldCheck,
  Upload,
  Users,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, useRouteLoaderData } from "react-router";

import type { Route } from "./+types/home";
import { FormatCard, sagaFormats } from "~/components/home/FormatCard";
import { FeatureList, HomeSection } from "~/components/home/HomeSection";
import { SagaStory } from "~/components/home/SagaStory";
import { SearchBox } from "~/components/SearchBox";
import {
  primaryButtonClass,
  secondaryButtonClass,
  wrappingSecondaryLinkClass,
} from "~/lib/ui";
import { getInstance } from "~/middleware/i18next";
import type { loader as rootLoader } from "~/root";

export function loader({ context }: Route.LoaderArgs) {
  const { t } = getInstance(context);
  return { title: t("app.name"), description: t("home.description") };
}

export function meta({ loaderData }: Route.MetaArgs) {
  return [
    { title: loaderData?.title },
    { name: "description", content: loaderData?.description },
  ];
}

const primaryLinkClass = `${primaryButtonClass} inline-block`;

/**
 * The landing page (SAG-277): what SagaShelf is, told top to bottom. It reads no database, so it
 * draws the same with none (Lighthouse measures it so). Whether someone is signed in comes from the
 * root, which reads it for the header already: a visitor is asked to create an account, a person with
 * a session is sent to their library. Links to a session page and to sign-up are plain anchors
 * (ADR-018).
 */
export default function Home() {
  const { t } = useTranslation();
  const signedIn =
    useRouteLoaderData<typeof rootLoader>("root")?.signedIn ?? false;

  const mainAction = signedIn ? (
    <a href="/library" className={primaryLinkClass}>
      {t("nav.library")}
    </a>
  ) : (
    <a href="/sign-up" className={primaryLinkClass}>
      {t("nav.signUp")}
    </a>
  );

  return (
    <main>
      <section className="container mx-auto grid grid-cols-1 items-center gap-12 px-4 py-16 lg:grid-cols-2 lg:py-24">
        <div>
          <p className="text-accent font-semibold">{t("home.hero.eyebrow")}</p>
          <h1 className="mt-2 text-4xl font-bold tracking-tight text-balance sm:text-5xl">
            {t("home.hero.title")}
          </h1>
          <p className="text-fg-muted mt-4 max-w-xl text-lg">
            {t("home.description")}
          </p>
          <SearchBox initialQuery="" type={undefined} />
          <div className="mt-6 flex flex-wrap gap-3">
            {mainAction}
            <Link to="/trending" className={wrappingSecondaryLinkClass}>
              {t("home.hero.explore")}
            </Link>
          </div>
        </div>
        {/* The same covers as the saga below, tilted and floating: only a picture. */}
        <div aria-hidden="true" className="hidden justify-center lg:flex">
          <div className="home-float grid w-80 -rotate-6 grid-cols-2 gap-4">
            {sagaFormats.map((format, index) => (
              <div
                key={format}
                className={index % 2 === 1 ? "h-52 translate-y-8" : "h-52"}
              >
                <FormatCard format={format} />
              </div>
            ))}
          </div>
        </div>
      </section>

      <SagaStory />

      <HomeSection id="home-steps" title={t("home.steps.title")}>
        <FeatureList
          ordered
          columns="sm:grid-cols-3"
          features={[
            {
              icon: Search,
              title: t("home.steps.search"),
              body: t("home.steps.searchBody"),
            },
            {
              icon: BookmarkPlus,
              title: t("home.steps.add"),
              body: t("home.steps.addBody"),
            },
            {
              icon: ChartColumn,
              title: t("home.steps.track"),
              body: t("home.steps.trackBody"),
            },
          ]}
        />
      </HomeSection>

      <HomeSection id="home-social" title={t("home.social.title")}>
        <FeatureList
          columns="sm:grid-cols-2 lg:grid-cols-4"
          features={[
            {
              icon: MessageSquareText,
              title: t("home.social.reviews"),
              body: t("home.social.reviewsBody"),
            },
            {
              icon: ListPlus,
              title: t("home.social.lists"),
              body: t("home.social.listsBody"),
            },
            {
              icon: Users,
              title: t("home.social.follow"),
              body: t("home.social.followBody"),
            },
            {
              icon: ShieldCheck,
              title: t("home.social.privacy"),
              body: t("home.social.privacyBody"),
            },
          ]}
        />
      </HomeSection>

      <HomeSection
        id="home-import"
        title={t("home.import.title")}
        intro={t("home.import.body")}
      >
        <a
          href="/settings/import"
          className={`${secondaryButtonClass} mt-6 inline-flex max-w-full items-center gap-2 [overflow-wrap:anywhere]`}
        >
          <Upload aria-hidden="true" className="size-5" />
          {t("home.import.action")}
        </a>
      </HomeSection>

      {/* The last call is for a visitor: a person with a session already has a shelf. */}
      {signedIn ? null : (
        <section
          aria-labelledby="home-closing"
          className="container mx-auto px-4 pt-8 pb-20"
        >
          <div className="home-reveal border-border from-surface-raised to-surface rounded-2xl border bg-linear-to-br px-6 py-12 text-center">
            <h2
              id="home-closing"
              className="text-3xl font-bold tracking-tight text-balance"
            >
              {t("home.closing.title")}
            </h2>
            <p className="text-fg-muted mt-3 text-lg">
              {t("home.closing.body")}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              {mainAction}
              <Link to="/sagas" className={wrappingSecondaryLinkClass}>
                {t("home.saga.explore")}
              </Link>
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
