import {
  customKinds,
  maxCustomEntries,
  maxCustomParts,
  maxCustomTitle,
  maxCustomYear,
  minCustomYear,
} from "./schema";

/** The limits of a custom title as its form shows them, sent once by the loader (SAG-19). */
export const customLimits = {
  kinds: customKinds,
  maxEntries: maxCustomEntries,
  maxTitle: maxCustomTitle,
  minYear: minCustomYear,
  maxYear: maxCustomYear,
  maxParts: maxCustomParts,
} as const;
