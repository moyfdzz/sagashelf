import { refusal } from "./cache";

const tooBig = () => refusal({ error: "payload_too_large" }, 413);

/**
 * Reads the body of a request, and stops reading once it passes `maxBytes`. The `Content-Length`
 * header is checked first, but a client can leave it out (a chunked body) or lie, so the bytes
 * that actually arrive are counted too. Gives null when the body is too big, so a route answers it
 * as it answers a `Content-Length` over the limit (SAG-176).
 */
export async function readBodyWithin(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("Content-Length") ?? 0) > maxBytes) {
    return null;
  }
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      // Stop the upload instead of reading the rest of it.
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** The same, for a route with no answer of its own to a body too big: a 413 is thrown. */
export async function readBody(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const body = await readBodyWithin(request, maxBytes);
  if (!body) throw tooBig();
  return body;
}

/**
 * The bytes a text had before a form sent it back in a field. A browser sends every line break of
 * a field as a carriage return and a line feed, so a text can come back with one more byte for each
 * of its lines. A pair the text already had counts one less here too, which only makes the answer
 * smaller: it is never more than the text weighed.
 */
export function bytesBeforeSending(text: string): number {
  const pair = String.fromCharCode(13, 10);
  let pairs = 0;
  for (
    let at = text.indexOf(pair);
    at !== -1;
    at = text.indexOf(pair, at + pair.length)
  ) {
    pairs += 1;
  }
  return new TextEncoder().encode(text).length - pairs;
}

/** The text of a body, with the same limit. */
export async function readText(
  request: Request,
  maxBytes: number,
): Promise<string> {
  return new TextDecoder().decode(await readBody(request, maxBytes));
}

/**
 * The fields of a submitted form, with the same limit, or null when the body is too big: the route
 * answers that as it answers a `Content-Length` over the limit, with its own error (SAG-176). A
 * body that is not a form (or is broken) is a 400, so the caller only ever sees fields.
 */
export async function readFormWithin(
  request: Request,
  maxBytes: number,
): Promise<Record<string, FormDataEntryValue> | null> {
  const body = await readBodyWithin(request, maxBytes);
  if (!body) return null;
  try {
    const form = await new Response(body, {
      headers: { "Content-Type": request.headers.get("Content-Type") ?? "" },
    }).formData();
    return Object.fromEntries(form);
  } catch {
    throw refusal({ error: "invalid_request" }, 400);
  }
}

/** The same, for a route with no answer of its own to a body too big: a 413 is thrown. */
export async function readForm(
  request: Request,
  maxBytes: number,
): Promise<Record<string, FormDataEntryValue>> {
  const form = await readFormWithin(request, maxBytes);
  if (!form) throw tooBig();
  return form;
}

/**
 * Reads and throws away what is left of the body of a request, so that an answer given before the
 * body was read (a refusal, a redirect to sign in) does not leave it half sent on the connection.
 * With Miniflare, which runs the app in development, in the tests and in the preview, an unread
 * body breaks the connection and the next requests answer 500 ("fetch failed"). Only GET and HEAD
 * have no body to wait for. It stops after `maxBytes` and drops the rest. It never throws.
 */
export async function drainBody(
  request: Request,
  maxBytes = 1024 * 1024,
): Promise<void> {
  if (request.method === "GET" || request.method === "HEAD") return;
  if (!request.body || request.bodyUsed) return;
  try {
    const reader = request.body.getReader();
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return;
      }
    }
  } catch {
    // A locked or broken stream has nothing left to wait for.
  }
}
