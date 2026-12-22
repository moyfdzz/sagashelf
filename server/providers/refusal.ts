import { firstCharacters } from "../http/form-text";

/**
 * What a provider said when it did not answer a call well (SAG-349): the start of its body and the
 * headers that tell who answered, a provider or a protection in front of it. MangaUpdates answered
 * the Worker 403 for days while the same call worked from another machine, and a status alone could
 * not tell a block of the Workers addresses from a fault of our request.
 */
export type RefusalDetail = {
  /** The first characters of the body as one line, or an empty text. */
  body: string;
  server?: string;
  contentType?: string;
  /** Cloudflare's `cf-mitigated` (for example `challenge`), when a protection answered. */
  mitigated?: string;
  /** Whether the answer went through Cloudflare (a `cf-ray` header). */
  ray: boolean;
};

/** A challenge page is tens of kilobytes; its first lines already say what it is. */
const maxBodyBytes = 2048;
const maxBodyCharacters = 300;
const maxHeaderCharacters = 100;

/** A text of a provider as one line: no control or invisible characters, single spaces. */
const oneLine = (text: string, max: number) =>
  firstCharacters(text.replace(/[\p{C}\s]+/gu, " ").trim(), max);

/**
 * The first `maxBodyBytes` of a body. The rest is cancelled, never read. A body that stalls ends
 * with the call's own time limit: the cancel makes the read that is waiting say it is done, so the
 * call never outlives its timeout, whether or not the runtime aborts a body with its request.
 */
async function startOfBody(
  response: Response,
  signal?: AbortSignal,
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const stop = () => void reader.cancel().catch(() => undefined);
  signal?.addEventListener("abort", stop, { once: true });
  const decoder = new TextDecoder();
  let text = "";
  let left = maxBodyBytes;
  try {
    while (left > 0 && !signal?.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      const piece = value.subarray(0, left);
      text += decoder.decode(piece, { stream: true });
      left -= piece.byteLength;
    }
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  await reader.cancel().catch(() => undefined);
  return text;
}

/**
 * Reads what `readRefusals` of the client keeps of a bad answer. It never throws: a body that
 * cannot be read is an empty text, since the status is still worth its log line. `signal` is the
 * time limit of the call, which the read of the body keeps to.
 */
export async function readRefusal(
  response: Response,
  signal?: AbortSignal,
): Promise<RefusalDetail> {
  const header = (name: string) => {
    const value = response.headers.get(name);
    return value ? oneLine(value, maxHeaderCharacters) : undefined;
  };
  const server = header("server");
  const contentType = header("content-type");
  const mitigated = header("cf-mitigated");
  let body = "";
  try {
    body = oneLine(await startOfBody(response, signal), maxBodyCharacters);
  } catch {
    await response.body?.cancel().catch(() => undefined);
  }
  return {
    body,
    ...(server ? { server } : {}),
    ...(contentType ? { contentType } : {}),
    ...(mitigated ? { mitigated } : {}),
    ray: response.headers.has("cf-ray"),
  };
}
