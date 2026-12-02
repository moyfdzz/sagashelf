/** The project's minimum height for a control, in pixels (SAG-258, kept at 40 by SAG-222). */
export const minTargetHeight = 40;

/**
 * Runs in the page (pass it to `page.evaluate` with `minTargetHeight`): names every control that
 * stands on its own and is shorter than `min`. Used by the E2E on the public pages and by
 * `npm run test:a11y` on the HTML of the render tests, which covers the pages that need a session.
 *
 * A link inside a sentence is left out (WCAG 2.2, 2.5.8 exempts it), and so is anything with no box
 * (hidden, or the skip link until it has the focus). It must not use anything outside its body:
 * Playwright sends only its text to the page.
 */
export function smallTargets(min: number): string[] {
  const found: string[] = [];
  const selector =
    "a[href], button, summary, input:not([type=hidden]), select, textarea, [role=switch]";
  for (const el of Array.from(document.querySelectorAll(selector))) {
    const box = el.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) continue;
    if (getComputedStyle(el).visibility === "hidden") continue;
    // A checkbox or a radio is pressed through its label too: the label is the target that counts.
    const label =
      el instanceof HTMLInputElement &&
      (el.type === "checkbox" || el.type === "radio")
        ? el.labels?.[0]
        : undefined;
    const height = label ? label.getBoundingClientRect().height : box.height;
    // In a sentence: the parent has words of its own around the element.
    const inSentence = Array.from(el.parentElement?.childNodes ?? []).some(
      (node) =>
        node.nodeType === Node.TEXT_NODE &&
        (node.textContent ?? "").trim().length > 3,
    );
    if (inSentence) continue;
    if (height < min - 0.5) {
      // `||`, not `??`: an icon with no words has an empty text, and the next name is the useful one.
      const name =
        el.getAttribute("aria-label") ||
        (label ?? el).textContent?.trim() ||
        el.getAttribute("name") ||
        el.getAttribute("href") ||
        "";
      found.push(
        `${el.tagName.toLowerCase()} "${name.trim().replace(/\s+/g, " ").slice(0, 30)}" ${Math.round(height)} px`,
      );
    }
  }
  return found;
}
