import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { contentId } from "~/lib/skip";

// Long enough to read, short enough not to stay in the way. It waits while the pointer is on the
// toast or the focus is in it (SAG-221, WCAG 2.2.1), and starts again when they leave; the close
// button is there too, and the message is also said by the page's live region.
const visibleMilliseconds = 7000;

/**
 * A short "it worked" message that appears over the page and goes away by itself. It only draws
 * the message: `StatusRegion` says it to a screen reader in a region of its own. Without
 * JavaScript it simply stays.
 */
export function StatusToast({
  children,
  onClose,
}: {
  children: ReactNode;
  /** Called once when the toast closes, by itself or by its button. */
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  // Where the focus came from when it entered the toast, to give it back when the toast closes.
  const cameFrom = useRef<HTMLElement | null>(null);
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const waiting = pointed || focused;

  // The timer runs only while the focus is outside, so there is no focus to give back.
  const closeByItself = useEffectEvent(() => {
    setOpen(false);
    onClose?.();
  });

  useEffect(() => {
    if (waiting) return;
    const timer = setTimeout(closeByItself, visibleMilliseconds);
    return () => clearTimeout(timer);
  }, [waiting]);

  function close() {
    // Closed with the focus inside: give it back instead of letting it fall to the top of the page.
    if (box.current?.contains(document.activeElement)) {
      const back = cameFrom.current;
      (back?.isConnected ? back : document.getElementById(contentId))?.focus();
    }
    setOpen(false);
    onClose?.();
  }

  if (!open) return null;

  return (
    <div
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      ref={box}
      onFocus={(event) => {
        if (
          event.relatedTarget instanceof HTMLElement &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          cameFrom.current = event.relatedTarget;
        setFocused(true);
      }}
      onBlur={(event) => {
        // Moving between parts of the toast is not leaving it.
        if (!event.currentTarget.contains(event.relatedTarget))
          setFocused(false);
      }}
      className="border-success-edge bg-success-bg text-success-fg pointer-events-auto flex items-start gap-3 rounded-md border px-4 py-3 shadow-lg motion-safe:animate-toast-in"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        className="mt-0.5 size-5 shrink-0"
        fill="currentColor"
      >
        {/* evenodd cuts the check mark out of the circle instead of filling over it. */}
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm3.7-9.3a1 1 0 0 0-1.4-1.4L9 10.58 7.7 9.3a1 1 0 0 0-1.4 1.4l2 2a1 1 0 0 0 1.4 0l4-4Z"
        />
      </svg>
      <p className="min-w-0 flex-1 font-semibold">{children}</p>
      <button
        type="button"
        onClick={close}
        aria-label={t("common.close")}
        className="focus-visible:outline-success-edge -m-2.5 rounded-md p-2.5 hover:bg-black/10 focus-visible:outline-2 dark:hover:bg-white/10"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className="size-5"
          fill="currentColor"
        >
          <path d="M5.3 5.3a1 1 0 0 1 1.4 0L10 8.6l3.3-3.3a1 1 0 1 1 1.4 1.4L11.4 10l3.3 3.3a1 1 0 0 1-1.4 1.4L10 11.4l-3.3 3.3a1 1 0 0 1-1.4-1.4L8.6 10 5.3 6.7a1 1 0 0 1 0-1.4Z" />
        </svg>
      </button>
    </div>
  );
}
