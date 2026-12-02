import { useTranslation } from "react-i18next";
import { useLocalizedPath } from "~/lib/use-localized-path";
import { Link, redirect, useRouteLoaderData } from "react-router";

import type { Route } from "./+types/home";
import { shareMeta } from "~/lib/meta";
import { HeroCovers } from "~/components/home/HeroCovers";
import { HomeSection } from "~/components/home/HomeSection";
import { SagaStory } from "~/components/home/SagaStory";
import { SocialBento } from "~/components/home/SocialBento";
import { StepsTimeline } from "~/components/home/StepsTimeline";
import { useRevealOnView } from "~/components/home/useRevealOnView";
import { SearchBox } from "~/components/SearchBox";
import { primaryButtonClass, wrappingSecondaryLinkClass } from "~/lib/ui";
import { acceptedLocale, spanishPrefix } from "~/lib/site-paths";
import { chosenLocale, getInstance, localeOf } from "~/middleware/i18next";
import type { loader as rootLoader } from "~/root";
import { absoluteUrl } from "~server/host";
import { privateHeaders } from "~server/http/cache";
import { inLanguage } from "~server/locale-path";
import { websiteJsonLd } from "~server/seo/json-ld";

export async function loader({ context, request }: Route.LoaderArgs) {
  // The bare home is English and the address search engines are given first (`x-default`). It is
  // the one page that follows the person (SAG-311, ADR-075): who chose Spanish, or whose browser
  // asks for it, goes to `/es`. Only the document is sent on; a move inside the site (`.data`)
  // already went to the home of its own language.
  const url = new URL(request.url);
  if (url.pathname === "/") {
    const chosen =
      (await chosenLocale(request)) ??
      acceptedLocale(request.headers.get("Accept-Language"));
    if (chosen === "es") {
      throw redirect(`${spanishPrefix}${url.search}`, {
        status: 302,
        headers: { ...privateHeaders, Vary: "Cookie, Accept-Language" },
      });
    }
  }
  const { t } = getInstance(context);
  const name = t("app.name");
  return {
    pageTitle: name,
    title: name,
    description: t("home.description"),
    canonicalUrl: absoluteUrl(inLanguage("/", localeOf(context))),
    jsonLd: websiteJsonLd(name),
  };
}

// The same for every visitor: a canonical address, the card of a shared link and the site's
// structured data (SAG-236). No picture: the card stays the small one.
export function meta({ loaderData }: Route.MetaArgs) {
  if (!loaderData) return [];
  return [
    ...shareMeta(loaderData),
    // A data block, not a script that runs, so the page's CSP does not need to allow it.
    { "script:ld+json": loaderData.jsonLd },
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
  const lp = useLocalizedPath();
  const signedIn =
    useRouteLoaderData<typeof rootLoader>("root")?.signedIn ?? false;
  const [closing, closingReveal] = useRevealOnView<HTMLDivElement>();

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
            <Link to={lp("/trending")} className={wrappingSecondaryLinkClass}>
              {t("home.hero.explore")}
            </Link>
          </div>
        </div>
        <HeroCovers />
      </section>

      <SagaStory />

      <HomeSection id="home-steps" title={t("home.steps.title")}>
        <StepsTimeline />
      </HomeSection>

      <HomeSection id="home-social" title={t("home.social.title")}>
        <SocialBento />
      </HomeSection>

      {/* The last call is for a visitor: a person with a session already has a shelf. */}
      {signedIn ? null : (
        <section
          aria-labelledby="home-closing"
          className="container mx-auto px-4 pt-8 pb-20"
        >
          <div ref={closing} data-reveal={closingReveal}>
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
                <Link to={lp("/sagas")} className={wrappingSecondaryLinkClass}>
                  {t("home.saga.explore")}
                </Link>
              </div>
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
