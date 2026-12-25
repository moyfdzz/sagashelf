import { useTranslation } from "react-i18next";
import { data, Form, Link, redirect } from "react-router";
import { z } from "zod";

import type { Route } from "./+types/u.$username";
import { noindexMeta } from "~/lib/meta";
import { ConfirmDialog } from "~/components/ConfirmDialog";
import { ProfileLists } from "~/components/lists/ProfileLists";
import { ProfileSection } from "~/components/ProfileSection";
import { LateStatus } from "~/components/LateStatus";
import { StatusRegion } from "~/components/StatusRegion";
import {
  dangerButtonClass,
  linkClass,
  primaryButtonClass,
  secondaryButtonClass,
  secondaryLinkClass,
} from "~/lib/ui";
import { getInstance, getLocale } from "~/middleware/i18next";
import { recordFunnelEvent } from "~server/analytics/funnel";
import { getOptionalUser, requireUser } from "~server/auth/require";
import { signInPath } from "~server/auth/sign-in-url";
import {
  canFollow as canFollowLevel,
  canRequest as canRequestLevel,
} from "~server/social/can-view";
import {
  cancelRequest,
  hasRequested,
  requestFollow,
} from "~server/db/follow-requests";
import {
  profileSectionKeys,
  getProfileSections,
} from "~server/db/profile-library";
import {
  blockUser,
  isMuted,
  muteUser,
  unmuteUser,
} from "~server/db/blocks-mutes";
import { followUser, unfollowUser } from "~server/db/follows";
import { getSocialCounts } from "~server/db/people-lists";
import { findProfile } from "~server/db/profile-lookup";
import { listViewableLists } from "~server/db/profile-lists";
import { findMyReports } from "~server/db/reports";
import { readFormWithin } from "~server/http/body";
import { posterCard } from "~server/media/poster-card";
import { rateLimit } from "~server/rate-limit";
import { getDb, getWriteLimiter } from "~server/runtime-env";
import { mergePrivateHeaders, privateHeaders } from "~server/http/cache";
import { usernameShape } from "~server/account/profile-values";
import { checkWrite } from "~server/http/write-guard";

// The form has one word. Anything bigger is not from this page.
const maxFormBytes = 1024;

const formSchema = z.strictObject({
  intent: z.enum([
    "follow",
    "unfollow",
    "request",
    "cancel_request",
    "mute",
    "unmute",
    "block",
  ]),
});

const notices = [
  "followed",
  "unfollowed",
  "requested",
  "request_cancelled",
  "muted",
  "unmuted",
  "too_many",
  "rate_limited",
  "unavailable",
  "invalid_request",
  "report_reported",
  "report_duplicate",
  "report_limit",
  "report_cancelled",
] as const;
type Notice = (typeof notices)[number];

// The ones that say "no" or "nothing happened" (SAG-159): the others are the result of a button and
// show as a toast.
const refusals: readonly Notice[] = [
  "too_many",
  "rate_limited",
  "unavailable",
  "invalid_request",
  "report_duplicate",
  "report_limit",
];
const isRefusal = (notice: Notice) => refusals.includes(notice);

const asNotice = (value: string | null): Notice | null =>
  (notices as readonly string[]).includes(value ?? "")
    ? (value as Notice)
    : null;

// A person who may not see the profile, a profile that does not exist, an erased account and a
// block all get this same answer (ADR-031), so it says nothing about who exists.
const notFound = () => data(null, { status: 404, headers: privateHeaders });

/**
 * What a signed-in viewer already did about this person. The three reads do not depend on each
 * other, so they go out together instead of one after another (SAG-165).
 */
async function readMemberState(
  db: Awaited<ReturnType<typeof getDb>>,
  viewerId: string,
  owner: { id: string; avatarUrl: string | null },
  canRequest: boolean,
) {
  const [requested, muted, reported] = await Promise.all([
    canRequest ? hasRequested(db, viewerId, owner.id) : false,
    isMuted(db, viewerId, owner.id),
    // Only this person's own reports, so the page tells nobody else that there are any.
    findMyReports(db, viewerId, owner.id, owner.avatarUrl),
  ]);
  return { requested, muted, reported };
}

