/**
 * Gives the focus back to where it was in a form once the page has answered (SAG-221).
 *
 * While a form is sent its buttons are disabled, and a form keyed by the saved values (the entry of
 * the library) is drawn again with new fields, so the focus fell to the start of the page and a
 * keyboard or screen reader user lost their place. This watches each sending made from inside a
 * form: only when the focus fell because the element that had it was disabled or taken out, it goes
 * back to that element, or to the one in its place in the same form drawn again. It never guesses:
 * a form it cannot tell apart from the others on the page, a form that is gone (a row removed), a
 * focus the person moved, a new page or a long wait all end the watch. A form that reloads the whole
 * page is not touched: the new page starts at its top, as any page does.
 */
const giveUpAfterMilliseconds = 15_000;

let frame = 0;
let started = false;

/**
 * Starts the watch once for the whole document. Calling it again does nothing: the root layout is
 * drawn again on a move inside the site (SAG-24), and a watch must outlive that.
 */
export function startFocusAfterSubmit(): void {
  if (started) return;
  started = true;
  document.addEventListener("submit", onSubmit, true);
}

/** What makes a form itself: where it sends and its hidden values (the id of a row, an intent). */
function signatureOf(form: HTMLFormElement): string {
  const hidden = Array.from(
    form.querySelectorAll<HTMLInputElement>('input[type="hidden"]'),
    (input) => `${input.name}=${input.value}`,
  );
  return [
    form.getAttribute("action") ?? "",
    form.getAttribute("method") ?? "",
    ...hidden,
  ].join("\n");
}

function formsLike(signature: string): HTMLFormElement[] {
  return Array.from(document.forms).filter(
    (form) => signatureOf(form) === signature,
  );
}

function isNowhere(element: Element | null): boolean {
  return element === null || element === document.body;
}

function onSubmit(event: SubmitEvent) {
  cancelAnimationFrame(frame);
  const form = event.target;
  const had = document.activeElement;
  // A field or a button of the form sent, with the focus on it (a click that does not focus, as in
  // Safari, leaves nothing to give back).
  if (!(form instanceof HTMLFormElement) || !(had instanceof HTMLElement))
    return;
  const place = Array.from(form.elements).indexOf(had);
  if (place < 0) return;
  const signature = signatureOf(form);
  const path = window.location.pathname;
  const until = performance.now() + giveUpAfterMilliseconds;
  let lost = false;

  // The element itself, or the one in its place in the same form drawn again.
  const find = (): HTMLElement | null => {
    if (had.isConnected) return had;
    const like = formsLike(signature);
    if (like.length !== 1) return null;
    const twin = like[0].elements[place];
    return twin instanceof HTMLElement &&
      twin.tagName === had.tagName &&
      twin.getAttribute("name") === had.getAttribute("name")
      ? twin
      : null;
  };

  const watch = () => {
    if (window.location.pathname !== path || performance.now() > until) return;
    const now = document.activeElement;
    if (!isNowhere(now)) {
      // Still on it while the page answers: wait. Anywhere else: the person moved on.
      if (now === had && !lost) frame = requestAnimationFrame(watch);
      return;
    }
    // The focus fell. Only the sending's own doing is undone: the element disabled or gone. An
    // element still there and enabled lost it to the person (a click on the page).
    if (!lost && had.isConnected && !had.matches(":disabled")) return;
    lost = true;
    const back = find();
    if (back === null && !had.isConnected && formsLike(signature).length === 0)
      return;
    if (back && !back.matches(":disabled")) {
      back.focus();
      return;
    }
    frame = requestAnimationFrame(watch);
  };
  frame = requestAnimationFrame(watch);
}
