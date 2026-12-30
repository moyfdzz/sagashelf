import {
  getEntry,
  getSeasonCounts,
  saveEntry,
  totalEpisodes,
} from "../db/library";
import type { ProfileDb } from "../db/profile";
import { staleForm } from "../http/stale-form";
import { applySave } from "./rules";
import type { SaveForm } from "./schema";

// What the form of the entry writes, in the order the page shows it.
const savedFields = [
  "status",
  "progress",
  "progressUnit",
  "progressTotal",
  "score",
  "startedAt",
  "finishedAt",
  "notes",
  "visibility",
] as const;

/**
 * Saves the form of the editor of an entry (SAG-365). The entry is written only if it still has the
 * version the form was drawn with, not the one read here a moment before: a change made since
 * elsewhere (a "+1", the buttons of the title page, another tab or device) is not undone by a form
 * that never showed it. `stale` then carries what the page needs to show the form again; nothing
 * was written. A form that says what the entry already holds is `saved` either way. `refused`: the rules of the library refuse what was sent. `missing`: the person has
 * no such entry. `today` is the day in the person's own zone (ADR-067).
 */
export async function saveEntryForm(
  db: ProfileDb,
  userId: string,
  mediaId: string,
  form: SaveForm,
  today: string,
) {
  const current = await getEntry(db, userId, mediaId, "es");
  // Somebody else's entry and no entry at all look the same.
  if (!current) return { outcome: "missing" as const };

  const result = applySave(current, form, {
    totalEpisodes: totalEpisodes(await getSeasonCounts(db, mediaId)),
    type: current.type,
    today,
  });
  if (!result.ok) {
    return { outcome: "refused" as const, error: result.error };
  }

  // The state is the one read here, for the activity of the change; the version is the form's.
  const written = await saveEntry(db, userId, mediaId, result.next, {
    ...current,
    version: form.version,
  });
  if (written === "saved") return { outcome: "saved" as const };
  // Read again: what is saved now is what the page compares with, and what a second save of the
  // same form writes over.
  const now =
    written === "conflict" && (await getEntry(db, userId, mediaId, "es"));
  if (!now) return { outcome: "missing" as const };
  // Compared by what the rules would write, not by the form as it was sent: a finish date they fill
  // in, or the unit an entry that never had one gets, is not a change made elsewhere.
  const stale = staleForm(
    savedFields,
    form,
    { ...now, progressUnit: now.progressUnit ?? result.next.progressUnit },
    result.next,
  );
  // The entry already holds what the form says (the same form sent twice, the same change made in
  // both places): there is nothing to lose and nothing to ask.
  if (stale.differs.length === 0) return { outcome: "saved" as const };
  return { outcome: "stale" as const, stale };
}
