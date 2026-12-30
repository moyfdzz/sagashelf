import { useState } from "react";

/**
 * The version a refusal gave to a form (SAG-365), kept with the version the page was loaded with
 * when it came: it holds only while the page still shows that load.
 */
type Kept = { loaded: string; version: string } | null;

type Answer = {
  /** The version the loader gave. */
  loaded: string;
  /** The version of now that the last answer gave, when it was a refusal for an old version. */
  stale: string | undefined;
  /** Whether the last answer was a save. */
  saved: boolean;
};

/**
 * The version a form sends next, and what to keep for the answers after this one. A refusal for an
 * old version gives the version of now, and the page does not load its data again after a refusal:
 * without keeping it, an answer of another kind after that one (a date out of order) would put the
 * old version back in the form, and the next save would be refused once more. A save, or data
 * loaded again, ends it.
 */
export function formVersion(kept: Kept, { loaded, stale, saved }: Answer) {
  if (stale !== undefined) {
    return { version: stale, kept: { loaded, version: stale } };
  }
  if (saved || kept?.loaded !== loaded) return { version: loaded, kept: null };
  return { version: kept.version, kept };
}

/** `formVersion` for a page: the version for the hidden field of its form. */
export function useFormVersion(answer: Answer): string {
  const [kept, setKept] = useState<Kept>(null);
  const next = formVersion(kept, answer);
  // State worked out from what the page was given, set while drawing, as React asks for it.
  if (
    next.kept?.loaded !== kept?.loaded ||
    next.kept?.version !== kept?.version
  ) {
    setKept(next.kept);
  }
  return next.version;
}
