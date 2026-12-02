import { Trans, useTranslation } from "react-i18next";
import { useLocalizedPath } from "~/lib/use-localized-path";
import { Link } from "react-router";

import { shareMeta } from "~/lib/meta";
import { textLinkClass } from "~/lib/ui";
import type { Route } from "./+types/community";
import { LegalList, LegalPage, LegalSection } from "~/components/LegalPage";
import { contactEmail } from "~/lib/legal";
import { getInstance, localeOf } from "~/middleware/i18next";
import { inLanguage, pageAddresses } from "~server/locale-path";

export function loader({ context }: Route.LoaderArgs) {
  const { t } = getInstance(context);
  const title = t("community.title");
  return {
    pageTitle: t("app.pageTitle", { title }),
    title,
    description: t("community.description"),
    ...pageAddresses(
      (locale) => inLanguage("/community", locale),
      localeOf(context),
    ),
  };
}

// The same for every visitor: a canonical address and the card of a shared link (SAG-236).
export function meta({ loaderData }: Route.MetaArgs) {
  return loaderData ? shareMeta(loaderData) : [];
}

export default function Community() {
  const { t } = useTranslation();
  const lp = useLocalizedPath();
  const email = contactEmail;

  return (
    <LegalPage
      title={t("community.title")}
      intro={
        <Trans
          i18nKey="community.intro"
          components={{
            terms: <Link to={lp("/terms")} className={textLinkClass} />,
          }}
        />
      }
    >
      <LegalSection title={t("community.respect.title")}>
        <p>{t("community.respect.intro")}</p>
        <LegalList
          items={[
            t("community.respect.harass"),
            t("community.respect.discriminate"),
            t("community.respect.impersonate"),
          ]}
        />
      </LegalSection>
      <LegalSection title={t("community.content.title")}>
        <p>{t("community.content.intro")}</p>
        <LegalList
          items={[
            t("community.content.spam"),
            t("community.content.piracy"),
            t("community.content.photos"),
            t("community.content.private"),
          ]}
        />
        <p className="font-semibold">{t("community.content.sexual")}</p>
      </LegalSection>
      <LegalSection title={t("community.spoilers.title")}>
        <p>{t("community.spoilers.body")}</p>
      </LegalSection>
      <LegalSection title={t("community.age.title")}>
        <p>{t("community.age.body")}</p>
      </LegalSection>
      <LegalSection title={t("community.report.title")}>
        <p>{t("community.report.body", { email })}</p>
      </LegalSection>
    </LegalPage>
  );
}
