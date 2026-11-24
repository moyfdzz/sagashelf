/**
 * How far to move a panel that hangs from an icon, to the right (or to the left, if negative), so
 * it stays `margin` pixels inside the screen. It starts aligned to the left of the icon; if that
 * would run past the right edge it slides left just enough, and a panel as wide as the screen
 * allows ends up centered between the margins. Used by the panel of the notes and by the panel of
 * the header's menu (SAG-280); in a module of its own, since the header is on every page and should
 * not bring the rest of the notes with it.
 */
export function panelOffset({
  iconLeft,
  panelWidth,
  viewportWidth,
  margin = 16,
}: {
  iconLeft: number;
  panelWidth: number;
  viewportWidth: number;
  margin?: number;
}): number {
  const farthestLeft = viewportWidth - margin - panelWidth;
  const left = Math.max(margin, Math.min(iconLeft, farthestLeft));
  return left - iconLeft;
}
