import { z } from "zod";

import { storableDay } from "../db/storable-dates";
import { cleanLongText, countCharacters } from "../http/form-text";
import { genres } from "../providers/genres";
import {
  libraryTypes,
  libraryViews,
  libraryStatuses,
  notesMaxLength,
  progressMax,
  progressUnits,
  searchMaxLength,
  sortOptions,
  viewingNotesMaxLength,
  visibilityLevels,
  type LibrarySectionKey,
} from "./values";

/**
 * An empty field of the form means "no value". A field that is missing (the form leaves out the
 * finish date while the title is not completed) means the same.
 */
const optionalDate = z
  .union([z.literal(""), storableDay])
  .optional()
  .transform((value) => (value ? value : null));

/**
 * The version of an entry as `getEntry` gives it (`versionSql`): the time it was last written, in
 * UTC, to the microsecond. Nothing else is taken for one, so what reaches the comparison of
 * `saveEntry` is always a time.
 */
const entryVersion = z
  .string()
  .regex(
    /^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.][0-9]{1,6})?$/,
  );

const saveSchema = z.strictObject({
  intent: z.literal("save"),
  // The version the form was drawn with (SAG-365): the save is refused when the entry has another
  // one by then, so a form left open in another tab does not undo what was saved since.
  version: entryVersion,
  status: z.enum(libraryStatuses),
  progress: z
    .string()
    .regex(/^\d{1,6}$/)
    .transform(Number)
    .pipe(z.number().int().min(0).max(progressMax)),
  // Only the editor of a book or a manga sends these; empty or missing means "none".
  progressUnit: z
    .union([z.literal(""), z.enum(progressUnits)])
    .optional()
    .transform((value) => (value ? value : null)),
  progressTotal: z
    .union([z.literal(""), z.string().regex(/^\d{1,6}$/)])
    .optional()
    .transform((value) => (value ? Number(value) : null))
    .pipe(z.number().int().min(1).max(progressMax).nullable()),
  score: z
    .string()
    .regex(/^(?:10|[1-9])?$/)
    .transform((value) => (value === "" ? null : Number(value))),
  startedAt: optionalDate,
  finishedAt: optionalDate,
  // The database counts characters, not UTF-16 units: an emoji is one.
  notes: z
    .string()
    .transform(cleanLongText)
    .refine(
      (value) => countCharacters(value) <= notesMaxLength,
      "notes_too_long",
    )
    .transform((value) => (value === "" ? null : value)),
  visibility: z.enum(visibilityLevels),
});

// The fields of an earlier viewing have their own names, so an error names the form it belongs to.
const viewingFields = {
  viewStartedOn: optionalDate,
  viewFinishedOn: optionalDate,
  viewNotes: z
    .string()
    .transform(cleanLongText)
    .refine(
      (value) => countCharacters(value) <= viewingNotesMaxLength,
      "notes_too_long",
    )
    .transform((value) => (value === "" ? null : value)),
};

type ViewingDates = {
  viewStartedOn: string | null;
  viewFinishedOn: string | null;
};

/** A viewing cannot end before it starts. The database has the same rule as a second wall. */
const datesInOrder = (
  { viewStartedOn, viewFinishedOn }: ViewingDates,
  context: z.RefinementCtx,
) => {
  if (viewStartedOn && viewFinishedOn && viewFinishedOn < viewStartedOn) {
    context.addIssue({
      code: "custom",
      path: ["viewFinishedOn"],
      message: "dates_order",
    });
  }
};

/**
 * What the editor forms can send: save every field, start again, remove the entry, or add,
 * change or remove an earlier viewing.
 */
export const libraryActionSchema = z.discriminatedUnion("intent", [
  saveSchema,
  z.strictObject({ intent: z.literal("remove") }),
  z.strictObject({ intent: z.literal("rewatch") }),
  // The alerts of new episodes of this title (SAG-101). A ticked box is sent and an unticked one is
  // not, so `notify` is "on" or it is missing.
  z.strictObject({
    intent: z.literal("notify"),
    notify: z.literal("on").optional(),
  }),
  // Marks or unmarks this title as a favorite (SAG-112). The button says which one it is.
  z.strictObject({
    intent: z.literal("favorite"),
    favorite: z.enum(["on", "off"]),
  }),
  // Pins this favorite to the profile, or takes it off (SAG-275). The button says which one it is.
  z.strictObject({
    intent: z.literal("pin"),
    pin: z.enum(["on", "off"]),
  }),
  z
    .strictObject({ intent: z.literal("viewing_add"), ...viewingFields })
    .superRefine(datesInOrder),
  z
    .strictObject({
      intent: z.literal("viewing_save"),
      viewingId: z.uuid(),
      ...viewingFields,
    })
    .superRefine(datesInOrder),
  z.strictObject({ intent: z.literal("viewing_remove"), viewingId: z.uuid() }),
]);

