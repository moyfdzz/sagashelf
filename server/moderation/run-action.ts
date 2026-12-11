import type { z } from "zod";

import { isReportReason, reasonsOf } from "../account/report-values";
import {
  findReportedPerson,
  findRestrictedAccount,
  liftRestriction,
  restrictAccount,
  warnPerson,
} from "../db/account-actions";
import type { SqlExecutor } from "../db/clerk-sync";
import {
  confirmCase,
  dismissReport,
  findPictureReport,
  recordPictureRemoved,
  restorePicture,
} from "../db/moderation";
import {
  canRestrict,
  done,
  doneAfterBan,
  error,
  failed,
  liftAccount,
  refusalDetail,
  stopAccount,
  type ClerkUsers,
} from "./clerk-steps";
import {
  askSpoilerMark,
  closeFixedReview,
  removeReview,
} from "../db/review-reports";
import type { moderationActionSchema } from "./panel-schema";
import {
  deletePicture,
  storedKeyOf,
  type PictureStore,
} from "../pictures/store";
import { runPersonAction } from "./run-person-action";

export type { ClerkUsers } from "./clerk-steps";

/** Where Clerk serves its pictures, the one origin of a report that is not a file of ours. */
const clerkImages = "https://img.clerk.com/";

export type ModerationForm = z.infer<typeof moderationActionSchema>;

/**
 * Does what an administrator asked from the panel (SAG-143, SAG-146, ADR-039, ADR-040) and says how it went,
 * as the query of the address the page goes back to. `actorId` is the administrator of the session.
 * Where Clerk has a part, it goes first: if it refuses, nothing is written here, and if the write
 * here fails after Clerk did, asking again repeats Clerk's call, which changes nothing, and writes.
 * `pictures` is the bucket of uploaded pictures, or null when this deployment has none.
 */
export async function runModerationAction(
  db: SqlExecutor,
  clerk: ClerkUsers,
  actorId: string,
  form: ModerationForm,
  pictures: PictureStore | null,
): Promise<string> {
  // A person named by username, with no report.
  if (
    form.intent === "warn_person" ||
    form.intent === "suspend_person" ||
    form.intent === "ban_person"
  ) {
    return runPersonAction(db, clerk, actorId, form);
  }
  const { intent, id } = form;

  if (intent === "dismiss") {
    return done(await dismissReport(db, actorId, id), "dismissed");
  }
  if (intent === "restore") {
    return done(await restorePicture(db, actorId, id), "restored");
  }
  // A report of minors with no picture left to remove (SAG-330, ADR-086).
  if (intent === "confirm_case") {
    return done(await confirmCase(db, actorId, id), "case_confirmed");
  }
  // A review (ADR-057). Each is one statement that refuses a report that is not of a review, a
  // review gone or removed, and an author who is an administrator or the one asking.
  if (intent === "remove_review") {
    return done(await removeReview(db, actorId, id), "review_removed");
  }
  if (intent === "ask_spoiler") {
    return done(await askSpoilerMark(db, actorId, id), "spoiler_asked");
  }
  if (intent === "close_fixed") {
    return done(await closeFixedReview(db, actorId, id), "review_closed");
  }

  if (intent === "remove") {
    // Removing deletes the picture, so it cannot come back with a later event. Only the picture
    // that was reported: a newer one is the person's and this report says nothing about it.
    const report = await findPictureReport(db, id);
    if (!report) return error("not_found");
    if (!report.current) return error("outdated");
    // A picture uploaded here is a file of R2 (SAG-329), read from the address that was reported,
    // never from the file the person has now: it is deleted once nothing shows it, and Clerk keeps
    // its own picture. Without the bucket a file of R2 cannot be told from a picture of Clerk.
    if (!pictures && !report.pictureUrl?.startsWith(clerkImages)) {
      return failed("pictures_not_configured");
    }
    const pictureKey = pictures
      ? storedKeyOf(pictures, report.pictureUrl)
      : null;
    let changed: Awaited<ReturnType<ClerkUsers["deleteUserProfileImage"]>>;
    try {
      changed = pictureKey
        ? await clerk.getUser(report.clerkId)
        : await clerk.deleteUserProfileImage(report.clerkId);
    } catch (thrown) {
      const detail = refusalDetail(thrown);
      console.error("moderation: Clerk refused", detail);
      return failed(detail);
    }
    const removed = await recordPictureRemoved(
      db,
      actorId,
      id,
      {
        avatarUrl: changed.imageUrl.startsWith("https://")
          ? changed.imageUrl
          : null,
        hasOwnPicture: changed.hasImage,
        updatedAt: new Date(changed.updatedAt),
      },
      pictureKey,
    );
    if (removed && pictureKey && pictures) {
      await deletePicture(pictures, pictureKey);
    }
    return done(removed, "removed");
  }

  if (intent === "lift") {
    // Here the id is the account's, from the list of restricted accounts.
    const account = await findRestrictedAccount(db, id);
    if (!account) return error("not_found");
    const step = await liftAccount(clerk, account);
    if (step.refused !== null) return failed(step.refused);
    const result = done(
      await liftRestriction(db, actorId, id),
      step.skipped ? "lifted_no_clerk" : "lifted",
    );
    // Lifted from the card of a person: the card is shown again.
    return form.intent === "lift" && form.username
      ? `person=${encodeURIComponent(form.username)}&${result}`
      : result;
  }

  // The rest is about the person of an open report.
  const person = await findReportedPerson(db, actorId, id);
  if (!person) return error("not_found");
  if (person.protected) return error("not_allowed");

  if (intent === "warn") {
    if (person.pictureHidden) return error("picture_hidden");
    // The reason is one of the list of the kind of the report, never free text.
    if (
      !isReportReason(form.reason) ||
      !reasonsOf(person.kind).includes(form.reason)
    ) {
      return error("invalid_request");
    }
    return done(
      await warnPerson(db, actorId, { reportId: id }, form.reason),
      "warned",
    );
  }

  // Suspend (an active account) or ban (an active or a suspended one).
  const bans = intent === "ban";
  if (!canRestrict(person.state, bans)) return error("not_found");
  const step = await stopAccount(clerk, person, bans);
  if (step.refused !== null) return failed(step.refused);
  const state = bans ? "banned" : "suspended";
  return doneAfterBan(
    await restrictAccount(db, actorId, { reportId: id }, state),
    step.skipped ? "banned_no_clerk" : state,
    bans,
    step,
  );
}
