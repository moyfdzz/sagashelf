import { getAuth } from "@clerk/react-router/server";
import { createClerkClient } from "@clerk/backend";
import { redirectDocument, type LoaderFunctionArgs } from "react-router";
import { refusal } from "../http/cache";

import { authorize, type Role, type SessionUser } from "./authorize";
import { signInPath } from "./sign-in-url";

/** Where a suspended or banned person is sent: a page that says why and lets them sign out. */
const restrictedPath = "/account-restricted";
/**
 * Where a person with a session but no account here is sent (SAG-317): an account the webhook
 * refused, one it has not mirrored yet, or one that was erased. The page says which, in general.
 */
export const incompletePath = "/account-incomplete";
import { getClerkKeys, getDb } from "../runtime-env";
import { findSessionUser } from "../db/session-user";

async function findUser(clerkId: string): Promise<SessionUser | null> {
  return findSessionUser(await getDb(), clerkId);
}

async function hasVerifiedGoogle(clerkId: string): Promise<boolean> {
  const keys = getClerkKeys();
  if (!keys) return false;
  const user = await createClerkClient({
    secretKey: keys.secretKey,
    publishableKey: keys.publishableKey,
  }).users.getUser(clerkId);
  return user.externalAccounts.some(
    (account) =>
      account.provider === "oauth_google" &&
      account.verification?.status === "verified",
  );
}

/**
 * `back` is where a person with no session comes back to after signing in; without it, the address
 * of the request. A page leaves it out: its own address is the right way back. An action that only
 * takes a POST passes `cameFrom(request, fallback)`, because its own address answers a GET with a
 * 405 (SAG-294).
 */
type GuardOptions = { back?: string };

async function guard(
  args: LoaderFunctionArgs,
  role?: Role,
  options: GuardOptions = {},
) {
  if (!getClerkKeys()) {
    // A deployment without Clerk keys must never let anyone in.
    throw refusal({ error: "auth_not_configured" }, 503);
  }

  const { userId } = await getAuth(args);
  const result = await authorize(userId, { findUser, hasVerifiedGoogle }, role);
  if (result.ok) return result.user;

  if (result.reason === "signed_out") {
    // A whole new page, not a move inside this one: the sign-in page has its own, wider CSP,
    // which only a new document gets. From a form sent in the background, a move inside the
    // page would leave a blank screen.
    throw redirectDocument(signInPath(options.back ?? args.request.url));
  }
  if (result.reason === "restricted") {
    // A page that says why, and lets the person sign out. A whole new document, like the sign-in.
    throw redirectDocument(restrictedPath);
  }
  if (result.reason === "no_account") {
    // Signed in to Clerk with no account here: a page that says why and how to finish it, instead
    // of a bare 403 (SAG-317). Before the role, so it says nothing about roles.
    throw redirectDocument(incompletePath);
  }
  throw refusal({ error: "forbidden" }, 403);
}

/**
 * The signed-in user from our own table, or null for a visitor with no session or no account.
 * For a public page that shows a little more to a person who is signed in. A suspended or banned
 * person is sent to the page that says why, as `requireUser` does: the header only knows that there
 * is a session, so showing them the page as a visitor would look like somebody else's (SAG-149).
 */
export async function getOptionalUser(
  args: LoaderFunctionArgs,
): Promise<SessionUser | null> {
  if (!getClerkKeys()) return null;
  const { userId } = await getAuth(args);
  if (!userId) return null;
  const user = await findUser(userId);
  if (user?.restricted) throw redirectDocument(restrictedPath);
  return user;
}

/**
 * Like `getOptionalUser`, but a suspended or banned person is answered as a visitor instead of being
 * sent away. For an answer read in the background, such as the suggestions of the search box: a
 * redirect there would only break the box, and the next page they open sends them on (SAG-70).
 */
export async function getOptionalUserQuietly(
  args: LoaderFunctionArgs,
): Promise<SessionUser | null> {
  if (!getClerkKeys()) return null;
  const { userId } = await getAuth(args);
  if (!userId) return null;
  const user = await findUser(userId);
  return user && !user.restricted ? user : null;
}

/**
 * The Clerk id of the verified session, for the one page a person with no account here may use
 * (SAG-317), or a redirect to sign in. It never reads our table: the page decides what to say.
 */
export async function requireClerkSession(
  args: LoaderFunctionArgs,
): Promise<string> {
  if (!getClerkKeys()) throw refusal({ error: "auth_not_configured" }, 503);
  const { userId } = await getAuth(args);
  if (!userId) throw redirectDocument(signInPath(args.request.url));
  return userId;
}

/** The signed-in user from our own table, a redirect to sign in or to finish the account, or 403. */
export function requireUser(args: LoaderFunctionArgs, options?: GuardOptions) {
  return guard(args, undefined, options);
}

/** Like `requireUser`, and the user must have `role`. The admin also needs a verified Google login. */
export function requireRole(args: LoaderFunctionArgs, role: Role) {
  return guard(args, role);
}
