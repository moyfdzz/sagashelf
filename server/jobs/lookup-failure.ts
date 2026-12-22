import { outcomeOf, ProviderError } from "../providers/http";

/**
 * One log line for a lookup of a batch job that failed (SAG-348). The summary of the batch only
 * counts the failures, and a lookup that fails every day never raised a `job.failed`, so nothing
 * said why MangaUpdates gave no number of volumes for days. `id` is the id of the title in the
 * provider's catalog. The line carries how the call ended (as the call count names it), the status
 * the provider answered with when there was one, and the name of an error that is not the
 * client's; never a message or an address. A text of the answer is there only when the client was
 * told to keep it (`readRefusals`, SAG-349): the start of the body and who answered.
 */
export function logLookupFailure(
  event: string,
  id: number,
  error: unknown,
): void {
  const status = error instanceof ProviderError ? error.status : undefined;
  const refusal = error instanceof ProviderError ? error.refusal : undefined;
  console.log(
    JSON.stringify({
      event,
      id,
      reason: outcomeOf(error),
      ...(status === undefined ? {} : { status }),
      ...(refusal ? { refusal } : {}),
      ...(error instanceof ProviderError
        ? {}
        : { error: error instanceof Error ? error.name : "unknown" }),
    }),
  );
}
