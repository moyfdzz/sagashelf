import type { ReactNode } from "react";
import { useLocalizedPath } from "~/lib/use-localized-path";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router";

import { shareMeta } from "~/lib/meta";
import { textLinkClass } from "~/lib/ui";
import type { Route } from "./+types/credits";
import { LegalPage, LegalSection } from "~/components/LegalPage";
import { getInstance, localeOf } from "~/middleware/i18next";
import { inLanguage, pageAddresses } from "~server/locale-path";

export function loader({ context }: Route.LoaderArgs) {
  const { t } = getInstance(context);
  const title = t("credits.title");
  return {
    pageTitle: t("app.pageTitle", { title }),
    title,
    description: t("credits.description"),
    ...pageAddresses(
      (locale) => inLanguage("/credits", locale),
      localeOf(context),
    ),
  };
}

// The same for every visitor: a canonical address and the card of a shared link (SAG-236).
export function meta({ loaderData }: Route.MetaArgs) {
  return loaderData ? shareMeta(loaderData) : [];
}

function SourceLink({
  href,
  children,
}: {
  href: string;
  children?: ReactNode;
}) {
  return (
    <a href={href} rel="noreferrer" className={textLinkClass}>
      {children}
    </a>
  );
}

export default function Credits() {
  const { t } = useTranslation();
  const lp = useLocalizedPath();

  return (
    <LegalPage title={t("credits.title")} intro={t("credits.intro")}>
      <LegalSection title={t("credits.tmdb.title")}>
        <a
          href="https://www.themoviedb.org/"
          rel="noreferrer"
          className="inline-flex min-h-10 items-center"
        >
          <img
            src="/tmdb-logo.svg"
            alt={t("credits.tmdb.logoAlt")}
            width={245}
            height={18}
            className="h-auto max-w-full"
          />
        </a>
        {/* TMDB requires this exact wording, so it stays in English in both languages. */}
        <p lang="en">{t("credits.tmdb.notice")}</p>
        {/* In English the courtesy line is the notice itself, so it is not repeated. */}
        {t("credits.tmdb.noticeCourtesy") !== t("credits.tmdb.notice") ? (
          <p className="text-fg-muted">{t("credits.tmdb.noticeCourtesy")}</p>
        ) : null}
        <p>{t("credits.tmdb.body")}</p>
      </LegalSection>
      <LegalSection title={t("credits.openLibrary.title")}>
        <p>
          <Trans
            i18nKey="credits.openLibrary.body"
            components={{
              site: <SourceLink href="https://openlibrary.org/" />,
            }}
          />
        </p>
      </LegalSection>
      <LegalSection title={t("credits.mangadex.title")}>
        <p>
          <Trans
            i18nKey="credits.mangadex.body"
            components={{
              site: <SourceLink href="https://mangadex.org/" />,
            }}
          />
        </p>
      </LegalSection>
      <LegalSection title={t("credits.mangaupdates.title")}>
        <p>
          <Trans
            i18nKey="credits.mangaupdates.body"
            components={{
              site: <SourceLink href="https://www.mangaupdates.com/" />,
            }}
          />
        </p>
      </LegalSection>
      <LegalSection title={t("credits.wikidata.title")}>
        <p>
          <Trans
            i18nKey="credits.wikidata.body"
            components={{
              site: <SourceLink href="https://www.wikidata.org/" />,
            }}
          />
        </p>
      </LegalSection>
      <LegalSection title={t("credits.tvmaze.title")}>
        <p>
          <Trans
            i18nKey="credits.tvmaze.body"
            components={{
              site: <SourceLink href="https://www.tvmaze.com/" />,
              license: (
                <SourceLink href="https://www.tvmaze.com/api#licensing" />
              ),
            }}
          />
        </p>
      </LegalSection>
      <LegalSection title={t("credits.googleBooks.title")}>
        <p>
          <Trans
            i18nKey="credits.googleBooks.body"
            components={{
              site: <SourceLink href="https://books.google.com/" />,
            }}
          />
        </p>
      </LegalSection>
      <LegalSection title={t("credits.nonCommercial.title")}>
        <p>{t("credits.nonCommercial.body")}</p>
      </LegalSection>
      <LegalSection title={t("credits.cookies.title")}>
        <p>
          <Trans
            i18nKey="credits.cookies.body"
            components={{
              site: (
                <Link to={lp("/privacy#cookies")} className={textLinkClass} />
              ),
            }}
          />
        </p>
      </LegalSection>
    </LegalPage>
  );
}
