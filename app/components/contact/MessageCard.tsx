import { Form, Link } from "react-router";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "~/components/ConfirmDialog";
import { useFormatters } from "~/lib/format";
import { messagesPath } from "~/lib/messages-path";
import { dangerButtonClass, linkClass, secondaryButtonClass } from "~/lib/ui";

type PanelMessage = {
  id: string;
  kind: "feedback" | "problem" | "help";
  body: string;
  replyEmail: string | null;
  status: "new" | "handled";
  username: string | null;
  createdAt: number;
};

/**
 * One button that sends one action as a POST of its own and loads the page again, the same page of
 * the list (SAG-201).
 */
function ActionForm({
  intent,
  id,
  page,
  className,
  children,
}: {
  intent: string;
  id: string;
  page: number;
  className: string;
  children: string;
}) {
  return (
    <Form method="post" reloadDocument>
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="page" value={page} />
      <button type="submit" className={className}>
        {children}
      </button>
    </Form>
  );
}

/**
 * A message of the contact page, for an administrator: the kind, who wrote it and when, the text as
 * plain text, and the buttons. Deleting is a red button that asks first in a modal (SAG-125), which
 * the address opens, so it works without a script.
 */
export function MessageCard({
  message,
  page,
  confirming,
}: {
  message: PanelMessage;
  /** The page of the list the card is on, kept by its links and forms. */
  page: number;
  confirming: boolean;
}) {
  const { t } = useTranslation();
  const { formatMoment } = useFormatters();

  return (
    <li className="border-border bg-surface-raised rounded-md border p-4">
      <p className="font-semibold break-words">
        {t(`contact.kinds.${message.kind}`)}
        <span className="text-fg-muted ml-2 text-sm">
          {t(`admin.messages.state.${message.status}`)}
        </span>
      </p>
      <p className="text-fg-muted mt-1 text-sm break-words">
        {message.username ? (
          <a
            href={`/u/${encodeURIComponent(message.username)}`}
            className={linkClass}
          >
            {message.username}
          </a>
        ) : (
          <span>{t("admin.messages.fromVisitor")}</span>
        )}
        <span className="ml-2">
          {t("admin.messages.sentAt")} {formatMoment(message.createdAt)}
        </span>
      </p>
      {message.replyEmail ? (
        <p className="mt-1 text-sm break-all">
          <span className="font-semibold">{t("admin.messages.replyTo")}</span>{" "}
          {message.replyEmail}
        </p>
      ) : null}
      <p className="mt-2 break-words whitespace-pre-line">{message.body}</p>

      <div className="mt-3 flex flex-wrap gap-2">
        {message.status === "new" ? (
          <ActionForm
            intent="handled"
            id={message.id}
            page={page}
            className={secondaryButtonClass}
          >
            {t("admin.messages.markHandled")}
          </ActionForm>
        ) : (
          <ActionForm
            intent="reopen"
            id={message.id}
            page={page}
            className={secondaryButtonClass}
          >
            {t("admin.messages.reopen")}
          </ActionForm>
        )}
        {/* A link of the router: the modal opens without loading the page again. */}
        <Link
          to={messagesPath(page, `confirm=${message.id}`)}
          preventScrollReset
          className={`${dangerButtonClass} inline-block`}
        >
          {t("admin.messages.delete")}
        </Link>
      </div>

      {confirming ? (
        <ConfirmDialog
          title={t("admin.messages.confirmTitle")}
          message={t("admin.messages.confirmBody")}
          cancelHref={messagesPath(page)}
          cancelLabel={t("admin.messages.confirmNo")}
        >
          <ActionForm
            intent="delete"
            id={message.id}
            page={page}
            className={dangerButtonClass}
          >
            {t("admin.messages.confirmYes")}
          </ActionForm>
        </ConfirmDialog>
      ) : null}
    </li>
  );
}
