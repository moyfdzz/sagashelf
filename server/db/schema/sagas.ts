import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { maxSagaName } from "../../sagas/admin-schema";
import {
  maxSuggestedWork,
  maxSuggestionNote,
} from "../../sagas/suggestion-values";
import { moderationState } from "./lists";
import { type LocalizedText, primaryId, timestamps } from "./shared";
import { users } from "./users";

const longestName = sql.raw(String(maxSagaName));

/** A story told across formats: the page that groups its books, films, series and manga. */
export const sagas = pgTable(
  "sagas",
  {
    id: primaryId(),
    slug: text("slug").notNull().unique(),
    // The name in English, the fallback of `titles`.
    title: text("title").notNull(),
    // The name in each language (SAG-25): `{ "es": "...", "en": "..." }`.
    titles: jsonb("titles")
      .$type<LocalizedText>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    // A hash of the curated entry the saga was last saved from (`server/sagas/curated.ts`): the
    // sync saves a saga again only when the entry changed.
    sourceHash: text("source_hash"),
    // Whether visitors can see the saga (SAG-92). A draft is seen only by an administrator, and a
    // saga suggested from Wikidata is always born a draft.
    status: text("status").notNull().default("published"),
    // Who owns the saga's content: `file` (the curated file seeds it and its sync updates it),
    // `admin` (an administrator edited it on the screen, so the sync never touches it) or
    // `wikidata` (a draft the cron proposed, which only an administrator changes).
    origin: text("origin").notNull().default("file"),
    // The media franchise a draft was proposed from, so it is not proposed twice.
    franchiseQid: text("franchise_qid").unique(),
    description: jsonb("description").$type<LocalizedText>(),
    imageUrl: text("image_url"),
    ...timestamps,
  },
  (t) => [
    check("sagas_status_check", sql`${t.status} in ('draft', 'published')`),
    check(
      "sagas_origin_check",
      sql`${t.origin} in ('file', 'admin', 'wikidata')`,
    ),
    // `maxSagaName` of the curation screen; a draft of Wikidata is cut to it (SAG-200).
    check(
      "sagas_title_length_check",
      sql`char_length(${t.title}) <= ${longestName} and coalesce(char_length(${t.titles}->>'es'), 0) <= ${longestName} and coalesce(char_length(${t.titles}->>'en'), 0) <= ${longestName}`,
    ),
  ],
);

/**
 * The works of a saga as Wikidata items (SAG-25, ADR-026). A member can be a title our catalog
 * holds or only a name Wikidata knows, so it is kept by its item (`Q...`) and matched to the
 * catalog when a page is read. There is no foreign key to the item: it may arrive after the row.
 * `position` is the order of the story as curated; the release order comes from the year.
 */
export const sagaWikidataMembers = pgTable(
  "saga_wikidata_members",
  {
    sagaId: uuid("saga_id")
      .notNull()
      .references(() => sagas.id, { onDelete: "cascade" }),
    qid: text("qid").notNull(),
    // Unique per saga through `saga_wikidata_members_saga_position_unique` (migration 0051, SAG-202),
    // a constraint checked at the end of each statement so a move can swap two places.
    position: integer("position").notNull(),
    ...timestamps,
  },
  (t) => [
    primaryKey({ columns: [t.sagaId, t.qid] }),
    check("saga_wikidata_members_qid_check", sql`${t.qid} ~ '^Q[0-9]{1,12}$'`),
    index("saga_wikidata_members_qid_idx").on(t.qid),
  ],
);

/**
 * The sagas an administrator deleted (SAG-312, ADR-026), so they do not come back by themselves.
 * The sync of the curated file skips the address of a deleted saga of the file or of the screen, and
 * the drafts of Wikidata skip the franchise a deleted draft came from and every franchise of the
 * works the deleted saga had, the same ones its works kept out while it existed. A saga an
 * administrator creates again with the same address is the screen's, which the file never saves
 * over, so the row stays. Who deleted it is in `audit_log`.
 */
export const deletedSagas = pgTable(
  "deleted_sagas",
  {
    slug: text("slug").primaryKey(),
    // Who owned the saga when it was deleted: only `file` and `admin` keep the file from saving the
    // address again (a draft of Wikidata never came from the file).
    origin: text("origin").notNull(),
    // The franchise a draft of Wikidata was proposed from.
    franchiseQid: text("franchise_qid"),
    // The works the saga had, as Wikidata items.
    memberQids: text("member_qids")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    deletedAt: timestamp("deleted_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      "deleted_sagas_origin_check",
      sql`${t.origin} in ('file', 'admin', 'wikidata')`,
    ),
    check(
      "deleted_sagas_franchise_qid_check",
      sql`${t.franchiseQid} ~ '^Q[0-9]{1,12}$'`,
    ),
    check(
      "deleted_sagas_member_qids_check",
      sql`array_to_string(${t.memberQids}, ',') ~ '^(Q[0-9]{1,12}(,Q[0-9]{1,12})*)?$'`,
    ),
    index("deleted_sagas_franchise_qid_idx").on(t.franchiseQid),
  ],
);

const longestWork = sql.raw(String(maxSuggestedWork));
const longestNote = sql.raw(String(maxSuggestionNote));

/**
 * A work a person says a saga is missing (SAG-93, ADR-079), waiting for an administrator who adds it
 * (`approved`) or not (`rejected`). The work is what the person wrote, a title or a Wikidata address;
 * `qid` is the item it names, or the one the administrator added. Gone with the saga and with the
 * account of its author; who decided is in `audit_log`.
 */
export const sagaSuggestions = pgTable(
  "saga_suggestions",
  {
    id: primaryId(),
    sagaId: uuid("saga_id")
      .notNull()
      .references(() => sagas.id, { onDelete: "cascade" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    work: text("work").notNull(),
    qid: text("qid"),
    note: text("note"),
    state: moderationState("state").notNull().default("pending"),
    ...timestamps,
  },
  (t) => [
    check(
      "saga_suggestions_work_length_check",
      sql`char_length(${t.work}) between 1 and ${longestWork}`,
    ),
    check(
      "saga_suggestions_note_length_check",
      sql`char_length(${t.note}) <= ${longestNote}`,
    ),
    check("saga_suggestions_qid_check", sql`${t.qid} ~ '^Q[0-9]{1,12}$'`),
    index("saga_suggestions_author_idx").on(t.authorId),
    // The queue: what still needs a decision, oldest first.
    index("saga_suggestions_pending_idx")
      .on(t.createdAt)
      .where(sql`${t.state} = 'pending'`),
    // A person cannot send the same work for the same saga twice while it waits.
    uniqueIndex("saga_suggestions_pending_unique")
      .on(t.sagaId, t.authorId, sql`lower(${t.work})`)
      .where(sql`${t.state} = 'pending'`),
  ],
);