/** What the form of the editor sends: its fields and the version it was drawn with. */
export type SaveForm = z.output<typeof saveSchema>;

/** The fields of the entry that the form sends: what the rules work on. */
export type SaveInput = Omit<SaveForm, "version">;

export const addEntrySchema = z.strictObject({ mediaId: z.uuid() });

/** The forms of the page that orders the pinned favorites (SAG-275): move one, or unpin it. */
export const favoriteOrderSchema = z.discriminatedUnion("intent", [
  z.strictObject({
    intent: z.literal("move"),
    mediaId: z.uuid(),
    direction: z.enum(["up", "down"]),
  }),
  z.strictObject({ intent: z.literal("unpin"), mediaId: z.uuid() }),
]);

/**
 * A title that only a provider knows, as the search gives it: where it comes from and its id
 * there. The id looks like `movie/603` for TMDB: letters, digits and a few separators, never more
 * than 64. It is the same thing `/media/open` takes, so a title is named the same way by both.
 * Google Books is not on the list: nothing of it is ever saved (SAG-67, ADR-073).
 */
export const externalTitleSchema = z.strictObject({
  provider: z.enum(["tmdb", "tvmaze", "wikidata", "open_library", "mangadex"]),
  id: z.string().regex(/^[A-Za-z0-9_/.-]{1,64}$/),
});

const pageParam = z
  .string()
  .regex(/^\d{1,4}$/)
  .transform(Number)
  .pipe(z.number().int().min(1))
  .catch(1);

/**
 * The filters of the library page, read from the address. A value that is not valid is ignored.
 * Each section has its own page: `?completed_page=2`.
 */
export const libraryQuerySchema = z
  .object({
    type: z.enum(libraryTypes).optional().catch(undefined),
    q: z
      .string()
      // Whole characters, never half of an emoji (SAG-189).
      .transform((value) =>
        [...value.trim()].slice(0, searchMaxLength).join(""),
      )
      .transform((value) => (value === "" ? undefined : value))
      .optional()
      .catch(undefined),
    view: z.enum(libraryViews).optional().catch(undefined),
    visibility: z.enum(visibilityLevels).optional().catch(undefined),
    favorites_page: pageParam,
    in_progress_page: pageParam,
    planned_page: pageParam,
    paused_page: pageParam,
    dropped_page: pageParam,
    completed_page: pageParam,
    year: z
      .string()
      .regex(/^\d{4}$/)
      .transform(Number)
      .optional()
      .catch(undefined),
    // A minimum from 1 to 10, or `none`: the entries that were never scored.
    score: z
      .union([
        z.literal("none"),
        z
          .string()
          .regex(/^(?:10|[1-9])$/)
          .transform(Number),
      ])
      .optional()
      .catch(undefined),
    // Exactly this score, from 1 to 10: where a bar of the statistics page leads (SAG-61).
    rated: z
      .string()
      .regex(/^(?:10|[1-9])$/)
      .transform(Number)
      .optional()
      .catch(undefined),
    // The titles of one genre of our list (ADR-024): where a genre of the statistics page leads
    // (SAG-86). A key that is not on the list is ignored.
    genre: z.enum(genres).optional().catch(undefined),
    sort: z.enum(sortOptions).catch("recent"),
  })
  .transform(
    ({
      favorites_page,
      in_progress_page,
      planned_page,
      paused_page,
      dropped_page,
      completed_page,
      ...rest
    }) => ({
      ...rest,
      pages: {
        favorites: favorites_page,
        in_progress: in_progress_page,
        planned: planned_page,
        paused: paused_page,
        dropped: dropped_page,
        completed: completed_page,
      } satisfies Record<LibrarySectionKey, number>,
    }),
  );

export type LibraryQuery = z.output<typeof libraryQuerySchema>;
