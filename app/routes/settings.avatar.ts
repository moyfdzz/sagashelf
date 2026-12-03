import { createClerkClient } from "@clerk/backend";
import { data } from "react-router";
import { z } from "zod";

import type { Route } from "./+types/settings.avatar";
import {
  acceptedPictureType,
  maxPictureBytes,
} from "~server/account/picture-file";
import { requireUser } from "~server/auth/require";
import { cameFrom } from "~server/http/came-from";
import { applyAvatar, claimAvatarUpload } from "~server/db/avatar";
import { recordPictureUpload, sha256Hex } from "~server/db/picture-uploads";
import { readFormWithin } from "~server/http/body";
import { privateHeaders, refusal } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";
import { moderatePicture } from "~server/moderation/sightengine";
import { rateLimit } from "~server/rate-limit";
import {
  getClerkKeys,
  getDb,
  getModerationKeys,
  getWriteLimiter,
} from "~server/runtime-env";

// The picture plus the few bytes of the form around it.
const maxFormBytes = maxPictureBytes + 4 * 1024;

const formSchema = z.strictObject({
  intent: z.enum(["upload", "remove"]),
  picture: z.instanceof(File).optional(),
});

// Each code has its text in app/locales, under settings.avatar.errors.
type ErrorCode =
  | "invalid_type"
  | "too_large"
  | "rejected"
  | "limit"
  | "unavailable"
  | "failed"
  | "invalid_request";

const fail = (error: ErrorCode, status: number) =>
  refusal({ ok: false as const, error }, status);

const saved = () =>
  data({ ok: true as const, savedAt: Date.now() }, { headers: privateHeaders });

// Only the form of the settings page changes the picture, with a POST.
export function loader() {
  throw refusal({ error: "method_not_allowed" }, 405);
}

export async function action(args: Route.ActionArgs) {
  const { request } = args;

  // A page on another site must not be able to change someone's picture.
  const unsafe = checkWrite(request, maxFormBytes);
  if (unsafe) {
    return unsafe === "too_large"
      ? fail("too_large", 413)
      : fail("invalid_request", 403);
  }

  // The person is the one in the verified session, never a field of the form.
  // A session that ran out comes back to the page of the form, never to this POST-only address.
  const user = await requireUser(args, {
    back: cameFrom(request, "/settings/profile"),
  });

  const limited = await rateLimit(
    getWriteLimiter(),
    request,
    `avatar:${user.id}`,
  );
  if (limited) return limited;

  const fields = await readFormWithin(request, maxFormBytes);
  if (!fields) return fail("too_large", 413);
  const parsed = formSchema.safeParse(fields);
  if (!parsed.success) return fail("invalid_request", 400);
  const { intent, picture } = parsed.data;

  const keys = getClerkKeys();
  if (!keys) throw refusal({ error: "auth_not_configured" }, 503);
  const clerk = createClerkClient({
    secretKey: keys.secretKey,
    publishableKey: keys.publishableKey,
  });
  const db = await getDb();

  let changed: { imageUrl: string; hasImage: boolean; updatedAt: number };
  if (intent === "remove") {
    try {
      changed = await clerk.users.deleteUserProfileImage(user.clerkId);
    } catch (error) {
      console.error("picture removal: Clerk refused", (error as Error).name);
      return fail("failed", 502);
    }
  } else {
    if (!picture) return fail("invalid_request", 400);
    if (picture.size > maxPictureBytes) return fail("too_large", 413);
    const bytes = new Uint8Array(await picture.arrayBuffer());
    // The real type, from the bytes, and a still picture of a sane size, from its header (SAG-193).
    // What the browser said about the file is not asked, and a refusal costs no try of the day.
    const type = acceptedPictureType(bytes);
    if (!type) return fail("invalid_type", 400);

    // With no moderation there are no uploads: a picture is never published unchecked.
    const moderationKeys = getModerationKeys();
    if (!moderationKeys) return fail("unavailable", 503);

    const claim = await claimAvatarUpload(db, user.id);
    if (claim === "gone") throw refusal({ error: "forbidden" }, 403);
    if (claim === "limit") return fail("limit", 429);

    const { verdict, scores } = await moderatePicture(
      bytes,
      type,
      moderationKeys,
    );

    // Every try leaves a record, and a picture with no record is not published (ADR-038).
    try {
      await recordPictureUpload(db, {
        userId: user.id,
        sha256: await sha256Hex(bytes),
        result: verdict,
        scores,
        ipAddress: request.headers.get("CF-Connecting-IP"),
      });
    } catch (error) {
      console.error("picture upload: no record", (error as Error).name);
      return fail("failed", 502);
    }

    if (verdict === "rejected") return fail("rejected", 422);
    if (verdict === "unavailable") return fail("unavailable", 503);

    try {
      changed = await clerk.users.updateUserProfileImage(user.clerkId, {
        file: new File([bytes], "picture", { type }),
      });
    } catch (error) {
      console.error("picture upload: Clerk refused", (error as Error).name);
      return fail("failed", 502);
    }
  }

  // Our row follows now, with Clerk's time. If this write fails, the `user.updated` event of Clerk
  // writes the address a moment later.
  try {
    await applyAvatar(
      db,
      user.id,
      changed.imageUrl.startsWith("https://") ? changed.imageUrl : null,
      changed.hasImage,
      new Date(changed.updatedAt),
    );
  } catch (error) {
    console.error("picture: local write failed", (error as Error).name);
  }
  return saved();
}
