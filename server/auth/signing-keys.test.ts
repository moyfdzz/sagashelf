import { createSign, generateKeyPairSync } from "node:crypto";

import { verifyToken } from "@clerk/backend";
import { beforeAll, describe, expect, it } from "vitest";

import { clerkKeysFromEnv } from "./clerk-options";

/**
 * While Clerk moves an instance to a new signing key (SAG-350), `CLERK_JWT_KEY` holds the old and
 * the new public key with a comma between them. These tests sign real tokens with made-up keys and
 * check them with Clerk's library, through the value as the Worker reads it from the variable.
 */
type Pair = { publicKey: string; privateKey: string };

function makePair(bits: number): Pair {
  return generateKeyPairSync("rsa", {
    modulusLength: bits,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** A session token as Clerk signs one: RS256, with the category of a session token. */
function sessionToken(pair: Pair): string {
  const now = Math.floor(Date.now() / 1000);
  const head = encode({
    alg: "RS256",
    typ: "JWT",
    kid: "ins_test",
    cat: "cl_B7d4PD111AAA",
  });
  const body = encode({
    sub: "user_test",
    sid: "sess_test",
    iss: "https://clerk.example.test",
    iat: now - 5,
    nbf: now - 5,
    exp: now + 60,
  });
  const signature = createSign("RSA-SHA256")
    .update(`${head}.${body}`)
    .sign(pair.privateKey)
    .toString("base64url");
  return `${head}.${body}.${signature}`;
}

/** The value of the variable: each PEM on one line, with `\n` written out, as in `wrangler.jsonc`. */
function variable(...pairs: Pair[]): string {
  return pairs
    .map((pair) => pair.publicKey.trim().replace(/\n/g, "\\n"))
    .join(",");
}

function jwtKeyOf(value: string): string {
  const keys = clerkKeysFromEnv({
    CLERK_PUBLISHABLE_KEY: "pk_test_x",
    CLERK_SECRET_KEY: "sk_test_x",
    CLERK_JWT_KEY: value,
  });
  return keys?.jwtKey ?? "";
}

async function accepts(token: string, jwtKey: string): Promise<boolean> {
  try {
    const payload = await verifyToken(token, { jwtKey });
    return payload.sub === "user_test";
  } catch {
    return false;
  }
}

describe("a session checked against two public keys (SAG-350)", () => {
  let current: Pair;
  let next: Pair;
  let stranger: Pair;

  beforeAll(() => {
    current = makePair(2048);
    next = makePair(3072);
    stranger = makePair(2048);
  }, 30_000);

  it("accepts a token signed with either key, in either order", async () => {
    for (const jwtKey of [
      jwtKeyOf(variable(current, next)),
      jwtKeyOf(variable(next, current)),
    ]) {
      expect(await accepts(sessionToken(current), jwtKey)).toBe(true);
      expect(await accepts(sessionToken(next), jwtKey)).toBe(true);
    }
  });

  it("accepts both when the value kept the quotes of a dashboard", async () => {
    const jwtKey = jwtKeyOf(`"${variable(current, next)}"`);
    expect(await accepts(sessionToken(current), jwtKey)).toBe(true);
    expect(await accepts(sessionToken(next), jwtKey)).toBe(true);
  });

  it("refuses a token signed with a key that is not in the list", async () => {
    const jwtKey = jwtKeyOf(variable(current, next));
    expect(await accepts(sessionToken(stranger), jwtKey)).toBe(false);
  });

  it("refuses the new key's token while only the old key is set, which is why both go in first", async () => {
    const jwtKey = jwtKeyOf(variable(current));
    expect(await accepts(sessionToken(current), jwtKey)).toBe(true);
    expect(await accepts(sessionToken(next), jwtKey)).toBe(false);
  });

  it("refuses every token when no entry is a key, with no question to Clerk", async () => {
    // MSW fails the test on any request, so a fallback to Clerk's key list would show here.
    expect(await accepts(sessionToken(current), jwtKeyOf("not-a-key"))).toBe(
      false,
    );
  });

  it("still accepts the good key next to an entry that is not a key", async () => {
    const jwtKey = jwtKeyOf(`not-a-key,${variable(current)}`);
    expect(await accepts(sessionToken(current), jwtKey)).toBe(true);
    expect(await accepts(sessionToken(stranger), jwtKey)).toBe(false);
  });
});
