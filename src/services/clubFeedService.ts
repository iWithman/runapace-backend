import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";
import { ddb } from "../db/dynamo";
import { clubFeedPK } from "../db/keys";

export type ClubFeedType =
  | "POST_CREATED"
  | "EVENT_CREATED"
  | "EVENT_RSVP"
  | "EVENT_UNRSVP"
  | "NEW_MEMBER"
  | "INVITE_SENT"
  | "INVITE_ACCEPTED"
  | "POST_LIKED"
  | "POST_COMMENTED";

export type PutClubActivityInput = {
  clubId: string;

  clubName?: string | null;
  clubImageKey?: string | null;

  type: ClubFeedType;

  createdAtISO: string;

  route?: string | null;

  actorUserId?: string | null;
  actorDisplayName?: string | null;

  actorAvatarKey?: string | null;

  actorAvatarUrl?: string | null;

  // post
  postId?: string | null;
  contentSnippet?: string | null;
  content?: string | null;
  mediaKeys?: string[] | null; 
  likeCount?: number | null;
  commentCount?: number | null;

  // event
  eventId?: string | null;
  title?: string | null;
  startsAtISO?: string | null;

  locationLabel?: string | null;

  metadata?: Record<string, any> | null;
};

function safeString(v: any): string | null {
  const s = String(v ?? "").trim();
  return s ? s : null;
}

function safeSnippet(v: any, max = 180): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function safeKeys(v: any): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x ?? "").trim()).filter(Boolean);
}

function locationToLabel(loc: any): string | null {
  if (!loc) return null;
  if (typeof loc === "string") return safeString(loc);
  return safeString(loc.placeName || loc.name || loc.address1 || loc.city || null);
}

function fallbackRoute(input: PutClubActivityInput): string | null {
  const clubId = safeString(input.clubId);
  if (!clubId) return null;

  if (input.postId) return `/clubs/${clubId}/post/${input.postId}`;
  if (input.eventId) return `/clubs/${clubId}/events/${input.eventId}`;

  if (input.type === "NEW_MEMBER") return `/clubs/${clubId}/members`;
  if (input.type === "INVITE_SENT" || input.type === "INVITE_ACCEPTED") return `/clubs/${clubId}/members`;

  return `/clubs/${clubId}`;
}

export async function putClubActivity(input: PutClubActivityInput) {
  const activityId = nanoid();
  const createdAt = safeString(input.createdAtISO) ?? new Date().toISOString();
  const route = safeString(input.route) ?? fallbackRoute(input);

  const item: any = {
    PK: clubFeedPK(input.clubId),
    SK: `ACT#${createdAt}#${activityId}`,

    entityType: "clubActivity",
    activityId,

    clubId: input.clubId,
    clubName: input.clubName ?? null,
    clubImageKey: input.clubImageKey ?? null,

    type: input.type,
    createdAt, 

    route,

    actorUserId: input.actorUserId ?? null,
    actorDisplayName: input.actorDisplayName ?? null,

    // Prefer keys (client resolves)
    actorAvatarKey: input.actorAvatarKey ?? null,

    // Backward-compatible
    actorAvatarUrl: input.actorAvatarUrl ?? null,

    // post
    postId: input.postId ?? null,
    contentSnippet: safeSnippet(input.contentSnippet ?? input.content),
    likeCount: Number(input.likeCount ?? 0),
    commentCount: Number(input.commentCount ?? 0),
    mediaKeys: safeKeys(input.mediaKeys),

    // event
    eventId: input.eventId ?? null,
    title: input.title ?? null,
    startsAtISO: input.startsAtISO ?? null,
    locationLabel: locationToLabel(input.locationLabel),

    metadata: input.metadata ?? null
  };

  await ddb.send(
    new PutCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      Item: item
    })
  );

  return { activityId, createdAt };
}

export async function putClubActivityLegacy(input: {
  clubId: string;
  clubName?: string | null;

  type: "post" | "event" | "NEW_MEMBER";
  createdAtISO: string;

  actorUserId?: string | null;
  actorDisplayName?: string | null;
  actorAvatarUrl?: string | null;

  postId?: string | null;
  contentSnippet?: string | null;
  likeCount?: number;
  commentCount?: number;

  eventId?: string | null;
  title?: string | null;
  startsAtISO?: string | null;
  locationLabel?: any;
}) {
  const mapped: ClubFeedType =
    input.type === "post"
      ? "POST_CREATED"
      : input.type === "event"
      ? "EVENT_CREATED"
      : "NEW_MEMBER";

  return putClubActivity({
    clubId: input.clubId,
    clubName: input.clubName ?? null,
    type: mapped,
    createdAtISO: input.createdAtISO,
    actorUserId: input.actorUserId ?? null,
    actorDisplayName: input.actorDisplayName ?? null,
    actorAvatarUrl: input.actorAvatarUrl ?? null,
    postId: input.postId ?? null,
    contentSnippet: input.contentSnippet ?? null,
    likeCount: input.likeCount ?? 0,
    commentCount: input.commentCount ?? 0,
    eventId: input.eventId ?? null,
    title: input.title ?? null,
    startsAtISO: input.startsAtISO ?? null,
    locationLabel: input.locationLabel ?? null
  });
}
