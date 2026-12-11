import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { ConfirmDialog } from "~/components/ConfirmDialog";
import {
  ActionButton,
  moderationPage,
} from "~/components/moderation/ActionButton";
import { PersonActions } from "~/components/moderation/PersonActions";
import {
  ReviewReport,
  type PanelReview,
} from "~/components/moderation/ReviewReport";
import { useFormatters } from "~/lib/format";
import {
  dangerButtonClass,
  linkClass,
  secondaryButtonClass,
  secondaryLinkClass,
} from "~/lib/ui";

type ConfirmAction =
  "remove" | "confirm_case" | "remove_review" | "suspend" | "ban";

/** A report as the card draws it. The texts that depend on a reason are made by the page. */
export type PanelReport = {
  id: string;
  kind: "picture" | "user" | "review";
  /** The reason in words, or null for an old reason that has no text. */
  reasonText: string | null;
  details: string | null;
  createdAt: number;
  username: string;
  /** Sent only for a picture the reviewer may see, and only over https. */
  pictureUrl: string | null;
  hidden: boolean;
  current: boolean;
  sensitive: boolean;
  account: "active" | "suspended" | "banned";
  protected: boolean;
  /** The reasons a warning can give, those of the kind of the report, and the one to start on. */
  warn: { options: { value: string; label: string }[]; selected: string };
  /** For a report of a review: the review, or null when it was deleted since (ADR-057). */
  review?: PanelReview | null;
};

function Confirmation({
  report,
  action,
}: {
  report: PanelReport;
  action: ConfirmAction;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      title={t(`admin.moderation.confirm.${action}.title`, {
        username: report.username,
      })}
      message={t(`admin.moderation.confirm.${action}.message`)}
      cancelHref={moderationPage}
      cancelLabel={t("admin.moderation.confirm.no")}
    >
      <ActionButton
        intent={action}
        fields={{ id: report.id }}
        className={dangerButtonClass}
      >
        {t(`admin.moderation.confirm.${action}.yes`)}
      </ActionButton>
    </ConfirmDialog>
  );
}

/** One open report, with what the reviewer needs and the actions of the picture and of the person. */
export function ReportCard({
  report,
  confirm,
}: {
  report: PanelReport;
  confirm: ConfirmAction | null;
}) {
  const { t } = useTranslation();
  const { formatMoment } = useFormatters();
  const isPicture = report.kind === "picture";
  // Only a picture that is still the person's can be judged, and a hidden one cannot be dismissed.
  const actionable = isPicture && report.current;
  // A report of minors whose picture is gone (an erased account, a newer picture) is confirmed
  // instead, which holds the records of the account (SAG-330).
  const confirmable = isPicture && report.sensitive && !report.current;
  // A dialog asks only for an action that can be taken now.
  const asking =
    confirm === "remove"
      ? actionable
      : confirm === "confirm_case"
        ? confirmable
        : confirm === "remove_review"
          ? Boolean(report.review) &&
            !report.review?.removed &&
            !report.protected
          : confirm !== null &&
            !report.protected &&
            report.account !== "banned";

  return (
    <li className="border-border bg-surface-raised rounded-md border p-4">
      <p className="font-semibold break-words">
        <span className="text-fg-muted mr-2">
          {t(`admin.moderation.reports.kind.${report.kind}`)}
        </span>
        <a
          href={`/u/${encodeURIComponent(report.username)}`}
          className={linkClass}
        >
          {report.username}
        </a>
      </p>
      <p className="text-fg-muted mt-1 text-sm">
        <span className="font-semibold">
          {report.reasonText ?? t("admin.moderation.reports.unknownReason")}
        </span>
        <span className="ml-2">{formatMoment(report.createdAt)}</span>
      </p>
      {report.details ? (
        <p className="mt-2 break-words whitespace-pre-line">{report.details}</p>
      ) : null}

      {isPicture ? (
        <div className="mt-3">
          {report.hidden ? (
            <p className="text-sm font-semibold">
              {t("admin.moderation.reports.hidden")}
            </p>
          ) : null}
          {!report.current ? (
            <p className="text-fg-muted text-sm">
              {t("admin.moderation.reports.outdated")}
            </p>
          ) : report.pictureUrl ? (
            // The address comes from our own database and is https; it is drawn with no referrer.
            <img
              src={report.pictureUrl}
              alt={t("admin.moderation.reports.pictureAlt", {
                username: report.username,
              })}
              referrerPolicy="no-referrer"
              loading="lazy"
              width={160}
              height={160}
              className="mt-2 size-40 rounded-md object-cover"
            />
          ) : report.sensitive ? (
            <div className="mt-2 space-y-2">
              <p className="text-sm">
                {t("admin.moderation.reports.sensitive")}
              </p>
              <Link
                to={`${moderationPage}?view=${report.id}`}
                preventScrollReset
                className={secondaryLinkClass}
              >
                {t("admin.moderation.reports.view")}
              </Link>
            </div>
          ) : null}
        </div>
      ) : null}

      {report.kind === "review" ? (
        <ReviewReport
          reportId={report.id}
          review={report.review ?? null}
          isProtected={report.protected}
        />
      ) : null}

      <div className="mt-4 flex flex-wrap gap-3">
        {report.hidden ? (
          <ActionButton
            intent="restore"
            fields={{ id: report.id }}
            className={secondaryButtonClass}
          >
            {t("admin.moderation.reports.restore")}
          </ActionButton>
        ) : (
          <ActionButton
            intent="dismiss"
            fields={{ id: report.id }}
            className={secondaryButtonClass}
          >
            {t("admin.moderation.reports.dismiss")}
          </ActionButton>
        )}
        {actionable ? (
          // A link of the router: the modal opens without loading the page again.
          <Link
            to={`${moderationPage}?confirm=${report.id}&do=remove`}
            preventScrollReset
            className={`${dangerButtonClass} inline-block`}
          >
            {t("admin.moderation.reports.remove")}
          </Link>
        ) : null}
        {confirmable ? (
          <Link
            to={`${moderationPage}?confirm=${report.id}&do=confirm_case`}
            preventScrollReset
            className={`${dangerButtonClass} inline-block`}
          >
            {t("admin.moderation.reports.confirmCase")}
          </Link>
        ) : null}
      </div>

      <PersonActions
        target={{ kind: "report", id: report.id }}
        account={report.account}
        isProtected={report.protected}
        pictureHidden={report.hidden}
        warn={report.warn}
      />

      {confirm && asking ? (
        <Confirmation report={report} action={confirm} />
      ) : null}
    </li>
  );
}
