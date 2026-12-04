import { useState } from "react";

import { LateStatus } from "~/components/LateStatus";
import { StatusToast } from "~/components/StatusToast";

type Props = {
  /** The text of the result, or `null` when there is none to show. */
  message: string | null;
  /**
   * Anything that is a new value for each new result, like the `actionData` of an action or a time
   * stamp. Without it the text itself is used, so the same text twice in a row shows only once.
   */
  messageKey?: unknown;
};

/**
 * Where the result of creating, changing or deleting something appears (SAG-159): a toast over the
 * top of the page that closes by itself. Every page that shows a result uses this one and does not
 * write the box again.
 *
 * What is seen and what is said are apart (SAG-221): the toast is drawn by the server too, so it
 * shows without JavaScript, and `LateStatus` says it once the page runs, so a result that came with
 * a reload of the whole page is said too. When the toast closes, the region is emptied.
 */
export function StatusRegion({ message, messageKey }: Props) {
  const signal = messageKey ?? message;
  // A new signal starts a new toast, so one that was closed shows again.
  const [seen, setSeen] = useState(signal);
  const [shown, setShown] = useState(0);
  const [closed, setClosed] = useState<number | null>(null);
  if (signal !== seen) {
    setSeen(signal);
    setShown((count) => count + 1);
  }

  return (
    <>
      <div className="pointer-events-none fixed inset-x-4 top-20 z-50 sm:right-6 sm:left-auto sm:w-96">
        {message ? (
          <StatusToast key={shown} onClose={() => setClosed(shown)}>
            {message}
          </StatusToast>
        ) : null}
      </div>
      <LateStatus text={closed === shown ? null : message} round={shown} />
    </>
  );
}
