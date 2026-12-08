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
import {
  applyAvatar,
  applyStoredPicture,
  claimAvatarUpload,
  clearStoredPicture,
  findPictureFiles,
} from "~server/db/avatar";
import { recordPictureUpload, sha256Hex } from "~server/db/picture-uploads";
import { readFormWithin } from "~server/http/body";
import { privateHeaders, refusal } from "~server/http/cache";
import { checkWrite } from "~server/http/write-guard";
import { moderatePicture } from "~server/moderation/sightengine";
import { deletePicture, savePicture } from "~server/pictures/store";
import { rateLimit } from "~server/rate-limit";
import {
  getClerkKeys,
  getDb,
  getModerationKeys,
  getPictureStore,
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
  const store = getPictureStore();

  let changed: { imageUrl: string; hasImage: boolean; updatedAt: number };
  if (intent === "remove") {
    // A picture uploaded here is a file of R2 (SAG-329): the person goes back to the picture Clerk
    // has, and the file is deleted once nothing shows it.
    const key = (await findPictureFiles(db, user.clerkId)).pictureKey;
    if (key) {
      if (!store) return fail("failed", 502);
      try {
        changed = await clerk.users.getUser(user.clerkId);
      } catch (error) {
        console.error("picture removal: Clerk refused", (error as Error).name);
        return fail("failed", 502);
      }
      // A file a report hid stays until the report is answered (ADR-084).
      const cleared = await clearStoredPicture(db, user.id, key, {
        avatarUrl: changed.imageUrl.startsWith("https://")
          ? changed.imageUrl
          : null,
        hasOwnPicture: changed.hasImage,
        updatedAt: new Date(changed.updatedAt),
      });
      if (cleared === "delete") await deletePicture(store, key);
      return saved();
    }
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
    // Only a JPEG is stored (ADR-084): the page always sends one, and whether Cloudflare's scan
    // reads WebP is not said anywhere.
    const type = acceptedPictureType(bytes);
    if (type !== "image/jpeg") return fail("invalid_type", 400);

    // With no moderation or no bucket there are no uploads: a picture is never published unchecked,
    // and never where the scan of known material cannot see it.
    const moderationKeys = getModerationKeys();
    if (!moderationKeys || !store) return fail("unavailable", 503);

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

    let stored: { key: string; url: string };
    try {
      stored = await savePicture(store, bytes);
    } catch (error) {
      console.error("picture upload: R2 refused", (error as Error).name);
      return fail("failed", 502);
    }
    let applied: Awaited<ReturnType<typeof applyStoredPicture>>;
    try {
      applied = await applyStoredPicture(db, user.id, stored.key, stored.url);
    } catch (error) {
      console.error(
        "picture upload: local write failed",
        (error as Error).name,
      );
      await deletePicture(store, stored.key);
      return fail("failed", 502);
    }
    // The file nobody shows any more: the one replaced, or the new one of an account erased meanwhile.
    const unused = applied.applied ? applied.replacedKey : stored.key;
    if (unused) await deletePicture(store, unused);
    if (!applied.applied) throw refusal({ error: "forbidden" }, 403);
    return saved();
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
