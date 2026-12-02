import { Trans, useTranslation } from "react-i18next";
import { useLocalizedPath } from "~/lib/use-localized-path";
import { Link } from "react-router";

import { shareMeta } from "~/lib/meta";
import { textLinkClass } from "~/lib/ui";
import type { Route } from "./+types/terms";
import { LegalList, LegalPage, LegalSection } from "~/components/LegalPage";
import { contactEmail } from "~/lib/legal";
import { getInstance, localeOf } from "~/middleware/i18next";
import { inLanguage, pageAddresses } from "~server/locale-path";

export function loader({ context }: Route.LoaderArgs) {
  const { t } = getInstance(context);
  const title = t("terms.title");
  return {
    pageTitle: t("app.pageTitle", { title }),
    title,
    description: t("terms.description"),
    ...pageAddresses(
      (locale) => inLanguage("/terms", locale),
      localeOf(context),
    ),
  };
}

// The same for every visitor: a canonical address and the card of a shared link (SAG-236).
export function meta({ loaderData }: Route.MetaArgs) {
  return loaderData ? shareMeta(loaderData) : [];
}

export default function Terms() {
  const { t } = useTranslation();
  const lp = useLocalizedPath();
  const email = contactEmail;

  return (
    <LegalPage title={t("terms.title")} intro={t("terms.intro")}>
      <LegalSection title={t("terms.service.title")}>
        <p>{t("terms.service.body")}</p>
      </LegalSection>
      <LegalSection title={t("terms.account.title")}>
        <p>{t("terms.account.body")}</p>
      </LegalSection>
      <LegalSection title={t("terms.use.title")}>
        <p>{t("terms.use.intro")}</p>
        <LegalList
          items={[
            t("terms.use.harass"),
            t("terms.use.spam"),
            t("terms.use.piracy"),
            t("terms.use.abuse"),
            t("terms.use.stalk"),
            t("terms.use.impersonate"),
          ]}
        />
      </LegalSection>
      <LegalSection title={t("terms.content.title")}>
        <p>{t("terms.content.body")}</p>
      </LegalSection>
      <LegalSection title={t("terms.people.title")}>
        <p>{t("terms.people.body")}</p>
      </LegalSection>
      <LegalSection title={t("terms.titles.title")}>
        <p>
          <Trans
            i18nKey="terms.titles.body"
            components={{
              credits: <Link to={lp("/credits")} className={textLinkClass} />,
            }}
          />
        </p>
      </LegalSection>
      <LegalSection title={t("terms.suspension.title")}>
        <p>{t("terms.suspension.body")}</p>
      </LegalSection>
      <LegalSection title={t("terms.liability.title")}>
        <p>{t("terms.liability.body")}</p>
      </LegalSection>
      <LegalSection title={t("terms.changes.title")}>
        <p>{t("terms.changes.body")}</p>
      </LegalSection>
      <LegalSection title={t("terms.contact.title")}>
        <p>{t("terms.contact.body", { email })}</p>
      </LegalSection>
    </LegalPage>
  );
}
