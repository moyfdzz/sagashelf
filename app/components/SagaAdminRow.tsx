import { Form, Link } from "react-router";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "~/components/ConfirmDialog";
import {
  dangerButtonClass,
  linkClass,
  primaryButtonClass,
  secondaryButtonClass,
  secondaryLinkClass,
} from "~/lib/ui";

export type SagaRow = {
  id: string;
  title: string;
  titles: { es?: string; en?: string };
  status: "draft" | "published";
  origin: "file" | "admin" | "wikidata";
  members: number;
  described: number;
};

const page = "/admin/sagas";

/** One button that sends one action on the saga as a POST of its own. */
function RowForm({
  intent,
  id,
  className,
  children,
}: {
  intent: "publish" | "delete";
  id: string;
  className: string;
  children: string;
}) {
  return (
    <Form method="post">
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="id" value={id} />
      <button type="submit" className={className}>
        {children}
      </button>
    </Form>
  );
}

/**
 * A saga of the list of the administration (SAG-312): its name, state, origin and works, a link to
 * edit it, and the quick actions to publish a draft and to delete any saga. Each action asks first
 * in a modal that names the saga, which the address opens (`?confirm=<id>&do=`), so it works
 * without a script.
 */
export function SagaAdminRow({
  saga,
  lang,
  confirming,
}: {
  saga: SagaRow;
  lang: "es" | "en";
  /** The action of this row being confirmed, if the address names one. */
  confirming: "publish" | "delete" | null;
}) {
  const { t } = useTranslation();
  const name = saga.titles[lang] || saga.title;
  const edit = `${page}/${saga.id}`;
  const ask = (action: "publish" | "delete") =>
    `${page}?confirm=${saga.id}&do=${action}`;

  return (
    <li className="border-border bg-surface-raised rounded-md border p-4">
      <p className="font-semibold">
        <Link to={edit} className={linkClass}>
          {name}
        </Link>
      </p>
      <p className="text-fg-muted mt-1 text-sm">
        <span className="font-semibold">
          {t(`admin.sagas.status.${saga.status}`)}
        </span>
        <span className="ml-2">{t(`admin.sagas.origin.${saga.origin}`)}</span>
        <span className="ml-2">
          {t("admin.sagas.list.works", { count: saga.members })}
        </span>
        {saga.described < saga.members ? (
          <span className="ml-2">
            {t("admin.sagas.list.described", {
              described: saga.described,
              total: saga.members,
            })}
          </span>
        ) : null}
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <Link
          to={edit}
          aria-label={t("admin.sagas.list.editLabel", { name })}
          className={secondaryLinkClass}
        >
          {t("admin.sagas.list.edit")}
        </Link>
        {saga.status === "draft" ? (
          // A link of the router: the modal opens without loading the page again.
          <Link
            to={ask("publish")}
            preventScrollReset
            aria-label={t("admin.sagas.list.publishLabel", { name })}
            className={`${secondaryButtonClass} inline-block`}
          >
            {t("admin.sagas.list.publish")}
          </Link>
        ) : null}
        <Link
          to={ask("delete")}
          preventScrollReset
          aria-label={t("admin.sagas.list.deleteLabel", { name })}
          className={`${dangerButtonClass} inline-block`}
        >
          {t("admin.sagas.list.delete")}
        </Link>
      </div>

      {confirming === "publish" ? (
        <ConfirmDialog
          title={t("admin.sagas.confirm.publishTitle", { name })}
          message={t("admin.sagas.confirm.publishBody")}
          cancelHref={page}
          cancelLabel={t("admin.sagas.confirm.no")}
        >
          <RowForm intent="publish" id={saga.id} className={primaryButtonClass}>
            {t("admin.sagas.confirm.publishYes")}
          </RowForm>
        </ConfirmDialog>
      ) : null}
      {confirming === "delete" ? (
        <ConfirmDialog
          title={t("admin.sagas.confirm.deleteTitle", { name })}
          message={t("admin.sagas.confirm.deleteBody")}
          cancelHref={page}
          cancelLabel={t("admin.sagas.confirm.no")}
          extra={
            saga.status === "published" ? (
              <p className="font-semibold">
                {t("admin.sagas.confirm.deletePublished")}
              </p>
            ) : null
          }
        >
          <RowForm intent="delete" id={saga.id} className={dangerButtonClass}>
            {t("admin.sagas.confirm.deleteYes")}
          </RowForm>
        </ConfirmDialog>
      ) : null}
    </li>
  );
}
