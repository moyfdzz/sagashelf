import { useEffect, useRef, useState } from "react";

/**
 * Plays a part of the home once, by itself, when it scrolls into view (SAG-277: the owner preferred
 * this to an animation tied to the scroll). The element carries `data-reveal`, and app/app.css says
 * where its children start (`armed`) and how they move to where they are drawn (`play`).
 *
 * The page is drawn in the end state, so without JavaScript, for a person who asked for less motion,
 * and for a part already on the screen when the page loads (or when the browser restores the scroll)
 * nothing moves and nothing jumps. Only a part still below the screen is armed.
 */
export function useRevealOnView<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [state, setState] = useState<"still" | "armed" | "play">("still");

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (element.getBoundingClientRect().top < innerHeight) return;

    setState("armed");
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setState("play");
          observer.disconnect();
        }
      },
      // A little of it must be on the screen, so the motion is seen and not spent below the fold.
      { rootMargin: "0px 0px -15% 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, state] as const;
}