export async function loader(args: Route.LoaderArgs) {
  const { params, request, context } = args;
  if (!usernameShape.test(params.username)) throw notFound();

  const db = await getDb();
  const viewer = await getOptionalUser(args);
  const found = await findProfile(db, viewer?.id ?? null, params.username);
  if (!found) throw notFound();
  const { owner, relationship, view } = found;

  const { t } = getInstance(context);
  const locale = getLocale(context) === "en" ? "en" : "es";
  const name = owner.displayName ?? owner.username;
  const notice = asNotice(new URL(request.url).searchParams.get("notice"));

  // What the viewer can do with this person, never more than the buttons the page draws. A Private
  // profile (level `friends`) cannot be followed, only asked for (SAG-108).
  const following = relationship === "friend" || relationship === "follower";
  const canRequest = canRequestLevel(owner.privacy) && !following;
  // Following a Private profile again needs a new request that has to be accepted, so unfollowing
  // it asks first (SAG-124). The confirmation is a state of the page (`?confirm=unfollow`), so it
  // works without a script; the server does not need it, and unfollowing a Public profile does not
  // ask, since following it again is immediate.
  const unfollowAsks = following && canRequestLevel(owner.privacy);
  const confirmUnfollow =
    unfollowAsks &&
    new URL(request.url).searchParams.get("confirm") === "unfollow";
  const you =
    relationship === "owner"
      ? ({ kind: "owner" } as const)
      : viewer
        ? ({
            kind: "member",
            following,
            unfollowAsks,
            confirmUnfollow,
            canFollow: canFollowLevel(owner.privacy),
            canRequest,
            ...(await readMemberState(db, viewer.id, owner, canRequest)),
          } as const)
        : ({ kind: "visitor", signInPath: signInPath(request.url) } as const);

  const head = {
    username: owner.username,
    displayName: owner.displayName,
    // The picture is only ever an HTTPS address of ours or Clerk's; the policy of the page allows
    // only that origin.
    avatarUrl: owner.avatarUrl?.startsWith("https://") ? owner.avatarUrl : null,
    // The generated image of Clerk is nothing to report (SAG-144).
    hasOwnPicture: owner.hasOwnPicture,
  };
  const base = {
    title: t("app.pageTitle", {
      title: t("profile.pageTitle", { name, username: owner.username }),
    }),
    head,
    you,
    notice,
  };

  // A locked profile shows the card and nothing else: no bio, no counts, no library.
  if (view === "card") {
    return { ...base, view: "card" as const };
  }

  const viewerId = viewer?.id ?? null;
  const viewing = { relationship, profileLevel: owner.privacy, viewerId };
  const [counts, sections, lists] = await Promise.all([
    getSocialCounts(db, viewerId, owner.id),
    getProfileSections(
      db,
      owner.id,
      owner.privacy,
      relationship,
      viewerId,
      locale,
    ),
    // Only the lists this viewer may see: the strictest of the list and the profile (ADR-045).
    listViewableLists(db, owner.id, viewing),
  ]);
  return {
    ...base,
    view: "full" as const,
    name,
    bio: owner.bio,
    counts,
    lists: lists.map(({ id, title, description, items }) => ({
      id,
      title,
      description,
      items,
    })),
    sections: profileSectionKeys.map((status) => ({
      status,
      total: sections[status].total,
      entries: sections[status].entries.map((entry) =>
        posterCard(entry, locale),
      ),
    })),
  };
}

// Pages and answers that depend on who is looking are never kept by a shared cache. Set here, for
// the page and for its data requests alike, and the cookie of an answer is kept.
export const headers = mergePrivateHeaders;

export function meta({ loaderData }: Route.MetaArgs) {
  // The page of a person is not for a search engine, whatever level it has.
  return [{ title: loaderData?.title }, noindexMeta];
}

/**
 * Follow, unfollow, mute, unmute and block, from the buttons of the page. The person is the one in
 * the verified session; the other one is named by the address of the page. Each one is a plain form
 * that reloads the page, like the button of the title page, and ends in a redirect with a short
 * word that the page turns into a message.
 */
