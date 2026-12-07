import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import { likesForExport, type ExportedLike } from "../db/feed";
import { readableByOwner } from "../db/notifications";
import { requesterCardShown } from "../db/person-visibility";
import type { ProfileDb } from "../db/profile";
import { reviewsForExport, type ExportedReview } from "../db/reviews";
import {
  suggestionsForExport,
  type ExportedSuggestion,
} from "../db/saga-suggestions";
import {
  activity,
  contactMessages,
  customEntries,
  blocks,
  followRequests,
  follows,
  libraryEntries,
  libraryViewings,
  listItems,
  lists,
  mediaItems,
  mutes,
  notifications,
  pictureUploads,
  reports,
  users,
  webhookEndpoints,
} from "../db/schema";
import { followNoticeTypes, withoutActor } from "../social/follow-notice";
import { likeReceivedType, withoutLikers } from "../social/like-notice";
import { maskWebhookUrl } from "../webhooks/discord-url";
import { timesWatched } from "../library/rules";

/** Everything SagaShelf holds about one person, in a shape they can read and keep. */
export type AccountExport = {
  /** The shape of this file. The import (SAG-41) reads this version and refuses any other. */
  schemaVersion: 1;
  exportedAt: string;
  profile: {
    username: string;
    displayName: string | null;
    avatarUrl: string | null;
    bio: string | null;
    locale: string;
    privacy: string;
    /** The time zone the person chose (SAG-214), or null. Added without changing `schemaVersion`. */
    timeZone: string | null;
    createdAt: string;
    /**
     * When the person confirmed they are 18 or older and turned adult material on (SAG-70), or
     * null while it is off. Added without changing `schemaVersion`: older files do not have it.
     */
    adultContentSince: string | null;
  };
  libraryEntries: Record<string, unknown>[];
  /**
   * The titles the person created themselves (SAG-171): every descriptive field of the title, never
   * the id, the moderation state or what only the catalog fills (popularity, when it was fetched).
   * A file from before SAG-171 has only `title`, `originalTitle`, `visibility` and `createdAt`, so
   * the import (SAG-41) must treat the other fields as optional. `schemaVersion` stays 1 because
   * fields were only added.
   */
  customEntries: {
    type: string;
    title: string;
    originalTitle: string | null;
    year: number | null;
    synopsis: Record<string, string>;
    creators: string[] | null;
    runtimeMinutes: number | null;
    genres: string[] | null;
    imageUrl: string | null;
    status: string;
    /** The kind of story the person chose (SAG-19): movie, series, anime, book or manga. */
    kind: string;
    /** The episodes, pages or chapters the person said it has, or null. */
    parts: number | null;
    visibility: string;
    createdAt: Date;
  }[];
  /** The lists the person made, with who may see each one (SAG-171). Never the id of a row. */
  lists: {
    title: string;
    description: string | null;
    visibility: string;
    createdAt: Date;
    items: { title: string; position: number; note: string | null }[];
  }[];
  /**
   * The webhooks the person connected (SAG-27). The address is masked: it holds the token that lets
   * anyone post in the channel, and a file that is downloaded can be sent, stored or shared.
   */
  webhooks: {
    kind: string;
    maskedUrl: string;
    eventTypes: string[];
    enabled: boolean;
    createdAt: string;
  }[];
  /**
   * The notifications inside the app (SAG-102), the last 30 days: what each one said, when it was
   * made and when it was read. Never the id of the row.
   */
  notifications: {
    type: string;
    payload: Record<string, unknown>;
    createdAt: string;
    readAt: string | null;
  }[];
  /**
   * Who the person follows, has blocked and has muted (SAG-21), by username and since when. Only what
   * the person did: never who follows them or who blocked them. An erased account is left out. The
   * one exception is the requests waiting for their answer, which they already see in the app.
   */
  social: {
    following: { username: string; since: string }[];
    blocked: { username: string; since: string }[];
    muted: { username: string; since: string }[];
    /** The requests to follow the person sent (SAG-108), declined ones too: they look sent. */
    requestsSent: { username: string; since: string }[];
    /** The requests waiting for the person's answer. A declined one is not listed. */
    requestsReceived: { username: string; since: string }[];
  };
  /** The reports the person sent (SAG-142). Never the reports about them, which name somebody else. */
  reportsMade: {
    kind: string;
    username: string | null;
    reason: string;
    details: string | null;
    status: string;
    cancelledAt: string | null;
    createdAt: string;
  }[];
  /** The record of each picture the person tried to upload, kept 90 days. Never the image. */
  pictureUploads: {
    sha256: string;
    result: string;
    ipAddress: string | null;
    createdAt: string;
  }[];
  /** The messages the person sent from the contact page (SAG-110), kept 90 days. */
  contactMessages: {
    kind: string;
    body: string;
    status: string;
    createdAt: string;
  }[];
  /**
   * What the person did, as the people who follow them may see it (SAG-44): the kind of event, its
   * title, its small details (the progress, the score), who may see it and when. Never the id of a
   * row. A file from before SAG-44 has no `activity`; `schemaVersion` stays 1 because a field was
   * only added, and the import never reads it.
   */
  activity: {
    type: string;
    title: string | null;
    payload: Record<string, unknown>;
    visibility: string;
    createdAt: string;
  }[];
  /**
   * The events the person liked (SAG-22): the kind of event, when they liked it, and its title
   * while the event is still shown to them. Never who wrote the event (that is what someone else
   * did). A file from before SAG-22 has no `likes`; they are never imported (ADR-055).
   */
  likes: ExportedLike[];
  /**
   * The reviews the person wrote (SAG-22, ADR-053), all of them, as they wrote them: the title, the
   * text, the spoiler mark, who may see it, whether a moderator removed it, and when. A file from
   * before SAG-22 has no `reviews`; their own import is SAG-270.
   */
  reviews: ExportedReview[];
  /** The works the person suggested for a saga (SAG-93), without the decision. Absent before it. */
  sagaSuggestions: ExportedSuggestion[];
};

