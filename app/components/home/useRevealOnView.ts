import { useEffect, useRef, useState } from "react";

// How much of the part must be on the screen before it plays, so the motion is seen and not spent
// below the fold. Low enough that a part taller than the screen (the steps on a phone) still gets it.
const playAt = 0.2;

/**
 * Plays a part of the home by itself when it scrolls into view, and again each time it comes back
 * (SAG-277: the owner preferred this to an animation tied to the scroll). The element carries
 * `data-reveal`, and app/app.css says where its children start (`armed`) and how they move to where
 * they are drawn (`play`). A part is armed again only once it is wholly off the screen, so the
 * reader never sees it jump back to its start.
 *
 * The page is drawn in the end state, so without JavaScript and for a person who asked for less
 * motion nothing moves. A part already on the screen when the page loads (or when the browser
 * restores the scroll) is not armed either: it plays only after it has left and come back.
 */
export function useRevealOnView<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [state, setState] = useState<"still" | "armed" | "play">("still");

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    if (element.getBoundingClientRect().top >= innerHeight) setState("armed");
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) setState("armed");
          // A part that was never armed has nothing to play.
          else if (entry.intersectionRatio >= playAt)
            setState((now) => (now === "still" ? "still" : "play"));
        }
      },
      { threshold: [0, playAt] },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, state] as const;
}