export async function action(args: Route.ActionArgs) {
  const { request, params } = args;
  const back = `/u/${encodeURIComponent(params.username)}`;

  // The buttons are plain forms that reload the page, so a refusal a person can cause is a redirect
  // to the page with a message, never a bare body on a blank screen (SAG-165).
  const refuse = (notice: "invalid_request" | "rate_limited") =>
    redirect(`${back}?notice=${notice}`, {
      status: 303,
      headers: privateHeaders,
    });

  // A page on another site must not be able to follow or block for someone. That one is not a
  // person using this page, so it keeps its 403 (the form of this page never sends a foreign
  // `Origin`); a body that is too big is a redirect with a message.
  const unsafe = checkWrite(request, maxFormBytes);
  if (unsafe === "foreign_origin") {
    return data(
      { error: "invalid_request" as const },
      { status: 403, headers: privateHeaders },
    );
  }
  if (unsafe) return refuse("invalid_request");
  if (!usernameShape.test(params.username)) throw notFound();

  const user = await requireUser(args);

  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `social:${user.id}`,
  );
  if (limited) return refuse("rate_limited");
  const fields = await readFormWithin(request, maxFormBytes); // Too big: null, same notice.
  const parsed = formSchema.safeParse(fields);
  if (!parsed.success) return refuse("invalid_request");
  const db = await getDb();

  switch (parsed.data.intent) {
    case "follow": {
      const result = await followUser(db, user.id, params.username);
      // The step of the funnel (SAG-24), only when the person really follows now. A request to a
      // private profile is not a follow yet.
      if (result === "followed") {
        recordFunnelEvent(request, user, {
          kind: "follow",
          path: "/u/:username",
        });
      }
      return redirect(
        result === "followed"
          ? `${back}?notice=followed`
          : `${back}?notice=${result}`,
        303,
      );
    }
    case "unfollow":
      await unfollowUser(db, user.id, params.username);
      return redirect(`${back}?notice=unfollowed`, 303);
    case "request":
      return redirect(
        `${back}?notice=${await requestFollow(db, user.id, params.username)}`,
        303,
      );
    case "cancel_request":
      await cancelRequest(db, user.id, params.username);
      return redirect(`${back}?notice=request_cancelled`, 303);
    case "mute":
      await muteUser(db, user.id, params.username);
      return redirect(`${back}?notice=muted`, 303);
    case "unmute":
      await unmuteUser(db, user.id, params.username);
      return redirect(`${back}?notice=unmuted`, 303);
    case "block":
      await blockUser(db, user.id, params.username);
      // Their profile is gone for this person now, so the way back is the page where it is undone.
      return redirect("/settings/people", 303);
  }
}

function Avatar({
  url,
  name,
  className,
}: {
  url: string | null;
  name: string;
  className: string;
}) {
  const { t } = useTranslation();
  return url ? (
    <img
      src={url}
      alt={t("profile.avatarAlt", { name })}
      width={96}
      height={96}
      className={`${className} object-cover`}
    />
  ) : (
    <div
      aria-hidden="true"
      className={`${className} bg-accent text-accent-fg flex items-center justify-center text-3xl font-bold`}
    >
      {name.slice(0, 1).toUpperCase()}
    </div>
  );
}

type You = Route.ComponentProps["loaderData"]["you"];

const reportClass = (reported: boolean) =>
  `${reported ? secondaryButtonClass : dangerButtonClass} inline-block`;

function Actions({
  you,
  username,
  name,
  hasPicture,
}: {
  you: You;
  username: string;
  name: string;
  hasPicture: boolean;
}) {
  const { t } = useTranslation();
  if (you.kind === "owner") {
    return (
      <p>
        {/* A plain link: the settings have a security policy of their own (ADR-018). */}
        <a href="/settings/profile" className={secondaryLinkClass}>
          {t("profile.editProfile")}
        </a>
      </p>
    );
  }
  if (you.kind === "visitor") {
    return (
      <p>
        <a href={you.signInPath} rel="nofollow" className={secondaryLinkClass}>
          {t("profile.signInToFollow")}
        </a>
      </p>
    );
  }
  const button = (intent: string, label: string, className: string) => (
    <Form
      method="post"
      reloadDocument
      action={`/u/${encodeURIComponent(username)}`}
    >
      <input type="hidden" name="intent" value={intent} />
      <button type="submit" className={className}>
        {label}
      </button>
    </Form>
  );
  return (
    <div
      role="group"
      aria-label={t("profile.actions.label")}
      className="space-y-3"
    >
      <div className="flex flex-wrap items-start gap-2">
        {you.following ? (
          you.unfollowAsks ? (
            <>
              <a
                href={`/u/${encodeURIComponent(username)}?confirm=unfollow`}
                className={secondaryLinkClass}
              >
                {t("profile.actions.unfollow")}
              </a>
              {you.confirmUnfollow ? (
                <ConfirmDialog
                  title={t("profile.actions.unfollowTitle", { name })}
                  message={t("profile.actions.unfollowWarning")}
                  cancelHref={`/u/${encodeURIComponent(username)}`}
                  cancelLabel={t("profile.actions.cancelUnfollow")}
                >
                  {button(
                    "unfollow",
                    t("profile.actions.unfollow"),
                    dangerButtonClass,
                  )}
                </ConfirmDialog>
              ) : null}
            </>
          ) : (
            button(
              "unfollow",
              t("profile.actions.unfollow"),
              secondaryButtonClass,
            )
          )
        ) : you.canFollow ? (
          button("follow", t("profile.actions.follow"), primaryButtonClass)
        ) : you.canRequest ? (
          you.requested ? (
            <>
              {/* The button says it to the eye; this keeps it for a screen reader. */}
              <p className="sr-only">{t("profile.actions.requested")}</p>
              {button(
                "cancel_request",
                t("profile.actions.cancelRequest"),
                secondaryButtonClass,
              )}
            </>
          ) : (
            button("request", t("profile.actions.request"), primaryButtonClass)
          )
        ) : null}
        {you.muted
          ? button("unmute", t("profile.actions.unmute"), secondaryButtonClass)
          : button("mute", t("profile.actions.mute"), secondaryButtonClass)}
        {button("block", t("profile.actions.block"), dangerButtonClass)}
        {/* Each one is red until it is used. The page of a report then says what was sent, and
            lets the person cancel it, so it stays a link. */}
        {hasPicture ? (
          <a
            href={`/u/${encodeURIComponent(username)}/report?target=picture`}
            className={reportClass(you.reported.picture !== null)}
          >
            {you.reported.picture
              ? t("report.already.picture")
              : t("profile.actions.reportPicture")}
          </a>
        ) : null}
        <a
          href={`/u/${encodeURIComponent(username)}/report?target=user`}
          className={reportClass(you.reported.user !== null)}
        >
          {you.reported.user
            ? t("report.already.user")
            : t("profile.actions.reportUser")}
        </a>
      </div>
      <p className="text-fg-muted text-sm">{t("profile.actions.blockHint")}</p>
    </div>
  );
}