/**
 * The data of one active account. Never the Clerk id, the role, the email address (Clerk keeps
 * the address; here there is only a normalized copy) or anything about other people.
 * Returns null when the account does not exist or was erased.
 */
export async function exportAccount(
  db: ProfileDb,
  userId: string,
  now: Date = new Date(),
): Promise<AccountExport | null> {
  const [user] = await db
    .select({
      username: users.username,
      displayName: users.displayName,
      avatarUrl: users.avatarUrl,
      bio: users.bio,
      locale: users.locale,
      privacy: users.privacy,
      timeZone: users.timeZone,
      createdAt: users.createdAt,
      adultContentAt: users.adultContentAt,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user || user.deletedAt) return null;

  const asNames = (
    rows: { username: string; deletedAt: Date | null; since: Date }[],
  ) =>
    rows
      .filter((row) => row.deletedAt === null)
      .map((row) => ({
        username: row.username,
        since: row.since.toISOString(),
      }));

  // The queries do not depend on each other, so they run together. Every one has a fixed order, so
  // two exports of the same data are equal (SAG-173). Only the viewings and the list items wait
  // for the rows they belong to.
  const [
    entryRows,
    custom,
    ownLists,
    endpoints,
    inbox,
    following,
    blocked,
    muted,
    requestsSent,
    requestsReceived,
    madeReports,
    uploads,
    sentMessages,
    events,
    liked,
    written,
    suggested,
  ] = await Promise.all([
    db
      .select({
        entryId: libraryEntries.id,
        // Where the title comes from. Public catalog ids, not personal data: they are what lets
        // an import match the title exactly instead of by its name.
        source: sql<{ provider: string; id: string } | null>`(
          SELECT jsonb_build_object('provider', e.provider, 'id', e.external_id)
          FROM media_external_ids e
          WHERE e.media_id = ${libraryEntries.mediaId}
          ORDER BY e.created_at, e.id LIMIT 1
        )`,
        title: mediaItems.title,
        titles: mediaItems.titles,
        status: libraryEntries.status,
        progress: libraryEntries.progress,
        progressUnit: libraryEntries.progressUnit,
        progressTotal: libraryEntries.progressTotal,
        score: libraryEntries.score,
        startedAt: libraryEntries.startedAt,
        finishedAt: libraryEntries.finishedAt,
        notes: libraryEntries.notes,
        visibility: libraryEntries.visibility,
        // Whether the person is told about the new episodes of the title (SAG-101).
        notifyNewEpisodes: libraryEntries.notifyNewEpisodes,
        // When the person marked the title as a favorite, or null (SAG-112).
        favoritedAt: libraryEntries.favoritedAt,
        // The place of a favorite pinned to the profile, from 1 to 12, or null (SAG-275). Stored
        // from 0, written from 1 so the file reads like the profile.
        favoriteRank: sql<
          number | null
        >`(${libraryEntries.favoriteRank} + 1)::int`,
        createdAt: libraryEntries.createdAt,
      })
      .from(libraryEntries)
      .innerJoin(mediaItems, eq(libraryEntries.mediaId, mediaItems.id))
      .where(eq(libraryEntries.userId, userId))
      .orderBy(libraryEntries.createdAt, libraryEntries.id),
    db
      .select({
        type: mediaItems.type,
        title: mediaItems.title,
        originalTitle: mediaItems.originalTitle,
        year: mediaItems.year,
        synopsis: mediaItems.synopsis,
        creators: mediaItems.creators,
        runtimeMinutes: mediaItems.runtimeMinutes,
        genres: mediaItems.genres,
        imageUrl: mediaItems.imageUrl,
        status: mediaItems.status,
        kind: customEntries.kind,
        parts: customEntries.parts,
        visibility: customEntries.visibility,
        createdAt: customEntries.createdAt,
      })
      .from(customEntries)
      .innerJoin(mediaItems, eq(customEntries.mediaId, mediaItems.id))
      .where(eq(customEntries.ownerId, userId))
      .orderBy(customEntries.createdAt, customEntries.mediaId),
    db
      .select({
        id: lists.id,
        title: lists.title,
        description: lists.description,
        visibility: lists.visibility,
        createdAt: lists.createdAt,
      })
      .from(lists)
      .where(eq(lists.ownerId, userId))
      .orderBy(lists.createdAt, lists.id),
    db
      .select({
        kind: webhookEndpoints.kind,
        url: webhookEndpoints.url,
        eventTypes: webhookEndpoints.eventTypes,
        enabled: webhookEndpoints.enabled,
        createdAt: webhookEndpoints.createdAt,
      })
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.userId, userId))
      .orderBy(webhookEndpoints.createdAt, webhookEndpoints.id),
    db
      .select({
        type: notifications.type,
        payload: notifications.payload,
        createdAt: notifications.createdAt,
        readAt: notifications.readAt,
      })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          // What the inbox would not show (an alert of a report after the role was lost) is not
          // exported either (SAG-177).
          readableByOwner(sql`notifications`),
        ),
      )
      .orderBy(notifications.createdAt, notifications.id),
    db
      .select({
        username: users.username,
        deletedAt: users.deletedAt,
        since: follows.createdAt,
      })
      .from(follows)
      .innerJoin(users, eq(users.id, follows.followeeId))
      .where(eq(follows.followerId, userId))
      .orderBy(follows.createdAt, users.username),
    db
      .select({
        username: users.username,
        deletedAt: users.deletedAt,
        since: blocks.createdAt,
      })
      .from(blocks)
      .innerJoin(users, eq(users.id, blocks.blockedId))
      .where(eq(blocks.blockerId, userId))
      .orderBy(blocks.createdAt, users.username),
    db
      .select({
        username: users.username,
        deletedAt: users.deletedAt,
        since: mutes.createdAt,
      })
      .from(mutes)
      .innerJoin(users, eq(users.id, mutes.mutedId))
      .where(eq(mutes.muterId, userId))
      .orderBy(mutes.createdAt, users.username),
    db
      .select({
        username: users.username,
        deletedAt: users.deletedAt,
        since: followRequests.createdAt,
      })
      .from(followRequests)
      .innerJoin(users, eq(users.id, followRequests.targetId))
      .where(eq(followRequests.requesterId, userId))
      .orderBy(followRequests.createdAt, users.username),
    db
      .select({
        username: users.username,
        deletedAt: users.deletedAt,
        since: followRequests.createdAt,
      })
      .from(followRequests)
      .innerJoin(users, eq(users.id, followRequests.requesterId))
      .where(
        and(
          eq(followRequests.targetId, userId),
          isNull(followRequests.declinedAt),
          // The same rule as the list of requests: not a hidden or banned person (SAG-167).
          requesterCardShown(sql`${users.privacy}`),
        ),
      )
      .orderBy(followRequests.createdAt, users.username),
    db
      .select({
        kind: reports.targetType,
        username: users.username,
        deletedAt: users.deletedAt,
        reason: reports.reason,
        details: reports.details,
        status: reports.status,
        cancelledAt: reports.cancelledAt,
        createdAt: reports.createdAt,
      })
      .from(reports)
      .leftJoin(users, eq(users.id, reports.targetId))
      .where(eq(reports.reporterId, userId))
      .orderBy(reports.createdAt, reports.id),
    db
      .select({
        sha256: pictureUploads.sha256,
        result: pictureUploads.result,
        ipAddress: pictureUploads.ipAddress,
        createdAt: pictureUploads.createdAt,
      })
      .from(pictureUploads)
      .where(eq(pictureUploads.userId, userId))
      .orderBy(pictureUploads.createdAt, pictureUploads.id),
    db
      .select({
        kind: contactMessages.kind,
        body: contactMessages.body,
        status: contactMessages.status,
        createdAt: contactMessages.createdAt,
      })
      .from(contactMessages)
      .where(eq(contactMessages.userId, userId))
      .orderBy(contactMessages.createdAt, contactMessages.id),
    db
      .select({
        type: activity.type,
        title: mediaItems.title,
        payload: activity.payload,
        visibility: activity.visibility,
        createdAt: activity.createdAt,
      })
      .from(activity)
      .leftJoin(mediaItems, eq(activity.mediaId, mediaItems.id))
      .where(eq(activity.actorId, userId))
      .orderBy(activity.createdAt, activity.id),
    likesForExport(db, userId),
    reviewsForExport(db, userId),
    suggestionsForExport(db, userId),
  ]);

  const [earlier, items] = await Promise.all([
    entryRows.length
      ? db
          .select({
            entryId: libraryViewings.entryId,
            startedOn: libraryViewings.startedOn,
            finishedOn: libraryViewings.finishedOn,
            notes: libraryViewings.notes,
          })
          .from(libraryViewings)
          .where(
            inArray(
              libraryViewings.entryId,
              entryRows.map((entry) => entry.entryId),
            ),
          )
          .orderBy(libraryViewings.createdAt, libraryViewings.id)
      : [],
    ownLists.length
      ? db
          .select({
            listId: listItems.listId,
            title: mediaItems.title,
            position: listItems.position,
            note: listItems.note,
          })
          .from(listItems)
          .innerJoin(mediaItems, eq(listItems.mediaId, mediaItems.id))
          .where(
            inArray(
              listItems.listId,
              ownLists.map((list) => list.id),
            ),
          )
          .orderBy(listItems.position, listItems.createdAt, listItems.mediaId)
      : [],
  ]);

  // Never the id of the entry: each one carries its own viewings, the latest first.
  const entries = entryRows.map(({ entryId, ...entry }) => {
    const viewings = earlier
      .filter((viewing) => viewing.entryId === entryId)
      .sort((a, b) =>
        String(b.finishedOn ?? b.startedOn ?? "").localeCompare(
          String(a.finishedOn ?? a.startedOn ?? ""),
        ),
      )
      .map(({ startedOn, finishedOn, notes }) => ({
        startedOn,
        finishedOn,
        notes,
      }));
    return {
      ...entry,
      timesWatched: timesWatched(viewings.length, entry.status),
      viewings,
    };
  });

  return {
    schemaVersion: 1,
    exportedAt: now.toISOString(),
    profile: {
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
      locale: user.locale,
      privacy: user.privacy,
      timeZone: user.timeZone,
      createdAt: user.createdAt.toISOString(),
      adultContentSince: user.adultContentAt?.toISOString() ?? null,
    },
    libraryEntries: entries,
    customEntries: custom,
    lists: ownLists.map(({ id, ...list }) => ({
      ...list,
      items: items
        .filter((item) => item.listId === id)
        .sort((a, b) => a.position - b.position)
        .map((item) => ({
          title: item.title,
          position: item.position,
          note: item.note,
        })),
    })),
    webhooks: endpoints.map((endpoint) => ({
      kind: endpoint.kind,
      maskedUrl: maskWebhookUrl(endpoint.url),
      eventTypes: endpoint.eventTypes,
      enabled: endpoint.enabled,
      createdAt: endpoint.createdAt.toISOString(),
    })),
    social: {
      following: asNames(following),
      blocked: asNames(blocked),
      muted: asNames(muted),
      requestsSent: asNames(requestsSent),
      requestsReceived: asNames(requestsReceived),
    },
    notifications: inbox.map((notification) => ({
      type: notification.type,
      // A follow notice names another person by internal id (SAG-160): that id is theirs, not part
      // of this person's data, so only the rest of the payload is exported. The same for the ids of
      // the people who liked an event (SAG-271).
      payload: followNoticeTypes.includes(notification.type)
        ? withoutActor(notification.payload)
        : notification.type === likeReceivedType
          ? withoutLikers(notification.payload)
          : notification.payload,
      createdAt: notification.createdAt.toISOString(),
      readAt: notification.readAt?.toISOString() ?? null,
    })),
    reportsMade: madeReports.map((report) => ({
      kind: report.kind,
      username: report.deletedAt ? null : report.username,
      reason: report.reason,
      details: report.details,
      status: report.status,
      cancelledAt: report.cancelledAt?.toISOString() ?? null,
      createdAt: report.createdAt.toISOString(),
    })),
    pictureUploads: uploads.map((upload) => ({
      sha256: upload.sha256,
      result: upload.result,
      ipAddress: upload.ipAddress,
      createdAt: upload.createdAt.toISOString(),
    })),
    contactMessages: sentMessages.map((message) => ({
      kind: message.kind,
      body: message.body,
      status: message.status,
      createdAt: message.createdAt.toISOString(),
    })),
    activity: events.map((event) => ({
      type: event.type,
      title: event.title,
      payload: event.payload,
      visibility: event.visibility,
      createdAt: event.createdAt.toISOString(),
    })),
    likes: liked,
    reviews: written,
    sagaSuggestions: suggested,
  };
}
