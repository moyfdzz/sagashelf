import { useTranslation } from "react-i18next";
import { useLocalizedPath } from "~/lib/use-localized-path";
import { linkClass } from "~/lib/ui";
import { Link } from "react-router";

export function Footer() {
  const { t } = useTranslation();
  const lp = useLocalizedPath();

  return (
    <footer className="border-border mt-12 border-t">
      <nav
        aria-label={t("footer.label")}
        className="container mx-auto flex flex-wrap gap-x-6 px-4 py-4"
      >
        <Link to={lp("/privacy")} className={linkClass}>
          {t("footer.privacy")}
        </Link>
        <Link to={lp("/terms")} className={linkClass}>
          {t("footer.terms")}
        </Link>
        <Link to={lp("/trending")} className={linkClass}>
          {t("footer.trending")}
        </Link>
        <Link to={lp("/community")} className={linkClass}>
          {t("footer.community")}
        </Link>
        <Link to={lp("/credits")} className={linkClass}>
          {t("footer.credits")}
        </Link>
        <Link to="/contact" className={linkClass}>
          {t("footer.contact")}
        </Link>
      </nav>
    </footer>
  );
}
