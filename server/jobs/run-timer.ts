/**
 * The time a run of a job has left. A scheduled invocation may run for 15 minutes and, on Workers
 * Paid, use up to 30 s of CPU (ADR-088), so what bounds a big batch is the wall time: each job takes
 * a limit well under those 15 minutes, starts a piece of work only when the worst case of that piece
 * still fits, and leaves the rest for its next run (SAG-332).
 */
export type RunTimer = {
  /** Milliseconds until the limit; zero or less once it has passed. */
  left: () => number;
};

/** Starts the clock of one run. `now` is the clock to read, so a test can move time itself. */
export function startRunTimer(
  limitMs: number,
  now: () => number = Date.now,
): RunTimer {
  const end = now() + limitMs;
  return { left: () => end - now() };
}
