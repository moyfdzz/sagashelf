// The look of the small drawings of the app on the home (SAG-277), in one place for the steps and the
// social tiles. Whole class names, so Tailwind generates them.

/** The box of one drawing. */
export const mockClass =
  "border-border bg-surface rounded-lg border p-3 text-sm";

const chip = "rounded-full border px-3 py-1 font-semibold";

/** An option drawn as a pill, such as a status or a privacy level. */
export const chipClass = `${chip} border-border`;

/** The chosen one. */
export const chosenChipClass = `${chip} bg-accent text-accent-fg border-transparent`;