export default function Profile({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation();
  const { head, you, notice } = loaderData;
  const noticeText = notice ? t(`profile.notice.${notice}`) : null;
  // A refusal is not a green "it worked": it stays as text, said like the others once the page runs.
  const refusal = notice && isRefusal(notice) ? noticeText : null;
  const name = head.displayName ?? head.username;

  return (
    <main className="container mx-auto max-w-4xl px-4 py-12">
      <header className="flex flex-wrap items-center gap-4">
        <Avatar
          url={head.avatarUrl}
          name={name}
          className="size-24 rounded-full"
        />
        <div className="min-w-0">
          <h1 className="text-3xl font-bold break-words">{name}</h1>
          <p className="text-fg-muted">
            {t("profile.handle", { username: head.username })}
          </p>
        </div>
      </header>

      <div className="mt-6">
        <Actions
          you={you}
          username={head.username}
          name={name}
          hasPicture={head.avatarUrl !== null && head.hasOwnPicture}
        />
      </div>

      <StatusRegion message={refusal ? null : noticeText} />
      {refusal ? <p className="mt-4 font-semibold">{refusal}</p> : null}
      <LateStatus text={refusal} />

      {loaderData.view === "full" ? (
        <FullProfile loaderData={loaderData} username={head.username} />
      ) : (
        <p className="text-fg-muted mt-6">{t("profile.locked")}</p>
      )}
    </main>
  );
}

function FullProfile({
  loaderData,
  username,
}: {
  loaderData: Extract<Route.ComponentProps["loaderData"], { view: "full" }>;
  username: string;
}) {
  const { t } = useTranslation();
  const { bio, counts, sections, lists } = loaderData;
  const base = `/u/${encodeURIComponent(username)}`;
  const empty =
    lists.length === 0 && sections.every((section) => section.total === 0);

  return (
    <>
      {bio ? (
        <p className="mt-6 max-w-prose whitespace-pre-line">{bio}</p>
      ) : null}

      <nav aria-label={t("profile.counts.label")} className="mt-6">
        <ul className="flex flex-wrap gap-x-6 gap-y-2">
          <li>
            <Link to={`${base}/followers`} className={linkClass}>
              {t("profile.counts.followers", { count: counts.followers })}
            </Link>
          </li>
          <li>
            <Link to={`${base}/following`} className={linkClass}>
              {t("profile.counts.following", { count: counts.following })}
            </Link>
          </li>
          <li>
            <Link to={`${base}/friends`} className={linkClass}>
              {t("profile.counts.friends", { count: counts.friends })}
            </Link>
          </li>
        </ul>
      </nav>

      {lists.length > 0 ? (
        <ProfileLists
          lists={lists}
          username={username}
          name={loaderData.name}
        />
      ) : null}

      {empty ? (
        <p className="text-fg-muted mt-8">{t("profile.empty")}</p>
      ) : (
        sections
          .filter((section) => section.total > 0)
          .map((section) => (
            <ProfileSection
              key={section.status}
              section={section}
              profilePath={base}
              owner={loaderData.you.kind === "owner"}
            />
          ))
      )}
    </>
  );
}
