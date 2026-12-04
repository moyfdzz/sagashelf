import { useEffect, useState } from "react";

/**
 * How long after a result appears the live region says it. A region already full when the page
 * loads is not said by most screen readers (SAG-221), so it always arrives empty and is filled once
 * the page runs; the wait lets a reader take note of the empty region first.
 */
const announceDelayMilliseconds = 300;

type Props = {
  /** What to say, or `null` for nothing. */
  text: string | null;
  /** A new number for each new result, so the same text twice is said twice. */
  round?: number;
};

/**
 * A hidden `role="status"` region that says a result to a screen reader (SAG-221). The text a
 * person sees is drawn apart, by the server too, so it shows without JavaScript; this region
 * always arrives empty and is filled only after the page runs, so a result that came with a
 * reload of the whole page (`?notice=`) is said, not only one that came without.
 */
export function LateStatus({ text, round = 0 }: Props) {
  const [ready, setReady] = useState<number | null>(null);
  useEffect(() => {
    if (!text) return;
    const timer = setTimeout(() => setReady(round), announceDelayMilliseconds);
    return () => clearTimeout(timer);
  }, [text, round]);

  return (
    <p role="status" className="sr-only">
      {text && ready === round ? <span key={round}>{text}</span> : null}
    </p>
  );
}
